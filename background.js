import { getAuth, uploadToNextcloud } from './ncClient.js';

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: 'save-to-nextcloud',
    title: 'Save to Nextcloud',
    contexts: ['image', 'link', 'selection']
  });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== 'save-to-nextcloud') return;

  const auth = await getAuth();
  if (!auth) {
    chrome.runtime.openOptionsPage();
    return;
  }

  try {
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');

    // Case 1: Highlighted text -> save as Markdown note
    if (info.selectionText) {
      const content = `# Web Clip (${info.pageUrl})\n\n${info.selectionText}`;
      const bytes = new TextEncoder().encode(content);
      const filename = `clip-${timestamp}.md`;
      await uploadToNextcloud(filename, bytes, 'text/markdown');
      notify('Saved to Nextcloud', `Saved text clip as ${filename}`);
      return;
    }

    // Case 2: Image or Link -> fetch inside active tab context (preserves cookies & blob: URLs)
    const targetUrl = info.srcUrl || info.linkUrl;
    if (targetUrl && tab?.id) {
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: fetchInPageContext,
        args: [targetUrl]
      });

      if (!result || result.error) {
        throw new Error(result?.error || 'Failed to fetch asset in page');
      }

      const bytes = new Uint8Array(result.bytes);
      const ext = guessExtension(targetUrl, result.mimeType);
      const filename = `capture-${timestamp}${ext}`;

      await uploadToNextcloud(filename, bytes, result.mimeType);
      notify('Saved to Nextcloud', `Uploaded ${filename}`);
    }
  } catch (err) {
    notify('Nextcloud Upload Failed', err.message);
  }
});

/**
 * Executed inside the active webpage tab so session cookies, Referer headers,
 * and blob: URLs resolve natively.
 */
async function fetchInPageContext(url) {
  try {
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) return { error: `HTTP ${res.status}` };
    const mimeType = res.headers.get('content-type') || 'application/octet-stream';
    const buffer = await res.arrayBuffer();
    return {
      bytes: Array.from(new Uint8Array(buffer)),
      mimeType
    };
  } catch (e) {
    return { error: e.message };
  }
}

function guessExtension(url, mimeType) {
  const cleanPath = url.split('?')[0].split('#')[0];
  const match = cleanPath.match(/\.[a-zA-Z0-9]{2,5}$/);
  if (match) return match[0];
  if (mimeType.includes('png')) return '.png';
  if (mimeType.includes('jpeg') || mimeType.includes('jpg')) return '.jpg';
  if (mimeType.includes('webp')) return '.webp';
  if (mimeType.includes('pdf')) return '.pdf';
  return '.bin';
}

function notify(title, message) {
  // 1x1 transparent PNG data URI so notifications work without external icon files
  const iconUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
  chrome.notifications.create({ type: 'basic', iconUrl, title, message });
}
