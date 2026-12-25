# 📋 Use Cases

> 10 use case ở mức tóm tắt. Tương tác chi tiết giữa Actor và hệ thống nằm ở 05-behavior.

## Use Case Index

| ID | Tên | Actor | Context chính | Priority | Status |
|----|-----|-------|---------------|----------|--------|
| UC-001 | Quẹt thẻ được vào | End User | Edge | High | Draft |
| UC-002 | Quẹt thẻ bị từ chối | End User | Edge | High | Draft |
| UC-003 | Admin quản lý lịch | Admin | Scheduling | High | Draft |
| UC-004 | PC nhận dữ liệu mới | Server, Agent | Distribution → Edge | High | Draft |
| UC-005 | Mất kết nối server | Agent | Edge | High | Draft |
| UC-006 | Hết giờ, tự đăng xuất | Agent | Edge | High | Draft |
| UC-007 | Đăng ký máy mới | Admin, IT, Agent | Device → Edge | High | Draft |
| UC-008 | Xem trạng thái máy | Admin | Operations | High | Draft |
| UC-009 | Admin quản lý danh tính | Admin | Identity | High | Draft |
| UC-010 | Admin xem nhật ký | Admin | Operations | High | Draft |

## Use Case Diagram

```mermaid
flowchart LR
    EndUser([End User]) --> UC001[UC-001 Quẹt thẻ được vào]
    EndUser --> UC002[UC-002 Quẹt thẻ bị từ chối]
    Admin([Admin]) --> UC003[UC-003 Quản lý lịch]
    Admin --> UC007[UC-007 Đăng ký máy mới]
    Admin --> UC008[UC-008 Xem trạng thái máy]
    Admin --> UC009[UC-009 Quản lý danh tính]
    Admin --> UC010[UC-010 Xem nhật ký]
    IT([IT]) --> UC007
    Server([Server]) --> UC004[UC-004 PC nhận dữ liệu mới]
    Agent([Agent]) --> UC004
    Agent --> UC005[UC-005 Mất kết nối server]
    Agent --> UC006[UC-006 Hết giờ tự đăng xuất]
    Agent --> UC007
```

---

## UC-001: Quẹt thẻ được vào
**Mô tả:** User quẹt thẻ hợp lệ trong khung giờ được phép và vào được máy.

**Tiền điều kiện:** PC đã đăng ký; snapshot còn trong thời hạn tin cậy, đồng hồ không lệch; màn hình login đang chờ quẹt.

**Luồng chính:**
1. User quẹt thẻ; Agent đọc và chuẩn hóa UID.
2. Agent đánh giá cục bộ theo CR-001 → `granted`, xác định duy nhất target profile (`os_username`) kèm hạn phiên; ghi bền vững cùng lúc bản ghi nhật ký vào AuditOutbox và LocalSession `pending` trước khi trả quyết định (BR-007b, D-005).
3. Màn hình login báo thành công.
4. Agent hoàn tất đăng nhập hệ điều hành vào profile dùng chung (`os_username`) qua PAM (cách ánh xạ: 06).
5. Khi phiên OS đã mở, Agent chuyển LocalSession sang `active` (gắn với `user_id` và `os_username`) và phát `SessionStarted` vào AuditOutbox.

**Nhánh:**
- AF-1 Máy còn phiên cũ: nếu cùng user thì không ngắt phiên, ghi nhận `noop(already_active)`, gia hạn nếu lịch hiện tại cho hạn muộn hơn (D-033) và gửi D-Bus notify hạn hiện tại; nếu khác user khi máy đang ở Greeter hoặc phiên cũ đã hết hạn ca học, ghi nhận `granted`, ghi Write-Ahead vào DB trước rồi mới teardown phiên cũ (`abandoned(superseded)`); nếu khác user khi Desktop đang active và còn hạn, từ chối với lý do `workstation_busy` (BR-008, P1-1).
- AF-2 Mất kết nối server: vẫn chạy bình thường, sự kiện nằm trong outbox.
- EF-1 Đăng nhập OS không hoàn tất sau `granted`: không mở phiên, màn hình báo lỗi. Bản ghi vẫn ghi `granted` (kết quả quyết định), liên kết phiên qua `entry_id`.

**Hậu điều kiện:** đúng một bản ghi nhật ký cho lần quẹt; tối đa một phiên active trên máy.

**Truy vết:** FR-001, 002, 007, 010, 063, 070; BR-001, 005, 007, 008, 009, 020; CR-001.

