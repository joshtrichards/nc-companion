/**
 * @typedef {Object} NextcloudAuth
 * @property {string} server
 * @property {string} loginName
 * @property {string} appPassword
 */

export async function getAuth() {
  const { ncAuth } = await chrome.storage.local.get('ncAuth');
  return ncAuth ? normalizeAuth(ncAuth) : null;
}

function normalizeAuth(auth) {
  if (typeof auth?.server !== 'string' || typeof auth.loginName !== 'string' || !auth.loginName ||
      typeof auth.appPassword !== 'string' || !auth.appPassword) {
    throw new Error('Invalid Nextcloud authentication data.');
  }
  return { ...auth, server: normalizeServerUrl(auth.server) };
}

export function normalizeServerUrl(server) {
  const url = new URL(server);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new Error('Nextcloud requires HTTPS, except on localhost.');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error('The server URL must not contain credentials, a query, or a fragment.');
  }
  return url.href.replace(/\/+$/, '');
}

export function hostPermissionPattern(origin) {
  const url = new URL(origin);
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('Host permission requires an HTTP or HTTPS origin.');
  }
  // Firefox match patterns do not support ports; the grant covers every port on this host.
  return `${url.protocol}//${url.hostname}/*`;
}

function authorization(auth) {
  const bytes = new TextEncoder().encode(`${auth.loginName}:${auth.appPassword}`);
  return 'Basic ' + btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''));
}

async function davBaseUrl(auth) {
  const userRes = await fetch(`${auth.server}/ocs/v2.php/cloud/user?format=json`, {
    headers: { Authorization: authorization(auth), 'OCS-APIRequest': 'true', Accept: 'application/json' },
    credentials: 'omit'
  });
  if (!userRes.ok) throw new Error(`Failed to resolve Nextcloud user: ${userRes.status}`);
  const userId = (await userRes.json())?.ocs?.data?.id;
  if (typeof userId !== 'string' || !userId) throw new Error('Nextcloud user ID missing from response.');
  return `${auth.server}/remote.php/dav/files/${encodeURIComponent(userId)}`;
}

function pathParts(path) {
  if (typeof path !== 'string' || !path.startsWith('/')) throw new Error('Invalid Nextcloud file path.');
  if (path === '/') return [];
  const parts = path.slice(1).split('/');
  if (parts.some((part) => !part || part === '.' || part === '..' || part.includes('\0'))) {
    throw new Error('Invalid Nextcloud file path.');
  }
  return parts;
}

export async function saveAuth(auth) {
  const { ncAuth: previous } = await chrome.storage.local.get('ncAuth');
  let previousServer;
  if (previous) {
    try {
      previousServer = normalizeServerUrl(previous.server);
    } catch (err) {
      console.warn('Previous Nextcloud server URL is invalid:', err);
    }
  }
  const normalized = normalizeAuth(auth);
  await registerCorsBypassRule(normalized.server);
  try {
    await chrome.storage.local.set({ ncAuth: normalized });
  } catch (err) {
    try {
      if (previousServer) await registerCorsBypassRule(previousServer);
      else await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: [1] });
    } catch (rollbackError) {
      throw new AggregateError([err, rollbackError], 'Failed to save authentication and restore the previous network rule.');
    }
    throw err;
  }
}

export async function refreshCorsBypassRule() {
  const { ncAuth } = await chrome.storage.local.get('ncAuth');
  if (!ncAuth) {
    await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: [1] });
    return;
  }
  try {
    await registerCorsBypassRule(ncAuth.server);
  } catch (err) {
    try {
      await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: [1] });
    } catch (cleanupError) {
      throw new AggregateError([err, cleanupError], 'Failed to replace or remove the previous network rule.');
    }
    throw err;
  }
}

/**
 * Strips the 'Origin' header for requests to the Nextcloud server so strict
 * reverse proxies (Nginx/Apache/Caddy) don't reject chrome-extension:// origins.
 */
export async function registerCorsBypassRule(serverUrl) {
  const server = new URL(normalizeServerUrl(serverUrl));
  const extensionHost = new URL(chrome.runtime.getURL('/')).hostname;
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
          initiatorDomains: [extensionHost],
          urlFilter: `|${server.origin}/`,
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

  const authHeader = authorization(auth);
  const baseDav = await davBaseUrl(auth);
  const folderUrl = `${baseDav}/Web%20Captures`;
  const targetUrl = `${folderUrl}/${encodeURIComponent(filename)}`;

  // Create target directory (201 = created, 405 = already exists)
  const mkcolRes = await fetch(folderUrl, {
    method: 'MKCOL',
    headers: { Authorization: authHeader, 'OCS-APIRequest': 'true' },
    credentials: 'omit'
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
      'OCS-APIRequest': 'true',
      'If-None-Match': '*'
    },
    body: bytes,
    credentials: 'omit'
  });

  if (!putRes.ok) {
    throw new Error(`WebDAV upload failed: ${putRes.status}`);
  }
}

