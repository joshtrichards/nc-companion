# Nextcloud Companion

A prototype browser extension for saving selected text, images, and links to Nextcloud.

## Getting started

1. Load this directory as an unpacked extension.
2. Open the extension’s options and connect to your Nextcloud server.
3. Right-click selected text, an image, or a link and choose **Save to Nextcloud**.

Files are saved in the `Web Captures` folder. This is an early prototype; browser compatibility and some protected or cross-origin assets may require further work.

While connected, the extension checks for Nextcloud notifications every two minutes and displays new ones as browser notifications.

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

The smoke test signs in through Login Flow v2, saves and reads a file, and exercises cross-origin asset capture. It attempts to remove the files and revoke its app password afterward; the `Web Captures` folder may remain. It grants test origins host permission in a temporary extension manifest, so it does not test the permission prompt. Use HTTPS, except for a loopback test server.

To check login names that differ from user IDs, use such a test account and set `NC_SMOKE_EXPECT_DISTINCT_LOGIN=1`.