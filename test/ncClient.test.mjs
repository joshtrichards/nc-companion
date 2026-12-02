import test from 'node:test';
import assert from 'node:assert/strict';
import { getAuth, saveAuth, uploadToNextcloud, createPublicShare, fetchNotifications } from '../ncClient.js';

function setup(auth = { server: 'https://cloud.example', loginName: 'alice', appPassword: 'secret' }) {
  const state = { auth, requests: [], responses: [], rules: [] };
  globalThis.chrome = {
    storage: { local: {
      get: async () => ({ ncAuth: state.auth }),
      set: async ({ ncAuth }) => { state.auth = ncAuth; }
    } },
    declarativeNetRequest: {
      updateDynamicRules: async (rules) => { state.rules.push(rules); }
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

test('stores authentication and installs the server rule', async () => {
  const state = setup(null);
  assert.equal(await getAuth(), null);
  const auth = { server: 'https://cloud.example', loginName: 'alice', appPassword: 'secret' };
  await saveAuth(auth);
  assert.deepEqual(await getAuth(), auth);
  assert.deepEqual(state.rules[0].addRules[0].condition.requestDomains, ['cloud.example']);
});

for (const status of [201, 405]) {
  test(`uploads to WebDAV when folder creation returns ${status}`, async () => {
    const state = setup();
    state.responses.push(response(status), response(201));
    const bytes = new Uint8Array([0, 1, 255]);
    await uploadToNextcloud('a file.txt', bytes, 'text/plain');
    assert.equal(state.requests[0].options.method, 'MKCOL');
    assert.equal(state.requests[1].url, 'https://cloud.example/remote.php/dav/files/alice/Web%20Captures/a%20file.txt');
    assert.equal(state.requests[1].options.method, 'PUT');
    assert.equal(state.requests[1].options.headers.Authorization, 'Basic YWxpY2U6c2VjcmV0');
    assert.equal(state.requests[1].options.headers['Content-Type'], 'text/plain');
    assert.deepEqual(state.requests[1].options.body, bytes);
  });
}

test('reports WebDAV folder and upload failures', async () => {
  const state = setup();
  state.responses.push(response(403));
  await assert.rejects(uploadToNextcloud('a.txt', new Uint8Array()), /Failed to create folder: 403/);
  assert.equal(state.requests.length, 1);
  state.responses.push(response(405), response(507));
  await assert.rejects(uploadToNextcloud('a.txt', new Uint8Array()), /WebDAV upload failed: 507/);
});

test('requires authentication before upload or sharing', async () => {
  const state = setup(null);
  await assert.rejects(uploadToNextcloud('a.txt', new Uint8Array()), /Not authenticated/);
  await assert.rejects(createPublicShare('a.txt'), /Not authenticated/);
  assert.equal(state.requests.length, 0);
});

test('creates a read-only public share for the uploaded filename', async () => {
  const state = setup();
  state.responses.push(response(200, { ocs: { data: { url: 'https://cloud.example/s/abc' } } }));
  assert.equal(await createPublicShare('a file.txt'), 'https://cloud.example/s/abc');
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
  await assert.rejects(createPublicShare('a.txt'), /Share creation failed: 403/);
  await assert.rejects(createPublicShare('a.txt'), /Share URL missing/);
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

test('uploads with a non-ASCII login name', { todo: 'Basic auth currently uses btoa on Unicode' }, async () => {
  const state = setup({ server: 'https://cloud.example', loginName: '用户', appPassword: 'secret' });
  state.responses.push(response(405), response(201));
  await uploadToNextcloud('a.txt', new Uint8Array());
  assert.equal(state.requests[1].options.headers.Authorization, `Basic ${Buffer.from('用户:secret').toString('base64')}`);
});

test('creates a share with a non-ASCII login name', { todo: 'Basic auth currently uses btoa on Unicode' }, async () => {
  const state = setup({ server: 'https://cloud.example', loginName: '用户', appPassword: 'secret' });
  state.responses.push(response(200, { ocs: { data: { url: 'https://cloud.example/s/abc' } } }));
  assert.equal(await createPublicShare('a.txt'), 'https://cloud.example/s/abc');
  assert.equal(state.requests[0].options.headers.Authorization, `Basic ${Buffer.from('用户:secret').toString('base64')}`);
});
