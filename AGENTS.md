# Quy ước cập nhật dự án

- Mỗi khi thêm, sửa hoặc bỏ tính năng, cập nhật `changelog.md` bằng tiếng Việt trong cùng lần thay đổi. Ghi thao tác sử dụng, kết quả, giới hạn và các vai trò bị ảnh hưởng.
- Đưa thay đổi chưa phát hành vào mục “Chưa phát hành”. Khi đổi phiên bản trong `manifest.json`, chuyển các mục tương ứng sang phiên bản mới, giữ lịch sử cũ và rà lại các tính năng đã gộp từ các bản trung gian.
- Trước khi hoàn tất, đối chiếu thay đổi với changelog, chạy `node --test tests/*.test.js` và `git diff --check`. Phân biệt kết quả mô phỏng với kết quả trên hệ thống thật.
