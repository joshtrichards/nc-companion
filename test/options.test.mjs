import test from 'node:test';
import assert from 'node:assert/strict';
import { element, importWithClient, waitFor } from './helpers.mjs';
import { normalizeServerUrl } from '../ncClient.js';

const RealDate = Date;

async function setup() {
  const elements = Object.fromEntries(['serverUrl', 'connectBtn', 'status'].map((id) => [id, element()]));
  const state = { granted: true, pollStatus: 200, saved: [], removed: [], tabListeners: new Set(), now: RealDate.now() };
  state.creds = { server: 'https://cloud.example/', loginName: 'alice', appPassword: 'secret' };
  elements.serverUrl.value = 'https://cloud.example/';
  globalThis.document = { getElementById: (id) => elements[id] };
  globalThis.chrome = {
    permissions: { request: async (request) => { state.request = request; return state.granted; } },
    tabs: {
      create: async ({ url }) => { state.loginUrl = url; return { id: 12 }; },
      remove: async (id) => { state.removed.push(id); },
      onRemoved: {
        addListener: (listener) => state.tabListeners.add(listener),
        removeListener: (listener) => state.tabListeners.delete(listener)
      }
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
      ok: state.pollStatus >= 200 && state.pollStatus < 300,
      json: async () => state.creds
    };
  };
  await importWithClient('options.js', {
    getAuth: async () => null,
    normalizeServerUrl,
    saveAuth: async (auth) => {
      if (state.saveError) throw new Error('storage failed');
      state.saved.push(auth);
    }
  });
  return { elements, state };
}

test('requests permission, polls approval and stores the credentials', async () => {
  const { elements, state } = await setup();
  const connecting = elements.connectBtn.click();
  await waitFor(() => state.timer);
  assert.deepEqual(state.request, { origins: ['https://cloud.example/*'] });
  assert.equal(state.init.options.method, 'POST');
  assert.equal(state.loginUrl, 'https://cloud.example/login');
  assert.equal(state.timer.delay, 2000);
  state.pollStatus = 404;
  await state.timer.fn();
  assert.equal(state.timer.active, true);
  state.pollStatus = 200;
  await state.timer.fn();
  await connecting;
  assert.equal(state.poll.options.body.get('token'), 'token');
  assert.deepEqual(state.saved, [{ server: 'https://cloud.example', loginName: 'alice', appPassword: 'secret' }]);
  assert.deepEqual(state.removed, [12]);
  assert.equal(state.timer.active, false);
  assert.equal(elements.connectBtn.disabled, false);
  assert.match(elements.status.textContent, /Connected as alice/);
});

test('requests a portless host permission but connects to the configured localhost port', async () => {
  const { elements, state } = await setup();
  elements.serverUrl.value = 'http://localhost:9999';
  globalThis.fetch = async (url, options) => {
    if (url.endsWith('/index.php/login/v2')) {
      state.init = { url, options };
      return { ok: true, json: async () => ({
        poll: { endpoint: 'http://localhost:9999/poll', token: 'token' },
        login: 'http://localhost:9999/login'
      }) };
    }
    state.poll = { url, options };
    return {
      ok: true, status: 200,
      json: async () => ({ server: 'http://localhost:9999', loginName: 'alice', appPassword: 'secret' })
    };
  };
  const connecting = elements.connectBtn.click();
  await waitFor(() => state.timer);
  assert.deepEqual(state.request, { origins: ['http://localhost/*'] });
  assert.equal(state.init.url, 'http://localhost:9999/index.php/login/v2');
  assert.equal(state.loginUrl, 'http://localhost:9999/login');
  await state.timer.fn();
  await connecting;
  assert.equal(state.poll.url, 'http://localhost:9999/poll');
  assert.equal(state.saved[0].server, 'http://localhost:9999');
  assert.match(elements.status.textContent, /Connected as alice/);
});

test('reports login initialization failures and enables retry', async () => {
  const { elements } = await setup();
  globalThis.fetch = async () => ({ ok: false, status: 503 });
  await elements.connectBtn.click();
  assert.match(elements.status.textContent, /Server returned 503/);
  assert.equal(elements.connectBtn.disabled, false);
});

