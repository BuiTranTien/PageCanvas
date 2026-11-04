# PageCanvas

A private PDF library and reader.

## Run locally

Use Node.js 22.16 or newer.

```sh
npm ci
npm start
```

Open [PageCanvas](http://127.0.0.1:3000), create an account, and upload a PDF up to 25 MB. The library stores a copy under your account. Select its title to reopen it, and use the page buttons to navigate. Uploading the same bytes again opens the existing copy. Use the save button next to a PDF to add it to your saved list across devices. Removing a save leaves the copy and its reading history in your library. The library shows when you last opened each PDF. Open it in another browser signed in to the same account to resume at the last recorded page. Devices should use automatic clock synchronization so the server can order overlapping page changes by when they happened.

The server binds to loopback by default and stores accounts, sessions, and PDFs in `pagecanvas.sqlite`. Set `PAGECANVAS_DB` to use another database path. For a deployment behind HTTPS, set `PAGECANVAS_SECURE_COOKIE=1`.

## Verify

```sh
npm run check
npx playwright install chromium
npm test
```

Set `PLAYWRIGHT_CHANNEL=msedge` to run the test with an installed Microsoft Edge browser.
