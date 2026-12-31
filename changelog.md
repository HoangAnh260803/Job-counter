# Lịch sử thay đổi Data Annotation Assistant

Các mốc dưới đây dựa trên lịch sử Git, bắt đầu từ 1.4.3. Các bản 1.5.1–1.5.3 dùng tên bản cập nhật trong Git vì manifest vẫn ghi 1.5.0. Không có bản ghi riêng cho 1.5.4.

## Chưa phát hành

- Gán nhãn gửi đồng thời tối đa 3 yêu cầu cho cùng Task ID sau một lần nhấn “Nhận”. Nền tảng quyết định Batch ID được cấp. Có thể dừng trước khi gửi.
- **Xét duyệt (审核员) và kiểm tra chất lượng (质检员, QC1)** nhận trực tiếp qua API. Tài khoản xét duyệt chuyển từ thao tác trên giao diện sang đọc lô chờ xem xét. Tiện ích lọc theo Task ID và vai trò, loại Batch ID trùng, bỏ qua lô bị khóa, đã có người nhận hoặc cần chọn nhiệm vụ con. Lô có nhiệm vụ con cần xử lý trên trang.
- Nhập số lượng hoặc chọn “Nhận tối đa” rồi nhấn “Nhận”. Tiện ích gửi đồng thời một yêu cầu cho mỗi lô QC đủ điều kiện trong phạm vi đã chọn. Nếu có đủ 10 lô và chọn 10, cả 10 yêu cầu được khởi tạo cùng lúc. Chỉ có thể nhấn “Dừng” trước khi gửi. Thời gian xử lý và số lô được cấp phụ thuộc vào trình duyệt và máy chủ.
- Nhận diện phiên khi “Lô 2D của tôi” tải danh sách trong khung con cùng nguồn. Ô nhập Task ID hiển thị trạng thái sẵn sàng của API QC trên trang này.
- Khi API QC trả thành công nhưng không có dữ liệu, tiện ích đối chiếu với “Lô 2D của tôi” theo vai trò bằng các truy vấn song song, mỗi truy vấn tối đa 10 mã. Tiện ích hiển thị Batch ID khi có tối đa 10 lô được xác nhận. Phiên tải trước bị hết hạn được loại bỏ để lần bấm “Nhận” không dùng lại kết quả rỗng.
- Đếm các lô đã được xác nhận dù một yêu cầu khác trong lượt nhận thất bại. Không tự gửi lại khi chưa rõ kết quả.
- Chuẩn bị trang tra cứu khi mở ô nhận job. Bỏ quét video trong trang danh sách lô và giảm thời gian chờ khung phụ. Hiển thị thời gian từ lúc nhấn “Nhận” đến khi có kết quả.

## 1.5.5 — 30/12/2026

### Thay đổi trong bản 1.5.5

- Tìm Job nhận nhiều Task ID cách nhau bằng khoảng trắng, ví dụ `17915 17916 17917`. Vẫn hỗ trợ dấu phẩy và dấu chấm phẩy.
- Cập nhật ví dụ trong ô nhập và số phiên bản trong manifest.

### Tính năng gộp từ các bản trung gian sau 1.5.0

- **Đánh dấu không hợp lệ nhanh** bằng cách nhấn trực tiếp dòng cảnh báo đỏ. Không cần nút xác nhận riêng. Di chuột lên dòng này để xem lý do sắp lưu.
- Tiện ích chuyển “Toàn bộ hợp lệ” sang “Toàn bộ không hợp lệ”, chọn “Khác”, điền lý do và nhấn “Lưu” trong hộp thoại. Không nhấn “Gửi” bài.
- Tự điền `Map speed limit problem` khi Map Limit bằng 0 trên cao tốc, `No navigation` khi mất điều hướng ở đô thị và `Autonomous driving data` khi gặp Auto Drive.
- Kiểm tra lại trang, lỗi và nội dung ô nhập trước khi lưu. Chặn bấm lặp trong lúc xử lý và cho phép bôi đen cảnh báo để sao chép.
- Đầu xe và Bên hông tự tắt Measure Distance nếu không tìm đủ xe hoặc điểm đo bị che. Bỏ hướng dẫn chọn điểm thủ công.
- Chỉ sao chép ảnh 2D khi đo và giải phóng bộ đệm sau khi đọc, tránh thay đổi cấu hình WebGL của trình xem.

## 1.5.3 — 30/12/2026

