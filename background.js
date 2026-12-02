import { getAuth, uploadToNextcloud, fetchNotifications } from './ncClient.js';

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
  return Promise.all([schedule, pollNotifications()]);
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
  if (!auth) return;

  const notifications = await fetchNotifications();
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
  if (notifications.some((item) => !Number.isInteger(item.notification_id))) {
    throw new Error('Invalid notification ID in Nextcloud response.');
  }
  const activeIds = new Set(notifications.map((item) => item.notification_id));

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

  const auth = await getAuth();
  if (!auth) {
    chrome.runtime.openOptionsPage();
    return;
  }

  try {
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');

    // Case 1: Highlighted text -> save as Markdown note
    if (info.selectionText) {
      const content = `# Web Clip (${info.pageUrl})\n\n${info.selectionText}`;
      const bytes = new TextEncoder().encode(content);
      const filename = `clip-${timestamp}.md`;
      await uploadToNextcloud(filename, bytes, 'text/markdown');
      notify('Saved to Nextcloud', `Saved text clip as ${filename}`);
      return;
    }

    // Case 2: Image or Link -> fetch inside active tab context (preserves cookies & blob: URLs)
    const targetUrl = info.srcUrl || info.linkUrl;
    if (targetUrl && tab?.id) {
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: fetchInPageContext,
        args: [targetUrl]
      });

      if (!result || result.error) {
        throw new Error(result?.error || 'Failed to fetch asset in page');
      }

      const bytes = new Uint8Array(result.bytes);
      const ext = guessExtension(targetUrl, result.mimeType);
      const filename = `capture-${timestamp}${ext}`;

      await uploadToNextcloud(filename, bytes, result.mimeType);
      notify('Saved to Nextcloud', `Uploaded ${filename}`);
    }
  } catch (err) {
    notify('Nextcloud Upload Failed', err.message);
  }
});

/**
 * Executed inside the active webpage tab so session cookies, Referer headers,
 * and blob: URLs resolve natively.
 */
async function fetchInPageContext(url) {
  try {
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) return { error: `HTTP ${res.status}` };
    const mimeType = res.headers.get('content-type') || 'application/octet-stream';
    const buffer = await res.arrayBuffer();
    return {
      bytes: Array.from(new Uint8Array(buffer)),
      mimeType
    };
  } catch (e) {
    return { error: e.message };
  }
}

function guessExtension(url, mimeType) {
  const cleanPath = url.split('?')[0].split('#')[0];
  const match = cleanPath.match(/\.[a-zA-Z0-9]{2,5}$/);
  if (match) return match[0];
  if (mimeType.includes('png')) return '.png';
  if (mimeType.includes('jpeg') || mimeType.includes('jpg')) return '.jpg';
  if (mimeType.includes('webp')) return '.webp';
  if (mimeType.includes('pdf')) return '.pdf';
  return '.bin';
}

function notify(title, message) {
  // 1x1 transparent PNG data URI so notifications work without external icon files
  chrome.notifications.create({ type: 'basic', iconUrl: ICON_DATA_URI, title, message });
}
