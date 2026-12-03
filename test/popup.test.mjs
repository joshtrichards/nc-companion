import test from 'node:test';
import assert from 'node:assert/strict';
import { element, importWithClient, waitFor } from './helpers.mjs';

async function setup(auth = { loginName: 'alice' }) {
  const ids = ['dropzone', 'fileInput', 'status', 'shareBox', 'shareUrl', 'settingsLink', 'loginNow',
    'browseNextcloud', 'folderBrowser', 'folderBack', 'folderPath', 'folderEntries'];
  const elements = Object.fromEntries(ids.map((id) => [id, element()]));
  elements.folderBrowser.hidden = true;
  const state = { uploaded: [], shared: [], copied: [], auth, folders: {} };
  globalThis.document = { getElementById: (id) => elements[id], createElement: () => element() };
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
    listNextcloudFolder: async (path) => {
      if (state.listError) throw new Error('listing failed');
      return state.folders[path] || [];
    },
    createPublicShare: async (path) => {
      if (state.shareError) throw new Error('sharing failed');
      state.shared.push(path);
      return 'https://cloud.example/s/abc';
    }
  });
  return { elements, state };
}

test('offers setup when disconnected', async () => {
  const { elements, state } = await setup(null);
  assert.equal(elements.dropzone.style.display, 'none');
  assert.equal(elements.browseNextcloud.hidden, true);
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
  assert.equal(state.shared[0], `/Web Captures/${state.uploaded[0][0]}`);
  assert.deepEqual(state.copied, ['https://cloud.example/s/abc']);
  assert.equal(elements.shareUrl.value, state.copied[0]);
  assert.equal(elements.shareUrl.selected, true);
});

test('browses folders and shares an existing file without uploading', async () => {
  const { elements, state } = await setup();
  state.folders['/'] = [{ name: 'Projects', path: '/Projects', isFolder: true }];
  state.folders['/Projects'] = [{ name: 'résumé #1.txt', path: '/Projects/résumé #1.txt', isFolder: false }];
  elements.browseNextcloud.click();
  await waitFor(() => elements.folderEntries.children.length === 1);
  assert.equal(elements.folderPath.textContent, '/');
  elements.folderEntries.children[0].children[0].click();
  await waitFor(() => elements.folderPath.textContent === '/Projects');
  elements.folderEntries.children[0].children[0].click();
  await waitFor(() => state.copied.length === 1);
  assert.deepEqual(state.shared, ['/Projects/résumé #1.txt']);
  assert.deepEqual(state.uploaded, []);
  assert.equal(elements.shareUrl.value, 'https://cloud.example/s/abc');
  elements.folderBack.click();
  await waitFor(() => elements.folderPath.textContent === '/');
});

test('reports folder listing errors and empty folders', async () => {
  const { elements, state } = await setup();
  state.listError = true;
  elements.browseNextcloud.click();
  await waitFor(() => elements.status.textContent.includes('listing failed'));
  state.listError = false;
  elements.browseNextcloud.click();
  elements.browseNextcloud.click();
  await waitFor(() => elements.status.textContent === 'This folder is empty.');
});

test('reports failure creating an existing file share', async () => {
  const { elements, state } = await setup();
  state.folders['/'] = [{ name: 'file.txt', path: '/file.txt', isFolder: false }];
  state.shareError = true;
  elements.browseNextcloud.click();
  await waitFor(() => elements.folderEntries.children.length === 1);
  elements.folderEntries.children[0].children[0].click();
  await waitFor(() => elements.status.textContent.includes('sharing failed'));
  assert.equal(elements.shareBox.style.display, 'none');
  assert.deepEqual(state.uploaded, []);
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
