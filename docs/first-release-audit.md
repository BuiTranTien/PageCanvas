# Đối chiếu first release — 2026-11-07

## Phạm vi và bằng chứng

Đã đọc #1–#12, toàn bộ mô tả và bình luận; ADR 0001–0003; server.js, illustrations.js, public/reader.js, public/index.html, public/style.css và các bài kiểm thử. Không dùng trạng thái đóng của issue con làm bằng chứng hoàn thành.

Ứng dụng tại http://127.0.0.1:3000 trả HTTP 200 cho trang chính và reader.js, có thao tác Xóa PDF. Node 22.20.0; cấu hình account/token Cloudflare có mặt (không ghi giá trị). Máy chủ đã chạy trước cuộc kiểm tra; chưa xác minh tiến trình đó đã nạp đúng mọi thay đổi server mới nhất. Không dừng máy chủ hoặc xóa dữ liệu thật.

npm run check pass. Lượt baseline: 8/8 Playwright Edge pass. Bộ kiểm thử dùng SQLite trong bộ nhớ và Cloudflare giả lập; chưa chứng minh lưu qua khởi động lại, độ chính xác mô hình thật, hoặc hoạt động trên máy/điện thoại khác. Không có bước typecheck TypeScript riêng vì dự án JavaScript.

## Từng acceptance criterion của issue con

