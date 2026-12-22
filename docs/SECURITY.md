# Rà soát bảo mật — endpoint, guard, giới hạn ghi

Tệp này là **kết quả sinh ra**, không phải ghi chép tay. Bảng ở cuối do
`scripts/security-map.mjs` đọc thẳng stack của Express mà dựng, và
`scripts/test-security.mjs` sinh lại rồi so — lệch một dòng là đỏ. Nghĩa là
thêm một endpoint mà quên guard thì `npm run verify` báo ngay, chứ không đợi
lần rà soát sau.

Đọc stack chứ không đọc mã nguồn, vì chỉ stack mới biết cái gì thực sự chạy:
`router.use('/admin', requireAdmin, csrfGuard)` bọc mọi route đăng ký **sau**
nó và không bọc ba route đăng ký trước. Đọc bằng mắt rất dễ kết luận ngược.

## 1. Header trên mọi response

Đặt một chỗ ở `server/security.js`, gắn trước mọi router trong `server.js`.
Header nào phải nhớ gắn ở từng handler là header mà handler tiếp theo sẽ quên.

| Header | Giá trị | Vì sao |
|---|---|---|
| `X-Content-Type-Options` | `nosniff` | Trình duyệt không được đoán lại kiểu nội dung |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | Không rò đường dẫn có id sang site khác |
| `Permissions-Policy` | tắt hết, trừ `microphone=(self)`, `autoplay=(self)`, `fullscreen=(self)` | Micro là thứ nền tảng thật sự dùng — phần Nói ghi âm qua MediaRecorder. Cho phép thứ không ai xin thì không còn là chính sách |
| `X-Frame-Options` | `SAMEORIGIN` | Bản dự phòng cho trình duyệt chưa đọc `frame-ancestors` |
| `Cross-Origin-Opener-Policy` | `same-origin` | Cắt tham chiếu `window.opener` |
| `Cross-Origin-Resource-Policy` | `same-origin` | Site khác không nhúng được tài nguyên của mình |
| `X-Permitted-Cross-Domain-Policies` | `none` | Chặn `crossdomain.xml` của Flash/PDF cũ |
| `Strict-Transport-Security` | `max-age=31536000; includeSubDomains` | **Chỉ khi request đã là HTTPS.** Gửi qua HTTP thì trình duyệt bỏ qua, mà gửi lúc chạy dev sẽ ghim `localhost` sang HTTPS cả năm trong trình duyệt của người phát triển |
| `Content-Security-Policy` (trang HTML) | `default-src 'self'` + nonce theo từng request | Không CDN, không eval, không inline lậu |
| `Content-Security-Policy` (`/api/*`) | `default-src 'none'; frame-ancestors 'none'; base-uri 'none'; sandbox` | Response API là dữ liệu, không bao giờ là tài liệu: không được tải gì, chạy gì, và không trang nào được nhúng nó |
| `Set-Cookie: prep_csrf` (trang HTML) | token 24 byte, `SameSite=Strict`, đọc được bằng JS | Cấp ngay khi phục vụ trang, kể cả cho khách — đó là thứ cho phép `csrfGuard` phủ được cả màn đăng nhập. Đăng nhập thành công thì xoay token mới |
| `X-Robots-Tag` (`/api/*`) | `noindex, nofollow` | Không để công cụ tìm kiếm lập chỉ mục dữ liệu API |

## 2. Giới hạn tần suất

- Trần chung: 300 lượt ghi và 1.200 lượt đọc `/api/` mỗi phút cho một phiên. Đếm
  trong bộ nhớ từng máy chủ, nên có N máy thì trần cao gấp N.
- Chống dò: 5 lần sai mật khẩu khóa 15 phút theo IP và tên đăng nhập; 30 mã thi sai
  hoặc 30 TIN sai trong 10 phút theo IP. Đếm trong database, nên khởi động lại hay
  thêm máy chủ không xóa được. Chỉ lần sai bị đếm: cả lớp ngồi chung một IP vẫn vào
  thi bình thường.

## 3. Các route ghi không cần đăng nhập

Có bốn, liệt kê kèm lý do ở `PUBLIC_WRITES` trong `scripts/security-map.mjs`: nhập mã
thi, tra TIN, đăng nhập và đăng xuất quản trị. Cả bốn đều có `csrfGuard`.

## 4. Cấu hình bắt buộc khi chạy online

Hai thiết lập dưới đây từng sai, và cả hai đều thuộc loại "nhìn thì như đã cấu
hình xong". Sửa ngày 2026-08-12, có kiểm trong `scripts/test-security.mjs`.

### 4.1 `TRUST_PROXY` — mặc định 0, không bao giờ `true`