## UC-002: Quẹt thẻ bị từ chối
**Mô tả:** User quẹt thẻ nhưng không đủ điều kiện vào, và thấy lý do cụ thể.

**Tiền điều kiện:** như UC-001.

**Luồng chính:**
1. User quẹt thẻ; Agent đánh giá cục bộ → `denied` với một trong các lý do: `unknown_card`, `card_disabled`, `user_inactive`, `no_schedule`, `out_of_schedule`, `data_stale` (kèm chi tiết `lease_expired`, `clock_invalid` hoặc `no_data`), `workstation_busy`, `ambiguous_profile`, `profile_disabled`, `profile_not_found` (hoặc `noop` kèm lý do `already_active` nếu cùng user đang active).
2. Màn hình hiển thị lý do.
3. Agent ghi một bản ghi nhật ký; không mở phiên.

**Nhánh:**
- AF-1 `data_stale`: màn hình hướng dẫn dùng đường dự phòng (FR-011).
- EF-1 Đọc thẻ lỗi (lỗi đầu đọc, UID không hợp lệ): outcome `error`, vẫn ghi nhật ký.

**Hậu điều kiện:** đúng một bản ghi nhật ký; không có phiên mới.

**Notes:** `unknown_card` dùng chung cho thẻ lạ, thẻ mới đăng ký chưa đồng bộ và thẻ của người không có lịch ở máy này, vì PC không phân biệt được. Màn hình chỉ nói thẻ không dùng được trên máy này; Server bổ sung chủ thẻ vào nhật ký (D-038).

**Truy vết:** FR-003, 010, 011, 070; BR-002, 003, 006; CR-001.

## UC-003: Admin quản lý lịch
**Mô tả:** Admin tạo, sửa, bật/tắt, xóa Schedule (ai, ở đâu, khi nào, và cấu hình `target_os_username` tùy chọn) và thay đổi được phân phối xuống các máy bị ảnh hưởng.

**Tiền điều kiện:** Admin đã đăng nhập dashboard.

**Luồng chính:**
1. Admin thao tác trên Schedule (chọn User/Group, Zone/Workstation, khung giờ và `target_os_username` nếu muốn chỉ định profile cụ thể).
2. Server kiểm tra hợp lệ (VR-003 đến 005) và lưu.
3. Distribution xác định các máy bị ảnh hưởng, dựng snapshot phiên bản mới chứa `target_os_username` cho từng máy, ghi `desired_version`, phát `SnapshotPublished`. Agent tại từng máy trạm sẽ tự động resolve profile theo allowlist cục bộ (P2-1).

**Nhánh:**
- EF-1 Dữ liệu không hợp lệ: báo lỗi, không lưu.
- AF-1 Máy đang offline: nhận khi kết nối lại (UC-004).

**Hậu điều kiện:** admin thấy máy nào chưa nhận bản mới (FR-054).

**Truy vết:** FR-020 đến 023, 050, 051, 054; BR-010, 011, 016; XINV-005.

## UC-004: PC nhận dữ liệu mới
**Mô tả:** Agent nhận snapshot từ server, chuyển sang bản mới và báo lại phiên bản đang dùng.

**Kích hoạt:** server phát snapshot mới, hoặc máy online/kết nối lại (FR-053).

**Luồng chính:**
1. Agent nhận snapshot qua MQTT.
2. Kiểm tra hợp lệ và phiên bản lớn hơn bản đang dùng.
3. Lưu và chuyển sang bản mới nguyên tử; làm mới thời hạn tin cậy.
4. Gửi `SnapshotApplied`; server cập nhật `acked_version`.

**Nhánh:**
- EF-1 Bản hỏng hoặc cũ hơn: giữ bản đang dùng.
- AF-1 Đang có phiên chạy: phiên không bị ảnh hưởng, thay đổi chỉ áp dụng cho lần quẹt sau (BR-010).

**Truy vết:** FR-052 đến 054; BR-006, 010, 011; INV-011.

## UC-005: Mất kết nối server
**Mô tả:** PC tiếp tục hoạt động theo dữ liệu cục bộ khi mất server, và đồng bộ lại khi có mạng.

**Kích hoạt:** Agent mất kênh MQTT.

**Luồng chính:**
1. Agent tự kết nối lại liên tục (FR-057).
2. Trong thời hạn tin cậy: quẹt thẻ vẫn quyết định bình thường (UC-001/002); nhật ký và sự kiện phiên dồn vào outbox.
3. Khi kết nối lại: gửi Hello (`boot_id`, `snapshot_version`, số mục outbox chờ); server xác nhận gia hạn thời hạn tin cậy (nếu máy cập nhật) hoặc gửi snapshot mới nhất (nếu máy tụt lại); sau đó đẩy outbox theo lô (server loại trùng theo `entry_id`).
4. Phía server: bỏ lỡ quá số heartbeat quy định thì đánh dấu offline; có heartbeat lại thì online.

