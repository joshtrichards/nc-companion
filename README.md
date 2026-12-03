# Nextcloud (Browser) Companion

**Nextcloud Companion** is a browser extension that lets you capture web content (images, links, and text snippets), perform quick actions (e.g., sharing new or existing files), and monitor notifications without interrupting your workflow. Many actions can be performed without leaving your current tab or window.

⚠️⚠️⚠️ This is currently an almost entirely LLM-coded MVP/prototype; do not use in production at this time!

## Features

- **Connect:** Sign in to your Nextcloud server using Login Flow v2.
  - Stay logged in even when you don't have a dedicated tab or window open to your Nextcloud account.
  - Authenticate once via Nextcloud's native browser login flow.
- **Save web content:** Right-click selected text, images, or links to save them to your Nextcloud account.
  - Automatically stored in `/Web Captures`.
  - Text is saved as a Markdown clip.
  - Link content is saved, not merely bookmarked.
- **Quick-share:** Create a new Nextcloud file share.
  - *Local files*: Drop or select a file to upload.
  - *Existing Nextcloud files*: Browse and select an existing Nextcloud file.
  - The share is created as a read-only public share link.
  - The link is automatically copied to your clipboard (if possible).
- **Notifications:** Monitor Nextcloud notifications (e.g., file shares, mentions, calendar reminders)
  - New items appear as browser notifications.
  - The first poll may include existing notifications.
  - Click a notification to open its link in a new tab; if it has no link, the server opens instead.
  - The toolbar badge shows the current active count.
  - Updated every two minutes.

## Screenshots

Connect to a Nextcloud server:

<img src="docs/screenshots/setup.png" alt="Nextcloud connection setup with a server URL field and login button" width="560">

Save selected web content:

<img src="docs/screenshots/save-web-content.png" alt="Selected text and the Save to Nextcloud browser context menu action" width="760">

Quick-share a file:

<img src="docs/screenshots/quick-share.png" alt="Nextcloud Quick-Share popup with a file drop zone and Nextcloud file browser button" width="332">

Receive Nextcloud notifications:

<img src="docs/screenshots/notifications.png" alt="Example browser notification from Nextcloud Companion" width="360">

See the active notification count on the toolbar:

<img src="docs/screenshots/notification-badge.png" alt="Nextcloud Companion toolbar icon showing a badge count of two" width="224">

## Browser support

- **Chromium:** The smoke test has passed on Chromium 159. Chrome 121 or later and other current Chromium-based desktop browsers, including Edge, Brave, and Opera, are expected to work but have not been tested individually.
- **Firefox:** Firefox 159 loaded the extension as a temporary add-on and completed Login Flow v2 against a local HTTP Nextcloud instance. Other functionality remains unverified. Signing and distribution require a Firefox add-on ID and data-collection metadata.
- **Safari:** Not supported as-is; Safari extensions do not provide the notifications API used here.

## Getting started

1. Load the extension:
   - **Chromium-based browsers:** Open the extensions page (for example, `chrome://extensions`), enable **Developer mode**, and select **Load unpacked**. Choose this directory.
   - **Firefox:** Open `about:debugging#/runtime/this-firefox`, select **Load Temporary Add-on**, and choose this directory’s `manifest.json`. Firefox removes the temporary add-on when it closes.
2. Open the extension’s options and connect to your Nextcloud server.
3. Right-click selected text, an image, or a link and choose **Save to Nextcloud**.

Files are saved in the `Web Captures` folder. This is an early prototype; browser compatibility and some protected or cross-origin assets may require further work.

To share a file, open the extension popup and drop or select a local file, or choose **Browse Nextcloud files** to navigate your folders and select an existing file. Selecting a file creates a public link immediately; server sharing policies still apply. Existing files are shared in place, without uploading another copy.

While connected, the extension checks for Nextcloud notifications every two minutes and displays new ones as browser notifications. The toolbar badge shows the number of active Nextcloud notifications, up to `999+`, and disappears when there are none. It updates on each successful poll; if polling fails, the last count remains visible. Dismissing a browser notification does not mark it read in Nextcloud.

Nextcloud connections require HTTPS, except for loopback addresses used for local development. If an asset cannot be read from its page, the extension opens a tab to request access to the relevant origin and retry. Some sites may still prevent access to protected assets.

Browser host permissions cover all ports on the approved host and scheme; requests still use the configured server or asset URL, including its port.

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

## Roadmap

### Vision

A unified "Nextcloud Companion" extension -- a single browser hub that connects web browsing directly to core Nextcloud apps (Files, Talk, Deck, Notes, and Calendar) using a single login flow.

### Future ideas

- Integrations:
  - Notes
  - Tasks
  - Calendar
  - Deck
  - Talk (quick replying)
  - Approvals
- Sharing
  - Optional password protection / expiration date inputs in the popup for instances that enforce share policies
  - Link type
  - Permissions
- Save destination
  - Automatic sub-folders by file type, like `/Web Captures/{Images, Text, Pages`) 
  - Custom target folder 
- Notifications
  - Ability to disable in-browser notifications (to minimize interruptions), letting user rely on badge count
  - Less polling/more real-time
  - More direct actions without opening a link:
    - Mark a notification as read
    - Accept a share
    - Reply
- Unified Search
  - Global search across your Nextcloud Files, Contacts, Notes, Calendar events, and more simultaneously
- Admin-only integrations:
  - App updates, instance updates
- Browser testing/compatibility
  - Chromium/Chrome
  - Firefox et al.
  - Safari/WebKit
- Quick actions:
  - Quick local file upload (w/o sharing)
- File transfers
  - Large (chunked) uploads
  - Background "quick select" downloads (instance->local)
- Maintainability/consistency
  - Shared implementations/re-usable libraries (transfers, notifications, etc.)
- Translation/Localization
