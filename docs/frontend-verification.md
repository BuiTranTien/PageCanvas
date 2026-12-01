# Frontend verification

Evidence for [issue #26](https://github.com/BuiTranTien/PageCanvas/issues/26), recorded on 2026-12-01 against the React + Vite + Tailwind CSS frontend served by the existing Node.js server. Automated checks ran in headless Microsoft Edge (`PLAYWRIGHT_CHANNEL=msedge`). No test calls a live AI service: every illustration request goes to a local provider that the tests control.

## Commands and results

| Check | Result |
| --- | --- |
| `npm run check`: syntax checks of every server, frontend helper and test file, then the Vite production build | Passes |
| `npm test`: full Playwright suite, 66 tests across 12 spec files | 66 passed |

## Viewports

`tests/experience.spec.js` visits the welcome screen, the library with an unbroken 100-character filename, the library card menu, the reader, the narrow Illustration tab, the reader menu and the deletion dialog at 320, 390, 899, 900 and 1440 CSS px. It also audits the error states: the sign-in form after a rejected submission, and the reader with an invalid page entry. Files are uploaded through the interface so that the upload result is measured too. On every screen at every width it measures the following inside the page; colours are resolved by drawing them, so Tailwind's `oklch()` values are included:

| Measure | Requirement | Outcome |
| --- | --- | --- |
| Page-wide horizontal overflow | None | None on any screen. Zoomed PDFs scroll only inside the PDF region (`tests/reader-layout.spec.js`). |
| Interactive targets | At least 44×44 CSS px | All buttons, links (including **Đọc** in the upload result), inputs, selects and tabs pass. The saved-only checkbox and the visually hidden file input count their 44 px labels as their targets. |
| Text contrast | 4.5:1 normal, 3:1 large | No visible text falls below either threshold. Disabled controls and the transparent PDF text layer are exempt. |
| Welcome form width | At most 440 px | 440 px from 899 px upward, otherwise the available width |
| Library width | At most 1280 px | 1232 px of content at 1440 px |
| Long filenames | Wrap inside cards, menus and dialogs | Wrap; the dialog fits the viewport |

The reader's breakpoint behaviour at 899/900 px, the 320 px panel capped at 35%, and live resizing are covered in `tests/reader-layout.spec.js`.

Control boundaries were checked against the palette by hand:

| Element | Ratio |
| --- | --- |
| Button and input borders (`#64748b`) on white | 4.76:1 |
| Button and input borders (`#64748b`) against button fill `#edf2fa` | 4.23:1 |
| Focus outline (`#164e9a` on white) | 8.11:1 |
| Selected tab (white on `#164e9a`) | 8.11:1 |
| Danger text (`#a01919` on `#fdf2f2`) | 7.24:1 |
| Thumbnail placeholder dashed border (Tailwind `slate-500`) on white | 4.76:1 |
| Selected tab fill `#164e9a` against unselected `#edf2fa` | 7.21:1 |

The saved-only checkbox uses the browser's native rendering and was not measured.

Status is never colour-only: every state has text, and illustration indicators read `· đang tạo`, `· đã có` or `· lỗi`.

## Workflow

`tests/journey.spec.js` runs one reader's whole journey against its own server, which has slow metadata extraction (1.5 s), and the controlled illustration provider. In order:

1. Register from the keyboard.
2. Upload a PDF. Success is reported without opening it. A second, unreadable PDF shows an honest metadata failure with an explicit retry.
3. Choose **Đọc** before metadata finishes. The illustration generates while the PDF stays readable.
4. Zoom and use page entry from the keyboard.
5. Return to the library. The thumbnail has arrived, and **Tiếp tục đọc** shows `Trang 3/3 (100%)`.
6. Sign in on a second session. It sees the same library and position, reuses the saved illustration without a new provider request, and moves back a page.
7. Expire the first session on the server while its cookie is still sent. Private content disappears, and the second session keeps working. Signing in returns to the requested reader at the second session's newer position.
8. Delete the PDF from the reader's menu, entirely from the keyboard. The second session, still reading it, recovers to its library with the neutral unavailable message.
9. Sign out. Private content stays hidden, including after navigating to `/library`.

Other specs cover each area in depth:

- `tests/reader.spec.js`: ownership, legacy links, expiry, no replay of destructive requests, lost uploads.
- `tests/library.spec.js`, `tests/library-layout.spec.js`, `tests/metadata*.spec.js`: the library and metadata.
- `tests/reader-layout.spec.js`: layout, zoom, page entry, scroll, failed renders.
- `tests/illustrations.spec.js`, `tests/illustration-states.spec.js`: every illustration state, shared jobs, retained images, both reloads, late responses, restart.
- `tests/destructive-actions.spec.js`: menus, dialogs and their failures.

## Production build and development mode

`tests/experience.spec.js` checks the production build served by Node.js:

- `/`, `/library` and `/read/<id>` loaded directly return the application shell.
- Unknown API routes answer 401 JSON without a session and 404 JSON with one.
- Reloading a reader keeps working.
- The PDF.js worker and bundled CMaps load with no failed asset requests, and Japanese text drawn with a CMap reaches the selectable text layer.

`tests/dev-remount.spec.js` starts the Vite development server, which runs React StrictMode, against its own backend. StrictMode really remounts the effects: the PDF is downloaded twice. Even so, the reader records exactly one visit, one move per page change, and one illustration request per page.

## Keyboard review

Keyboard behaviour is asserted step by step, checking where focus lands, not only that elements exist:

- **Welcome to library:** focus starts on the heading when the screen loads. From there Tab reaches Email, Mật khẩu, Đăng nhập, then Tạo tài khoản. Enter registers, and focus lands on the library heading.
- **Upload and Read:**
  - Tab from **Đăng xuất** reaches the real file input, whose Vietnamese label shows a solid focus ring (`tests/experience.spec.js`).
  - Enter on **Tải lên** uploads, and Enter on **Đọc** opens the reader with focus on its heading (`tests/journey.spec.js`).
- **Reader:**
  - page entry commits on Enter;
  - the zoom buttons work with Enter;
  - tabs move with arrow keys, Home and End, using a roving tabindex;
  - previous and next are disabled at the boundaries.
- **Menus and dialogs:**
  - Enter opens **Tùy chọn khác**. Tab reaches its items, and Escape or Tab out closes it.
  - Dialogs start on **Hủy**, keep Tab and Shift+Tab inside, ignore Escape while a request runs, and return focus to the menu button, or to the library heading when the card is gone.
- **Screen changes:** focus moves to each screen's heading, which shows the same 2 px focus outline as every control. Keyboard users therefore see where they are after a screen change, or after a deleted card moves focus to the library heading.

## Visual review

Screenshots of every screen at 320, 390, 899, 900 and 1440 px were reviewed by eye, with focus on controls and with the menu and dialog open. The library and reader at each width are kept in [verification/](verification/), for example [reader at 899 px](verification/reader-899.jpg) and [900 px](verification/reader-900.jpg), which show the switch from tabs to the side panel. These problems were found and fixed in this change:

- **Menu overflow:** at 320 px the library card menu overflowed the viewport by 6 px. It now opens toward the button's right edge when it would not fit.
- **Dialog position:** the confirmation dialog sat in the top-left corner, because Tailwind's preflight removes the dialog's centring margin. It is now centred, and long filenames wrap.
- **File input:** the native file input showed the browser's English "Choose File / No file chosen". It is now a Vietnamese **Chọn PDF** control showing **Chưa chọn tệp** or the chosen filename.
- **Validation bubbles:** browser validation bubbles followed the browser's language. Both forms now validate in Vietnamese:
  - the server's message on sign-in, associated with both fields, or only with Email when the email is already taken;
  - **Hãy chọn một tệp PDF.** on upload, associated with the file field.
- **Associated errors:** sign-in errors and file errors are now linked to their fields with `aria-invalid` and `aria-describedby`.

## Limits of this evidence

- **No assistive technology:** no screen reader was used. Names, roles, live regions and focus order are asserted through the accessibility tree and the keyboard, but how a screen reader actually announces them has not been heard.
- **Single engine:** automated runs used Chromium-based Edge only. Other engines and real touch devices were not exercised.
- **Contrast sources:** contrast is computed from resolved CSS colours. Text drawn inside images and PDF canvases is outside its scope.
- **Menu near the bottom:** a card menu opened near the bottom of the viewport can extend below the fold; the page scrolls to reveal it.
- **Native file input:** the file input is only visually hidden. Some screen readers may still read the browser's own text for it, such as "No file chosen", next to its Vietnamese description.
- **Overflow and menu measurement:** the overflow audit measures overflow past the right edge only. The card menu chooses its side when it opens and does not re-measure if the window is resized while it is open.
- **Environment:** on the verification machine, port 4190 accepted no connections despite appearing free, so the spec-owned servers use other ports.
