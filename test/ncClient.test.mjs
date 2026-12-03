import test from 'node:test';
import assert from 'node:assert/strict';
import { getAuth, hostPermissionPattern, saveAuth, refreshCorsBypassRule, uploadToNextcloud, listNextcloudFolder, createPublicShare, fetchNotifications } from '../ncClient.js';

function setup(auth = { server: 'https://cloud.example', loginName: 'alice', appPassword: 'secret' }) {
  const state = { auth, requests: [], responses: [], rules: [] };
  globalThis.chrome = {
    runtime: { getURL: (path) => `chrome-extension://abcdefghijklmnop${path}` },
    storage: { local: {
      get: async () => ({ ncAuth: state.auth }),
      set: async ({ ncAuth }) => {
        if (state.storageError) throw new Error('storage failed');
        state.auth = ncAuth;
      }
    } },
    declarativeNetRequest: {
      updateDynamicRules: async (rules) => {
        state.rules.push(rules);
        if (state.ruleError) throw new Error('rule failed');
      }
    }
  };
  globalThis.fetch = async (url, options) => {
    state.requests.push({ url, options });
    const response = state.responses.shift();
    assert.ok(response, `Unexpected request: ${url}`);
    return response;
  };
  return state;
}

function response(status, data) {
  return { status, ok: status >= 200 && status < 300, json: async () => data };
}

function userResponse(id = 'alice') {
  return response(200, { ocs: { data: { id } } });
}

test('host permission patterns omit ports while preserving schemes and IPv6 hosts', () => {
  assert.equal(hostPermissionPattern('http://localhost:9999'), 'http://localhost/*');
  assert.equal(hostPermissionPattern('https://cloud.example:8443/path'), 'https://cloud.example/*');
  assert.equal(hostPermissionPattern('http://[::1]:9999'), 'http://[::1]/*');
  assert.throws(() => hostPermissionPattern('file:///tmp/file'), /HTTP or HTTPS/);
});

test('stores authentication and installs the server rule', async () => {
  const state = setup(null);
  assert.equal(await getAuth(), null);
  const auth = { server: 'https://cloud.example', loginName: 'alice', appPassword: 'secret' };
  await saveAuth(auth);
  assert.deepEqual(await getAuth(), auth);
  assert.deepEqual(state.rules[0].addRules[0].condition, {
    initiatorDomains: ['abcdefghijklmnop'],
    urlFilter: '|https://cloud.example/',
    resourceTypes: ['xmlhttprequest']
  });
});

test('does not replace stored credentials if rule registration fails', async () => {
  const state = setup();
  state.ruleError = true;
  await assert.rejects(saveAuth({ server: 'https://other.example', loginName: 'bob', appPassword: 'new' }), /rule failed/);
  assert.equal(state.auth.loginName, 'alice');
});

test('rejects incomplete credentials before changing the network rule', async () => {
  const state = setup();
  await assert.rejects(saveAuth({ server: 'https://other.example', loginName: 'bob' }), /Invalid Nextcloud authentication data/);
  assert.equal(state.auth.loginName, 'alice');
  assert.deepEqual(state.rules, []);
});

test('restores the previous rule if saving credentials fails', async () => {
  const state = setup();
  state.storageError = true;
  await assert.rejects(saveAuth({ server: 'https://other.example', loginName: 'bob', appPassword: 'new' }), /storage failed/);
  assert.equal(state.auth.loginName, 'alice');
  assert.equal(state.rules[1].addRules[0].condition.urlFilter, '|https://cloud.example/');
});

test('replaces old broad rules and rejects stored insecure servers', async () => {
  const state = setup({ server: 'http://cloud.example', loginName: 'alice', appPassword: 'secret' });
  await assert.rejects(getAuth(), /requires HTTPS/);
  await assert.rejects(refreshCorsBypassRule(), /requires HTTPS/);
  assert.deepEqual(state.rules, [{ removeRuleIds: [1] }]);
  state.auth = null;
  await refreshCorsBypassRule();
  assert.deepEqual(state.rules.at(-1), { removeRuleIds: [1] });
  state.auth = { server: 'http://127.0.0.1:8080', loginName: 'alice', appPassword: 'secret' };
  await refreshCorsBypassRule();
  assert.equal(state.rules.at(-1).addRules[0].condition.urlFilter, '|http://127.0.0.1:8080/');
});

for (const status of [201, 405]) {
  test(`uploads to WebDAV when folder creation returns ${status}`, async () => {
    const state = setup();
    state.responses.push(userResponse('actual-id'), response(status), response(201));
    const bytes = new Uint8Array([0, 1, 255]);
    await uploadToNextcloud('a file.txt', bytes, 'text/plain');
    assert.match(state.requests[0].url, /\/ocs\/v2.php\/cloud\/user/);
    assert.equal(state.requests[1].options.method, 'MKCOL');
    assert.equal(state.requests[2].url, 'https://cloud.example/remote.php/dav/files/actual-id/Web%20Captures/a%20file.txt');
    assert.equal(state.requests[2].options.method, 'PUT');
    assert.equal(state.requests[2].options.headers.Authorization, 'Basic YWxpY2U6c2VjcmV0');
    assert.equal(state.requests[2].options.headers['Content-Type'], 'text/plain');
    assert.equal(state.requests[2].options.headers['If-None-Match'], '*');
    assert.equal(state.requests[2].options.credentials, 'omit');
    assert.deepEqual(state.requests[2].options.body, bytes);
  });
}

