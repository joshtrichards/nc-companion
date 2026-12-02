import test from 'node:test';
import assert from 'node:assert/strict';
import { element, importWithClient, waitFor } from './helpers.mjs';

async function setup(auth = { loginName: 'alice' }) {
  const ids = ['dropzone', 'fileInput', 'status', 'shareBox', 'shareUrl', 'settingsLink', 'loginNow'];
  const elements = Object.fromEntries(ids.map((id) => [id, element()]));
  const state = { uploaded: [], shared: [], copied: [], auth };
  globalThis.document = { getElementById: (id) => elements[id] };
  globalThis.chrome = { runtime: { openOptionsPage: () => { state.opened = true; } } };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { clipboard: { writeText: async (url) => {
      if (state.clipboardError) throw new Error('clipboard denied');
      state.copied.push(url);
    } } }
  });
  await importWithClient('popup.js', {
    getAuth: async () => state.auth,
    uploadToNextcloud: async (...args) => {
      if (state.uploadError) throw new Error('upload failed');
      state.uploaded.push(args);
    },
    createPublicShare: async (filename) => {
      if (state.shareError) throw new Error('sharing failed');
      state.shared.push(filename);
      return 'https://cloud.example/s/abc';
    }
  });
  return { elements, state };
}

test('offers setup when disconnected', async () => {
  const { elements, state } = await setup(null);
  assert.equal(elements.dropzone.style.display, 'none');
  assert.match(elements.status.innerHTML, /Not connected/);
  elements.loginNow.click();
  assert.equal(state.opened, true);
});

function chooseFile(elements) {
  elements.fileInput.files = [{
    name: 'example.txt',
    type: 'text/plain',
    arrayBuffer: async () => Uint8Array.from([1, 2, 3]).buffer
  }];
  elements.fileInput.listeners.change();
}

test('uploads a file, creates a share and displays the copied URL', async () => {
  const { elements, state } = await setup();
  chooseFile(elements);
  await waitFor(() => elements.shareBox.style.display === 'block');
  assert.match(state.uploaded[0][0], /^\d{4}-\d\d-\d\d-\d\d-\d\d-\d\d_[0-9a-f-]{36}_example\.txt$/);
  assert.deepEqual(state.uploaded[0][1], new Uint8Array([1, 2, 3]));
  assert.equal(state.uploaded[0][2], 'text/plain');
  assert.equal(state.shared[0], state.uploaded[0][0]);
  assert.deepEqual(state.copied, ['https://cloud.example/s/abc']);
  assert.equal(elements.shareUrl.value, state.copied[0]);
  assert.equal(elements.shareUrl.selected, true);
});

test('accepts a dropped file', async () => {
  const { elements, state } = await setup();
  let prevented = false;
  elements.dropzone.listeners.drop({
    preventDefault() { prevented = true; },
    dataTransfer: { files: [{ name: 'dropped.png', type: 'image/png', arrayBuffer: async () => new Uint8Array([9]).buffer }] }
  });
  await waitFor(() => elements.shareBox.style.display === 'block');
  assert.equal(prevented, true);
  assert.match(state.uploaded[0][0], /_dropped\.png$/);
});

for (const [failure, message] of [['uploadError', 'upload failed'], ['shareError', 'sharing failed']]) {
  test(`reports ${message}`, async () => {
    const { elements, state } = await setup();
    state[failure] = true;
    chooseFile(elements);
    await waitFor(() => elements.status.textContent.includes(message));
    assert.equal(elements.shareBox.style.display, 'none');
    if (failure === 'uploadError') assert.deepEqual(state.shared, []);
  });
}

test('still shows the share link when clipboard access fails', async () => {
  const { elements, state } = await setup();
  state.clipboardError = true;
  chooseFile(elements);
  await waitFor(() => elements.status.textContent.includes('clipboard denied'));
  assert.equal(elements.shareUrl.value, 'https://cloud.example/s/abc');
  assert.equal(elements.shareBox.style.display, 'block');
});

test('uses distinct names when sharing the same file twice in one second', async () => {
  const { elements, state } = await setup();
  chooseFile(elements);
  await waitFor(() => state.copied.length === 1);
  chooseFile(elements);
  await waitFor(() => state.copied.length === 2);
  assert.notEqual(state.uploaded[0][0], state.uploaded[1][0]);
});
