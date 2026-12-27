# S13: Phần máy chủ với quy mô một tòa nhà (400 máy)

- **Ngày thực hiện:** 2026-12-27
- **Trạng thái:** ✅ Đạt với thay đổi của một phòng; thay đổi chạm mọi máy vượt 10 giây khi trên khoảng 200 máy
- **Ảnh hưởng:** D-046

## Câu hỏi

S12 thử đủ hệ thống với 40 máy giả lập. Khi lên 10 phòng, 400 máy, server có kịp dựng và gửi dữ liệu mới không?

## Cách đo

`tools/load-test/scale.js`: server thật, PostgreSQL và Mosquitto trong Docker. Máy trạm chỉ là dòng trong CSDL; một client MQTT nhận thay cho tất cả. Đo từ lúc gửi yêu cầu lưu tới khi **máy cuối cùng** có bản mới.

Dữ liệu giữ nguyên ở mọi mức: 10 phòng, 2.000 người, 200 lớp 40 người, mỗi phòng 20 buổi một tuần. Mỗi máy giữ khoảng 300 KB.

- **Một phòng:** sửa giờ một lịch, 40 máy có bản mới.
- **Mọi máy:** khóa hoặc mở thẻ của một kỹ thuật viên được dùng mọi phòng.

## Kết quả

Trung vị / lớn nhất, giây. "Trước" là bản trước D-046 (4 lượt mỗi ô; mức 40 máy: 6 và 2 lượt). "Sau": 20 lượt cho một phòng, 7 lượt cho mọi máy.

| Số máy | Một phòng, trước | Một phòng, sau | Mọi máy, trước | Mọi máy, sau |
|---|---|---|---|---|
| 40 | 3,9 / 4,3 | 2,5 / 3,4 | 4,3 / 5,0 | 2,3 / 3,7 |
| 100 | 6,4 / 7,7 | 2,6 / 4,4 | 10,0 / 11,8 | 4,9 / 6,9 |
| 200 | 10,0 / 10,6 | 3,6 / 5,2 | 16,6 / 18,9 | 10,0 / 11,9 |
| 400 | 18,4 / 20,3 | **5,3 / 7,2** | 37,3 / 39,7 | **20,9 / 23,3** |

- **Nguyên nhân chậm trước đây:** mỗi lần có thay đổi, server đọc và giải mã lại danh sách của cả phòng cho từng máy, dù máy đó không đổi gì.
- Phần còn lại của ca "mọi máy" chủ yếu là ghi và gửi khoảng 120 MB.
- Yêu cầu lưu của admin luôn trả lời trong khoảng 0,1 giây, vì việc dựng chạy nền.
- Quẹt thẻ không nằm trong phép đo: máy tự quyết định nên không phụ thuộc số máy.

## Giới hạn

- **Không phải 400 máy thật và cũng không phải 400 Agent:** chưa thử 400 kết nối, heartbeat, nhật ký gửi lên hay đăng ký cùng lúc. Phần đó mới thử tới 40 máy (S12).
- Tất cả chạy trên một máy Windows, CSDL trong Docker. Máy chủ và mạng thật có thể khác.
- Ít lượt ở ca chậm nên chỉ đọc trung vị và lớn nhất.
