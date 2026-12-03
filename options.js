import { getAuth, hostPermissionPattern, normalizeServerUrl, saveAuth } from './ncClient.js';

const urlInput = document.getElementById('serverUrl');
const connectBtn = document.getElementById('connectBtn');
const statusEl = document.getElementById('status');
const LOGIN_TIMEOUT_MS = 20 * 60 * 1000;

getAuth().then((auth) => {
  if (auth) {
    urlInput.value = auth.server;
    statusEl.textContent = `Connected as ${auth.loginName}`;
  }
}).catch((err) => {
  statusEl.textContent = `Error loading connection: ${err.message}`;
});

connectBtn.addEventListener('click', async () => {
  try {
    const server = normalizeServerUrl(urlInput.value.trim());
    connectBtn.disabled = true;
    statusEl.textContent = 'Requesting host permission...';
    const origin = new URL(server).origin;
    const granted = await chrome.permissions.request({ origins: [hostPermissionPattern(origin)] });
    if (!granted) throw new Error('Host permission denied.');

    statusEl.textContent = 'Initiating Login Flow v2...';
    const initRes = await fetch(`${server}/index.php/login/v2`, { method: 'POST' });
    if (!initRes.ok) throw new Error(`Server returned ${initRes.status}`);
    const { poll, login } = await initRes.json();
    if (!poll?.token || !poll.endpoint || new URL(poll.endpoint).origin !== origin ||
        !login || new URL(login).origin !== origin) {
      throw new Error('Invalid Nextcloud login endpoint.');
    }

    const authTab = await chrome.tabs.create({ url: login });
    statusEl.textContent = 'Waiting for approval in the opened Nextcloud tab...';
    const creds = await waitForApproval(poll, authTab, origin);
    if (authTab.id != null) {
      try {
        await chrome.tabs.remove(authTab.id);
      } catch (err) {
        console.warn('Could not close the Nextcloud login tab:', err);
      }
    }
    statusEl.textContent = `Success! Connected as ${creds.loginName}.`;
  } catch (err) {
    statusEl.textContent = `Error: ${err.message}`;
  } finally {
    connectBtn.disabled = false;
  }
});

function waitForApproval(poll, authTab, origin) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + LOGIN_TIMEOUT_MS;
    let finished = false;
    let inFlight = false;
    let saving = false;
    let timer;

    function finish(err, creds) {
      if (finished) return;
      finished = true;
      clearInterval(timer);
      chrome.tabs.onRemoved.removeListener(onTabRemoved);
      if (err) reject(err);
      else resolve(creds);
    }

    function onTabRemoved(tabId) {
      if (!saving && tabId === authTab.id) finish(new Error('Nextcloud login was cancelled.'));
    }

    chrome.tabs.onRemoved.addListener(onTabRemoved);
    timer = setInterval(async () => {
      if (finished) return;
      if (Date.now() >= deadline && !saving) {
        finish(new Error('Nextcloud login timed out.'));
        return;
      }
      if (inFlight) return;
      inFlight = true;
      try {
        let res;
        try {
          res = await fetch(poll.endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ token: poll.token })
          });
        } catch (err) {
          if (!finished) {
            console.warn('Nextcloud login poll failed; retrying:', err);
            statusEl.textContent = 'Network error while waiting for approval; retrying...';
          }
          return;
        }
        if (finished) return;
        if (Date.now() >= deadline) {
          finish(new Error('Nextcloud login timed out.'));
          return;
        }
        if (res.status === 404) return;
        if (!res.ok) throw new Error(`Login polling failed: ${res.status}`);
        const creds = await res.json();
        if (finished) return;
        if (Date.now() >= deadline) {
          finish(new Error('Nextcloud login timed out.'));
          return;
        }
        const server = normalizeServerUrl(creds.server);
        if (new URL(server).origin !== origin) throw new Error('Nextcloud returned a different server origin. Connect to that server directly.');
        saving = true;
        await saveAuth({ server, loginName: creds.loginName, appPassword: creds.appPassword });
        finish(null, creds);
      } catch (err) {
        finish(err);
      } finally {
        inFlight = false;
      }
    }, 2000);
  });
}