- Bỏ ghi đè WebGL trên toàn bộ trình xem. Khi đo khoảng cách, tiện ích chụp bản sao 2D lúc khung hình được vẽ lại và giải phóng bộ đệm sau khi đọc.

## 1.5.2 — 30/12/2026

- Nhấn trực tiếp vào cảnh báo “Không hợp lệ” để chuyển trạng thái toàn bộ lô, chọn “Khác”, điền lý do rồi nhấn “Lưu” trong hộp thoại.
- Dừng nếu lỗi hoặc trang làm việc thay đổi, hoặc ô lý do đã có nội dung khác.

| Điều kiện | Lý do |
| --- | --- |
| Map Limit bằng 0 trên cao tốc | Map speed limit problem |
| Mất điều hướng ở đô thị | No navigation |
| Auto Drive | Autonomous driving data |

## 1.5.1 — 30/12/2026

- Đầu xe và Bên hông tự tắt thước khi không nhận diện đủ xe hoặc điểm đo bị che.
- Rút gọn thông báo khi nhận diện thất bại thành “Chưa nhận diện đủ xe.”

## 1.5.0 — 29/12/2026

- Cho phép chọn và sao chép văn bản trên trang và trong bảng tiện ích.
- Giữ dấu âm của gia tốc. Cảnh báo “Quá nhanh” hoặc “Phanh gấp” khi gia tốc liên tục ≥ 4 hoặc ≤ −4 m/s² trong hơn 2 giây.
- Khi cần, mở rộng danh sách lô QC trong khung nền lên 200 dòng mỗi trang.
- Không cộng dồn thời gian gia tốc giữa hai đoạn video, khi tua, tạm dừng, thiếu dữ liệu hoặc đổi chiều gia tốc.

## 1.4.3 — 28/12/2026

### Bảng điều khiển và sổ tay

- Kéo, thu gọn, ẩn hoặc hiện bảng bằng phím H. Có thể đổi phím tắt. Tiện ích ghi nhớ vị trí và các lựa chọn kiểm tra, bỏ qua phím tắt khi nhập văn bản.
- Tra cứu sổ tay Việt–Trung theo mục và lọc nội dung trong mục đang mở.

### Tìm Job và thống kê lô

- Tra cứu nhiều Task ID, xem số job theo trạng thái, mở chi tiết các tài khoản đang gán nhãn, QC1 và QC2 cùng số lượng từng tài khoản.
- Hiện “Đọc job” cạnh Lô ID trên bảng. Mở “Chi tiết” một lần để tiện ích nhận biết cách tra cứu số job, lưu kết quả và hiển thị lại trên từng dòng.
- Tra cứu nhiều Lô ID trong cửa sổ tiện ích và sao chép thống kê dạng CSV gồm Lô ID, số job, nguồn và thời điểm cập nhật.

### Nhận Job

- Nhập một Task ID gồm 4–8 chữ số. Chọn “Nhận số lượng” hoặc “Nhận tối đa”, theo dõi tiến độ và dừng nhận. Tài khoản gán nhãn nhận tối đa 3 job.
- Bản cập nhật cùng ngày xác minh phiên gán nhãn qua “Lô 2D của tôi”. QC1 chọn nhiều lô bằng “Thu thập lô” hoặc nhận từng dòng khi không có thao tác thu thập. Bỏ qua lô không thể chọn và dừng khi không xác minh được kết quả.

### Kiểm tra video và đo khoảng cách

- Đọc tốc độ, Map Limit, gia tốc, điều hướng và chế độ lái. Cảnh báo Auto Drive, mất điều hướng ở đô thị và Map Limit bằng 0 trên cao tốc.
- Phân loại tốc độ chậm, bình thường hoặc nhanh theo loại đường và điều kiện. Cao tốc dùng Map Limit. Đô thị dùng 40/50/60 km/h theo số làn, giảm xuống 30/35/40 km/h khi có nguy cơ. Có ngưỡng riêng khi mưa hoặc đường ướt.
- Cảnh báo nghi trôi xe khi tốc độ từ 0 tăng lên dưới 10 km/h rồi về 0. Cho phép bỏ cảnh báo sau khi kiểm tra.
- Khi video tạm dừng, chọn “Đầu xe” hoặc “Bên hông” để tìm xe gần nhất theo hướng đo và đặt điểm trên thân xe bằng thước 2D trong trình xem 3D.
