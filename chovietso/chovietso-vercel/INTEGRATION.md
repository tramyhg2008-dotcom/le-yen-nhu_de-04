# Hướng dẫn tích hợp — Data Analytics Agent · Chợ Việt Số

> Tin nhắn gốc chưa kèm mã nguồn `chovietso-vercel` (chỉ có dòng giữ chỗ), nên bản này gồm **lõi xử lý đã kiểm thử** + **các bước thay thế** để bạn gắn vào web mà không đổi giao diện/điều hướng. Nếu dán `index.html`/`app.js`/`api/*.js`, mình sẽ sửa trực tiếp vào đúng chỗ.

## 1. Số đối soát chuẩn (đã chạy trên dữ liệu thật, khớp cả Python và JS)

| Mục | Giá trị |
|---|---|
| raw (A 24.000 + B 24.480) | 48.480 |
| sạch / cách ly / trùng | 45.120 / 2.880 / 480 (cân: 48.480 = 45.120 + 2.880 + 480) |
| Lý do cách ly (mỗi lý do 480 dòng, không chồng) | thiếu `zone_id` (B), `product_id`=UNKNOWN, `unit_price`="not_available", `discount_rate`=1.2, `quantity`=0, ngày sai (vd. 2025-02-30) |
| Tổng doanh thu 2025 | 44.863.962.495 VNĐ |
| Lợi nhuận gộp / biên | 14.944.993.459 / 33,31% |
| GT hoàn tất bình quân | 1.126.527,6 VNĐ (39.825 đơn COMPLETED) |
| Tỷ lệ hủy | 6,65% (3.001 / 45.120) |
| Chỉ tiêu 2025 / hoàn thành | 46.540.283.629 / 96,40% |
| Q3 → Q4 | 11.267.885.569 → 11.473.567.745 (+205.682.176; +1,83%) |
| Replay | 1.050 dòng, 0 cách ly; 1.000 mới + 50 trùng cùng nội dung; nạp 2 lần cho cùng kết quả (DT 1.053.531.303) |
| events | 72.210 dòng; 33.842 giao dịch sạch có sự kiện, còn lại `event_count=0`, `event_score_mean` trống |

## 2. Giá trị mặc định cần đồng bộ trên giao diện (`CONFIG` trong `lib/chovietso-core.mjs`)

- **Ánh xạ cột**: source_A dùng tên chuẩn; source_B thêm tiền tố `src_`. Ô ánh xạ mặc định: `record_id, record_date, zone_id, product_id, buyer_id, channel, quantity, unit_price, unit_cost, discount_rate, status, delivery_days`.
- **Trạng thái**: hoàn tất = `COMPLETED`, hủy = `CANCELLED`, trả = `RETURNED` (chuẩn hóa chữ hoa — source_B có `completed/cancelled/returned` chữ thường). Kênh: `APP, WEB, SOCIAL`.
- **Cột giá vốn**: `unit_cost` (giá vốn **đơn vị**; chi phí = `quantity × unit_cost`, chỉ tính với COMPLETED).
- **Doanh thu**: `round_half_up(quantity × unit_price × (1 − discount_rate))`, chỉ COMPLETED; CANCELLED/RETURNED = 0 (không trừ lần hai). Đơn vị VNĐ, chưa VAT.
- **Năm so sánh**: Q3/2025 (07–09) vs Q4/2025 (10–12), chênh lệch = Q4 − Q3.
- **Chỉ tiêu**: `targets.csv` (`month, zone_id, revenue_target`), 360 dòng, chỉ 2025. **Đơn vị**: `units.csv` 30 vùng `U001–U030`, `region ∈ {BAC, TRUNG, NAM}`. Hoàn thành chỉ tiêu = `SUM(r)/SUM(target)` cùng cấp tháng–vùng.
- **Ngày**: chỉ `YYYY-MM-DD` hoặc `DD/MM/YYYY`.

## 3. Các bước áp dụng

1. Chép `lib/chovietso-core.mjs` vào dự án (vd. `lib/`), dùng được ở frontend (`<script type="module">`) và API route Vercel.
2. Tìm trong code web các chỗ cứng: `grep -rniE "completed|hoàn tất|cancel|hủy|cost|giá vốn|2024|2025|Q3|Q4|target|chỉ tiêu"` rồi thay bằng `CONFIG.status`, `CONFIG.defaultColumnMap`, `CONFIG.compare`…
3. **Luồng nạp**: với mỗi tệp tải lên gọi `cleanTransactions([{name,text}…], {units,items,parties})`.
   - `ok:false` ⇒ **hiện `errors` và dừng**, giữ kết quả hợp lệ trước đó (đúng Mục 4.8 của từ điển).
   - Hiển thị `reconciliation` (raw = sạch + cách ly + trùng) và bảng `quarantine` (có `reason`, `source_file`, `source_row`); cho tải `quarantine.csv`, `duplicates.csv`.
   - `warnings` (cột thừa, trùng mã nhưng khác nội dung) hiện dạng cảnh báo vàng.
4. **Danh mục**: nạp `units/items/parties` thành `Set` khóa trước; `targets`, `context` thành `Map` khóa `YYYY-MM|zone_id`; gọi `checkSchema(tên, header)` cho từng bảng.
5. **events**: `aggregateEvents(text, new Set(clean.map(r=>r.record_id)))` rồi gộp theo `record_id` **trước** khi nối.
6. **KPI/so sánh**: `kpis(clean, targets, filter)`, `compareQuarters(clean, 'zone_id' | 'channel' …)`. Mẫu số 0 trả `{value:null, note}` — hiển thị "NA" kèm lời giải thích, không hiển thị 0.
7. **replay_batch.csv**: nạp riêng, dùng `applyReplay(history, replay)`; **không** cộng vào KPI lịch sử. Hiện ghi chú "01/2026 chưa có chỉ tiêu/events".
8. **Agent/LLM**: chỉ để diễn giải; mọi con số lấy từ các hàm trên (từ điển cấm dùng LLM tính tổng). Đưa `CONFIG` + `reconciliation` vào system prompt làm ngữ cảnh.
9. Kiểm tra: `node test/verify.mjs ./duong-dan-toi-thu-muc-csv/` — phải ra đúng bảng ở Mục 1.

## 4. Lưu ý

- `verifyManifest` băm chuỗi UTF-8; trên trình duyệt hãy băm trực tiếp `ArrayBuffer` của tệp gốc để chắc chắn khớp SHA-256.
- Ghi rõ quy ước độ lệch chuẩn (`CONFIG.std = 'ddof=1'`) khi hiển thị thống kê; tương quan chỉ dùng giao dịch COMPLETED có đủ cả hai giá trị và công bố số cặp hợp lệ.
- `promo_index` là chỉ số bối cảnh 0–10, không phải tỷ lệ giảm giá; `standard_price` không dùng để bù giá thiếu.
