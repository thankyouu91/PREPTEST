# Vận hành

Các lệnh `npx wrangler …` chạy trong thư mục `cloudflare/`, sau khi `npm ci` và
`npx wrangler login`. Đổi biến hoặc khóa thì máy chủ khởi động lại trong vòng một
phút: làm lúc không có ai đang thi.

## 1. Bật chấm Viết và Nói

1. Khóa niêm phong. Máy chủ dùng nó để cất các khóa API. Tạo một chuỗi:

   ```bash
   openssl rand -base64 32
   ```

   Lưu vào trình quản lý mật khẩu, rồi đặt lên Cloudflare:

   ```bash
   npx wrangler secret put TOKEN_ENCRYPTION_KEY
   ```

   Mất chuỗi này thì phải nhập lại các khóa API. Bài thi và điểm không bị ảnh hưởng.
2. Vào `/admin/quan-tri/`, dán khóa Claude (chấm điểm) và khóa OpenAI (chép lời
   phần Nói), bấm kiểm tra kết nối.
3. Trang Báo cáo phải ghi "Ổn" ở cả Viết và Nói.

So sánh hai mô hình trên cùng bài làm: `node scripts/model-compare.mjs`.

## 2. Chi phí và trần gọi mô hình

Một bài tốn khoảng 37 lượt gọi, chừng 0,12 USD. `AI_CALLS_PER_DAY` trong
`cloudflare/wrangler.jsonc` là 40.000 lượt mỗi 24 giờ, tức khoảng 1.080 bài hay
125 USD. Hết trần thì bài nằm chờ và được chấm tiếp khi có lượt, không mất bài.

Tốc độ phụ thuộc bậc tài khoản Claude. Ở bậc đầu (1.000 lượt mỗi phút) 500 bài nộp
cùng lúc có điểm trong khoảng 10 phút. Bậc cao hơn thì tăng `MAX_MARKERS` trong
`cloudflare/src/index.js`.

## 3. Đông người thi

Worker đếm mỗi phút và tự mở thêm máy:

| Loại | Mở khi | Nhiều nhất | Tự tắt |
|---|---|---|---|
| Máy chủ thi `app-ne-1…3` | cứ 150 người đang trong một phần thi | 3, cộng máy chính | 5 phút sau khi hết cần |
| Máy chấm `marker-0…3` | hơn 15 bài chờ chấm | 4 | 5 phút sau khi hết bài |

Máy mới mất khoảng một phút để chạy. Trước buổi thi trên 600 người, cho vào phòng
thành vài đợt cách nhau vài phút. Khi có bốn máy chủ, chỗ nghẽn còn lại là số kết
nối tới database: tăng Pool Size trong Supabase, Database, Connection pooling.

## 4. Báo cáo hằng ngày

Trang `/admin/` có bảng bảy ngày gần nhất: số người vào thi, nộp, đủ điểm, bài chấm
lâu nhất, bài chấm trễ quá 10 phút và số lỗi. Bên dưới là từng loại lỗi:

- Máy chủ báo lỗi: xem chi tiết bằng `npx wrangler tail vpet-prep`.
- Trả lời quá 3 giây: máy chủ hoặc database đang quá tải.
- Chấm điểm: thường là hết tiền, sai khóa hoặc quá tốc độ ở Claude hay OpenAI.
- Máy thí sinh: micro bị chặn, mất mạng, không phát được âm thanh.
- Máy chủ khởi động: bình thường sau khi triển khai; bất thường nếu giữa buổi thi.

Mã thi và TIN không được ghi vào sổ lỗi. Sổ giữ 90 ngày.

## 5. Tài khoản quản trị

Ba cấp: chủ sở hữu, quản lý, giáo viên; quyền từng cấp ở `server/roles.js`. Tạo và
khóa tài khoản trong `/admin/quan-tri/`. Khi không ai đăng nhập được, chạy từ máy có
mã nguồn, với chuỗi kết nối lấy ở Supabase:

```bash
DATABASE_URL='postgres://…' node scripts/accounts.js reset-admin
```

Lệnh `totp-enable` trong cùng script bật mã sáu số cho một tài khoản.

## 6. Database

Supabase tự sao lưu mỗi ngày (gói Pro); khôi phục ở Database, Backups. Bảng của một
database trống do lệnh này tạo, chạy thử trước khi thêm `-- --yes`:

```bash
PG_URL='postgres://…' npm run pg:migrate
```

Máy chủ tự bật row level security cho mọi bảng khi khởi động. Đừng tắt: Supabase mở
schema `public` ra Internet cho ai có khóa `anon`.

### Đưa câu hỏi mới lên

Triển khai code **không** mang câu hỏi mới vào Supabase. Bản nào đổi ngân hàng câu
hỏi thì chạy lệnh dưới **trước khi triển khai**, lúc **không có ai đang thi**. Lần
đầu chỉ in ra những gì sẽ đổi:

```bash
DATABASE_URL='postgres://…' npm run pg:bank
```

Đọc thấy đúng thì ghi thật (một giao dịch, lỗi là không ghi gì):

```bash
DATABASE_URL='postgres://…' npm run pg:bank -- --yes
```

Phần nào đã có người thi thì phần cũ chuyển sang một đề lưu trữ cùng bài làm, để
điểm và báo cáo cũ giữ nguyên. Bản ghi âm được gắn khi server khởi động lại.
