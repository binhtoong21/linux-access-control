# S12: Đo hiệu năng, chạy lại các ca lỗi, nhân bản máy và so với SSSD

- **Ngày thực hiện:** 2026-12-26
- **Phiên bản:** gói Agent `0.1.0-11`, máy chủ `0.1.0-12` (riêng mục 2 dựng server từ mã nguồn cùng ngày)
- **Trạng thái:** ✅ Đạt, trừ một ca có chủ đích vượt mục tiêu 1 giây (mục 1)
- **Ảnh hưởng:** NFR-P01, NFR-P02 có con số; `deployment.md` checklist Master Image mục 12

## Câu hỏi

1. Quẹt thẻ và sửa lịch có đạt mục tiêu không? Với 40 máy thì sao?
2. Các ca lỗi trước đây đo bằng script thử (S7b) có còn đúng với gói Agent hiện tại không?
3. Checklist làm sạch ảnh gốc có đủ để nhân bản hàng loạt không?
4. Ghép SSSD với thư mục người dùng thì khi mất mạng ai còn đăng nhập được?

## Mục tiêu

| Mục tiêu | Đặt khi nào |
|---|---|
| Agent trả lời trong 1 giây, desktop hiện trong 10 giây (p95) | Trước lượt đo chính thức, nhưng đã biết vài lượt lẻ khoảng 5–6 giây |
| Máy online áp dụng thay đổi trong 10 giây (p95, 40 máy) | Sau khi đã có số của một lượt đo trước đó |

Vì vậy các con số này là ngưỡng chấp nhận để phát hiện thụt lùi về sau, không phải dự đoán được kiểm chứng.

## 1. Quẹt thẻ tới desktop

vm2 (Ubuntu 22.04, 2 vCPU, VirtualBox), LightDM và GNOME thật, quẹt giả lập bằng `nfc-agent simulate-swipe`. 50 lượt nối tiếp, hai người luân phiên trên cùng tài khoản dùng chung. Mốc "desktop hiện" là lúc systemd báo GNOME Shell đã khởi động xong.

| Tình huống | Số lượt | Agent trả lời: trung vị / p95 / lớn nhất | Desktop hiện: trung vị / p95 / lớn nhất |
|---|---|---|---|
| Người trước để máy sạch | 30 | 0,17 / 0,30 / 0,30 giây | 4,8 / 5,5 / 5,8 giây |
| Người trước để lại tiến trình lờ SIGTERM, người sau quẹt 1 giây sau khi đăng xuất | 20 | 1,9 / 2,2 / 2,2 giây | 6,6 / 7,0 / **91,6** giây |

- **Ca thứ hai không đạt mục tiêu 1 giây, có chủ đích:** Agent cho tiến trình cũ 2 giây để tự thoát rồi mới diệt cưỡng bức (ADR-008).
- Lượt 91,6 giây trùng lúc máy ảo ngừng chạy (`rcu_preempt self-detected stall` trong log nhân). Bỏ lượt đó thì lớn nhất là 7,0 giây.
- **50/50 lượt không còn tiến trình nào của người trước** trong phiên người sau.

## 2. Sửa lịch tới lúc máy áp dụng

| Phép đo | Số mẫu | Trung vị | p95 | Lớn nhất |
|---|---|---|---|---|
| vm2 với máy chủ staging | 30 lần | 1,1 giây | 1,8 giây | 1,8 giây |
| 40 máy giả lập, từng máy | 30 lần × 40 máy | 2,7 giây | 3,8 giây | 4,3 giây |
| 40 máy giả lập, máy cuối cùng | 30 lần | 3,0 giây | 4,2 giây | 4,3 giây |

Server gộp thay đổi theo nhịp 2 giây nên phần lớn thời gian là chờ nhịp.

## 3. 40 máy khi có sự cố

Mỗi máy là một tiến trình chạy đúng mã Agent; đầu đọc, PAM và desktop được thay (`tools/load-test/`).

| Tình huống | Trước D-037 | Hiện tại |
|---|---|---|
| Broker chết đột ngột 2 giây, tới khi máy được gia hạn tin cậy (trung vị / lớn nhất) | 22,8 / 27,8 giây | 3,6 / 3,8 giây (320 mẫu) |
| Broker chết 60 giây | 12,7 / 12,8 giây | 12,8 / 12,8 giây (120 mẫu) |
| Gửi hết 8.000 bản ghi tồn sau khi mất mạng | 67,3 giây | 10,8 giây |

