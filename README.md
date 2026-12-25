# Test Prep: hệ thống thi thử nội bộ VPET

Chạy tại <https://testprep.cdimexedu.site>. Thí sinh nhập mã thi ở trang chủ, làm
bài, rồi xem báo cáo bằng mã TIN. Trung tâm cấp mã, theo dõi buổi thi và tải kết
quả trong `/admin/`.

- Mỗi mã dùng một lần. Level 1 (A1–B1+) là đề `vpet-b1-01`, Level 2 (B1+–C2) là đề `vpet-c1-01`.
- Trắc nghiệm và điền từ được chấm khi nộp. Viết và Nói do mô hình chấm theo
  rubric (`docs/CHAM-DIEM-CHUAN.md`), thường có trong 10 phút.
- Báo cáo là kết quả thi thử nội bộ, không phải chứng chỉ.

## Các phần

| Phần | Ở đâu |
|---|---|
| Máy chủ (Express, Node 22) | `server.js`, `server/` |
| Làm bài: giờ, lượt nghe, ghi âm, nộp | `server/exam-api.js`; màn hình ở `public/prep/exam/` |
| Mã thi, TIN, báo cáo | `server/code-api.js`; màn hình ở `public/prep/ket-qua/` |
| Đề thi giữ trong bộ nhớ | `server/paper.js` |
| Chấm trắc nghiệm / chấm Viết, Nói | `server/marking.js` / `server/ai-marking-run.js` |
| Báo cáo hằng ngày, sổ lỗi | `server/ops-api.js`, `server/error-log.js` |
| Quản trị | `server/api.js`, `public/admin/` |
| Cloudflare: Worker, mở thêm máy chủ | `cloudflare/` |

Dữ liệu ở Supabase (PostgreSQL và kho file ghi âm). Máy dev dùng SQLite khi không
đặt `DATABASE_URL`.

## Chạy trên máy dev

```bash
npm ci
ADMIN_PASSWORD='mat-khau-dai-va-kho-doan' npm start
```

Mở <http://localhost:3000/admin/>, đăng nhập `admin`, vào mục Code để cấp mã.

```bash
npm run verify
```

chạy toàn bộ kiểm tra (khoảng ba phút). Bước PostgreSQL và bước trình duyệt cần
`postgres` và Chromium có sẵn trên máy.

## Đưa lên

Merge vào nhánh `claude/prep-test-platform-design-fpiuqn` là tự triển khai
(`.github/workflows/deploy-cloudflare.yml`). Máy chủ khởi động lại mất một đến hai
phút, nên chỉ merge khi không có ai đang làm bài. Việc vận hành: `docs/VAN-HANH.md`.

## Tài liệu

`docs/VAN-HANH.md` vận hành · `docs/SECURITY.md` bảo mật · `docs/SCORING.md` và
`docs/CHAM-DIEM-CHUAN.md` cách chấm · `docs/VPET-BLUEPRINT.md` và
`docs/VPET-OFFICIAL-SPEC.md` cấu trúc đề. Các file `KE-HOACH-*`, `RA-SOAT-*`,
`ROADMAP` và `BLOCKS` là ghi chép cũ, nhiều chỗ nói về phần đã bỏ.
