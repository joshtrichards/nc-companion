import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

let moduleId = 0;

async function setup() {
  const listeners = {};
  const event = (name) => ({ addListener: (listener) => { listeners[name] = listener; } });
  const state = {
    auth: { server: 'https://cloud.example', loginName: 'alice' },
    notifications: [],
    storage: {},
    session: {},
    created: [],
    opened: [],
    cleared: [],
    alarms: [],
    uploads: []
  };
  globalThis.__notificationTestClient = {
    getAuth: async () => state.auth,
    fetchNotifications: async () => {
      if (state.fetchError) throw new Error('fetch failed');
      return state.notifications;
    },
    refreshCorsBypassRule: async () => { state.refreshed = true; },
    uploadToNextcloud: async (...args) => {
      if (state.uploadError) throw new Error('upload failed');
      state.uploads.push(args);
    }
  };
  globalThis.chrome = {
    action: {
      setBadgeText: async ({ text }) => { state.badge = text; },
      setBadgeBackgroundColor: async ({ color }) => { state.badgeColor = color; }
    },
    runtime: {
      onInstalled: event('installed'),
      onStartup: event('startup'),
      getURL: (path) => `chrome-extension://test/${path}`,
      openOptionsPage: () => { state.optionsOpened = true; }
    },
    contextMenus: {
      create: (menu) => { state.menu = menu; },
      onClicked: event('menuClicked')
    },
    alarms: {
      get: async () => state.alarms[0],
      create: async (name, options) => { state.alarms.push({ name, ...options }); },
      onAlarm: event('alarm')
    },
    storage: {
      local: {
        get: async (keys) => {
          const result = {};
          for (const key of Array.isArray(keys) ? keys : [keys]) {
            if (key in state.storage) result[key] = structuredClone(state.storage[key]);
          }
          return result;
        },
        set: async (values) => { Object.assign(state.storage, structuredClone(values)); }
      },
      session: {
        set: async (values) => { Object.assign(state.session, structuredClone(values)); },
        remove: async (key) => { delete state.session[key]; }
      }
    },
    notifications: {
      create: async (id, options) => {
        if (state.createError) throw new Error('notification failed');
        state.created.push({ id, options });
      },
      clear: async (id) => { state.cleared.push(id); },
      onClicked: event('clicked'),
      onClosed: event('closed')
    },
    scripting: {
      executeScript: async (options) => {
        state.script = options;
        if (state.scriptError) throw new Error('frame access denied');
        return [{ result: state.assetResult }];
      }
    },
    tabs: { create: async (options) => { state.opened.push(options); } }
  };

  const stub = `export const getAuth = (...args) => globalThis.__notificationTestClient.getAuth(...args);
export const fetchNotifications = (...args) => globalThis.__notificationTestClient.fetchNotifications(...args);
export const refreshCorsBypassRule = (...args) => globalThis.__notificationTestClient.refreshCorsBypassRule(...args);
export const uploadToNextcloud = (...args) => globalThis.__notificationTestClient.uploadToNextcloud(...args);`;
  const stubUrl = `data:text/javascript;base64,${Buffer.from(stub).toString('base64')}`;
  const source = (await readFile(new URL('../background.js', import.meta.url), 'utf8'))
    .replace("'./ncClient.js'", `'${stubUrl}'`)
    .replace("'./assetUtils.js'", `'${new URL('../assetUtils.js', import.meta.url).href}'`);
  await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}#${moduleId++}`);
  return { listeners, state };
}

test('installs and restores the alarm without polling when disconnected', async () => {
  const { listeners, state } = await setup();
  state.auth = null;
  await listeners.installed();
  await listeners.startup();
  assert.equal(state.menu.id, 'save-to-nextcloud');
  assert.equal(state.refreshed, true);
  assert.deepEqual(state.alarms, [{ name: 'poll-nc-notifications', periodInMinutes: 2 }]);
  assert.deepEqual(state.created, []);
  assert.equal(state.badge, '');
});

test('deduplicates active notifications and opens and cleans up their links', async () => {
  const { listeners, state } = await setup();
  state.notifications = Array.from({ length: 205 }, (_, i) => ({
    notification_id: i + 1,
    subject: `Notification ${i + 1}`,
    link: `https://cloud.example/item/${i + 1}`
  }));
  await listeners.startup();
  await listeners.alarm({ name: 'poll-nc-notifications' });
  assert.equal(state.created.length, 205);
  assert.equal(state.badge, '205');
  assert.equal(state.storage.seenNotifIds.length, 205);
  await listeners.clicked('nc-notif-1');
  assert.equal(state.badge, '205');
  assert.deepEqual(state.opened, [{ url: 'https://cloud.example/item/1' }]);
  assert.deepEqual(state.cleared, ['nc-notif-1']);
  await listeners.closed('nc-notif-1');
  assert.equal(state.storage.notifLinks['nc-notif-1'], undefined);
  state.notifications = state.notifications.slice(1);
  await listeners.alarm({ name: 'poll-nc-notifications' });
  assert.equal(state.storage.seenNotifIds.length, 204);
  assert.equal(state.badge, '204');
});

test('updates and clears the badge from active notifications and preserves it on fetch errors', async () => {
  const { listeners, state } = await setup();
  state.notifications = [
    { notification_id: 1, subject: 'First' },
    { notification_id: 2, subject: 'Second' }
  ];
  await listeners.startup();
  assert.equal(state.badge, '2');
  assert.equal(state.badgeColor, '#0082c9');

  state.fetchError = true;
  const originalError = console.error;
  const errors = [];
  console.error = (...args) => errors.push(args);
  try {
    await listeners.alarm({ name: 'poll-nc-notifications' });
  } finally {
    console.error = originalError;
  }
  assert.equal(errors.length, 1);
  assert.equal(state.badge, '2');

  state.fetchError = false;
  state.notifications = [];
  await listeners.alarm({ name: 'poll-nc-notifications' });
  assert.equal(state.badge, '');

  state.notifications = [{ notification_id: 3, subject: 'Third' }];
  await listeners.alarm({ name: 'poll-nc-notifications' });
  state.auth = null;
  await listeners.alarm({ name: 'poll-nc-notifications' });
  assert.equal(state.badge, '');
});

