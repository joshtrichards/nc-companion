import test from 'node:test';
import assert from 'node:assert/strict';
import { element, importWithClient, waitFor } from './helpers.mjs';

async function setup(task = { url: 'https://cdn.example/image.png', tabId: 5, frameId: 7 }) {
  const id = '11111111-1111-4111-8111-111111111111';
  const key = `pending-asset-${id}`;
  const elements = Object.fromEntries(['origin', 'allowBtn', 'status'].map((name) => [name, element()]));
  const state = { task, granted: true, uploads: [] };
  elements.allowBtn.disabled = true;
  globalThis.document = { getElementById: (name) => elements[name] };
  globalThis.location = { href: `chrome-extension://test/asset.html?id=${id}` };
  globalThis.chrome = {
    storage: { session: {
      get: async (requestedKey) => ({ [requestedKey]: state.task }),
      remove: async (requestedKey) => { state.removed = requestedKey; }
    } },
    permissions: { request: async (request) => { state.permission = request; return state.granted; } },
    scripting: { executeScript: async (request) => {
      state.script = request;
      return [{ result: { bytes: [4, 5], mimeType: 'image/png' } }];
    } }
  };
  globalThis.fetch = async (url, options) => {
    state.request = { url, options };
    return {
      ok: true,
      headers: new Headers({ 'content-type': 'image/png' }),
      arrayBuffer: async () => Uint8Array.from([1, 2, 3]).buffer
    };
  };
  await importWithClient('asset.js', {
    uploadToNextcloud: async (...args) => { state.uploads.push(args); }
  });
  await waitFor(() => !elements.allowBtn.disabled);
  return { elements, state, key };
}

test('requests the asset origin and saves cross-origin bytes', async () => {
  const { elements, state, key } = await setup();
  assert.equal(elements.origin.textContent, 'https://cdn.example');
  await elements.allowBtn.click();
  assert.deepEqual(state.permission, { origins: ['https://cdn.example/*'] });
  assert.equal(state.request.options.credentials, 'include');
  assert.deepEqual(state.uploads[0][1], new Uint8Array([1, 2, 3]));
  assert.match(state.uploads[0][0], /^capture-.*\.png$/);
  assert.equal(state.removed, key);
  assert.match(elements.status.textContent, /^Saved/);
  assert.equal(elements.allowBtn.disabled, true);
});

test('requests a portless permission for an asset on a non-default port', async () => {
  const { elements, state } = await setup({ url: 'http://localhost:9999/image.png', tabId: 5, frameId: 7 });
  assert.equal(elements.origin.textContent, 'http://localhost:9999');
  await elements.allowBtn.click();
  assert.deepEqual(state.permission, { origins: ['http://localhost/*'] });
  assert.equal(state.request.url, 'http://localhost:9999/image.png');
});

test('allows retry when permission is denied', async () => {
  const { elements, state } = await setup();
  state.granted = false;
  await elements.allowBtn.click();
  assert.match(elements.status.textContent, /permission denied/i);
  assert.equal(elements.allowBtn.disabled, false);
  assert.deepEqual(state.uploads, []);
  state.granted = true;
  await elements.allowBtn.click();
  assert.equal(state.uploads.length, 1);
});

test('fetches blob assets in the original frame after granting frame access', async () => {
  const { elements, state } = await setup({
    url: 'blob:https://frame.example/123', frameUrl: 'about:blank', tabId: 5, frameId: 7
  });
  await elements.allowBtn.click();
  assert.deepEqual(state.permission, { origins: ['https://frame.example/*'] });
  assert.deepEqual(state.script.target, { tabId: 5, frameIds: [7] });
  assert.deepEqual(state.uploads[0][1], new Uint8Array([4, 5]));
});

test('reports fetch failures without losing the request', async () => {
  const { elements, state } = await setup();
  globalThis.fetch = async () => ({ ok: false, status: 403 });
  await elements.allowBtn.click();
  assert.match(elements.status.textContent, /Asset fetch failed: 403/);
  assert.equal(elements.allowBtn.disabled, false);
  assert.equal(state.removed, undefined);
  assert.deepEqual(state.uploads, []);
});