| Issue / tiêu chí | Implementation | Bằng chứng / giới hạn |
|---|---|---|
| #6.1: A signed-in reader can upload, reopen and navigate a PDF. | server.js: xác thực/owner; reader.js: upload/open/render | Đã triển khai; kiểm thử reader.spec.js pass ở baseline. |
| #6.2: A separate account cannot list or open the copy. | server.js: xác thực/owner; reader.js: upload/open/render | Đã triển khai; kiểm thử reader.spec.js pass ở baseline. |
| #7.1: Opening an unsaved PDF records a visit. | reading_activity, syncActivity, moved_at | Đã triển khai; kiểm thử reader.spec.js pass ở baseline. |
| #7.2: Last-opened time and reading position sync across sessions. | reading_activity, syncActivity, moved_at | Đã triển khai; kiểm thử reader.spec.js pass ở baseline. |
| #7.3: Newer reading activity wins even when it moves backward. | reading_activity, syncActivity, moved_at | Đã triển khai; kiểm thử reader.spec.js pass ở baseline. |
| #8.1: Save and unsave sync across devices. Removing a save preserves the copy and its reading history and illustrations. | saved_pdfs, digest theo owner, refreshCopies | Baseline xác minh copy/history và đồng bộ khi refresh. Bổ sung kiểm tra giữ nguyên bytes ảnh sau bỏ lưu trong đợt audit. |
| #8.2: An account-local byte-identical upload opens the existing copy and retains its save status, reading position and any illustrations, subject to normal visit recording. | saved_pdfs, digest theo owner, refreshCopies | Đã triển khai; kiểm thử reader.spec.js pass ở baseline. |
| #8.3: Changed bytes create a separate copy. | saved_pdfs, digest theo owner, refreshCopies | Đã triển khai; kiểm thử reader.spec.js pass ở baseline. |
| #9.1: Evaluate extracted page text, ignoring headings, page numbers, headers and footers. A concrete scene, character or idea qualifies, including one meaningful sentence and mixed text and images. | illustrations.js: pageContent/classify/open/generate; showIllustration | Prompt và dữ liệu layout đáp ứng thiết kế; giả lập kiểm tra đường đi. Độ chính xác loại tiêu đề/header/footer cần PDF thật + Cloudflare thật. |
| #9.2: Blank, image-only and headings-only pages remain readable and display “Trang này không có đủ văn bản để tạo minh họa” without Retry. | illustrations.js: pageContent/classify/open/generate; showIllustration | Đã triển khai; kiểm thử illustrations.spec.js pass ở baseline. |
| #9.3: Opening an eligible page without an illustration starts one job across tabs using saved page content at startup. Show progress and continue after navigation away. | illustrations.js: pageContent/classify/open/generate; showIllustration | Đã triển khai; kiểm thử illustrations.spec.js pass ở baseline. |
| #9.4: Success saves one illustration per page, displays it when the page is open and shows it immediately on return. | illustrations.js: pageContent/classify/open/generate; showIllustration | Đã triển khai; kiểm thử illustrations.spec.js pass ở baseline. |
| #10.1: A failed attempt waits for Retry. Reopening alone does not restart it. | retry, giữ image, nút Retry/Tạo lại | Đã triển khai; kiểm thử illustrations.spec.js pass ở baseline. |
| #10.2: Regeneration keeps the old image visible through progress and failure. Success replaces it. | retry, giữ image, nút Retry/Tạo lại | Đã triển khai; kiểm thử illustrations.spec.js pass ở baseline. |
| #10.3: Exercise initial and replacement failure and success through the reader with controlled generation outcomes. | retry, giữ image, nút Retry/Tạo lại | Đã triển khai; kiểm thử illustrations.spec.js pass ở baseline. |
| #11.1: Clearing removes last-opened time and position while retaining the PDF, save status and illustrations. | clear-history, history_version, resetCopyView | Đã triển khai; kiểm thử reader.spec.js pass ở baseline. |
| #11.2: Reopening starts on page one and records a new visit. | clear-history, history_version, resetCopyView | Đã triển khai; kiểm thử reader.spec.js pass ở baseline. |
| #11.3: Stale activity from a reconnecting device cannot restore cleared history. | clear-history, history_version, resetCopyView | Đã triển khai; kiểm thử reader.spec.js pass ở baseline. |
| #12.1: Confirmation explicitly names the illustrations. | delete, ON DELETE CASCADE, UUID mới; generate chỉ UPDATE | Đã triển khai; kiểm thử reader.spec.js pass ở baseline. |
| #12.2: Deletion removes the PDF, save status, visits, position and illustrations. | delete, ON DELETE CASCADE, UUID mới; generate chỉ UPDATE | Đã triển khai; kiểm thử reader.spec.js pass ở baseline. |
| #12.3: Stale updates and late generation cannot restore the deleted copy or attach to a fresh copy. | delete, ON DELETE CASCADE, UUID mới; generate chỉ UPDATE | Đã triển khai; kiểm thử reader.spec.js pass ở baseline. |
| #12.4: Deliberately re-uploading the same bytes creates a fresh copy. | delete, ON DELETE CASCADE, UUID mới; generate chỉ UPDATE | Đã triển khai; kiểm thử reader.spec.js pass ở baseline. |

## 28 user stories của #5

