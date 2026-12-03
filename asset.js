import { hostPermissionPattern, uploadToNextcloud } from './ncClient.js';
import { fetchInPageContext, captureFilename, assetPermissionOrigin } from './assetUtils.js';

const originEl = document.getElementById('origin');
const allowBtn = document.getElementById('allowBtn');
const statusEl = document.getElementById('status');
const id = new URL(location.href).searchParams.get('id');
const key = `pending-asset-${id}`;
let task;
let origin;
let completed = false;

async function loadTask() {
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) throw new Error('Invalid asset request.');
  const stored = await chrome.storage.session.get(key);
  task = stored[key];
  if (!task) throw new Error('This asset request has expired.');
  origin = assetPermissionOrigin(task);
  originEl.textContent = origin;
  allowBtn.disabled = false;
}

loadTask().catch((err) => {
  statusEl.textContent = `Error: ${err.message}`;
});

allowBtn.addEventListener('click', async () => {
  try {
    allowBtn.disabled = true;
    const granted = await chrome.permissions.request({ origins: [hostPermissionPattern(origin)] });
    if (!granted) throw new Error('Host permission denied.');

    statusEl.textContent = 'Fetching asset...';
    let result;
    if (new URL(task.url).protocol === 'blob:') {
      [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: task.tabId, frameIds: [task.frameId] },
        func: fetchInPageContext,
        args: [task.url]
      });
      if (!result || result.error) throw new Error(result?.error || 'Failed to fetch asset in page.');
    } else {
      const res = await fetch(task.url, { credentials: 'include' });
      if (!res.ok) throw new Error(`Asset fetch failed: ${res.status}`);
      result = {
        bytes: new Uint8Array(await res.arrayBuffer()),
        mimeType: res.headers.get('content-type') || 'application/octet-stream'
      };
    }

    statusEl.textContent = 'Uploading to Nextcloud...';
    const filename = captureFilename(task.url, result.mimeType);
    await uploadToNextcloud(filename, new Uint8Array(result.bytes), result.mimeType);
    completed = true;
    try {
      await chrome.storage.session.remove(key);
      statusEl.textContent = `Saved ${filename} to Nextcloud.`;
    } catch (err) {
      statusEl.textContent = `Saved ${filename}, but could not clear the pending request: ${err.message}`;
    }
  } catch (err) {
    statusEl.textContent = `Error: ${err.message}`;
  } finally {
    if (!completed) allowBtn.disabled = false;
  }
});