**Nhánh:**
- AF-1 Quá thời hạn tin cậy: mọi lần quẹt bị `data_stale`, màn hình hướng dẫn dùng đường dự phòng.
- AF-2 Máy khởi động lại trong lúc mất kết nối: khi kết nối lại, `boot_id` khác → server chuyển các Session `active` của máy sang `abandoned` (XINV-008).

**Truy vết:** FR-055, 057, 060, 061, 071; BR-006, 007, 019; XINV-008; NFR-A01 đến A04.

## UC-006: Hết giờ, tự đăng xuất
**Mô tả:** Agent kết thúc phiên đúng hạn mà không cần server.

**Tiền điều kiện:** có LocalSession `active` với `expires_at`.

**Luồng chính:**
1. Agent cảnh báo trước hạn.
2. Chạm `expires_at`: đăng xuất OS, đóng phiên `schedule_expired`.
3. Phát `SessionEnded` (nằm trong outbox nếu đang offline).

**Nhánh:**
- AF-1 User tự đăng xuất trước hạn: đóng phiên `user_logout`.
- AF-2 Cần thêm giờ: Admin kéo dài lịch, máy nhận snapshot mới, user quẹt lại trước hạn cũ → phiên được gia hạn, cảnh báo đặt lại theo hạn mới, bản ghi `noop` mang `detail = extended`, Server kéo dài hạn của Session (BR-008a, D-033). Sau khi phiên đã kết thúc thì quẹt lại để mở phiên mới (BR-009).
- AF-3 Lịch bị sửa hoặc tắt giữa chừng: tự nó không đổi hạn phiên đang chạy, không bao giờ rút ngắn phiên (BR-010).
- AF-4 Thời hạn tin cậy hết trong lúc có phiên: phiên vẫn chạy đến hạn phiên (BR-006).
- AF-5 Khung giờ liền kề trong ngày: các khung giờ của các Schedule khớp nối nhau không hở trong cùng một ngày được gộp thành chuỗi liên tục, phiên kéo dài hết chuỗi nhưng không vượt thời điểm quẹt cộng hạn phiên tối đa. Không hỗ trợ ca qua nửa đêm (D-011).

**Truy vết:** FR-005, 008, 063; BR-006, 008, 009, 010; INV-015; D-011, D-033.

## UC-007: Đăng ký máy mới
**Mô tả:** Một PC cài Agent được đăng ký vào hệ thống và nhận cấu hình/snapshot đầu tiên. Phương thức duy nhất: Tự động (Zero-Touch via Master Image), mọi yêu cầu do Admin duyệt (D-014).

**Luồng chính (Phương thức Zero-Touch Auto-Enrollment - D-010):**
1. Kỹ thuật viên bung Master Image sạch (đã xóa `/etc/machine-id` và định danh của Agent, giữ chứng chỉ CA của server) ra các máy phòng lab.
2. Bật nguồn máy trạm lần đầu: systemd tự sinh `machine-id` mới; Agent tự sinh Ed25519 Keypair và gửi yêu cầu đăng ký (`hostname`, `mac_address`, `machine_id`, `public_key`) lên Server.
3. Server lưu bản ghi `EnrollmentRequest` ở trạng thái `pending`.
4. Admin mở Web Dashboard, thấy danh sách máy trạm chờ duyệt (kèm hostname/MAC để nhận diện), chọn phòng máy (Zone) và bấm **Phê duyệt** (từng máy hoặc "Duyệt tất cả" cho Zone; đối chiếu số máy vừa clone).
5. Server cấp chứng chỉ Client Certificate mTLS chính thức (`CN = workstation_id`) và khóa so khớp `K_m` (ADR-007). Agent lưu bền vững vào `/var/lib/nfc-agent/identity/` (`0600 root:root`), kết nối MQTT và nhận snapshot đầu tiên.

