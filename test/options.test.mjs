import test from 'node:test';
import assert from 'node:assert/strict';
import { element, importWithClient } from './helpers.mjs';

const RealDate = Date;

async function setup() {
  const elements = Object.fromEntries(['serverUrl', 'connectBtn', 'status'].map((id) => [id, element()]));
  const state = { granted: true, pollStatus: 200, saved: [], removed: [], now: RealDate.now() };
  elements.serverUrl.value = 'https://cloud.example/';
  globalThis.document = { getElementById: (id) => elements[id] };
  globalThis.chrome = {
    permissions: { request: async (request) => { state.request = request; return state.granted; } },
    tabs: {
      create: async ({ url }) => { state.loginUrl = url; return { id: 12 }; },
      remove: async (id) => { state.removed.push(id); }
    }
  };
  globalThis.setInterval = (fn, delay) => (state.timer = { fn, delay, active: true });
  globalThis.clearInterval = (timer) => { timer.active = false; };
  globalThis.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [state.now])); }
    static now() { return state.now; }
  };
  globalThis.fetch = async (url, options) => {
    if (url.endsWith('/index.php/login/v2')) {
      state.init = { url, options };
      return { ok: true, json: async () => ({
        poll: { endpoint: 'https://cloud.example/poll', token: 'token' },
        login: 'https://cloud.example/login'
      }) };
    }
    state.poll = { url, options };
    return {
      status: state.pollStatus,
      json: async () => ({ server: 'https://cloud.example/', loginName: 'alice', appPassword: 'secret' })
    };
  };
  await importWithClient('options.js', {
    getAuth: async () => null,
    saveAuth: async (auth) => {
      if (state.saveError) throw new Error('storage failed');
      state.saved.push(auth);
    }
  });
  return { elements, state };
}

test('requests permission, polls approval and stores the credentials', async () => {
  const { elements, state } = await setup();
  await elements.connectBtn.click();
  assert.deepEqual(state.request, { origins: ['https://cloud.example/*'] });
  assert.equal(state.init.options.method, 'POST');
  assert.equal(state.loginUrl, 'https://cloud.example/login');
  assert.equal(state.timer.delay, 2000);
  state.pollStatus = 404;
  await state.timer.fn();
  assert.equal(state.timer.active, true);
  state.pollStatus = 200;
  await state.timer.fn();
  assert.equal(state.poll.options.body.get('token'), 'token');
  assert.deepEqual(state.saved, [{ server: 'https://cloud.example', loginName: 'alice', appPassword: 'secret' }]);
  assert.deepEqual(state.removed, [12]);
  assert.equal(state.timer.active, false);
  assert.equal(elements.connectBtn.disabled, false);
  assert.match(elements.status.textContent, /Connected as alice/);
});

test('reports login initialization failures and enables retry', async () => {
  const { elements } = await setup();
  globalThis.fetch = async () => ({ ok: false, status: 503 });
  await elements.connectBtn.click();
  assert.match(elements.status.textContent, /Server returned 503/);
  assert.equal(elements.connectBtn.disabled, false);
});

test('enables retry after host permission is denied', { todo: 'The button remains disabled' }, async () => {
  const { elements, state } = await setup();
  state.granted = false;
  await elements.connectBtn.click();
  assert.match(elements.status.textContent, /permission denied/i);
  assert.equal(elements.connectBtn.disabled, false);
});

test('reports credential storage failures and enables retry', { todo: 'Polling errors are swallowed' }, async () => {
  const { elements, state } = await setup();
  state.saveError = true;
  await elements.connectBtn.click();
  await state.timer.fn();
  assert.match(elements.status.textContent, /storage failed/i);
  assert.equal(elements.connectBtn.disabled, false);
});

test('stops polling when login approval expires', { todo: 'Polling currently has no timeout' }, async () => {
  const { elements, state } = await setup();
  state.pollStatus = 404;
  await elements.connectBtn.click();
  for (let i = 0; i < 601 && state.timer.active; i++) {
    state.now += 2000;
    await state.timer.fn();
  }
  assert.equal(state.timer.active, false);
  assert.equal(elements.connectBtn.disabled, false);
  assert.match(elements.status.textContent, /expired|timed out/i);
});
