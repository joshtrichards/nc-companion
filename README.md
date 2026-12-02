# Nextcloud Companion

A prototype browser extension for saving selected text, images, and links to Nextcloud.

## Getting started

1. Load this directory as an unpacked extension.
2. Open the extension’s options and connect to your Nextcloud server.
3. Right-click selected text, an image, or a link and choose **Save to Nextcloud**.

Files are saved in the `Web Captures` folder. This is an early prototype; browser compatibility and some protected or cross-origin assets may require further work.

While connected, the extension checks for Nextcloud notifications every two minutes and displays new ones as browser notifications.

## Testing

With Node.js 20 or later, run `npm ci` and then `npm test`. Tests marked TODO exercise known prototype bugs and do not fail the test command; remove the TODO markers when fixing them.

For an optional Chromium smoke test against a disposable Nextcloud instance and account, install the browser with `npx playwright install chromium`, then run:

```sh
NC_SMOKE_URL=https://cloud.example \
NC_SMOKE_USERNAME=test-user \
NC_SMOKE_PASSWORD='test-password' \
npm run test:integration
```

The smoke test signs in through Login Flow v2 and saves and reads a unique file through the extension's WebDAV client. It attempts to remove the file and revoke its app password afterward; the `Web Captures` folder may remain. It grants the test server's host permission in a temporary extension manifest, so it does not test the permission prompt. Use HTTPS, except for a loopback test server.