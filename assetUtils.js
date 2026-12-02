export async function fetchInPageContext(url) {
  try {
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) return { error: `HTTP ${res.status}` };
    const mimeType = res.headers.get('content-type') || 'application/octet-stream';
    const buffer = await res.arrayBuffer();
    return { bytes: Array.from(new Uint8Array(buffer)), mimeType };
  } catch (err) {
    return { error: err.message };
  }
}

export function captureFilename(url, mimeType) {
  const cleanPath = url.split('?')[0].split('#')[0];
  const match = cleanPath.match(/\.[a-zA-Z0-9]{2,5}$/);
  let ext = match?.[0];
  if (!ext) {
    if (mimeType.includes('png')) ext = '.png';
    else if (mimeType.includes('jpeg') || mimeType.includes('jpg')) ext = '.jpg';
    else if (mimeType.includes('webp')) ext = '.webp';
    else if (mimeType.includes('pdf')) ext = '.pdf';
    else ext = '.bin';
  }
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  return `capture-${timestamp}-${crypto.randomUUID()}${ext}`;
}

export function assetPermissionOrigin(task) {
  const target = new URL(task.url);
  const url = target.protocol === 'blob:'
    ? new URL(target.origin === 'null' ? task.frameUrl : target.origin)
    : target;
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('This asset requires an HTTP or HTTPS origin.');
  }
  return url.origin;
}