test('enables retry after host permission is denied', async () => {
  const { elements, state } = await setup();
  state.granted = false;
  await elements.connectBtn.click();
  assert.match(elements.status.textContent, /permission denied/i);
  assert.equal(elements.connectBtn.disabled, false);
});

test('reports credential storage failures and enables retry', async () => {
  const { elements, state } = await setup();
  state.saveError = true;
  const connecting = elements.connectBtn.click();
  await waitFor(() => state.timer);
  await state.timer.fn();
  await connecting;
  assert.match(elements.status.textContent, /storage failed/i);
  assert.equal(elements.connectBtn.disabled, false);
});

test('reports terminal polling errors and rejects credentials for another origin', async () => {
  const { elements, state } = await setup();
  state.pollStatus = 403;
  let connecting = elements.connectBtn.click();
  await waitFor(() => state.timer);
  await state.timer.fn();
  await connecting;
  assert.match(elements.status.textContent, /Login polling failed: 403/);
  assert.equal(elements.connectBtn.disabled, false);

  state.pollStatus = 200;
  state.creds.server = 'https://other.example';
  state.timer = null;
  connecting = elements.connectBtn.click();
  await waitFor(() => state.timer);
  await state.timer.fn();
  await connecting;
  assert.match(elements.status.textContent, /different server origin/i);
  assert.deepEqual(state.saved, []);
});

test('stops polling when login approval expires', async () => {
  const { elements, state } = await setup();
  state.pollStatus = 404;
  const connecting = elements.connectBtn.click();
  await waitFor(() => state.timer);
  for (let i = 0; i < 601 && state.timer.active; i++) {
    state.now += 2000;
    await state.timer.fn();
  }
  await connecting;
  assert.equal(state.timer.active, false);
  assert.equal(elements.connectBtn.disabled, false);
  assert.match(elements.status.textContent, /expired|timed out/i);
});

test('cancels polling when the login tab closes', async () => {
  const { elements, state } = await setup();
  const connecting = elements.connectBtn.click();
  await waitFor(() => state.timer);
  for (const listener of state.tabListeners) listener(12);
  await connecting;
  assert.equal(state.timer.active, false);
  assert.equal(elements.connectBtn.disabled, false);
  assert.match(elements.status.textContent, /cancelled/i);
  assert.equal(state.tabListeners.size, 0);
});

test('does not overlap polls and times out even if a request hangs', async () => {
  const { elements, state } = await setup();
  const connecting = elements.connectBtn.click();
  await waitFor(() => state.timer);
  let requests = 0;
  let release;
  globalThis.fetch = () => {
    requests++;
    return new Promise((resolve) => { release = resolve; });
  };
  const pending = state.timer.fn();
  await state.timer.fn();
  assert.equal(requests, 1);
  state.now += 20 * 60 * 1000;
  await state.timer.fn();
  await connecting;
  release({ status: 200, ok: true, json: async () => ({ server: 'https://cloud.example', loginName: 'alice', appPassword: 'secret' }) });
  await pending;
  assert.equal(state.timer.active, false);
  assert.deepEqual(state.saved, []);
  assert.match(elements.status.textContent, /timed out/i);
});

test('does not save credentials returned after the deadline', async () => {
  const { elements, state } = await setup();
  const connecting = elements.connectBtn.click();
  await waitFor(() => state.timer);
  let release;
  globalThis.fetch = () => new Promise((resolve) => { release = resolve; });
  const pending = state.timer.fn();
  state.now += 20 * 60 * 1000;
  release({ status: 200, ok: true, json: async () => ({ server: 'https://cloud.example', loginName: 'alice', appPassword: 'secret' }) });
  await pending;
  await connecting;
  assert.deepEqual(state.saved, []);
  assert.match(elements.status.textContent, /timed out/i);
});

test('rejects insecure non-local Nextcloud servers before requesting permission', async () => {
  const { elements, state } = await setup();
  elements.serverUrl.value = 'http://cloud.example';
  await elements.connectBtn.click();
  assert.match(elements.status.textContent, /requires HTTPS/i);
  assert.equal(state.request, undefined);
  assert.equal(elements.connectBtn.disabled, false);
});
