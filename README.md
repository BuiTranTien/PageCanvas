# PageCanvas

A private PDF library and reader.

## Run locally

Use Node.js 22.16 or newer.

```sh
npm ci
npm start
```

Open [PageCanvas](http://127.0.0.1:3000), create an account, and upload a PDF up to 25 MB. The library stores a copy under your account. After upload, select **Đọc** to open the PDF. You can also open a PDF by selecting its title. Uploading identical bytes offers the existing copy with its reading position, saves, and illustrations intact. Use the save button next to a PDF to add it to your saved list across devices. Removing a save leaves the copy and its reading history in your library. The library shows when you last opened each PDF. Open it in another browser signed in to the same account to resume at the last recorded page. Devices should use automatic clock synchronization so the server can order overlapping page changes by when they happened.

When PageCanvas detects an expired session, it hides private content and cancels pending browser requests. After you sign in again, it checks access to the requested PDF and resumes from the latest position stored on the server. An unavailable PDF returns you to the library with a neutral message. Network and server failures offer retry.

Uploads, deletions, and history clearing require a new action after sign-in. If an upload response is lost, refresh the library to check whether the copy was stored. Uploading the same file again reuses that copy if the server already accepted it.

The server binds to loopback by default and stores accounts, sessions, and PDFs in `pagecanvas.sqlite`. Set `PAGECANVAS_DB` to use another database path. For a deployment behind HTTPS, set `PAGECANVAS_SECURE_COOKIE=1`.

After a PDF is stored, the server extracts its page count and a first-page thumbnail in the background, two PDFs at a time (`PAGECANVAS_METADATA_CONCURRENCY`). Upload success never waits for it, reading never depends on it, and it records no reading activity and starts no illustrations. Library cards show the thumbnail and page count when available, or a placeholder with a status. `PAGECANVAS_METADATA_DELAY_MS` slows extraction for tests. While you have the library open, the server also queues up to three of your PDFs at a time whose metadata was never processed or was interrupted by a restart, so older PDFs fill in gradually. A PDF whose extraction failed is not retried automatically: use **Thử lại ảnh xem trước và số trang** on its card. The library lists documents as cards in a responsive grid. **Tiếp tục đọc** shows every PDF you have opened with its recorded position (`Trang X/Y (N%)`, or only `Trang X` when the page count is unknown), whether or not it is saved, and clearing reading history removes it. You can search by filename, show only saved PDFs, and sort by most recently opened (the default, with never-opened PDFs after, by name) or by name. The library refreshes when you enter or return to it.

## Reading

The reader prioritizes the PDF. Below 900 CSS px it shows **PDF** and **Minh họa** tabs, starting on PDF, with page controls available in both; arrow keys, Home and End move between the tabs. From 900 px the illustration panel sits to the right, 320 px wide and at most 35% of the reading area. It starts open, and **Ẩn minh họa** / **Hiện minh họa** remembers your choice in this browser for every document. Resizing keeps your page, zoom and any illustration work, returns to the PDF tab when entering the narrow layout, and restores the panel choice when returning to the wide one.

Pages fit the PDF region's width by default and re-fit after resizing or toggling the panel. **−** and **+** zoom manually from 50% to 300% in 25-point steps (100% shows one PDF point as 96/72 CSS px), and **Vừa chiều rộng** returns to fit-to-width. Manual zoom scrolls only inside the PDF region and lasts until you reopen the document. **Đến trang** moves only on Enter or **Đi**, accepts whole numbers from 1 to the page count, and otherwise keeps the current page and explains the valid range next to the field. Switching tabs on the same page keeps your scroll position; a new page starts at its top. Zoom, resizing, panel and tab changes never record reading activity or restart illustrations, and a page is recorded only after it renders. Download and render failures keep the reader open with **Thử lại** and **Thư viện**.

The illustration panel shows **Đang kiểm tra trạng thái minh họa…** until the server answers, then the page's actual state: checking its text, generating, ready, failed, or skipped for lacking text. Ready pages offer **Tạo lại**, failed ones **Thử lại**, and skipped pages explain why without a retry. A saved image stays visible while it is regenerated and after a failed attempt. **Tải lại trạng thái** and **Tải lại ảnh** recover from failed reads without starting new work. Opening a page starts its illustration even while the panel is hidden or the PDF tab is selected; the hidden control then shows a short status such as `· đang tạo`, which is also announced politely.

**Tùy chọn khác**, in the reader toolbar and on each library card, holds **Xóa lịch sử đọc** and **Xóa PDF**. Both ask for confirmation in a dialog that names the PDF and what will be removed or kept, starts on **Hủy**, keeps keyboard focus inside, closes on Escape, and returns focus to the menu button. A failed request stays in the dialog with its error for a deliberate retry. After either action in the reader, PageCanvas returns to the library.

For frontend development, keep the backend running with `npm start` and launch `npm run dev` in a second terminal. Open the Vite URL printed in the terminal. Vite proxies API requests to port 3000 by default. Set the same `PORT` in both terminals if using a different backend port.

## Verify

```sh
npm run check
npx playwright install chromium
npm test
```

Set `PLAYWRIGHT_CHANNEL=msedge` to run the test with an installed Microsoft Edge browser.

The suite drives the real Node.js server through the browser and never calls live AI services. Most specs share the server Playwright starts on port 4186 (and a slow-metadata server on 4187). Specs that need to restart a server, hold every illustration answer or run the Vite dev server start their own servers:

| Spec | Ports |
| --- | --- |
| metadata recovery | 4188 |
| illustration states | 4189, with its provider on 4193 |
| journey | 4195, with its provider on 4196 |
| dev remount | backend 4197, provider 4198, Vite 5197 |

Each spec can override its ports with the `PAGECANVAS_*_PORT` variables at its top. Set `PAGECANVAS_TEST_SERVER_OUTPUT=1` to see those servers' output. [Frontend verification](docs/frontend-verification.md) records the viewport, workflow, keyboard and visual review evidence.

## Minh họa với Cloudflare Workers AI

Ứng dụng gọi REST API của Workers AI từ máy chủ Node.js đang chạy tại máy của bạn. Dùng FLUX.1 schnell (`@cf/black-forest-labs/flux-1-schnell`) để tạo ảnh, và Llama 3.3 70B FP8 Fast (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`) để xét nội dung trang và tạo prompt tiếng Anh. Model văn bản hỗ trợ JSON Mode.

### Cấu hình

1. Mở Cloudflare Dashboard, chọn tài khoản rồi vào **Workers AI → Use REST API**.
2. Chọn **Create a Workers AI API Token**, kiểm tra thông tin và tạo token. Nếu tạo token tùy chỉnh, cấp quyền **Workers AI - Read** và **Workers AI - Edit** cho tài khoản bạn dùng.
3. Sao chép **Account ID** tại cùng trang.
4. Nếu chưa có `.env`, sao chép `.env.example` thành `.env`. Nếu đã có, mở tệp hiện tại và thêm hai dòng bên dưới. Tự nhập giá trị trên máy của bạn.

```dotenv
CLOUDFLARE_ACCOUNT_ID=account_id_cua_ban
CLOUDFLARE_API_TOKEN=api_token_cua_ban
```

5. Dừng máy chủ bằng Ctrl+C rồi chạy `npm start`. Lệnh này tự nạp `.env`. Truy cập [PageCanvas](http://127.0.0.1:3000).

`.env` được Git bỏ qua. `.env.example` chỉ chứa tên biến và model mặc định. Có thể dùng `CLOUDFLARE_TEXT_MODEL` để đổi model văn bản sang model hỗ trợ JSON Mode. `CLOUDFLARE_API_BASE_URL` dùng cho dịch vụ giả lập trong kiểm thử, mặc định là `https://api.cloudflare.com/client/v4`.

Workers AI Free có tổng hạn mức 10.000 Neurons mỗi ngày, dùng chung cho phân tích và tạo ảnh. Hạn mức làm mới lúc 00:00 UTC, tức 07:00 giờ Việt Nam. Khi hết hạn mức, yêu cầu tiếp theo có thể bị từ chối. Xem [giá và hạn mức](https://developers.cloudflare.com/workers-ai/platform/pricing/).

### Hành vi

Văn bản được trích từ bản PDF đã lưu trên máy chủ và gửi tới Cloudflare để xét điều kiện. Tiêu đề, số trang, đầu trang và chân trang bị loại khỏi nội dung xét. Một câu có ý nghĩa hoặc văn bản đi cùng ảnh vẫn có thể đủ điều kiện. Trang trống và trang chỉ có ảnh được bỏ qua tại máy chủ.

Mỗi bản sao PDF và số trang có tối đa một công việc tạo minh họa. Các tab dùng chung công việc. Công việc tiếp tục khi bạn chuyển trang, và ảnh được lưu trong SQLite để dùng lại khi mở trang hoặc tải lại cùng tệp. Ảnh JPEG mới và PNG đã lưu đều được phục vụ với đúng loại nội dung, kèm kiểm tra quyền sở hữu tài khoản.

Chạy một tiến trình máy chủ cho mỗi cơ sở dữ liệu SQLite. Công việc bị gián đoạn được đánh dấu thất bại sau khi khởi động lại. Trang đã thất bại từ lần cấu hình trước vẫn giữ trạng thái đó. Chọn Thử lại để thử lại trang thất bại. Chọn Tạo lại để thay ảnh đã lưu; ảnh cũ vẫn hiển thị trong khi tạo và khi thất bại, cho đến khi ảnh mới thành công.

### Kiểm thử

`npm test` dùng dịch vụ giả lập phản hồi theo định dạng Cloudflare. Kiểm thử bao gồm trang bị bỏ qua, một câu có ý nghĩa, trang có ảnh và văn bản, nhiều tab, chuyển trang khi đang tạo ảnh, phục hồi ảnh đã lưu, tải lại cùng tệp, JPEG/PNG và quyền truy cập riêng tư. Kiểm thử không gọi dịch vụ thật.

Tài liệu chính thức gồm [cấu hình REST API](https://developers.cloudflare.com/workers-ai/get-started/rest-api/), [JSON Mode](https://developers.cloudflare.com/workers-ai/features/json-mode/), [model văn bản](https://developers.cloudflare.com/workers-ai/models/llama-3.3-70b-instruct-fp8-fast/) và [FLUX.1 schnell](https://developers.cloudflare.com/workers-ai/models/flux-1-schnell/).

Chọn **Tùy chọn khác → Xóa lịch sử đọc** trên thẻ PDF hoặc trong trình đọc, rồi xác nhận, để xóa lần mở gần nhất và vị trí đọc. PDF, trạng thái lưu và ảnh minh họa được giữ lại. Nếu PDF đang mở, ứng dụng trở về thư viện; lần mở tiếp theo bắt đầu từ trang một và ghi nhận lượt đọc mới. Cập nhật từ phiên đọc cũ không thể khôi phục lịch sử đã xóa; thiết bị đó cần mở lại PDF để tiếp tục đồng bộ.

Chọn **Tùy chọn khác → Xóa PDF** và xác nhận để xóa bản sao, trạng thái lưu, lượt đọc, vị trí đọc và tất cả ảnh minh họa. Hủy xác nhận giữ nguyên dữ liệu. Tác vụ tạo ảnh hoặc cập nhật từ thiết bị cũ không thể khôi phục bản đã xóa. Tải lại cùng tệp sau khi xóa tạo bản sao mới.
