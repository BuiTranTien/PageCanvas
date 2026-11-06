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

## Illustrations

Set the OpenAI key in the server environment before starting:

```powershell
$env:OPENAI_API_KEY = 'your-api-key'
npm start
```

Opening a PDF page automatically assesses its extracted text with OpenAI and generates an illustration when it qualifies. The page text is sent to OpenAI for assessment, and its illustration prompt is sent for image generation. Blank and image-only pages are skipped locally. Headings, page numbers, headers and footers are excluded by the semantic assessment. One meaningful sentence or a passage alongside existing images can qualify.

The illustration panel shows assessment and generation progress. A job continues while the reader navigates away, and tabs share a job for the same copy and page. Completed PNGs are stored in SQLite under the private copy and remain available after restarting the application or reopening the same upload.

The default models are `gpt-4o-mini` for assessment and `gpt-image-1` for generation. Override them with `OPENAI_TEXT_MODEL` and `OPENAI_IMAGE_MODEL`. `OPENAI_BASE_URL` defaults to `https://api.openai.com/v1` and can point to an OpenAI-compatible service. Keep the API key on the server.

Run one server process per SQLite database. After an interrupted job, the application marks it as failed on restart. This slice implements initial generation and saved results. Retry and regeneration are separate work.

The illustration browser test uses a local OpenAI-compatible fixture service and exercises skipped pages, a qualifying single sentence, mixed text and images, overlapping tabs, navigation away, and saved-image reuse. It does not make paid API calls or assess the semantic accuracy of a live model.

API references: [structured output](https://developers.openai.com/api/docs/guides/structured-outputs?api-mode=responses) and [image generation](https://developers.openai.com/api/reference/resources/images/methods/generate).