test('reports WebDAV folder and upload failures', async () => {
  const state = setup();
  state.responses.push(userResponse(), response(403));
  await assert.rejects(uploadToNextcloud('a.txt', new Uint8Array()), /Failed to create folder: 403/);
  assert.equal(state.requests.length, 2);
  state.responses.push(userResponse(), response(405), response(507));
  await assert.rejects(uploadToNextcloud('a.txt', new Uint8Array()), /WebDAV upload failed: 507/);
});

test('reports user lookup failures and prevents overwriting an existing file', async () => {
  const state = setup();
  state.responses.push(response(403), response(200, { ocs: { data: {} } }));
  await assert.rejects(uploadToNextcloud('a.txt', new Uint8Array()), /Failed to resolve Nextcloud user: 403/);
  await assert.rejects(uploadToNextcloud('a.txt', new Uint8Array()), /user ID missing/i);
  state.responses.push(userResponse(), response(405), response(412));
  await assert.rejects(uploadToNextcloud('a.txt', new Uint8Array()), /WebDAV upload failed: 412/);
});

test('requires authentication before upload or sharing', async () => {
  const state = setup(null);
  await assert.rejects(uploadToNextcloud('a.txt', new Uint8Array()), /Not authenticated/);
  await assert.rejects(listNextcloudFolder('/'), /Not authenticated/);
  await assert.rejects(createPublicShare('/a.txt'), /Not authenticated/);
  assert.equal(state.requests.length, 0);
});

test('reports folder listing errors and rejects invalid paths', async () => {
  const state = setup();
  await assert.rejects(listNextcloudFolder('/one/../two'), /Invalid Nextcloud file path/);
  state.responses.push(userResponse('actual-id'), response(403));
  await assert.rejects(listNextcloudFolder('/Projects & Notes'), /Failed to list Nextcloud folder: 403/);
  assert.equal(state.requests[1].url, 'https://cloud.example/remote.php/dav/files/actual-id/Projects%20%26%20Notes');
  assert.equal(state.requests[1].options.method, 'PROPFIND');
  assert.equal(state.requests[1].options.headers.Depth, '1');
});

test('creates a read-only public share for the uploaded filename', async () => {
  const state = setup();
  state.responses.push(response(200, { ocs: { data: { url: 'https://cloud.example/s/abc' } } }));
  assert.equal(await createPublicShare('/Web Captures/a file.txt'), 'https://cloud.example/s/abc');
  const { url, options } = state.requests[0];
  assert.equal(url, 'https://cloud.example/ocs/v2.php/apps/files_sharing/api/v1/shares?format=json');
  assert.equal(options.method, 'POST');
  assert.equal(options.headers['OCS-APIRequest'], 'true');
  assert.equal(options.body.get('path'), '/Web Captures/a file.txt');
  assert.equal(options.body.get('shareType'), '3');
  assert.equal(options.body.get('permissions'), '1');
});

test('reports failed or malformed public-share responses', async () => {
  const state = setup();
  state.responses.push(response(403), response(200, { ocs: { data: {} } }));
  await assert.rejects(createPublicShare('/a.txt'), /Share creation failed: 403/);
  await assert.rejects(createPublicShare('/a.txt'), /Share URL missing/);
});

test('fetches notifications and reports invalid responses', async () => {
  const state = setup();
  state.responses.push(
    response(200, { ocs: { data: [{ notification_id: 7 }] } }),
    response(503),
    response(200, { ocs: {} })
  );
  assert.deepEqual(await fetchNotifications(), [{ notification_id: 7 }]);
  assert.match(state.requests[0].url, /notifications\/api\/v2\/notifications\?format=json$/);
  await assert.rejects(fetchNotifications(), /Notifications fetch failed: 503/);
  await assert.rejects(fetchNotifications(), /Invalid notifications response/);
  state.auth = null;
  assert.deepEqual(await fetchNotifications(), []);
});

test('uploads with a non-ASCII login name', async () => {
  const state = setup({ server: 'https://cloud.example', loginName: '用户', appPassword: 'secret' });
  state.responses.push(userResponse('alice'), response(405), response(201));
  await uploadToNextcloud('a.txt', new Uint8Array());
  assert.equal(state.requests[2].options.headers.Authorization, `Basic ${Buffer.from('用户:secret').toString('base64')}`);
});

test('creates a share with a non-ASCII login name', async () => {
  const state = setup({ server: 'https://cloud.example', loginName: '用户', appPassword: 'secret' });
  state.responses.push(response(200, { ocs: { data: { url: 'https://cloud.example/s/abc' } } }));
  assert.equal(await createPublicShare('/a.txt'), 'https://cloud.example/s/abc');
  assert.equal(state.requests[0].options.headers.Authorization, `Basic ${Buffer.from('用户:secret').toString('base64')}`);
});

test('shares an existing nested file using its exact path', async () => {
  const state = setup();
  state.responses.push(response(200, { ocs: { data: { url: 'https://cloud.example/s/abc' } } }));
  await createPublicShare('/Projects/résumé #1%.txt');
  assert.equal(state.requests[0].options.body.get('path'), '/Projects/résumé #1%.txt');
  for (const invalid of ['/', 'relative', '/one/../two', '/one//two']) {
    await assert.rejects(createPublicShare(invalid), /Invalid Nextcloud file path/);
  }
  assert.equal(state.requests.length, 1);
});
