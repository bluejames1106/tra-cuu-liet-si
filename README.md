# Hệ Thống Tra Cứu Thông Tin Liệt Sĩ Phước An

Hệ thống tra cứu và quản lý hồ sơ liệt sĩ Phước An, hỗ trợ tìm kiếm liệt sĩ thờ tự trong đền thờ và ngoài mộ phần nghĩa trang.

---

## Đường Dẫn Hệ Thống & Biểu Mẫu

* **Trang web chính thức:** [Tra cứu Liệt sĩ Phước An](https://tinyurl.com/tra-cuu-liet-si-phuoc-an)
* **Nhập thông tin liệt sĩ trong đền thờ:** [Form Đền Thờ](https://tinyurl.com/lietsi-dentho)
* **Nhập thông tin liệt sĩ ngoài mộ phần:** [Form Mộ Phần](https://tinyurl.com/lietsi-mophan)

---

## Công Nghệ Sử Dụng (Tech Stack)

* **Backend:** Node.js, Express.js
* **Database:** PostgreSQL (Hỗ trợ truy vấn SQL tìm kiếm không dấu / Accentless Search)
* **Frontend:** HTML5, CSS3, JavaScript (Vanilla JS / Fetch API)

---

## Cấu Trúc Dự Án (Project Structure)

```text
.
├── public/                     # Tài nguyên tĩnh & giao diện client
│   ├── trangchu.html           # Trang chủ tra cứu
│   ├── trangchu.css            # Style giao diện trang chủ
│   ├── trangchu.js             # Logic xử lý tìm kiếm và điều hướng
│   │
│   ├── temple.html             # Cấu hình trang tra cứu liệt sĩ trong đền thờ
│   ├── temple.js               # Logic tra cứu danh sách liệt sĩ đền thờ
│   ├── temple_detail.html      # Trang chi tiết hồ sơ liệt sĩ trong đền thờ
│   ├── temple_detail.js        # Logic tải thông tin chi tiết liệt sĩ đền thờ
│   │
│   ├── detail.html             # Cấu hình trang tra cứu liệt sĩ ngoài mộ phần
│   ├── index.html              # Cấu hình trang tra cứu danh sách liệt sĩ ngoài mộ phần
│   ├── dashboard.js            # Logic xử lý bảng điều khiển & thống kê
│   ├── detail.js               # Logic lấy và hiển thị chi tiết hồ sơ ở mộ phần
|   |
│   ├── dashboard.css           # Style chung cho giao diện các trang trừ trang chủ
│   ├── error.html              # Trang hiển thị thông báo lỗi hệ thống
│   └── [images]                # Hình ảnh đồ họa (nghiatrang.jpg, dentholietsi.jpg, hoasen.jpg,...)
│
├── server.js                   # Entry point backend: Cấu hình Express, API Routes & kết nối CSDL PostgreSQL
├── data-sync.js                # Nhập CSV và đồng bộ hai bảng PostgreSQL
├── package.json                # Quản lý các gói phụ thuộc (Dependencies) & Scripts
└── package-lock.json           # Khóa phiên bản phụ thuộc
```

## Kết nối PostgreSQL

Máy chủ kết nối PostgreSQL qua TLS và xác minh chứng chỉ máy chủ. Dùng hostname
khớp với chứng chỉ trong `DATABASE_URL`.

Nếu PostgreSQL dùng CA riêng, đặt `DATABASE_CA` thành nội dung chứng chỉ CA dạng
PEM. Biến này chấp nhận xuống dòng thật hoặc ký tự `\n` được lưu dưới dạng văn bản.
Cũng có thể chỉ đến tệp CA qua tham số `sslrootcert` trong `DATABASE_URL`.
Khi cấu hình cả hai, `DATABASE_CA` được ưu tiên. Nếu cả hai để trống, ứng dụng dùng
kho CA mặc định của Node.js.

## Đồng bộ dữ liệu

Máy chủ tự đồng bộ khi khởi động. Để gọi đồng bộ từ xa, đặt biến môi trường
`SYNC_TOKEN` trên máy chủ và gửi cùng giá trị qua header `Authorization: Bearer <token>`
khi gọi `POST /api/sync-webhook` hoặc `GET /api/sync-data`.
Nếu Google Sheets hoặc PostgreSQL gặp lỗi trong lúc đồng bộ, hệ thống tiếp tục dùng
dữ liệu đã lưu trước đó.

Nếu một tab đền thờ từng có hồ sơ nhưng CSV mới chỉ còn tiêu đề hoặc không còn tên
liệt sĩ, hệ thống dừng cả lượt đồng bộ và ghi ID tab vào nhật ký. Số hồ sơ của từng
tab được ghi lại sau một lượt đồng bộ thành công. Trong lần đầu nâng cấp, hệ thống
chỉ chấp nhận tab trống khi việc đồng bộ không xóa hồ sơ đền thờ đang lưu.

Liên kết hồ sơ giữ cùng ID khi đổi thứ tự dòng hoặc đánh lại số thứ tự. Có thể thêm
cột **Mã hồ sơ** vào Sheet mộ phần hoặc các tab đền thờ. Dùng mã duy nhất trong từng
danh sách và giữ nguyên mã khi sửa hồ sơ. Nếu bổ sung mã cho hồ sơ đã có, đồng bộ
mã trước khi sửa các trường nhận diện.

Khi Sheet chưa có mã, hệ thống đối chiếu họ tên, thông tin cá nhân và các trường vị
trí hiện có. Nếu sửa các trường nhận diện mà chưa gắn mã, hệ thống có thể cấp một
ID mới và liên kết cũ sẽ ngừng mở. Hồ sơ đã rút khỏi Sheet cũng ngừng mở và ID của
hồ sơ đó được giữ lại để có thể khôi phục khi hồ sơ xuất hiện trở lại.

Để tra cứu theo Khu/Lô, thêm và điền cột **Khu/Lô** vào hàng tiêu đề của Sheet mộ phần.
Cũng có thể dùng hai cột **Khu** và **Lô**. Giữ nguyên thứ tự các cột hiện có và chạy đồng bộ
sau khi cập nhật. Các hồ sơ chưa có giá trị Khu/Lô vẫn tra cứu được theo tên, hàng hoặc số mộ.

## Giới hạn truy cập API

API cho phép tối đa 15 yêu cầu mỗi giây cho mỗi địa chỉ IP. Khi có proxy, đặt
biến môi trường `TRUST_PROXY` thành danh sách IP hoặc CIDR của các proxy tin cậy,
phân cách bằng dấu phẩy. Ví dụ `TRUST_PROXY=127.0.0.1,::1` cho proxy chạy cùng máy.
Proxy ở biên phải ghi đè `X-Forwarded-For` bằng thông tin kết nối mà nó xác nhận.
Khi để trống `TRUST_PROXY`, ứng dụng lấy IP của kết nối trực tiếp.