/**
 * Lists immediate children of a Nextcloud folder.
 */
export async function listNextcloudFolder(path = '/') {
  const auth = await getAuth();
  if (!auth) throw new Error('Not authenticated with Nextcloud.');

  const parts = pathParts(path);
  const baseDav = await davBaseUrl(auth);
  const folderUrl = `${baseDav}/${parts.map(encodeURIComponent).join('/')}`;
  const res = await fetch(folderUrl, {
    method: 'PROPFIND',
    headers: {
      Authorization: authorization(auth),
      Depth: '1',
      'Content-Type': 'application/xml; charset=utf-8'
    },
    body: '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>',
    credentials: 'omit'
  });
  if (!res.ok) throw new Error(`Failed to list Nextcloud folder: ${res.status}`);

  const xml = new DOMParser().parseFromString(await res.text(), 'application/xml');
  if (xml.querySelector('parsererror') || xml.documentElement?.localName !== 'multistatus' ||
      xml.documentElement.namespaceURI !== 'DAV:') {
    throw new Error('Invalid WebDAV folder response.');
  }
  const origin = new URL(baseDav).origin;
  const folderSegments = new URL(folderUrl).pathname.split('/').filter(Boolean).map(decodeURIComponent);
  const entries = [];
  let foundFolder = false;
  for (const item of xml.getElementsByTagNameNS('DAV:', 'response')) {
    const href = item.getElementsByTagNameNS('DAV:', 'href')[0]?.textContent;
    if (!href) throw new Error('Invalid WebDAV folder response: missing path.');
    const url = new URL(href, `${folderUrl.replace(/\/$/, '')}/`);
    if (url.origin !== origin || url.search || url.hash) throw new Error('Invalid WebDAV folder response: unexpected path.');
    const segments = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    if (segments.some((part) => part.includes('/') || part.includes('\0')) ||
        folderSegments.some((part, index) => segments[index] !== part) ||
        segments.length < folderSegments.length || segments.length > folderSegments.length + 1) {
      throw new Error('Invalid WebDAV folder response: unexpected path.');
    }
    const props = Array.from(item.getElementsByTagNameNS('DAV:', 'propstat')).find((propstat) =>
      /^HTTP\/\S+ 2\d\d(?:\s|$)/.test(propstat.getElementsByTagNameNS('DAV:', 'status')[0]?.textContent || '')
    );
    const resourceType = props?.getElementsByTagNameNS('DAV:', 'resourcetype')[0];
    if (!resourceType) throw new Error('Invalid WebDAV folder response: missing resource type.');
    if (segments.length === folderSegments.length) {
      foundFolder = true;
      continue;
    }
    const name = segments.at(-1);
    if (name === '.' || name === '..') throw new Error('Invalid WebDAV folder response: unexpected path.');
    entries.push({
      name,
      path: `/${[...parts, name].join('/')}`,
      isFolder: resourceType.getElementsByTagNameNS('DAV:', 'collection').length > 0
    });
  }
  if (!foundFolder) throw new Error('Invalid WebDAV folder response: folder missing.');
  return entries.sort((a, b) => Number(b.isFolder) - Number(a.isFolder) || a.name.localeCompare(b.name));
}

/**
 * Creates a read-only public link share for a Nextcloud file path.
 */
export async function createPublicShare(path) {
  const auth = await getAuth();
  if (!auth) throw new Error('Not authenticated with Nextcloud.');
  if (!pathParts(path).length) throw new Error('Invalid Nextcloud file path.');

  const authHeader = authorization(auth);
  const shareEndpoint = `${auth.server}/ocs/v2.php/apps/files_sharing/api/v1/shares?format=json`;

  const body = new URLSearchParams({
    path,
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
    body,
    credentials: 'omit'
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

  const authHeader = authorization(auth);
  const endpoint = `${auth.server}/ocs/v2.php/apps/notifications/api/v2/notifications?format=json`;

  const res = await fetch(endpoint, {
    method: 'GET',
    headers: {
      Authorization: authHeader,
      'OCS-APIRequest': 'true',
      Accept: 'application/json'
    },
    credentials: 'omit'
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
