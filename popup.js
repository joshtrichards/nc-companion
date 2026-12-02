import { getAuth, uploadToNextcloud, createPublicShare } from './ncClient.js';

const dropzone = document.getElementById('dropzone');
const fileInput = document.getElementById('fileInput');
const statusEl = document.getElementById('status');
const shareBox = document.getElementById('shareBox');
const shareUrlInput = document.getElementById('shareUrl');
const settingsLink = document.getElementById('settingsLink');

settingsLink.addEventListener('click', (e) => {
  e.preventDefault();
  chrome.runtime.openOptionsPage();
});

// Prompt login immediately if not connected
getAuth().then((auth) => {
  if (!auth) {
    dropzone.style.display = 'none';
    statusEl.innerHTML = 'Not connected. <a href="#" id="loginNow">Sign in to Nextcloud</a>';
    document.getElementById('loginNow').addEventListener('click', () => chrome.runtime.openOptionsPage());
  }
}).catch((err) => {
  dropzone.style.display = 'none';
  statusEl.textContent = `Error loading connection: ${err.message}`;
});

dropzone.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  if (fileInput.files.length) handleFile(fileInput.files[0]);
});

dropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropzone.classList.add('dragover');
});

dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));

dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropzone.classList.remove('dragover');
  if (e.dataTransfer.files.length) handleFile(e.dataTransfer.files[0]);
});

async function handleFile(file) {
  try {
    shareBox.style.display = 'none';
    statusEl.textContent = `Uploading ${file.name}...`;

    const prefix = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    const safeName = `${prefix}_${crypto.randomUUID()}_${file.name}`;
    const bytes = new Uint8Array(await file.arrayBuffer());

    await uploadToNextcloud(safeName, bytes, file.type);

    statusEl.textContent = 'Generating public share link...';
    const url = await createPublicShare(safeName);

    shareUrlInput.value = url;
    shareBox.style.display = 'block';
    shareUrlInput.select();
    try {
      await navigator.clipboard.writeText(url);
      statusEl.textContent = 'Uploaded & share link copied to clipboard!';
    } catch (err) {
      statusEl.textContent = `Uploaded, but could not copy the share link: ${err.message}`;
    }
  } catch (err) {
    statusEl.textContent = `Error: ${err.message}`;
  }
}
