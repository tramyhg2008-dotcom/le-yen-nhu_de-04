# Chợ Việt Số — bản tích hợp lõi chuẩn

Bản này được tạo từ `chovietso-vercel-fixed (4).zip` và bổ sung lõi `chovietso-core.mjs` cùng luồng nạp/đối soát mới. Giao diện và các luồng cũ (đăng nhập, phân quyền, phân tích hiện tại, biểu đồ, lưu lần chạy) được giữ lại.

## Các thay đổi

- `lib/chovietso-core.mjs`: đặt nguyên lõi xử lý được cung cấp, dùng ESM (`.mjs`) nên không xung đột với `api/index.js` đang dùng CommonJS.
- `integration.js`: module frontend mới, nạp CSV chuẩn, kiểm tra schema, tạo Set danh mục và Map chỉ tiêu/ngữ cảnh, làm sạch giao dịch, đối soát, tổng hợp events, KPI, Q3/2025–Q4/2025, replay và tải CSV cách ly/trùng.
- `index.html`: thêm Mục 5 trong mục lục, không thay các mục 1–4 và không đổi luồng đăng nhập cũ.
- `test/verify.mjs`: đặt verify đúng đường dẫn import `../lib/chovietso-core.mjs`, dùng `path.join` nên không bắt buộc dấu `/` cuối thư mục dữ liệu, kiểm tra số chuẩn và trả exit code khác 0 khi thất bại.
- `package.json`: thêm `npm run verify -- ./data/`.
- `api/index.js`, `vercel.json`, `tools/hash-password.js`, `demo/`: giữ nguyên. API hiện tại chỉ xử lý xác thực/lưu dữ liệu; module phân tích chuẩn chạy trong trình duyệt.

## Cách dùng trên website

1. Triển khai thư mục dự án này lên Vercel như dự án cũ.
2. Đăng nhập như trước.
3. Kéo xuống Mục 5 **Phân tích theo bộ dữ liệu chuẩn Chợ Việt Số**.
4. Chọn bộ CSV có tên chính xác:
   - Bắt buộc: `source_A.csv`, `source_B.csv`, `units.csv`, `items.csv`, `parties.csv`, `targets.csv`, `context.csv`.
   - Tuỳ chọn: `events.csv`, `replay_batch.csv`, `manifest.json`.
5. Nhấn **Kiểm tra và phân tích**. Nếu schema sai hoặc thiếu tệp bắt buộc, giao diện báo lỗi và giữ nguyên kết quả chuẩn gần nhất; không ghi đè dữ liệu cũ.
6. Nếu có `events.csv`, các sự kiện được gom theo `record_id` trước khi gắn kết quả tổng hợp vào giao dịch. Giao dịch không có sự kiện có `event_count=0`, `event_score_mean` là `null`.
7. Nếu có `replay_batch.csv`, nhấn **Nạp replay vào bản sao trạng thái**. Replay không được cộng vào KPI lịch sử. Có thể nạp lại để kiểm tra tính ổn định.
8. Nếu có `manifest.json`, nhấn **Kiểm tra manifest**. Trình duyệt băm SHA-256 trực tiếp từ `ArrayBuffer` gốc của từng tệp, đồng thời kiểm tra số dòng.
9. Có thể tải `quarantine.csv` và `duplicates.csv` từ kết quả.

## Chạy verify.mjs

Cần Node.js 18 trở lên. Đặt dữ liệu CSV cùng `manifest.json` trong thư mục `data/` ở gốc dự án, sau đó chạy:

```bash
npm run verify
```

Hoặc chỉ định thư mục dữ liệu khác:

```bash
node test/verify.mjs ./duong-dan-toi-thu-muc-csv/
```

Script sẽ in đối soát, KPI, Q3→Q4, events, replay, manifest và so sánh với số chuẩn ở `INTEGRATION.md`. Kết thúc bằng `VERIFY PASSED`; nếu thiếu file hoặc sai số, schema, manifest hay replay thì thoát với mã lỗi 1.

**Lưu ý:** hai ZIP được cung cấp không chứa bộ CSV thực tế hoặc `manifest.json`; do đó không thể chạy kiểm thử dữ liệu đầu-cuối ngay trong gói này. Hãy cung cấp/đặt bộ dữ liệu theo hướng dẫn trước khi chạy verify.

## Quy tắc nghiệp vụ được áp dụng

- `COMPLETED`, `CANCELLED`, `RETURNED`; channel `APP`, `WEB`, `SOCIAL`.
- Doanh thu chỉ tính đơn `COMPLETED`: `ROUND_HALF_UP(quantity × unit_price × (1 − discount_rate))`; giá vốn là `unit_cost` theo đơn vị, chi phí bằng `quantity × unit_cost`.
- Chỉ tiêu cộng ở cấp cặp tháng–vùng, không nhân theo số giao dịch. Mẫu số bằng 0 hiển thị `NA` kèm ghi chú.
- So sánh Q3/2025 (07–09) với Q4/2025 (10–12), chênh lệch Q4 − Q3.
- `promo_index` là chỉ số bối cảnh 0–10, không phải tỷ lệ giảm giá; `standard_price` không được dùng để điền giá thiếu.
- `CONFIG.std = 'ddof=1'` là quy ước cần ghi rõ khi hiển thị thống kê độ lệch chuẩn. Tương quan chỉ dùng giao dịch `COMPLETED` có đủ hai giá trị và cần công bố số cặp hợp lệ.
- LLM/Agent chỉ diễn giải; không dùng LLM để tính tổng hoặc tự tạo số liệu.

## Giới hạn được giữ rõ

Bộ `chovietso-core.mjs` không xuất hàm tạo prompt Agent và website hiện tại không có endpoint LLM riêng trong `api/index.js`. Vì vậy, bản tích hợp này đưa các kết quả định lượng chuẩn lên giao diện và không giả lập một tích hợp LLM mới. Nếu bổ sung Agent sau này, hãy truyền `CONFIG` cùng `reconciliation`/KPI đã tính vào ngữ cảnh; mọi số phải lấy từ lõi xử lý.
