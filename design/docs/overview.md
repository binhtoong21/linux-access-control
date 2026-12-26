# Tổng quan thiết kế

> Bản tóm lược để nắm hệ thống trong khoảng 10 phút. Chi tiết và lý do nằm ở các tài liệu được dẫn. Chỗ nào khác với [decisions.md](decisions.md) thì decisions.md đúng.

## 1. Bài toán

Phòng máy dùng chung thường đăng nhập bằng một mật khẩu chung: không biết ai đã ngồi máy nào, không giới hạn được theo lịch, đổi mật khẩu thì phải báo cho cả lớp. Hệ thống thay việc đó bằng một lần quẹt thẻ, với ba yêu cầu:

- **Đúng người, đúng chỗ, đúng giờ:** quyền vào máy lấy từ lịch, gán người hoặc nhóm vào máy hoặc phòng theo khung giờ lặp.
- **Mất mạng vẫn dùng được:** máy chủ hỏng không làm cả phòng nghỉ học.
- **Tra lại được:** mỗi lần quẹt đều có bản ghi, kể cả lúc mất mạng.

Quy mô nhắm tới khoảng 40 máy, một phòng hoặc vài phòng, một người quản trị. Hệ thống là cổng vào máy, không quản lý dữ liệu người dùng để lại trên máy.

## 2. Ý tưởng chính

**Máy tự quyết định, máy chủ chuẩn bị sẵn dữ liệu.** Máy chủ tính trước cho từng máy: ai, thẻ nào, lịch nào liên quan. Bản dữ liệu đó (*snapshot*) được ký và đẩy xuống máy. Khi quẹt thẻ, Agent trên máy tra ngay tại chỗ, không hỏi máy chủ.

Đổi lại, thay đổi trên máy chủ không tới được máy đang mất mạng. Vì vậy dữ liệu có **thời hạn tin cậy 7 ngày**, gia hạn mỗi khi máy liên lạc được và đang giữ bản mới nhất. Quá hạn thì máy từ chối mọi thẻ; kỹ thuật viên vẫn vào được bằng mật khẩu. Hệ quả cần biết: thẻ vừa khóa vẫn vào được máy *đang mất mạng* tối đa 7 ngày. Xem [ADR-001](06-architecture/decisions/ADR-001-xac-thuc-o-edge-va-lease.md), D-040.

## 3. Các thành phần

| Nơi | Thành phần | Việc |
|---|---|---|
| Máy trạm | **Agent** (Python, chạy nền quyền root) | Đọc thẻ, quyết định, ghi nhật ký, theo dõi và kết thúc phiên, đồng bộ |
| | **Greeter** (GTK) | Màn hình đăng nhập: báo trạng thái, kết quả, ô mật khẩu dự phòng |
| | **`pam_nfc.so`** (C) | Hỏi Agent "có cho không" khi LightDM mở phiên |
| | `edge.db` (SQLite) | Snapshot, phiên, nhật ký chờ gửi |
| Máy chủ | **Server** (NestJS) và PostgreSQL | Người dùng, thẻ, lịch, máy; dựng snapshot; nhận nhật ký |
| | **Mosquitto** (MQTT 5) | Chuyển bản tin, chỉ nhận máy có chứng chỉ |
| | **Dashboard** (React) | Quản trị |

Sơ đồ: [containers.md](06-architecture/containers.md), [components.md](06-architecture/components.md).

## 4. Một lần quẹt thẻ

1. Đầu đọc báo có thẻ. Agent đọc UID và tính mã so khớp bằng khóa riêng của máy.
2. Agent kiểm tra lần lượt: dữ liệu còn hạn tin cậy, thẻ và người dùng còn hiệu lực, có lịch khớp giờ này, có tài khoản máy phù hợp. Sai ở đâu thì từ chối với lý do ở đó (CR-001, [business-rules.md](02-requirements/business-rules.md)).
3. Agent **ghi quyết định xuống đĩa trước**, rồi mới trả lời. Ghi không được thì không cho vào.
4. Được vào: Agent dọn hết tiến trình của người trước, báo greeter; LightDM hỏi `pam_nfc.so`; desktop mở dưới một tài khoản dùng chung như `student`.
5. Hết giờ theo lịch, Agent báo trước 5 phút rồi đóng phiên.