- Quyết định và ghi bền khi mất mạng: trung vị 21 ms, p95 29 ms, lớn nhất 87 ms (8.000 lần).
- 5 phút quẹt liên tục trong lúc giết ngẫu nhiên broker (3 lần), server (6 lần) và Agent (60 tiến trình): **5.356 quyết định, đủ cả trên server, không trùng.**
- Duyệt 40 máy một lượt tới khi máy có dữ liệu: trung vị 2,8 giây, lớn nhất 7,6 giây.

## 4. Ca lỗi, chạy lại bằng gói hiện tại (vm2)

| Ca | Số lần | Kết quả |
|---|---|---|
| Hết hạn tin cậy: chặn broker, chỉnh giờ máy tới trước | 1 | Sau 6 ngày vẫn vào được; sau 7 ngày 2 giờ bị từ chối `data_stale (lease_expired)`; trả mạng và giờ về thì 10 giây sau quẹt vào được |
| Hết giờ học khi đang ngồi máy | 3 | Desktop tự đóng 0,8–2,3 giây sau giờ kết thúc, không còn tiến trình nào, quẹt lại bị từ chối `out_of_schedule` |
| Khởi động lại đột ngột giữa phiên | 3 | Agent trả lời lại sau 26, 44 và 62 giây; phiên cũ thành `abandoned (workstation_rebooted)`; người khác quẹt vào được |

Ca thứ ba ghi đĩa trước khi khởi động lại, nên **không** chứng minh dữ liệu an toàn khi mất điện thật.

## 5. Nhân bản từ một ảnh gốc

Chép vm2 thành ảnh gốc, làm sạch đúng mục 12 của checklist, nhân ra 3 máy ảo và bật cùng lúc.

- 3/3 máy tự gửi yêu cầu với `machine-id` và MAC riêng, không yêu cầu nào bị gắn cờ trùng.
- Duyệt một lượt cả ba; máy cuối áp dụng dữ liệu đầu tiên khoảng 5 giây sau máy đầu.
- 3/3 máy từ chối thẻ lạ, nhận thẻ hợp lệ và mở được desktop.
- **Tên máy theo thứ tự gửi yêu cầu, không theo vị trí:** máy ảo thứ ba nhận tên `clone-02`. Tên hiện trên màn hình đăng nhập, kỹ thuật viên dán nhãn theo đó.
- **Khóa SSH của máy (`/etc/ssh/ssh_host_*`) giống nhau trên mọi bản sao**, checklist cũ chưa nhắc.

## 6. SSSD khi thư mục người dùng không liên lạc được

Container Ubuntu 22.04, SSSD 2.6.3, OpenLDAP, `cache_credentials = true`, đăng nhập bằng `pamtester`. Ba lượt, kết quả như nhau.

| Người dùng | Khi mất liên lạc | Khi liên lạc lại (đối chứng) |
|---|---|---|
| Đã từng đăng nhập ở máy này | Vào được | — |
| Chưa từng đăng nhập, máy đã biết tài khoản | **Từ chối** | Vào được |
| Máy chưa từng tra tài khoản | **Từ chối** | Vào được |

SSSD chỉ nhớ mật khẩu của người đã đăng nhập ở chính máy đó. Hệ thống này đẩy sẵn quyền của mọi người trong lịch xuống máy, nên người chưa từng dùng máy vẫn vào được khi mất mạng. Phép thử chỉ phủ LDAP với mật khẩu, không phủ Kerberos hay cấu hình khác.

## Giới hạn

- Quẹt giả lập: chưa gồm thời gian đầu đọc nhận thẻ. Cần đo thêm bằng thẻ và máy thật.
- Tất cả chạy trên một máy Windows qua mạng nội bộ của nó. Mạng phòng máy và CPU máy thật có thể khác.
- vm2 thỉnh thoảng ngừng chạy vài chục giây (có từ 2026-11-11, trước gói Agent đầu tiên). Nghi do VirtualBox chạy qua Hyper-V, chưa chứng minh.