**Nhánh:**
- EF-1 Admin từ chối yêu cầu: máy giữ trạng thái chưa đăng ký, quẹt thẻ bị `data_stale(no_data)`; kỹ thuật viên kiểm tra máy rồi chạy `sudo nfc-agent reenroll` để gửi lại yêu cầu (AF-4).
- AF-2 MAC hoặc `machine_id` đã có trong hệ thống (cài lại máy / clone lại), hoặc trùng một yêu cầu khác đang chờ: Server tạo `EnrollmentRequest` ở trạng thái `pending` và cảnh báo trùng (`duplicate_mac_detected = true`) trên Dashboard (P1-4, D-010); máy trạm cũ đang chạy vẫn giữ nguyên quyền và snapshot/lease. Admin chỉ chọn **cài lại máy đó** hoặc **từ chối** (D-014). Khi duyệt cài lại, hệ thống cập nhật máy trạm tại chỗ, thu hồi chứng chỉ cũ ở broker, tăng `key_version` của máy để quay vòng `K_m` (ADR-007) và cấp Client Certificate mới.
- EF-2 Mất gói trả lời khi tải credential: Agent tải lại bằng cùng mã; mã chỉ hết hiệu lực sau khi máy kết nối broker lần đầu thành công (D-014).
- AF-3 Chưa nhận snapshot đầu: quẹt thẻ bị `data_stale` đến khi nhận.
- AF-4 Bật lại máy đã bị vô hiệu hóa, hoặc định danh trên máy bị hỏng/mất: kỹ thuật viên chạy `sudo nfc-agent reenroll` trên máy; Agent cất định danh cũ, sinh khóa mới và gửi yêu cầu đăng ký (giữ nguyên nhật ký chưa gửi). Yêu cầu trùng máy cũ nên đi theo AF-2: Admin duyệt cài lại máy đó, máy trở lại `enrolled` với chứng chỉ và `key_version` mới. Chứng chỉ đã thu hồi không bao giờ được dùng lại (D-014).

**Truy vết:** FR-040 đến 042, 053; BR-018; INV-010, XINV-009; NFR-SEC02, D01; D-010, D-014.

## UC-008: Xem trạng thái máy
**Mô tả:** Admin xem máy nào online/offline, ai đang dùng và máy nào chưa cập nhật dữ liệu.

**Luồng chính:** Admin mở dashboard, lọc theo zone hoặc trạng thái; thấy mỗi máy: online/offline, người đang dùng, phiên bản dữ liệu đang dùng so với mong muốn.

**Nhánh:**
- AF-1 Máy offline: "đang dùng" hiển thị là phiên theo báo cáo gần nhất kèm thời điểm, không khẳng định là hiện tại.
- AF-2 Quá hạn chưa kết thúc: máy online mà `expires_at` của phiên active đã qua một khoảng thời gian chờ mà chưa có `SessionEnded`, dashboard gắn cờ cảnh báo "quá hạn chưa kết thúc".

**Truy vết:** FR-042, 054, 060 đến 063; BR-019.

## UC-009: Admin quản lý danh tính
**Mô tả:** Admin quản lý user, nhóm, thẻ; thay đổi được phân phối xuống các máy bị ảnh hưởng.

**Luồng chính:**
1. Admin tạo/sửa/vô hiệu hóa user, quản lý nhóm và thành viên, gắn/gỡ/khóa/bật thẻ; tìm thẻ theo UID (server tra chỉ mục mù, ADR-007).
2. Server kiểm tra hợp lệ (VR-001, 002, 006, 007) và lưu.
3. Distribution dựng snapshot cho các máy bị ảnh hưởng và phát `SnapshotPublished` (như UC-003 bước 3).

**Nhánh:**
- EF-1 Xóa user/nhóm còn Schedule tham chiếu: bị chặn (XINV-003).
- EF-2 UID đã có chủ: báo lỗi (VR-002).
- AF-1 Khóa thẻ hoặc vô hiệu hóa user: chỉ có hiệu lực tại PC sau khi nhận snapshot mới (BR-010); admin thấy máy nào chưa nhận (FR-054).

**Truy vết:** FR-030 đến 033; BR-002, 003, 010, 013, 014; INV-001, 006; XINV-001, 003, 005.

## UC-010: Admin xem nhật ký
**Mô tả:** Admin tra cứu các lần quẹt thẻ theo user, máy, zone, thời gian, kết quả.

**Luồng chính:** Admin mở trang nhật ký, lọc, xem kết quả phân trang.

**Nhánh:**
- AF-1 Máy offline: nhật ký của máy đó có thể chưa đầy đủ vì còn trong outbox; bản ghi có thể đến muộn và không theo thứ tự (XINV-006). Bản ghi `granted` chưa có phiên được gắn nhãn *chưa nhận phiên*.

**Truy vết:** FR-072; BR-007.

---

## Notes

- **Khóa so khớp UID:** chốt bởi ADR-007. Xem [decisions.md](../decisions.md) PD-002.