Quẹt lại thẻ của mình khi đang ngồi máy thì chỉ xem hoặc gia hạn giờ. Thẻ người khác khi máy đang có người thì bị từ chối. Xem [swipe-login.md](05-behavior/sequences/swipe-login.md), [ADR-008](06-architecture/decisions/ADR-008-vong-doi-phien-va-teardown-da-pha.md).

## 5. Đồng bộ và nhật ký

- **Xuống:** admin sửa lịch → máy chủ gộp thay đổi theo nhịp 2 giây → dựng lại snapshot cho máy nào có nội dung đổi → đẩy qua MQTT → máy kiểm chữ ký rồi thay nguyên tử. Luôn gửi bản đầy đủ, không gửi phần chênh: máy lỡ một bản thì bản sau bù đủ.
- **Lên:** nhật ký nằm trong hàng đợi trên máy, gửi theo lô, chỉ xóa khi máy chủ xác nhận đúng lô đó. Bản ghi lỗi được để riêng cho admin xem, không chặn các bản ghi sau.
- **Online hay offline:** máy gửi nhịp 30 giây một lần, im 90 giây thì coi là offline.

Xem [events.md](08-api/events.md), [ADR-002](06-architecture/decisions/ADR-002-giao-thuc-mqtt-va-dinh-danh-may-tram.md), [ADR-003](06-architecture/decisions/ADR-003-luu-tru-cuc-bo-va-xac-thuc-snapshot.md).

## 6. Thêm và bớt máy

Cài một máy mẫu, nhân bản ra các máy. Mỗi máy tự sinh khóa ở lần bật đầu tiên và gửi yêu cầu; admin duyệt trên Dashboard thì máy nhận chứng chỉ riêng. Bỏ một máy là thu hồi chứng chỉ của nó. Xem [deployment.md](11-operations/deployment.md).

## 7. Bảo mật: chống gì và không chống gì

| Chống được | Không chống |
|---|---|
| Dùng máy ngoài giờ, ngoài phòng được phép | **Thẻ bị sao chép:** UID thẻ là thông tin đọc được, không phải bí mật |
| Người trước để chương trình chạy tiếp vào phiên người sau | Cho mượn thẻ: nhật ký ghi *chủ thẻ*, không chứng minh ai ngồi máy |
| Máy lạ tham gia hệ thống, máy này đọc dữ liệu máy khác | Người có quyền root trên máy trạm |
| Sửa snapshot hoặc nhật ký trên đường truyền | Người tháo ổ đĩa; cần mật khẩu BIOS, GRUB và khóa thùng máy |
| Lộ UID thẻ khi mất bản sao lưu CSDL mà không mất khóa | Tệp và cấu hình người trước để lại trong home dùng chung (có tùy chọn trả cấu hình về mẫu, D-042) |

Xem [threat-model.md](09-security/threat-model.md).

## 8. Đã đo được gì

Quẹt tới desktop: trung vị 4,8 giây. Sửa lịch tới khi 40 máy giả lập áp dụng: chậm nhất 4,3 giây. 5.356 quyết định trong lúc giết ngẫu nhiên các tiến trình: không mất, không trùng. Chưa đo trên máy thật và mạng phòng máy. Số liệu, cách đo và giới hạn: [S12](../../spike-results/s12-measurements.md).

## 9. Chưa làm

- **Khuôn mặt** làm bước xác thực thêm (FR-006), **thẻ có mật mã** như DESFire (ADR-007, phương án 4). Cả hai chèn vào luồng ở mục 4.
- Lấy lịch từ hệ thống đào tạo; hiện nhập tay hoặc nhập danh sách bằng CSV.
- Gửi cảnh báo ra ngoài Dashboard; nhiều vai trò quản trị.