`req.ip` là thứ mà **khoá chống dò mật khẩu** (`auth.js` `throttleKey`) và
**giới hạn ghi toàn cục** (mục 2) cùng lấy làm khoá. `server.js` từng đặt
`app.set('trust proxy', true)`, tức tin mọi `X-Forwarded-For` client gửi lên —
và thế là tắt cả hai.

Chạy thật trên máy, trước khi sửa:

```
7 lần sai mật khẩu, cùng một IP khai báo → lần 6 bị khoá 15 phút   ✔ đúng
5 lần tiếp, mỗi lần khai báo một IP khác → không lần nào bị khoá   ✘ đoán vô hạn
```

Sau khi sửa, 10 lần với 10 IP khai báo khác nhau vẫn bị khoá từ lần 6.

| `TRUST_PROXY` | Dùng khi |
|---|---|
| *không đặt* → 0 | Chạy trực tiếp, không có proxy. `req.ip` là địa chỉ socket, client không giả được |
| `1` | Cloud Run, hoặc đúng một load balancer phía trước |
| `2`… | Chuỗi proxy sâu hơn, khai đúng số tầng |

Giá trị không phải số nguyên ≥ 0 — kể cả chuỗi `"true"` — đều về 0. Thà chặn
nhầm cả proxy còn hơn tin nhầm cả thế giới.

Hệ quả kèm theo: `req.secure` cũng chỉ đi theo `X-Forwarded-Proto` trong phạm vi
`TRUST_PROXY` cho phép, nên HSTS ở mục 1 không còn bị một header giả kích hoạt.

### 4.2 Cookie `Secure` — production tự bật

Trước đây `Secure` chỉ được đặt khi `FORCE_SECURE_COOKIE=1`, nghĩa là
`NODE_ENV=production` một mình vẫn phát cookie phiên mà trình duyệt sẵn sàng gửi
qua HTTP thường. Hai công tắc cho một ý định là cách một bản deploy ra đời
không an toàn trong khi trông như đã cấu hình đủ.

Giờ: production tự bật. `FORCE_SECURE_COOKIE` còn lại như một cách ghi đè có chủ
ý theo cả hai chiều — `1` để bật cho máy dev nằm sau TLS proxy, `0` để tắt nếu
một bản production nào đó buộc phải phục vụ HTTP thường.

### 4.3 Row level security

Supabase mở schema `public` ra Internet cho ai có khóa `anon`. Máy chủ bật row level
security cho mọi bảng khi khởi động (`connectEngine` trong `server/db.js`) và không
tạo policy nào, nên đường đó không đọc được gì. Bản thân máy chủ là chủ các bảng nên
không bị ảnh hưởng.

### 4.4 Lớp xác thực thứ hai cho khu quản trị

Trước 2026-08-12, quyền chủ sở hữu với **mọi** tài khoản, đề thi và mã kích hoạt
nằm sau đúng một mật khẩu, mở ra Internet. Giờ có TOTP (RFC 6238), mặc định tắt,
bật bằng `node scripts/accounts.js totp-enable`.

Tự viết bằng `node:crypto`, không thêm dependency. Điều đó chỉ chấp nhận được vì
`scripts/test-totp.mjs` chạy **sáu vector chuẩn của RFC 6238** — trong đó có
T=20000000000, vượt 2³² giây, đúng dòng bắt lỗi bộ đếm 64-bit ghi bằng một
`writeUInt32BE`. "Nhìn thì đúng" là ý kiến; khớp với chuẩn trên đầu vào đã biết
là thứ mọi app authenticator cùng dựa vào.

Ba tính chất mà một bộ sinh mã đúng **không** tự cho không:

- **Mã đã dùng thì không dùng lại.** Một mã sống nguyên 30 giây, nên mã bị nhìn
  trộm qua vai hoặc lọt vào ảnh chụp màn hình vẫn dùng được vài giây sau. Bộ đếm
  của lần dùng gần nhất được lưu và không bao giờ nhận lại.
- **So sánh theo thời gian hằng định.** Mã chỉ có sáu chữ số; so sánh dừng sớm ở
  chữ số sai đầu tiên là phát ra một gợi ý đo được.
- **Cửa sổ lệch giờ đúng một bước mỗi bên.** Rộng hơn thì dễ chịu với đồng hồ
  lệch, và dễ chịu tương ứng với việc dò.

Mã sai bị tính vào **cùng bộ đếm khoá 15 phút** với mật khẩu sai. Nếu không thì
mật khẩu bị giới hạn tần suất còn sáu chữ số đứng sau nó thì không — trong khi
sáu chữ số chỉ là một triệu khả năng, không phải một cụm mật khẩu.

