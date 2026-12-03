# Nextcloud Companion

A prototype browser extension for saving selected text, images, and links to Nextcloud.

## Features

- **Connect:** Sign in to your Nextcloud server using Login Flow v2.
- **Save web content:** Right-click selected text, images, or links to save them in `Web Captures`. Text is saved as a Markdown clip.
- **Quick-share:** Upload a local file or browse for an existing Nextcloud file to create a read-only public link. The extension attempts to copy the link to your clipboard.
- **Notifications:** Check for Nextcloud notifications every two minutes, show their count on the toolbar badge, and open them from browser notifications.

## Screenshots

Connect to a Nextcloud server:

<img src="docs/screenshots/setup.png" alt="Nextcloud connection setup with a server URL field and login button" width="560">

Quick-share a file:

<img src="docs/screenshots/quick-share.png" alt="Nextcloud Quick-Share popup with a file drop zone and Nextcloud file browser button" width="332">

## Browser support

- **Chromium:** The smoke test has passed on Chromium 159. Chrome 121 or later and other current Chromium-based desktop browsers, including Edge, Brave, and Opera, are expected to work but have not been tested individually.
- **Firefox:** Firefox 159 can load the extension as a temporary add-on, but functionality has not been fully tested. Signing and distribution require a Firefox add-on ID and data-collection metadata.
- **Safari:** Not supported as-is; Safari extensions do not provide the notifications API used here.

## Getting started

1. Load this directory as an unpacked extension in a Chromium-based browser.
2. Open the extension’s options and connect to your Nextcloud server.
3. Right-click selected text, an image, or a link and choose **Save to Nextcloud**.

Files are saved in the `Web Captures` folder. This is an early prototype; browser compatibility and some protected or cross-origin assets may require further work.

To share a file, open the extension popup and drop or select a local file, or choose **Browse Nextcloud files** to navigate your folders and select an existing file. Selecting a file creates a public link immediately; server sharing policies still apply. Existing files are shared in place, without uploading another copy.

While connected, the extension checks for Nextcloud notifications every two minutes and displays new ones as browser notifications.
The toolbar badge shows the number of active Nextcloud notifications, up to `999+`, and disappears when there are none. It updates on each successful poll; if polling fails, the last count remains visible. Dismissing a browser notification does not mark it read in Nextcloud.

Nextcloud connections require HTTPS, except for loopback addresses used for local development. If an asset cannot be read from its page, the extension opens a tab to request access to the relevant origin and retry. Some sites may still prevent access to protected assets.

## Testing

With Node.js 20 or later, run `npm ci` and then `npm test`.

For an optional Chromium smoke test against a disposable Nextcloud instance and account, install the browser with `npx playwright install chromium`, then run:

```sh
NC_SMOKE_URL=https://cloud.example \
NC_SMOKE_USERNAME=test-user \
NC_SMOKE_PASSWORD='test-password' \
npm run test:integration
```

The smoke test signs in through Login Flow v2, saves and reads a file, shares it using the folder browser, and exercises cross-origin asset capture. It attempts to remove the files and revoke its app password afterward; the `Web Captures` folder may remain. It grants test origins host permission in a temporary extension manifest, so it does not test the permission prompt. Use HTTPS, except for a loopback test server.

To check login names that differ from user IDs, use such a test account and set `NC_SMOKE_EXPECT_DISTINCT_LOGIN=1`.