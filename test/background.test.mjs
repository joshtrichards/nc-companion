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
    created: [],
    opened: [],
    cleared: [],
    alarms: []
  };
  globalThis.__notificationTestClient = {
    getAuth: async () => state.auth,
    fetchNotifications: async () => state.notifications,
    uploadToNextcloud: async () => {}
  };
  globalThis.chrome = {
    runtime: {
      onInstalled: event('installed'),
      onStartup: event('startup')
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
    tabs: { create: async (options) => { state.opened.push(options); } }
  };

  const stub = `export const getAuth = (...args) => globalThis.__notificationTestClient.getAuth(...args);
export const fetchNotifications = (...args) => globalThis.__notificationTestClient.fetchNotifications(...args);
export const uploadToNextcloud = (...args) => globalThis.__notificationTestClient.uploadToNextcloud(...args);`;
  const stubUrl = `data:text/javascript;base64,${Buffer.from(stub).toString('base64')}`;
  const source = (await readFile(new URL('../background.js', import.meta.url), 'utf8'))
    .replace("'./ncClient.js'", `'${stubUrl}'`);
  await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}#${moduleId++}`);
  return { listeners, state };
}

test('installs and restores the alarm without polling when disconnected', async () => {
  const { listeners, state } = await setup();
  state.auth = null;
  await listeners.installed();
  await listeners.startup();
  assert.equal(state.menu.id, 'save-to-nextcloud');
  assert.deepEqual(state.alarms, [{ name: 'poll-nc-notifications', periodInMinutes: 2 }]);
  assert.deepEqual(state.created, []);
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
  assert.equal(state.storage.seenNotifIds.length, 205);
  await listeners.clicked('nc-notif-1');
  assert.deepEqual(state.opened, [{ url: 'https://cloud.example/item/1' }]);
  assert.deepEqual(state.cleared, ['nc-notif-1']);
  await listeners.closed('nc-notif-1');
  assert.equal(state.storage.notifLinks['nc-notif-1'], undefined);
  state.notifications = state.notifications.slice(1);
  await listeners.alarm({ name: 'poll-nc-notifications' });
  assert.equal(state.storage.seenNotifIds.length, 204);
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