test('caps the badge at 999+ for large notification counts', async () => {
  const { listeners, state } = await setup();
  state.notifications = Array.from({ length: 1000 }, (_, i) => ({ notification_id: i }));
  state.storage.notifAccount = JSON.stringify([state.auth.server, state.auth.loginName]);
  state.storage.seenNotifIds = state.notifications.map((item) => item.notification_id);
  await listeners.startup();
  assert.equal(state.badge, '999+');
});

test('retries failed notifications and does not reuse seen IDs across accounts', async () => {
  const { listeners, state } = await setup();
  state.notifications = [{ notification_id: 1, subject: 'Test' }];
  state.createError = true;
  const originalError = console.error;
  const errors = [];
  console.error = (...args) => errors.push(args);
  try {
    await listeners.startup();
  } finally {
    console.error = originalError;
  }
  assert.equal(errors.length, 1);
  assert.equal(state.badge, '1');
  assert.deepEqual(state.storage.seenNotifIds, []);
  state.createError = false;
  await listeners.alarm({ name: 'poll-nc-notifications' });
  assert.equal(state.created.length, 1);
  assert.equal(state.storage.notifLinks['nc-notif-1'], 'https://cloud.example');
  state.auth = { server: 'https://other.example', loginName: 'bob' };
  await listeners.alarm({ name: 'poll-nc-notifications' });
  assert.equal(state.created.length, 2);
  assert.equal(state.storage.notifLinks['nc-notif-1'], 'https://other.example');
});

test('saves selected text as a Markdown clip', async () => {
  const { listeners, state } = await setup();
  await listeners.menuClicked({
    menuItemId: 'save-to-nextcloud', selectionText: 'selected text', pageUrl: 'https://example.com/'
  }, { id: 5 });
  assert.match(state.uploads[0][0], /^clip-.*\.md$/);
  assert.equal(new TextDecoder().decode(state.uploads[0][1]), '# Web Clip (https://example.com/)\n\nselected text');
  assert.equal(state.uploads[0][2], 'text/markdown');
  assert.equal(state.created[0].id.title, 'Saved to Nextcloud');
});

test('saves a fetched asset and reports fetch or upload errors', async () => {
  const { listeners, state } = await setup();
  const info = { menuItemId: 'save-to-nextcloud', srcUrl: 'https://example.com/image.png', frameId: 7 };
  state.assetResult = { bytes: [1, 2, 3], mimeType: 'image/png' };
  await listeners.menuClicked(info, { id: 5 });
  assert.equal(state.script.target.tabId, 5);
  assert.deepEqual(state.script.target.frameIds, [7]);
  assert.deepEqual(state.script.args, [info.srcUrl]);
  assert.match(state.uploads[0][0], /^capture-.*\.png$/);
  assert.deepEqual(state.uploads[0][1], new Uint8Array([1, 2, 3]));
  state.assetResult = { error: 'HTTP 403' };
  await listeners.menuClicked(info, { id: 5 });
  assert.match(state.opened.at(-1).url, /^chrome-extension:\/\/test\/asset\.html\?id=/);
  assert.equal(Object.values(state.session)[0].url, info.srcUrl);
  assert.equal(Object.values(state.session)[0].frameId, 7);
  state.assetResult = { bytes: [1], mimeType: 'image/png' };
  state.uploadError = true;
  await listeners.menuClicked(info, { id: 5 });
  assert.equal(state.created.at(-1).id.message, 'upload failed');
});

test('opens setup instead of uploading when disconnected', async () => {
  const { listeners, state } = await setup();
  state.auth = null;
  await listeners.menuClicked({ menuItemId: 'save-to-nextcloud', selectionText: 'text' }, { id: 5 });
  assert.equal(state.optionsOpened, true);
  assert.deepEqual(state.uploads, []);
});

test('offers frame access when blob injection is denied', async () => {
  const { listeners, state } = await setup();
  state.scriptError = true;
  await listeners.menuClicked({
    menuItemId: 'save-to-nextcloud', srcUrl: 'blob:https://frame.example/123',
    frameUrl: 'https://frame.example/embed', frameId: 7
  }, { id: 5 });
  assert.match(state.opened.at(-1).url, /^chrome-extension:\/\/test\/asset\.html\?id=/);
  assert.deepEqual(Object.values(state.session)[0], {
    url: 'blob:https://frame.example/123', frameUrl: 'https://frame.example/embed', frameId: 7, tabId: 5
  });
});

test('injected fetcher reads asset bytes and reports HTTP failures', async () => {
  const { listeners, state } = await setup();
  state.assetResult = { bytes: [1], mimeType: 'image/png' };
  await listeners.menuClicked({ menuItemId: 'save-to-nextcloud', linkUrl: 'https://example.com/image' }, { id: 5 });
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url, options };
    return {
      ok: true, headers: new Headers({ 'content-type': 'image/png' }),
      arrayBuffer: async () => Uint8Array.from([1, 2]).buffer
    };
  };
  assert.deepEqual(await state.script.func('https://example.com/image'), { bytes: [1, 2], mimeType: 'image/png' });
  assert.equal(request.options.credentials, 'include');
  globalThis.fetch = async () => ({ ok: false, status: 403 });
  assert.deepEqual(await state.script.func('https://example.com/image'), { error: 'HTTP 403' });
});
