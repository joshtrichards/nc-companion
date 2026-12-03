import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, request } from 'playwright';
import { hostPermissionPattern } from '../../ncClient.js';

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
  const filename = `smoke-${randomUUID()} résumé #1%.txt`;
  const uploadedFiles = [filename];
  const assetServer = createServer((request, response) => {
    if (request.url === '/frame') {
      response.writeHead(200, { 'Content-Type': 'text/html' });
      response.end('<body><script>document.body.dataset.blob = URL.createObjectURL(new Blob([new Uint8Array([5, 6])], {type: "image/png"}));</script></body>');
      return;
    }
    response.writeHead(200, { 'Content-Type': 'image/png' });
    response.end(Buffer.from([1, 2, 3, 4]));
  });
  let assetOrigin;
  const pageServer = createServer((request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html' });
    response.end(`<iframe id="nested" src="${assetOrigin}/frame"></iframe>`);
  });
  t.after(async () => {
    try {
      if (!optionsReady) return;
      if (options.isClosed()) throw new Error('Options page closed before smoke-test cleanup');
      await options.evaluate(async (files) => {
        const { getAuth } = await import('./ncClient.js');
        const auth = await getAuth();
        if (!auth) return;
        const authorization = 'Basic ' + btoa(`${auth.loginName}:${auth.appPassword}`);
        const headers = { Authorization: authorization, 'OCS-APIRequest': 'true' };
        try {
          const userRes = await fetch(`${auth.server}/ocs/v2.php/cloud/user?format=json`, { headers, credentials: 'omit' });
          if (!userRes.ok) throw new Error(`Failed to resolve smoke user: ${userRes.status}`);
          const userId = (await userRes.json()).ocs.data.id;
          for (const file of files) {
            const fileUrl = `${auth.server}/remote.php/dav/files/${encodeURIComponent(userId)}/Web%20Captures/${encodeURIComponent(file)}`;
            const deletion = await fetch(fileUrl, { method: 'DELETE', headers, credentials: 'omit' });
            if (!deletion.ok && deletion.status !== 404) throw new Error(`Failed to delete smoke file: ${deletion.status}`);
          }
        } finally {
          const revoke = await fetch(`${auth.server}/ocs/v2.php/core/apppassword`, {
            method: 'DELETE', headers, credentials: 'omit'
          });
          if (!revoke.ok) throw new Error(`Failed to revoke smoke app password: ${revoke.status}`);
        }
      }, uploadedFiles);
    } finally {
      try {
        await context?.close();
      } finally {
        try {
          if (assetServer.listening) await new Promise((resolve, reject) => assetServer.close((err) => err ? reject(err) : resolve()));
          if (pageServer.listening) await new Promise((resolve, reject) => pageServer.close((err) => err ? reject(err) : resolve()));
        } finally {
          await rm(extensionDir, { recursive: true, force: true });
        }
      }
    }
  });
  await new Promise((resolve, reject) => {
    assetServer.once('error', reject);
    assetServer.listen(0, '127.0.0.1', resolve);
  });
  assetOrigin = `http://127.0.0.1:${assetServer.address().port}`;
  await new Promise((resolve, reject) => {
    pageServer.once('error', reject);
    pageServer.listen(0, '127.0.0.1', resolve);
  });
  const pageOrigin = `http://127.0.0.1:${pageServer.address().port}`;
  const root = fileURLToPath(new URL('../../', import.meta.url));
  for (const file of ['manifest.json', 'background.js', 'ncClient.js', 'assetUtils.js', 'asset.html', 'asset.js', 'options.html', 'options.js', 'popup.html', 'popup.js']) {
    await cp(join(root, file), join(extensionDir, file));
  }
  const manifestPath = join(extensionDir, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  manifest.host_permissions = Array.from(new Set(
    [serverUrl.origin, assetOrigin, pageOrigin].map(hostPermissionPattern)
  ));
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

  if (process.env.NC_SMOKE_EXPECT_DISTINCT_LOGIN === '1') {
    const identity = await options.evaluate(async () => {
      const { getAuth } = await import('./ncClient.js');
      const auth = await getAuth();
      const headers = { Authorization: 'Basic ' + btoa(`${auth.loginName}:${auth.appPassword}`), 'OCS-APIRequest': 'true' };
      const res = await fetch(`${auth.server}/ocs/v2.php/cloud/user?format=json`, { headers, credentials: 'omit' });
      if (!res.ok) throw new Error(`Failed to resolve smoke user: ${res.status}`);
      return { loginName: auth.loginName, userId: (await res.json()).ocs.data.id };
    });
    assert.notEqual(identity.loginName, identity.userId, 'Test login must differ from its Nextcloud user ID');
  }

  await options.evaluate(async (serverUrl) => {
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: [1],
      addRules: [{
        id: 1,
        action: { type: 'modifyHeaders', requestHeaders: [{ header: 'Origin', operation: 'remove' }] },
        condition: { requestDomains: [new URL(serverUrl).hostname], resourceTypes: ['xmlhttprequest'] }
      }]
    });
    const { refreshCorsBypassRule } = await import('./ncClient.js');
    await refreshCorsBypassRule();
  }, server);
  const ruleResults = await options.evaluate(async (serverUrl) => {
    const request = { url: `${serverUrl}/status.php`, type: 'xmlhttprequest' };
    return {
      extension: await chrome.declarativeNetRequest.testMatchOutcome({ ...request, initiator: chrome.runtime.getURL('/') }),
      website: await chrome.declarativeNetRequest.testMatchOutcome({ ...request, initiator: 'https://other.example/' })
    };
  }, server.replace(/\/+$/, ''));
  assert.equal(ruleResults.extension.matchedRules.some((rule) => rule.ruleId === 1), true);
  assert.equal(ruleResults.website.matchedRules.some((rule) => rule.ruleId === 1), false);

  const savedContent = await options.evaluate(async ({ file, text }) => {
    const { getAuth, uploadToNextcloud } = await import('./ncClient.js');
    await uploadToNextcloud(file, new TextEncoder().encode(text), 'text/plain');
    const auth = await getAuth();
    const headers = { Authorization: 'Basic ' + btoa(`${auth.loginName}:${auth.appPassword}`), 'OCS-APIRequest': 'true' };
    const userRes = await fetch(`${auth.server}/ocs/v2.php/cloud/user?format=json`, { headers, credentials: 'omit' });
    if (!userRes.ok) throw new Error(`Failed to resolve smoke user: ${userRes.status}`);
    const userId = (await userRes.json()).ocs.data.id;
    const fileUrl = `${auth.server}/remote.php/dav/files/${encodeURIComponent(userId)}/Web%20Captures/${encodeURIComponent(file)}`;
    const res = await fetch(fileUrl, {
      headers, credentials: 'omit'
    });
    if (!res.ok) throw new Error(`Failed to read smoke file: ${res.status}`);
    return res.text();
  }, { file: filename, text: content });
  assert.equal(savedContent, content);

  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await popup.getByRole('button', { name: 'Browse Nextcloud files' }).click();
  await popup.getByRole('button', { name: 'Folder: Web Captures', exact: true }).click();
  await popup.getByRole('button', { name: `File: ${filename}`, exact: true }).click();
  await popup.locator('#shareBox').waitFor({ state: 'visible' });
  const shareUrl = await popup.locator('#shareUrl').inputValue();
  assert.ok(shareUrl.startsWith(`${serverUrl.origin}/`));
  const anonymous = await request.newContext();
  try {
    const publicDownload = await anonymous.get(`${shareUrl}/download`);
    assert.equal(publicDownload.ok(), true, `Public download returned ${publicDownload.status()}`);
    assert.equal(await publicDownload.text(), content);
  } finally {
    await anonymous.dispose();
  }
  await popup.getByRole('button', { name: 'Back', exact: true }).click();
  await popup.getByRole('button', { name: 'Folder: Web Captures', exact: true }).waitFor();

  const parserErrors = await options.evaluate(async () => {
    const { listNextcloudFolder } = await import('./ncClient.js');
    const originalFetch = window.fetch;
    const cases = [
      '<not-xml',
      '<d:multistatus xmlns:d="DAV:"><d:response><d:href>https://evil.example/file</d:href></d:response></d:multistatus>',
      '<d:multistatus xmlns:d="DAV:"></d:multistatus>'
    ];
    try {
      const errors = [];
      for (const xml of cases) {
        window.fetch = async (url) => url.includes('/ocs/v2.php/cloud/user')
          ? new Response(JSON.stringify({ ocs: { data: { id: 'test' } } }), { status: 200 })
          : new Response(xml, { status: 207 });
        try {
          await listNextcloudFolder('/');
          errors.push(null);
        } catch (err) {
          errors.push(err.message);
        }
      }
      return errors;
    } finally {
      window.fetch = originalFetch;
    }
  });
  assert.ok(parserErrors.every((message) => message?.includes('Invalid WebDAV folder response')));

  const overwriteError = await options.evaluate(async (file) => {
    const { uploadToNextcloud } = await import('./ncClient.js');
    try {
      await uploadToNextcloud(file, new TextEncoder().encode('replacement'), 'text/plain');
      return null;
    } catch (err) {
      return err.message;
    }
  }, filename);
  assert.match(overwriteError, /412/);

  const assetUrl = `${assetOrigin}/asset.png`;
  const blockedByCors = await login.evaluate(async (url) => {
    try {
      await fetch(url);
      return false;
    } catch {
      return true;
    }
  }, assetUrl);
  assert.equal(blockedByCors, true);

  const assetId = randomUUID();
  await options.evaluate(async ({ id, url }) => {
    await chrome.storage.session.set({
      [`pending-asset-${id}`]: { url, tabId: 1, frameId: 0 }
    });
  }, { id: assetId, url: assetUrl });
  const assetPage = await context.newPage();
  await assetPage.goto(`chrome-extension://${extensionId}/asset.html?id=${assetId}`);
  await assetPage.locator('#allowBtn').click();
  const assetStatus = assetPage.locator('#status');
  await assetStatus.getByText(/^Saved .* to Nextcloud\.$/).waitFor({ timeout: 30_000 });
  const assetFilename = (await assetStatus.textContent()).match(/^Saved (.*) to Nextcloud\.$/)[1];
  uploadedFiles.push(assetFilename);
  async function readSavedAsset(file) {
    return options.evaluate(async (file) => {
      const { getAuth } = await import('./ncClient.js');
      const auth = await getAuth();
      const headers = { Authorization: 'Basic ' + btoa(`${auth.loginName}:${auth.appPassword}`), 'OCS-APIRequest': 'true' };
      const userRes = await fetch(`${auth.server}/ocs/v2.php/cloud/user?format=json`, { headers, credentials: 'omit' });
      if (!userRes.ok) throw new Error(`Failed to resolve smoke user: ${userRes.status}`);
      const userId = (await userRes.json()).ocs.data.id;
      const url = `${auth.server}/remote.php/dav/files/${encodeURIComponent(userId)}/Web%20Captures/${encodeURIComponent(file)}`;
      const res = await fetch(url, { headers, credentials: 'omit' });
      if (!res.ok) throw new Error(`Failed to read smoke asset: ${res.status}`);
      return Array.from(new Uint8Array(await res.arrayBuffer()));
    }, file);
  }
  assert.deepEqual(await readSavedAsset(assetFilename), [1, 2, 3, 4]);

  const framedPage = await context.newPage();
  await framedPage.goto(pageOrigin);
  const body = framedPage.frameLocator('#nested').locator('body');
  await body.waitFor();
  const blobUrl = await body.getAttribute('data-blob');
  assert.ok(blobUrl);
  const frame = await options.evaluate(async (url) => {
    const [tab] = await chrome.tabs.query({ url: `${url}/*` });
    if (!tab?.id) throw new Error('Smoke test tab not found');
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      func: () => document.body?.dataset.blob || null
    });
    const child = results.find((result) => result.result);
    if (!child) throw new Error('Smoke test frame not found');
    return { tabId: tab.id, frameId: child.frameId };
  }, pageOrigin);
  const blobId = randomUUID();
  await options.evaluate(async ({ id, url, frameUrl, frame }) => {
    await chrome.storage.session.set({
      [`pending-asset-${id}`]: { url, frameUrl, ...frame }
    });
  }, { id: blobId, url: blobUrl, frameUrl: `${assetOrigin}/frame`, frame });
  const blobPage = await context.newPage();
  await blobPage.goto(`chrome-extension://${extensionId}/asset.html?id=${blobId}`);
  await blobPage.locator('#allowBtn').click();
  const blobStatus = blobPage.locator('#status');
  await blobStatus.getByText(/^Saved .* to Nextcloud\.$/).waitFor({ timeout: 30_000 });
  const blobFilename = (await blobStatus.textContent()).match(/^Saved (.*) to Nextcloud\.$/)[1];
  uploadedFiles.push(blobFilename);
  assert.deepEqual(await readSavedAsset(blobFilename), [5, 6]);
});