**Mã cứu hộ.** 10 mã, hiện đúng một lần, CSDL chỉ giữ hash — cùng lý do với token
phiên: CSDL rò rỉ không được phép trao ra một lối vào còn dùng được. Không có
chúng thì bật lớp thứ hai là một cách tự khoá mình khỏi nền tảng của chính mình
vĩnh viễn, và lời khuyên trung thực sẽ phải là "đừng bật".

## 5. Bài của ai là của người đó

Mỗi mã thi có một tài khoản ẩn riêng. Mọi lệnh đọc và ghi bài thi đều lọc theo tài
khoản đang đăng nhập ngay trong câu SQL; id của người khác trả về 404 như id không
tồn tại. `scripts/test-tenancy.mjs` kiểm mọi khóa `UNIQUE` và `ON CONFLICT` trên bảng
của thí sinh, `scripts/test-exam.mjs` thử mở bài của người khác.

Tra bằng TIN thì ai biết TIN đều xem được báo cáo (quyết định của trung tâm), nhưng
chỉ sau khi bài đã nộp.

## 6. Bảng endpoint, guard và giới hạn ghi

<!-- BẢNG SINH TỰ ĐỘNG — đừng sửa tay, chạy node scripts/security-doc.mjs -->

| Method | Endpoint | Guards | Write limit |
|---|---|---|---|
| GET | `/api/admin/admins` | `requireAdmin` + `csrfGuard` + `requireCap(admins.manage)` | n/a (read) |
| POST | `/api/admin/admins` | `requireAdmin` + `csrfGuard` + `requireCap(admins.manage)` | yes |
| PUT | `/api/admin/admins/:id` | `requireAdmin` + `csrfGuard` + `requireCap(admins.manage)` | yes |
| POST | `/api/admin/admins/:id/password` | `requireAdmin` + `csrfGuard` + `requireCap(admins.manage)` | yes |
| GET | `/api/admin/ai` | `requireAdmin` + `csrfGuard` + `requireCap(secrets.manage)` | n/a (read) |
| PUT | `/api/admin/ai` | `requireAdmin` + `csrfGuard` + `requireCap(secrets.manage)` | yes |
| POST | `/api/admin/ai/sweep` | `requireAdmin` + `csrfGuard` + `requireCap(marking.run)` | yes |
| POST | `/api/admin/ai/test` | `requireAdmin` + `csrfGuard` + `requireCap(secrets.manage)` | yes |
| POST | `/api/admin/attempts/:id/mark` | `requireAdmin` + `csrfGuard` + `requireCap(marking.run)` | yes |
| GET | `/api/admin/audit` | `requireAdmin` + `csrfGuard` + `requireCap(audit.read)` | n/a (read) |
| GET | `/api/admin/codes` | `requireAdmin` + `csrfGuard` + `requireCap(codes.read)` | n/a (read) |
| POST | `/api/admin/codes/:id/revoke` | `requireAdmin` + `csrfGuard` + `requireCap(codes.write)` | yes |
| POST | `/api/admin/codes/issue` | `requireAdmin` + `csrfGuard` + `requireCap(codes.write)` | yes |
| POST | `/api/admin/codes/parse-xlsx` | `requireAdmin` + `csrfGuard` + `requireCap(codes.write)` | yes |
| GET | `/api/admin/codes/results.csv` | `requireAdmin` + `requireCap(codes.read)` | n/a (read) |
| GET | `/api/admin/codes/template.xlsx` | `requireAdmin` + `requireCap(codes.read)` | n/a (read) |
| GET | `/api/admin/exam-formats` | `requireAdmin` + `csrfGuard` + `requireCap(tests.read)` | n/a (read) |
| DELETE | `/api/admin/items/:itemId` | `requireAdmin` + `csrfGuard` + `requireCap(tests.write)` | yes |
| POST | `/api/admin/login` | `csrfGuard` | yes |
| POST | `/api/admin/logout` | `csrfGuard` | yes |
| GET | `/api/admin/me` | — | n/a (read) |
| POST | `/api/admin/me` | `requireAdmin` + `csrfGuard` | yes |
| POST | `/api/admin/password` | `requireAdmin` + `csrfGuard` | yes |
| GET | `/api/admin/questions` | `requireAdmin` + `csrfGuard` + `requireCap(bank.read)` | n/a (read) |
| POST | `/api/admin/questions` | `requireAdmin` + `csrfGuard` + `requireCap(bank.write)` | yes |
| PUT | `/api/admin/questions/:id` | `requireAdmin` + `csrfGuard` + `requireCap(bank.write)` | yes |
| DELETE | `/api/admin/questions/:id/:slot(audio\|question-audio)` | `requireAdmin` + `csrfGuard` + `requireCap(bank.write)` | yes |
| GET | `/api/admin/questions/:id/:slot(audio\|question-audio)` | `requireAdmin` + `csrfGuard` + `requireCap(bank.read)` | n/a (read) |
| POST | `/api/admin/questions/:id/:slot(audio\|question-audio)` | `requireAdmin` + `csrfGuard` + `requireCap(bank.write)` | yes |
| POST | `/api/admin/questions/:id/status` | `requireAdmin` + `csrfGuard` + `requireCap(bank.publish)` | yes |
| GET | `/api/admin/questions/availability` | `requireAdmin` + `csrfGuard` + `requireCap(bank.read)` | n/a (read) |
| POST | `/api/admin/questions/bulk` | `requireAdmin` + `csrfGuard` + `requireCap(bank.write)` | yes |
| GET | `/api/admin/questions/template.csv` | `requireAdmin` + `csrfGuard` + `requireCap(bank.read)` | n/a (read) |
| GET | `/api/admin/reports` | `requireAdmin` + `csrfGuard` + `requireCap(reports.read)` | n/a (read) |
| GET | `/api/admin/reports/live` | `requireAdmin` + `csrfGuard` + `requireCap(reports.read)` | n/a (read) |
| DELETE | `/api/admin/sections/:sid` | `requireAdmin` + `csrfGuard` + `requireCap(tests.write)` | yes |
| PUT | `/api/admin/sections/:sid` | `requireAdmin` + `csrfGuard` + `requireCap(tests.write)` | yes |
| POST | `/api/admin/sections/:sid/items` | `requireAdmin` + `csrfGuard` + `requireCap(tests.write)` | yes |
| POST | `/api/admin/sections/:sid/questions` | `requireAdmin` + `csrfGuard` + `requireCap(tests.write)` | yes |
| POST | `/api/admin/sections/:sid/reshuffle` | `requireAdmin` + `csrfGuard` + `requireCap(tests.write)` | yes |
| GET | `/api/admin/settings` | `requireAdmin` + `csrfGuard` + `requireCap(reports.read)` | n/a (read) |
| PUT | `/api/admin/settings` | `requireAdmin` + `csrfGuard` + `requireCap(settings.write)` | yes |
| GET | `/api/admin/tests` | `requireAdmin` + `csrfGuard` + `requireCap(tests.read)` | n/a (read) |
| POST | `/api/admin/tests` | `requireAdmin` + `csrfGuard` + `requireCap(tests.write)` | yes |
| DELETE | `/api/admin/tests/:id` | `requireAdmin` + `csrfGuard` + `requireCap(tests.write)` | yes |
| GET | `/api/admin/tests/:id` | `requireAdmin` + `csrfGuard` + `requireCap(tests.read)` | n/a (read) |
| PUT | `/api/admin/tests/:id` | `requireAdmin` + `csrfGuard` + `requireCap(tests.write)` | yes |
| POST | `/api/admin/tests/:id/sections` | `requireAdmin` + `csrfGuard` + `requireCap(tests.write)` | yes |
| POST | `/api/admin/tests/:id/status` | `requireAdmin` + `csrfGuard` + `requireCap(tests.write)` | yes |
| POST | `/api/admin/tests/generate` | `requireAdmin` + `csrfGuard` + `requireCap(tests.write)` | yes |
| GET | `/api/admin/totp` | `requireAdmin` + `csrfGuard` | n/a (read) |
| POST | `/api/admin/totp/disable` | `requireAdmin` + `csrfGuard` | yes |
| POST | `/api/admin/totp/enable` | `requireAdmin` + `csrfGuard` | yes |
| POST | `/api/admin/totp/start` | `requireAdmin` + `csrfGuard` | yes |
| GET | `/api/attempts/:id` | `requireUser` | n/a (read) |
| PATCH | `/api/attempts/:id/answers` | `requireUser` + `csrfGuard` | yes |
| GET | `/api/attempts/:id/items/:questionId/:slot(audio\|question-audio)` | `requireUser` | n/a (read) |
| POST | `/api/attempts/:id/items/:questionId/recording` | `requireUser` + `csrfGuard` | yes |
| POST | `/api/attempts/:id/parts/:sectionId/close` | `requireUser` + `csrfGuard` | yes |
| POST | `/api/attempts/:id/parts/:sectionId/start` | `requireUser` + `csrfGuard` | yes |
| POST | `/api/attempts/:id/submit` | `requireUser` + `csrfGuard` | yes |
| GET | `/api/attempts/current` | `requireUser` | n/a (read) |
| POST | `/api/browser-error` | `requireUser` + `csrfGuard` | yes |
| GET | `/api/catalog` | — | n/a (read) |
| POST | `/api/code/enter` | `csrfGuard` | yes |
| GET | `/api/report/:tin` | — | n/a (read) |
| POST | `/api/report/lookup` | `csrfGuard` | yes |
