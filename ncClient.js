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
