import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const server = process.env.NC_SMOKE_URL;
const username = process.env.NC_SMOKE_USERNAME;
const password = process.env.NC_SMOKE_PASSWORD;
const configured = Boolean(server || username || password);

test('signs in through Login Flow v2 and saves a file to Nextcloud', {
  skip: !configured && 'Set NC_SMOKE_URL, NC_SMOKE_USERNAME and NC_SMOKE_PASSWORD',
  timeout: 120_000
}, async (t) => {
  assert.ok(server && username && password, 'All NC_SMOKE_* variables are required');
  const serverUrl = new URL(server);
  assert.ok(
    serverUrl.protocol === 'https:' ||
      (serverUrl.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(serverUrl.hostname)),
    'Use HTTPS or a loopback-only test server'
  );
  const extensionDir = await mkdtemp(join(tmpdir(), 'nc-companion-smoke-'));
  let context;
  let options;
  let optionsReady = false;
  const filename = `smoke-${randomUUID()}.txt`;
  t.after(async () => {
    try {
      if (!optionsReady) return;
      if (options.isClosed()) throw new Error('Options page closed before smoke-test cleanup');
      await options.evaluate(async (file) => {
        const { getAuth } = await import('./ncClient.js');
        const auth = await getAuth();
        if (!auth) return;
        const authorization = 'Basic ' + btoa(`${auth.loginName}:${auth.appPassword}`);
        const headers = { Authorization: authorization, 'OCS-APIRequest': 'true' };
        const fileUrl = `${auth.server}/remote.php/dav/files/${encodeURIComponent(auth.loginName)}/Web%20Captures/${encodeURIComponent(file)}`;
        try {
          const deletion = await fetch(fileUrl, { method: 'DELETE', headers });
          if (!deletion.ok && deletion.status !== 404) throw new Error(`Failed to delete smoke file: ${deletion.status}`);
        } finally {
          const revoke = await fetch(`${auth.server}/ocs/v2.php/core/apppassword`, {
            method: 'DELETE', headers, credentials: 'omit'
          });
          if (!revoke.ok) throw new Error(`Failed to revoke smoke app password: ${revoke.status}`);
        }
      }, filename);
    } finally {
      try {
        await context?.close();
      } finally {
        await rm(extensionDir, { recursive: true, force: true });
      }
    }
  });
  const root = fileURLToPath(new URL('../../', import.meta.url));
  for (const file of ['manifest.json', 'background.js', 'ncClient.js', 'options.html', 'options.js', 'popup.html', 'popup.js']) {
    await cp(join(root, file), join(extensionDir, file));
  }
  const manifestPath = join(extensionDir, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  manifest.host_permissions = [`${serverUrl.origin}/*`];
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2));

  context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`]
  });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 20_000 });
  const extensionId = new URL(worker.url()).host;
  options = await context.newPage();
  const content = `Nextcloud Companion smoke test: ${randomUUID()}`;

  const login = await context.newPage();
  await login.goto(new URL('login', serverUrl.href.replace(/\/?$/, '/')).href);
  await login.locator('#user').fill(username);
  await login.locator('#password').fill(password);
  await login.getByRole('button', { name: /^log in$/i }).click();
  await login.waitForURL((url) => !url.pathname.endsWith('/login'));

  await options.goto(`chrome-extension://${extensionId}/options.html`);
  optionsReady = true;
  await options.locator('#serverUrl').fill(server.replace(/\/+$/, ''));
  const authPagePromise = context.waitForEvent('page');
  await options.locator('#connectBtn').click();
  const authPage = await authPagePromise;
  await authPage.getByRole('button', { name: /^log in$/i }).click();
  await authPage.getByRole('button', { name: /grant access/i }).click();
  await options.locator('#status').getByText(/success! connected as/i).waitFor({ timeout: 30_000 });

  const savedContent = await options.evaluate(async ({ file, text }) => {
    const { getAuth, uploadToNextcloud } = await import('./ncClient.js');
    await uploadToNextcloud(file, new TextEncoder().encode(text), 'text/plain');
    const auth = await getAuth();
    const fileUrl = `${auth.server}/remote.php/dav/files/${encodeURIComponent(auth.loginName)}/Web%20Captures/${encodeURIComponent(file)}`;
    const res = await fetch(fileUrl, {
      headers: { Authorization: 'Basic ' + btoa(`${auth.loginName}:${auth.appPassword}`) }
    });
    if (!res.ok) throw new Error(`Failed to read smoke file: ${res.status}`);
    return res.text();
  }, { file: filename, text: content });
  assert.equal(savedContent, content);
});
