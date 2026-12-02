/**
 * @typedef {Object} NextcloudAuth
 * @property {string} server
 * @property {string} loginName
 * @property {string} appPassword
 */

export async function getAuth() {
  const { ncAuth } = await chrome.storage.local.get('ncAuth');
  return ncAuth || null;
}

export async function saveAuth(auth) {
  await chrome.storage.local.set({ ncAuth: auth });
  await registerCorsBypassRule(auth.server);
}

/**
 * Strips the 'Origin' header for requests to the Nextcloud server so strict
 * reverse proxies (Nginx/Apache/Caddy) don't reject chrome-extension:// origins.
 */
export async function registerCorsBypassRule(serverUrl) {
  const domain = new URL(serverUrl).hostname;
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: [1],
    addRules: [
      {
        id: 1,
        priority: 1,
        action: {
          type: 'modifyHeaders',
          requestHeaders: [{ header: 'Origin', operation: 'remove' }]
        },
        condition: {
          requestDomains: [domain],
          resourceTypes: ['xmlhttprequest']
        }
      }
    ]
  });
}

/**
 * Ensures /Web Captures exists and uploads raw bytes via WebDAV PUT.
 */
export async function uploadToNextcloud(filename, bytes, mimeType) {
  const auth = await getAuth();
  if (!auth) throw new Error('Not authenticated with Nextcloud.');

  const authHeader = 'Basic ' + btoa(`${auth.loginName}:${auth.appPassword}`);
  const baseDav = `${auth.server}/remote.php/dav/files/${encodeURIComponent(auth.loginName)}`;
  const folderUrl = `${baseDav}/Web%20Captures`;
  const targetUrl = `${folderUrl}/${encodeURIComponent(filename)}`;

  // Create target directory (201 = created, 405 = already exists)
  const mkcolRes = await fetch(folderUrl, {
    method: 'MKCOL',
    headers: { Authorization: authHeader, 'OCS-APIRequest': 'true' }
  });
  if (!mkcolRes.ok && mkcolRes.status !== 405) {
    throw new Error(`Failed to create folder: ${mkcolRes.status}`);
  }

  // Upload file
  const putRes = await fetch(targetUrl, {
    method: 'PUT',
    headers: {
      Authorization: authHeader,
      'Content-Type': mimeType || 'application/octet-stream',
      'OCS-APIRequest': 'true'
    },
    body: bytes
  });

  if (!putRes.ok) {
    throw new Error(`WebDAV upload failed: ${putRes.status}`);
  }
}

/**
 * Creates a public link share for a file inside /Web Captures and returns the URL.
 */
export async function createPublicShare(filename) {
  const auth = await getAuth();
  if (!auth) throw new Error('Not authenticated with Nextcloud.');

  const authHeader = 'Basic ' + btoa(`${auth.loginName}:${auth.appPassword}`);
  const shareEndpoint = `${auth.server}/ocs/v2.php/apps/files_sharing/api/v1/shares?format=json`;

  const body = new URLSearchParams({
    path: `/Web Captures/${filename}`,
    shareType: '3',   // 3 = Public link
    permissions: '1'  // 1 = Read-only
  });

  const res = await fetch(shareEndpoint, {
    method: 'POST',
    headers: {
      Authorization: authHeader,
      'OCS-APIRequest': 'true',
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body
  });

  if (!res.ok) {
    throw new Error(`Share creation failed: ${res.status}`);
  }

  const json = await res.json();
  const shareUrl = json?.ocs?.data?.url;
  if (!shareUrl) throw new Error('Share URL missing from Nextcloud response.');

  return shareUrl;
}

/**
 * Fetches active Nextcloud notifications via OCS API v2.
 */
export async function fetchNotifications() {
  const auth = await getAuth();
  if (!auth) return [];

  const authHeader = 'Basic ' + btoa(`${auth.loginName}:${auth.appPassword}`);
  const endpoint = `${auth.server}/ocs/v2.php/apps/notifications/api/v2/notifications?format=json`;

  const res = await fetch(endpoint, {
    method: 'GET',
    headers: {
      Authorization: authHeader,
      'OCS-APIRequest': 'true',
      Accept: 'application/json'
    }
  });

  if (!res.ok) {
    throw new Error(`Notifications fetch failed: ${res.status}`);
  }

  const json = await res.json();
  if (!Array.isArray(json?.ocs?.data)) {
    throw new Error('Invalid notifications response from Nextcloud.');
  }
  return json.ocs.data;
}
