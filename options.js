import { getAuth, saveAuth } from './ncClient.js';

const urlInput = document.getElementById('serverUrl');
const connectBtn = document.getElementById('connectBtn');
const statusEl = document.getElementById('status');

// Pre-fill if already connected
getAuth().then((auth) => {
  if (auth) {
    urlInput.value = auth.server;
    statusEl.textContent = `Connected as ${auth.loginName}`;
  }
});

connectBtn.addEventListener('click', async () => {
  const server = urlInput.value.trim().replace(/\/+$/, '');
  if (!server) return;

  try {
    connectBtn.disabled = true;
    statusEl.textContent = 'Requesting host permission...';

    // 1. Request dynamic host permission inside user gesture
    const originPattern = `${new URL(server).origin}/*`;
    const granted = await chrome.permissions.request({ origins: [originPattern] });
    if (!granted) {
      statusEl.textContent = 'Host permission denied.';
      return;
    }

    // 2. Initiate Nextcloud Login Flow v2
    statusEl.textContent = 'Initiating Login Flow v2...';
    const initRes = await fetch(`${server}/index.php/login/v2`, { method: 'POST' });
    if (!initRes.ok) throw new Error(`Server returned ${initRes.status}`);
    const { poll, login } = await initRes.json();

    // 3. Open login tab and poll from this active foreground page
    const authTab = await chrome.tabs.create({ url: login });
    statusEl.textContent = 'Waiting for approval in the opened Nextcloud tab...';

    const timer = setInterval(async () => {
      try {
        const pollRes = await fetch(poll.endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ token: poll.token })
        });

        if (pollRes.status === 200) {
          clearInterval(timer);
          const creds = await pollRes.json();
          await saveAuth({
            server: creds.server.replace(/\/+$/, ''),
            loginName: creds.loginName,
            appPassword: creds.appPassword
          });
          if (authTab.id) chrome.tabs.remove(authTab.id).catch(() => {});
          statusEl.textContent = `Success! Connected as ${creds.loginName}.`;
          connectBtn.disabled = false;
        }
      } catch {
        // Ignore transient network errors while waiting for user approval
      }
    }, 2000);
  } catch (err) {
    statusEl.textContent = `Error: ${err.message}`;
    connectBtn.disabled = false;
  }
});
