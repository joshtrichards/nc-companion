import { getAuth, uploadToNextcloud, fetchNotifications, refreshCorsBypassRule } from './ncClient.js';
import { fetchInPageContext, captureFilename, assetPermissionOrigin } from './assetUtils.js';

const ICON_DATA_URI = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const NOTIFICATION_ALARM = 'poll-nc-notifications';
let notificationPoll;

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: 'save-to-nextcloud',
    title: 'Save to Nextcloud',
    contexts: ['image', 'link', 'selection']
  });

  return startNotificationPolling();
});

chrome.runtime.onStartup.addListener(startNotificationPolling);

function startNotificationPolling() {
  const schedule = chrome.alarms.get(NOTIFICATION_ALARM)
    .then((alarm) => {
      if (!alarm) return chrome.alarms.create(NOTIFICATION_ALARM, { periodInMinutes: 2 });
    })
    .catch((err) => console.error('Failed to schedule notification polling:', err));
  const poll = refreshCorsBypassRule()
    .then(pollNotifications)
    .catch((err) => console.error('Failed to refresh the Nextcloud network rule:', err));
  return Promise.all([schedule, poll]);
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === NOTIFICATION_ALARM) return pollNotifications();
});

function pollNotifications() {
  if (notificationPoll) return notificationPoll;
  notificationPoll = checkNewNotifications()
    .catch((err) => console.error('Failed to poll Nextcloud notifications:', err))
    .finally(() => { notificationPoll = null; });
  return notificationPoll;
}

async function checkNewNotifications() {
  const auth = await getAuth();
  if (!auth) {
    await chrome.action.setBadgeText({ text: '' });
    return;
  }

  const notifications = await fetchNotifications();
  if (notifications.some((item) => !Number.isInteger(item.notification_id))) {
    throw new Error('Invalid notification ID in Nextcloud response.');
  }
  const activeIds = new Set(notifications.map((item) => item.notification_id));
  await chrome.action.setBadgeBackgroundColor({ color: '#0082c9' });
  await chrome.action.setBadgeText({
    text: activeIds.size > 999 ? '999+' : activeIds.size ? String(activeIds.size) : ''
  });

  const { seenNotifIds = [], notifLinks = {}, notifAccount } = await chrome.storage.local.get([
    'seenNotifIds',
    'notifLinks',
    'notifAccount'
  ]);
  const account = JSON.stringify([auth.server, auth.loginName]);
  const seenSet = new Set(notifAccount === account ? seenNotifIds : []);
  if (notifAccount !== account) {
    await chrome.storage.local.set({ seenNotifIds: [], notifAccount: account });
  }
  for (const item of notifications) {
    if (seenSet.has(item.notification_id)) continue;

    const browserNotifId = `nc-notif-${item.notification_id}`;
    notifLinks[browserNotifId] = item.link || auth.server;
    await chrome.storage.local.set({ notifLinks, notifAccount: account });
    await chrome.notifications.create(browserNotifId, {
      type: 'basic',
      iconUrl: ICON_DATA_URI,
      title: item.subject || 'Nextcloud Notification',
      message: item.message || item.subject || 'New notification'
    });
    seenSet.add(item.notification_id);
    await chrome.storage.local.set({ seenNotifIds: Array.from(seenSet) });
  }

  await chrome.storage.local.set({
    seenNotifIds: Array.from(seenSet).filter((id) => activeIds.has(id)),
    notifAccount: account
  });
}

chrome.notifications.onClicked.addListener(async (notificationId) => {
  if (!notificationId.startsWith('nc-notif-')) return;

  try {
    const { notifLinks = {} } = await chrome.storage.local.get('notifLinks');
    const targetUrl = notifLinks[notificationId];
    if (targetUrl) {
      await chrome.tabs.create({ url: targetUrl });
      await chrome.notifications.clear(notificationId);
    }
  } catch (err) {
    console.error('Failed to open Nextcloud notification:', err);
  }
});

chrome.notifications.onClosed.addListener(async (notificationId) => {
  if (!notificationId.startsWith('nc-notif-')) return;

  try {
    const { notifLinks = {} } = await chrome.storage.local.get('notifLinks');
    delete notifLinks[notificationId];
    await chrome.storage.local.set({ notifLinks });
  } catch (err) {
    console.error('Failed to remove Nextcloud notification link:', err);
  }
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== 'save-to-nextcloud') return;

  try {
    const auth = await getAuth();
    if (!auth) {
      await chrome.runtime.openOptionsPage();
      return;
    }

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');

    // Case 1: Highlighted text -> save as Markdown note
    if (info.selectionText) {
      const content = `# Web Clip (${info.pageUrl})\n\n${info.selectionText}`;
      const bytes = new TextEncoder().encode(content);
      const filename = `clip-${timestamp}-${crypto.randomUUID()}.md`;
      await uploadToNextcloud(filename, bytes, 'text/markdown');
      notify('Saved to Nextcloud', `Saved text clip as ${filename}`);
      return;
    }

    const targetUrl = info.srcUrl || info.linkUrl;
    if (!targetUrl || tab?.id == null) throw new Error('No asset or browser tab was available.');

    let result;
    try {
      [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id, frameIds: [info.frameId ?? 0] },
        func: fetchInPageContext,
        args: [targetUrl]
      });
      if (!result || result.error) {
        throw new Error(result?.error || 'Failed to fetch asset in page');
      }
    } catch (err) {
      const task = { url: targetUrl, tabId: tab.id, frameId: info.frameId ?? 0, frameUrl: info.frameUrl || info.pageUrl };
      try {
        assetPermissionOrigin(task);
      } catch (permissionError) {
        throw new Error(`Could not fetch the asset: ${err.message} (${permissionError.message})`);
      }
      const id = crypto.randomUUID();
      const key = `pending-asset-${id}`;
      await chrome.storage.session.set({ [key]: task });
      try {
        await chrome.tabs.create({ url: chrome.runtime.getURL(`asset.html?id=${id}`) });
      } catch (openError) {
        try {
          await chrome.storage.session.remove(key);
        } catch (cleanupError) {
          throw new AggregateError([openError, cleanupError], 'Could not open the asset retry page or clear its request.');
        }
        throw openError;
      }
      return;
    }

    const bytes = new Uint8Array(result.bytes);
    const filename = captureFilename(targetUrl, result.mimeType);
    await uploadToNextcloud(filename, bytes, result.mimeType);
    notify('Saved to Nextcloud', `Uploaded ${filename}`);
  } catch (err) {
    notify('Nextcloud Upload Failed', err.message);
  }
});

function notify(title, message) {
  // 1x1 transparent PNG data URI so notifications work without external icon files
  chrome.notifications.create({ type: 'basic', iconUrl: ICON_DATA_URI, title, message })
    .catch((err) => console.error('Failed to display notification:', err));
}