| Story | Đối chiếu |
|---|---|
| 1. As a reader, I want to sign in, so that my library is private. | Đã có implementation; xem #6. |
| 2. As a reader, I want to upload a PDF with selectable text, so that I can read it in PageCanvas. | Đã có implementation; xem #6. |
| 3. As a reader, I want to navigate PDF pages, so that I can read at my own pace. | Đã có implementation; xem #6. |
| 4. As a reader, I want an eligible page to start generating an illustration when I open it, so that I can get a visual companion without taking an extra action. | Đã có implementation; xem #9. |
| 5. As a reader, I want a meaningful sentence to qualify on its own, so that short passages can be illustrated. | Đã có implementation; xem #9 — cần xác nhận mô hình thật. |
| 6. As a reader, I want pages with meaningful text and images to qualify, so that existing images don’t prevent illustration. | Đã có implementation; xem #9 — cần xác nhận mô hình thật. |
| 7. As a reader, I want to keep reading a skipped page and see why it was skipped, so that I can continue through the PDF. | Đã có implementation; xem #9. |
| 8. As a reader, I want to see generation progress, so that I know work is underway. | Đã có implementation; xem #9. |
| 9. As a reader, I want generation to continue after I move on, so that the illustration is available when I return. | Đã có implementation; xem #9. |
| 10. As a reader, I want multiple tabs to share the same generation job for a page, so that I get one saved illustration. | Đã có implementation; xem #9. |
| 11. As a reader, I want an illustration to appear alongside the open page when it is ready, so that I can view it in context. | Đã có implementation; xem #9. |
| 12. As a reader, I want an existing illustration to appear immediately on return, so that I can keep reading. | Đã có implementation; xem #9. |
| 13. As a reader, I want to regenerate an illustration on request, so that I can replace the saved image. | Đã có implementation; xem #10. |
| 14. As a reader, I want the current image to remain visible while a replacement is attempted, so that I can keep using it. | Đã có implementation; xem #10. |
| 15. As a reader, I want to retry a failed generation or replacement, so that I can recover from a failure. | Đã có implementation; xem #10. |
| 16. As a reader, I want to explicitly save a PDF, so that I can find it in my saved list on another device. | Đã có implementation; xem #8. |
| 17. As a reader, I want visits to be recorded for unsaved PDFs, so that I can resume reading them too. | Đã có implementation; xem #7. |
| 18. As a reader, I want my last-opened time and position to sync, so that I can resume across devices. | Đã có implementation; xem #7. |
| 19. As a reader, I want my latest reading activity to win even when I moved backward, so that resuming reflects where I actually stopped. | Đã có implementation; xem #7. |
| 20. As a reader, I want to remove a save independently, so that I can curate my saved list. | Đã có implementation; xem #8. |
| 21. As a reader, I want to clear reading history independently, so that I can reset my position while keeping the PDF and illustrations. | Đã có implementation; xem #11. |
| 22. As a reader, I want to restart on page one after clearing history, so that I can read the PDF afresh. | Đã có implementation; xem #11. |
| 23. As a reader, I want a byte-identical upload to open my existing copy, so that its saved state and illustrations carry over. | Đã có implementation; xem #8. |
| 24. As a reader, I want changed file contents to create a separate copy, so that I can keep distinct versions. | Đã có implementation; xem #8. |
| 25. As a reader, I want deletion confirmation to name the illustrations, so that I understand what I’m removing. | Đã có implementation; xem #12. |
| 26. As a reader, I want deletion to remove the entire copy and its associated state, so that I can remove it from my account. | Đã có implementation; xem #12. |
| 27. As a reader, I want stale activity from reconnecting devices to respect clears and deletes, so that removed data stays removed. | Đã có implementation; xem #11/#12. |
| 28. As a reader, I want a deliberate upload after deletion to start fresh, so that I can read the same file again. | Đã có implementation; xem #12. |

## Tích hợp và hạn chế

- Các kiểm thử đi qua tài khoản → upload → điều hướng → lưu/bỏ lưu → mở lại/duplicate → xóa lịch sử → xóa → tải mới. Có hai phiên cùng tài khoản và tài khoản khác.
- Lịch sử xóa dùng phiên bản máy chủ; xóa PDF dùng UUID không tái sử dụng và foreign key cascade; kết quả tạo ảnh muộn chỉ cập nhật UUID cũ.
- Đồng bộ thư viện thực hiện khi tải lại/mở thư viện; không có cập nhật trực tiếp giữa thiết bị đang mở. README đã nêu hành vi này trong các báo cáo issue trước.
- Chỉ hỗ trợ một tiến trình máy chủ cho mỗi SQLite. Job bị gián đoạn chuyển failed khi khởi động; phải Retry. Không có quota riêng/queue giới hạn concurrency ở ứng dụng.
- Chưa có bằng chứng kiểm thử tự động lưu qua restart với SQLite trên đĩa. Đây là khoảng trống xác minh, không phải kết luận mất dữ liệu.
- Không phát hiện lỗi chức năng tái hiện được trong audit. Kiểm tra nghi ngờ MIME của decoder đã pass nên không sửa code theo suy đoán.

