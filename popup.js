import { getAuth, uploadToNextcloud, createPublicShare, listNextcloudFolder } from './ncClient.js';

const dropzone = document.getElementById('dropzone');
const fileInput = document.getElementById('fileInput');
const statusEl = document.getElementById('status');
const shareBox = document.getElementById('shareBox');
const shareUrlInput = document.getElementById('shareUrl');
const settingsLink = document.getElementById('settingsLink');
const browseNextcloud = document.getElementById('browseNextcloud');
const folderBrowser = document.getElementById('folderBrowser');
const folderBack = document.getElementById('folderBack');
const folderPath = document.getElementById('folderPath');
const folderEntries = document.getElementById('folderEntries');
let currentFolder = '/';
let busy = false;
let connected = false;

settingsLink.addEventListener('click', (e) => {
  e.preventDefault();
  chrome.runtime.openOptionsPage();
});

// Prompt login immediately if not connected
getAuth().then((auth) => {
  if (!auth) {
    dropzone.style.display = 'none';
    browseNextcloud.hidden = true;
    statusEl.innerHTML = 'Not connected. <a href="#" id="loginNow">Sign in to Nextcloud</a>';
    document.getElementById('loginNow').addEventListener('click', () => chrome.runtime.openOptionsPage());
  } else connected = true;
}).catch((err) => {
  dropzone.style.display = 'none';
  browseNextcloud.hidden = true;
  statusEl.textContent = `Error loading connection: ${err.message}`;
});

dropzone.addEventListener('click', () => { if (connected && !busy) fileInput.click(); });
fileInput.addEventListener('change', () => {
  if (connected && !busy && fileInput.files.length) handleFile(fileInput.files[0]);
});

dropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropzone.classList.add('dragover');
});

dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));

dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropzone.classList.remove('dragover');
  if (connected && !busy && e.dataTransfer.files.length) handleFile(e.dataTransfer.files[0]);
});

function setBusy(value) {
  busy = value;
  browseNextcloud.disabled = value;
  folderBack.disabled = value || currentFolder === '/';
  fileInput.disabled = value;
  for (const button of folderEntries.querySelectorAll('button')) button.disabled = value;
}

browseNextcloud.addEventListener('click', () => {
  if (!connected || busy) return;
  if (!folderBrowser.hidden) {
    folderBrowser.hidden = true;
    browseNextcloud.textContent = 'Browse Nextcloud files';
    return;
  }
  folderBrowser.hidden = false;
  browseNextcloud.textContent = 'Close Nextcloud browser';
  showFolder(currentFolder);
});

folderBack.addEventListener('click', () => {
  if (busy || currentFolder === '/') return;
  const parent = currentFolder.slice(0, currentFolder.lastIndexOf('/')) || '/';
  showFolder(parent);
});

async function showFolder(path) {
  setBusy(true);
  statusEl.textContent = 'Loading Nextcloud files...';
  try {
    const entries = await listNextcloudFolder(path);
    currentFolder = path;
    folderPath.textContent = path;
    folderEntries.replaceChildren();
    for (const entry of entries) {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = `${entry.isFolder ? 'Folder' : 'File'}: ${entry.name}`;
      button.addEventListener('click', () => {
        if (busy) return;
        if (entry.isFolder) showFolder(entry.path);
        else shareFile(entry.path);
      });
      item.append(button);
      folderEntries.append(item);
    }
    statusEl.textContent = entries.length ? 'Select a file to create a public link.' : 'This folder is empty.';
  } catch (err) {
    statusEl.textContent = `Error: ${err.message}`;
  } finally {
    setBusy(false);
  }
}

async function showShare(path, successMessage) {
  statusEl.textContent = 'Generating public share link...';
  const url = await createPublicShare(path);
  shareUrlInput.value = url;
  shareBox.style.display = 'block';
  shareUrlInput.select();
  try {
    await navigator.clipboard.writeText(url);
    statusEl.textContent = `${successMessage} Share link copied to clipboard!`;
  } catch (err) {
    statusEl.textContent = `${successMessage} Could not copy the share link: ${err.message}`;
  }
}

async function shareFile(path) {
  setBusy(true);
  shareBox.style.display = 'none';
  try {
    await showShare(path, 'Public link created.');
  } catch (err) {
    statusEl.textContent = `Error: ${err.message}`;
  } finally {
    setBusy(false);
  }
}

async function handleFile(file) {
  setBusy(true);
  try {
    shareBox.style.display = 'none';
    statusEl.textContent = `Uploading ${file.name}...`;

    const prefix = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    const safeName = `${prefix}_${crypto.randomUUID()}_${file.name}`;
    const bytes = new Uint8Array(await file.arrayBuffer());

    await uploadToNextcloud(safeName, bytes, file.type);

    await showShare(`/Web Captures/${safeName}`, 'Uploaded.');
  } catch (err) {
    statusEl.textContent = `Error: ${err.message}`;
  } finally {
    fileInput.value = '';
    setBusy(false);
  }
}