## Kiểm thử thủ công trước khi nghiệm thu #5

Dùng PDF thử riêng, không xóa tài liệu cần giữ. Khởi động lại máy chủ do bạn quản lý bằng npm start để chắc chắn nạp code mới.

1. Mở http://127.0.0.1:3000; đăng nhập và tải PDF có văn bản chọn được. Thử các trang: trống; chỉ ảnh; chỉ tiêu đề/header/footer; một câu mô tả cảnh; văn bản cùng ảnh. Ba loại đầu phải bị bỏ qua, hai loại sau phải có minh họa phù hợp.
2. Khi tạo ảnh, sang trang khác rồi quay lại. Mở cùng trang ở tab thứ hai. Ảnh hoàn tất phải được giữ; tải lại trang không tự tạo ảnh mới.
3. Chọn Tạo lại: ảnh cũ giữ nguyên trong lúc chờ. Khi dịch vụ thật lỗi, ảnh cũ còn và có Retry; mở lại không tự chạy. Không cần cố gây lỗi dịch vụ thật: nhánh lỗi đã được kiểm tra bằng giả lập.
4. Lưu PDF, sang trang khác. Đăng nhập cùng tài khoản ở trình duyệt khác, mở lại: có mục đã lưu, đúng vị trí và ảnh. Bỏ lưu rồi tải lại: PDF, ảnh và lịch sử còn.
5. Xóa lịch sử: PDF và mục đã lưu còn, thời gian biến mất; mở lại từ trang 1 có lượt đọc mới.
6. Hủy xóa PDF: mọi dữ liệu còn. Xác nhận xóa: hộp xác nhận nhắc ảnh minh họa, PDF biến mất. Tải lại cùng bytes phải có URL mới, chưa lưu và bắt đầu trang 1.
7. Với một PDF thử còn giữ, dừng/khởi động lại máy chủ. Đăng nhập lại và kiểm tra save, vị trí, ảnh còn. Không mở đồng thời hai máy chủ cùng DB.
8. Xem trên cửa sổ hẹp/điện thoại nếu đó là thiết bị dự kiến dùng; kiểm tra chữ PDF, chuyển trang và ảnh.

## Quyết định về issue cha

#1 có đích là một spec có thể triển khai, không phải chứng nhận phát hành. #5 cùng ADR và các quyết định provider/storage trong code đã tạo spec triển khai được. Tuy nhiên phần operational policy trong #1 vẫn để mở; nên cập nhật quyết định hiện hữu và ghi rõ phần vận hành chưa nghiệm thu trước khi đóng.
#5 đã có implementation cho toàn bộ user stories. Giữ mở tới khi có xác nhận kiểm thử thủ công với PDF thật, đặc biệt phân loại trang, ảnh, thiết bị khác và dữ liệu qua restart. Không gắn ready-for-human (nhãn này dành cho việc cần con người triển khai).

## Công việc lớn đề xuất nếu cần phát hành cho nhiều người

Đề xuất: “Define and enforce first-release generation limits and operational recovery”. AC: (1) thống nhất số job đồng thời và quota theo tài khoản; (2) hiển thị trạng thái chờ/hết hạn mức bằng tiếng Việt; (3) xác minh retry và phục hồi qua restart không mất ảnh cũ; (4) kiểm thử nhiều tài khoản và job đang chạy; (5) ghi rõ mô hình triển khai một tiến trình, backup/restore SQLite và giới hạn hỗ trợ. Đây là quyết định vận hành đang mở trong #1, chưa tự suy ra là blocker của bản dùng cá nhân.

## Kết quả kiểm tra bổ sung

9/9 bài Playwright Edge pass (khoảng 1 phút 10 giây), gồm decoder MIME và giữ nguyên ảnh qua bỏ lưu. npm run check pass. Chưa chạy Cloudflare thật trong audit này.
