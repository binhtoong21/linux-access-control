# 🔌 API Design (REST)

> REST API của Server NestJS (ADR-006). Hai nhóm client:
> 1. **Web Dashboard** (React SPA) của Admin, vai trò duy nhất trong MVP (D-007). Dashboard là một client của API, không có chức năng nào chỉ làm được trên giao diện (FR-081).
> 2. **Edge Agent** chỉ dùng hai endpoint đăng ký máy (Mục 6). Mọi giao tiếp còn lại của Agent đi qua MQTT ([events.md](events.md)).
>
> Bất biến và quy tắc nghiệp vụ được kiểm tra ở Server bất kể client; ràng buộc CSDL tương ứng ở [07-data](../07-data/data-model.md).

## Base URL

```
https://<server>/api/v1
```
TLS bắt buộc (NFR-SEC01). Dashboard được phục vụ cùng origin nên không cần CORS.

## Authentication

| Client | Cơ chế | Chi tiết |
|---|---|---|
| Admin (Dashboard) | Đăng nhập username/password → JWT trong cookie `HttpOnly`, `Secure`, `SameSite=Strict` | Hạn 8 giờ, không có refresh token (hết hạn thì đăng nhập lại). Mỗi request Server kiểm tra lại `admin_accounts.status`, nên vô hiệu hóa admin có hiệu lực ngay (INV-016). Mật khẩu băm bằng Argon2id/bcrypt (NFR-SEC06) |
| Agent (đăng ký máy) | `POST` không cần xác thực; `GET` trạng thái dùng `Authorization: Bearer <fetch_code>` | Agent xác thực Server bằng CA nhúng trong Master Image (D-014). `fetch_code` chỉ lưu bản băm |
| Agent (vận hành) | Không dùng REST | mTLS trên MQTT (ADR-002) |

Mọi request ghi (`POST`/`PUT`/`PATCH`/`DELETE`) từ Dashboard, kể cả `POST /auth/login`, phải có header `X-Requested-With: dashboard` (chống CSRF kèm `SameSite=Strict`); thiếu thì 403 `CSRF_HEADER_REQUIRED`. Hai endpoint đăng ký của Agent (Mục 6) được miễn.

## Quy Ước Chung

- JSON UTF-8; thời gian dạng ISO 8601 UTC (`2026-11-11T09:30:00Z`); giờ trong ngày của lịch là `HH:MM` theo `Asia/Ho_Chi_Minh`.
- Danh sách: `?limit=` (mặc định 50, tối đa 200) và `?cursor=` (con trỏ mờ trả về ở `next_cursor`); trang có dạng `{items: [...], next_cursor}`, `next_cursor = null` ở trang cuối, cursor sai thì 400 `VALIDATION_ERROR`. Danh sách nhỏ (zone, nhóm, admin) trả hết, không phân trang.
- Endpoint hành động gọi khi đối tượng đã ở đúng trạng thái đích (disable thẻ đã `disabled`, deactivate user đã `inactive`) trả 200 với trạng thái hiện tại, không ghi audit và không sinh event. Chuyển trạng thái không có trong state machine mới trả 409 `INVALID_STATE_TRANSITION`.
- Không có `DELETE` cho user và audit (XINV-001, INV-008); "xóa user" là chuyển `inactive`.
- Mọi thao tác ghi thành công được ghi vào `admin_audit_logs` cùng giao dịch (D-020).
- Thay đổi trạng thái dùng endpoint hành động (`POST /cards/{id}/disable`) thay vì `PATCH status` tự do, để Server kiểm tra đúng chuyển trạng thái hợp lệ (INV-006).

## Endpoints

### Xác thực Admin (FR-080, FR-082)
| Method | Path | Mô tả | Request | Response |
|---|---|---|---|---|
| POST | `/auth/login` | Đăng nhập | `{username, password}` | 204 + cookie; 401 `INVALID_CREDENTIALS` |
| POST | `/auth/logout` | Đăng xuất | — | 204 |
| GET | `/auth/me` | Admin hiện tại | — | 200 `{id, username, display_name}` |
| GET | `/admins` | Danh sách admin | — | 200 `Admin[]` |
| POST | `/admins` | Tạo admin | `{username, display_name, password}` | 201 `Admin`; 409 `DUPLICATE` |
| POST | `/admins/{id}/disable` · `/enable` | Vô hiệu hóa / bật lại | — | 200 `Admin`; 409 `LAST_ACTIVE_ADMIN` nếu là admin `active` cuối cùng |
| POST | `/admins/me/password` | Đổi mật khẩu của mình (phiên đã mở ở nơi khác không bị ngắt) | `{current_password, new_password}` | 204 |

> `LAST_ACTIVE_ADMIN`: không cho vô hiệu hóa admin đang hoạt động cuối cùng, tránh hệ thống không còn ai quản trị được.

### User, Nhóm (FR-030, FR-031)
| Method | Path | Mô tả | Request | Response |
|---|---|---|---|---|
| GET | `/users` | Tìm/lọc | `?q=` (mã hoặc tên), `?status=`, `?group_id=` | 200 trang `User[]` |
| POST | `/users` | Tạo | `{external_id, full_name, email?}` | 201; 409 `DUPLICATE` (INV-002); 400 nếu `external_id` sai định dạng (VR-011) |
| GET | `/users/{id}` | Chi tiết, kèm thẻ và nhóm | — | 200 |
| PATCH | `/users/{id}` | Sửa thông tin | `{full_name?, email?}` | 200 |
| POST | `/users/{id}/deactivate` · `/activate` | Vô hiệu hóa / kích hoạt lại (BR-014) | — | 200 |
| GET | `/groups` | Danh sách | — | 200 `Group[]` (kèm số thành viên) |
| POST | `/groups` | Tạo | `{name, description?}` | 201; 409 `DUPLICATE` (INV-003) |
| PATCH | `/groups/{id}` | Sửa | `{name?, description?}` | 200 |
| DELETE | `/groups/{id}` | Xóa | — | 204; 409 `REFERENCED_BY_SCHEDULE` (BR-017) |
| GET | `/groups/{id}/members` | Thành viên | — | 200 `User[]`, thêm `card_count` (số thẻ đang gắn, gồm cả thẻ bị khóa) |
| PUT | `/groups/{id}/members` | Thêm thành viên (hàng loạt, chỉ thêm, thành viên đã có giữ nguyên) | `{user_ids: []}` (1–500 id) | 200 `{added: [user_id]}` (chỉ những người vừa được thêm, sắp theo id); 400 `VALIDATION_ERROR` kèm `details` liệt kê id không tồn tại, khi đó không thêm ai |
| DELETE | `/groups/{id}/members/{user_id}` | Bớt thành viên | — | 204 |

### Thẻ (FR-032, FR-033, FR-073)
UID chỉ đi vào API, không bao giờ được trả ra trong danh sách; chỉ xem được ở chi tiết thẻ và chi tiết nhật ký (NFR-SEC03).

| Method | Path | Mô tả | Request | Response |
|---|---|---|---|---|
| POST | `/cards` | Đăng ký thẻ cho user | `{uid, user_id}` hoặc `{from_audit_entry_id, user_id}` (FR-073: lấy UID từ bản ghi `unknown_card`) | 201 `Card`; nếu UID đã có và `unbound` thì gắn lại (200); 409 `CARD_ALREADY_BOUND` nếu đang có chủ (INV-001, VR-002); 400 `INVALID_UID` (VR-007); 400 `RANDOM_UID_NOT_SUPPORTED` (VR-013, cả khi lấy từ bản ghi `unknown_card`) |
| GET | `/cards` | Tra cứu | `?uid=` (qua blind index), `?user_id=`, `?status=` | 200 trang `Card[]` (không có UID) |
| GET | `/cards/{id}` | Chi tiết, kèm UID đã giải mã | — | 200 |
| POST | `/cards/{id}/disable` · `/enable` | Khóa / mở khóa (`active ⇄ disabled`) | — | 200; 409 `INVALID_STATE_TRANSITION` |
| POST | `/cards/{id}/unbind` | Gỡ khỏi user → `unbound` | — | 200 |
| POST | `/cards/{id}/bind` | Gắn thẻ `unbound` cho user → `active` | `{user_id}` | 200; 409 `INVALID_STATE_TRANSITION` |

### Nhập danh sách (FR-034, D-033.2)
| Method | Path | Mô tả | Request | Response |
|---|---|---|---|---|
| POST | `/imports/roster` | Kiểm tra (mặc định) hoặc áp dụng một tệp CSV user, nhóm, thẻ | `{csv: string, apply?: boolean}` (tối đa 2000 dòng; body JSON tối đa 2 MB) | 200 `ImportResult`; 400 `VALIDATION_ERROR` khi lỗi cả tệp (thiếu cột `external_id`/`full_name`, cột trùng, nháy kép sai, không có dòng, quá 2000 dòng) |

CSV: dòng đầu là tên cột (không phân biệt hoa thường, thứ tự tùy ý) `external_id`, `full_name` (bắt buộc), `email`, `groups` (tên nhóm ngăn bằng `;`), `card_uid` (tùy chọn); cột khác bị bỏ qua và liệt kê trong `ignored_columns`. Dấu ngăn cách là `,` hoặc `;`, nhận theo dòng tên cột; tên cột tiếng Việt quen dùng cũng nhận được (`MSSV`, `Mã số`, `Họ và tên`, `Nhóm`, `Lớp`, `UID thẻ`…, D-041). Chấp nhận BOM UTF-8, CRLF, trường trong `"…"` theo RFC 4180; sau dấu nháy đóng chỉ được có khoảng trắng.

`ImportResult`: `{applied, summary: {rows, users_created, users_updated, users_unchanged, groups_created: [tên], memberships_added, cards_registered, cards_bound, errors, warnings}, ignored_columns, rows: [{line, external_id, action: create|update|unchanged|error, groups_added: [tên], card: register|bind|unchanged|null, errors: [{code, message}], warnings: [{code, message}]}]}`. Không bao giờ chứa UID.

Quy tắc:
- Kiểm tra và áp dụng chạy cùng một đường xử lý trong một giao dịch; kiểm tra thì luôn rollback. Áp dụng là tất cả hoặc không: còn một dòng lỗi thì `applied: false` và không ghi gì.
- Khóa là `external_id`. User có rồi: cập nhật `full_name`, và `email` khi ô email không rỗng (ô rỗng không xóa email); user `inactive` không được kích hoạt lại (cảnh báo `USER_INACTIVE`). Nhóm tìm không phân biệt hoa thường, chưa có thì tạo. Thành viên chỉ thêm.
- Thẻ: UID mới thì đăng ký; `unbound` thì gắn; đã thuộc đúng user thì không đổi (kể cả đang khóa); thuộc người khác thì lỗi `CARD_ALREADY_BOUND`, không chuyển chủ. VR-007, VR-013 như đăng ký từng thẻ.
- Mã lỗi theo dòng: `INVALID_EXTERNAL_ID`, `INVALID_FULL_NAME`, `INVALID_EMAIL`, `INVALID_GROUP_NAME`, `INVALID_UID`, `RANDOM_UID_NOT_SUPPORTED`, `DUPLICATE_IN_FILE`, `CARD_ALREADY_BOUND`, `CONFLICT` (thao tác khác tạo cùng dữ liệu trong lúc nhập: chạy kiểm tra lại).
- Áp dụng thành công ghi một mục `admin_audit_logs` (`roster.import`, kèm `summary`); event Identity (`UserUpdated`, `GroupMembershipChanged` mỗi nhóm một lần, `CardBound`) ghi cùng giao dịch như thao tác lẻ.

### Zone và Máy trạm (FR-041, FR-042, FR-062)
| Method | Path | Mô tả | Request | Response |
|---|---|---|---|---|
| GET | `/zones` · POST `/zones` · PATCH `/zones/{id}` | Danh sách / tạo / sửa | `{name, location, description?}` | 200/201; 409 `DUPLICATE` |
| DELETE | `/zones/{id}` | Xóa (máy giữ nguyên, bỏ zone) | — | 204; 409 `REFERENCED_BY_SCHEDULE` (BR-015, BR-017) |
| GET | `/workstations` | Danh sách cho Dashboard | `?zone_id=`, `?status=`, `?connectivity=`, `?sync=in_sync\|pending\|stuck` | 200 `WorkstationSummary[]` |
| GET | `/workstations/{id}` | Chi tiết | — | 200 (xem dưới) |
| PATCH | `/workstations/{id}` | Đổi zone, ghi chú | `{zone_id?}` | 200 |
| POST | `/workstations/{id}/disable` | Vô hiệu hóa máy: thu hồi chứng chỉ, sinh lại CRL, khởi động lại broker (D-014) | `{confirm: true}` | 200 (chi tiết máy, `status: "disabled"`); gọi lại là no-op; máy cũ vẫn cho quẹt tới khi lease hết (≤ 7 ngày). Không có thao tác xóa máy: `disabled` là trạng thái cuối, máy chỉ hoạt động lại qua đăng ký lại + duyệt cài lại (D-024) |
| GET | `/workstations/{id}/profiles` | Danh mục profile máy báo lên | — | 200 `Profile[]` |
| PATCH | `/workstations/{id}/profiles/{os_username}` | Bật/tắt, chọn mặc định | `{status?, is_default?}` | 200 |

`Zone`: `{id, name, location, description, workstation_count, created_at, updated_at}`; `GET /zones` trả toàn bộ, sắp theo tên, không phân trang. Tên zone duy nhất sau khi cắt khoảng trắng, không phân biệt hoa thường. `PATCH` không đổi gì trả 200, không ghi nhật ký.

`WorkstationSummary` (đủ cho màn hình phòng máy, FR-042/062):
```json
{
  "id": "…", "mqtt_identity": "ws-01", "hostname": "lab-a-01", "zone": {"id": "…", "name": "Lab A"},
  "status": "enrolled", "connectivity": "online", "last_heartbeat_at": "2026-11-11T09:30:12Z",
  "trust_state": "Fresh", "clock_skew_detected": false,
  "sync": {"state": "in_sync", "desired_version": 13, "acked_version": 13},
  "current_session": {"user": {"external_id": "SV001", "full_name": "Nguyễn Văn A"}, "started_at": "…", "expires_at": "…"},
  "flags": ["overdue_session"]
}
```
`GET /workstations/{id}` trả `WorkstationSummary` thêm `machine_id`, `mac_address`, `key_version`, `cert_expires_at`, `last_apply_error`, `snapshot_build_error` (D-039), `created_at`, `updated_at` và `profiles: Profile[]`. `Profile`: `{os_username, display_name, profile_type, is_default, status, present, description, discovered_at, updated_at}`.

- `zone` là `null` khi máy chưa thuộc zone; `PATCH` với `zone_id: null` gỡ máy khỏi zone, zone không tồn tại trả 400 `VALIDATION_ERROR`. Bảng `workstations` không có cột ghi chú nên `PATCH` chỉ đổi zone.
- Máy chưa từng kết nối (chưa có dòng trạng thái/đồng bộ) hiện `connectivity: "offline"`, `trust_state: null`, `sync` = `in_sync` ở version 0.
- `sync.state`: `in_sync` khi `acked_version ≥ desired_version`; `stuck` khi còn lệch quá 10 phút trong lúc máy online; còn lại là `pending`.
- Chọn một profile làm mặc định sẽ bỏ mặc định ở profile kia (mỗi máy tối đa một). Tắt profile mặc định hoặc bỏ mặc định không bị chặn; hệ quả hiện qua cờ `missing_profile` (D-022).
- `PATCH` máy hoặc profile không làm đổi gì trả 200, không ghi nhật ký, không phát event. Vô hiệu hóa máy là `POST /workstations/{id}/disable` (thu hồi chứng chỉ, CRL); không có thao tác xóa máy (D-024.1).

`flags` luôn theo thứ tự liệt kê dưới đây. `missing_profile` bật khi có Schedule đang bật, chưa qua ngày cuối, trỏ tới máy hoặc zone của máy mà profile cần dùng không có, đã biến mất hoặc đang tắt trên máy (Schedule không chỉ định `target_os_username` thì xét profile mặc định). `security_alert` xét cảnh báo nhận trong 7 ngày; `ingest_rejects` xét mục chưa đánh dấu đã xem.

`flags` có thể gồm: `overdue_session` (phiên quá `expires_at` mà chưa báo kết thúc, `session-expiry.md` EF-7), `stuck_sync`, `snapshot_build_failed` (Server không dựng được snapshot mới, máy đang chạy bản cũ, D-039), `apply_error`, `missing_profile` (Schedule yêu cầu profile máy không có, D-009), `ingest_rejects`, `security_alert`.

### Đăng ký máy: phía Admin (FR-040, D-014)
| Method | Path | Mô tả | Request | Response |
|---|---|---|---|---|
| GET | `/enrollment-requests` | Danh sách | `?status=pending` (mặc định) | 200 `[{id, hostname, mac_address, machine_id, status, submitted_at, reviewed_at, duplicate_mac_detected, duplicate_of: {id, mqtt_identity}?, workstation: {id, mqtt_identity}?}]`; `?status=` nhận `pending`, `approved`, `rejected` |
| POST | `/enrollment-requests/{id}/approve` | Duyệt máy mới | `{mode: "new", mqtt_identity, zone_id?}` (`zone_id` vắng hoặc `null`: máy chưa thuộc zone) | 200; 409 `DUPLICATE_REQUIRES_REINSTALL` nếu yêu cầu trùng một máy đã có (`duplicate_of`); 409 `DUPLICATE` nếu `mqtt_identity` đã dùng; 400 nếu sai mẫu `^[A-Za-z0-9_-]{3,64}$` |
| POST | `/enrollment-requests/{id}/approve` | Duyệt cài lại máy đã có | `{mode: "reinstall"}` (máy = `duplicate_of`) | 200: `key_version + 1`, chứng chỉ mới, thu hồi chứng chỉ cũ, cập nhật `machine_id`/MAC/hostname, máy `disabled` trở lại `enrolled`; 409 `INVALID_STATE_TRANSITION` nếu yêu cầu không trùng máy nào |
| POST | `/enrollment-requests/approve-batch` | Duyệt tất cả theo Zone | `{zone_id, request_ids: [], name_prefix: "lab-a-"}` | 200 `{approved: [{id, mqtt_identity, workstation_id}], skipped: [{id, reason}]}`; tên máy `<prefix><NN>` nối tiếp số lớn nhất đã dùng với prefix đó (`lab-a-01`, `lab-a-02`…); `reason` ∈ `duplicate` (mọi yêu cầu có cờ), `not_pending`, `not_found`, hoặc mã lỗi viết thường của lần duyệt thất bại |
| POST | `/enrollment-requests/{id}/reject` | Từ chối | `{note?}` | 200; gọi lại là no-op; 409 `INVALID_STATE_TRANSITION` nếu đã duyệt |

`approve` gửi lại cho yêu cầu đã `approved` với cùng tham số trả 200 như lần đầu (idempotent); khác tham số trả 409 `INVALID_STATE_TRANSITION`.

Quy tắc cờ trùng (D-014.2, D-024): yêu cầu trùng MAC hoặc `machine_id` với một máy đã có mang `duplicate_of` và chỉ duyệt được thành cài lại; hai yêu cầu đang chờ trùng nhau đều mang cờ nhưng chưa có `duplicate_of`, Admin duyệt một cái thành máy mới thì cái còn lại tự trở thành trùng máy đó. Cùng một máy gửi lại yêu cầu với **cùng khóa** (mất gói trả lời) thì yêu cầu cũ đang chờ tự chuyển `rejected`, không bị gắn cờ. Duyệt cài lại làm mọi `fetch_code` cũ của máy đó hết hiệu lực.

### Lịch (FR-020 đến FR-023)
| Method | Path | Mô tả | Request | Response |
|---|---|---|---|---|
| GET | `/schedules` | Xem theo máy, zone, nhóm, user | `?workstation_id=`, `?zone_id=`, `?group_id=`, `?user_id=`, `?status=` | 200 `Schedule[]` |
| POST | `/schedules` | Tạo | `ScheduleInput` | 201; 400 `VALIDATION_ERROR` (VR-003…005, VR-009) |
| GET · PATCH · DELETE | `/schedules/{id}` | Chi tiết / sửa / xóa | `ScheduleInput` (một phần) | 200 / 200 / 204 |
| POST | `/schedules/{id}/enable` · `/disable` | Bật / tắt (FR-021) | — | 200 |
| POST | `/schedules/validate` | Kiểm tra trước khi lưu: lỗi hợp lệ, cảnh báo xung đột profile (`ambiguous_profile` có thể xảy ra, BR-016) và máy thiếu profile (D-009) | `ScheduleInput` + `schedule_id?` | 200 `{errors: [], warnings: []}` |

`ScheduleInput`:
```json
{
  "name": "CTDL - Nhóm 1",
  "subject": {"type": "group", "id": "…"},
  "target": {"type": "zone", "id": "…"},
  "valid_from": "2026-09-01", "valid_to": "2027-01-15",
  "days_of_week": ["MONDAY", "WEDNESDAY", "FRIDAY"],
  "start_time": "07:30", "end_time": "11:30",
  "target_os_username": null
}
```
`Schedule` (response) giống `ScheduleInput`, thêm `id`, `status`, `created_at`, `updated_at`; `subject` và `target` kèm tên hiển thị: `{"type": "user", "id": "…", "name": "Nguyễn Văn A", "external_id": "SV001"}`, `{"type": "group" | "zone", "id": "…", "name": "…"}`, `{"type": "workstation", "id": "…", "name": "<mqtt_identity>"}`. `days_of_week` được lưu không trùng, theo thứ tự từ `MONDAY`.

Lọc `GET /schedules` (FR-022, trả lời "ai được vào đâu"): `workstation_id` trả cả lịch gán thẳng cho máy lẫn lịch gán cho zone hiện tại của máy; `user_id` trả cả lịch gán thẳng cho user lẫn lịch gán cho nhóm user đang thuộc; `zone_id`, `group_id` khớp chính xác. Không phân trang, sắp theo tên.

`PATCH` chỉ đổi các trường gửi lên; `valid_to: null` và `target_os_username: null` xóa giá trị. `PATCH`, `enable`, `disable` không làm đổi gì trả 200, không ghi nhật ký, không phát event. Subject hoặc target không tồn tại trả 400 `VALIDATION_ERROR` (`subject.id`, `target.id`).

`POST /schedules/validate` không ghi gì. `schedule_id` (tùy chọn) là lịch đang sửa, để lịch đó không bị so với chính nó. Body sai định dạng vẫn trả 400; còn lại luôn 200:

- `errors`: đúng các lỗi mà `POST /schedules` sẽ trả 400 (`[{field, constraints}]`: giờ bắt đầu ≥ kết thúc, ngày hiệu lực ngược, subject/target không tồn tại). Có lỗi thì `warnings` rỗng.
- `warnings` (không chặn lưu, D-019.4), mỗi mục `{code, message, workstations: [{id, mqtt_identity}], …}`, theo thứ tự:
  - `ambiguous_profile` kèm `schedule: {id, name}`: một mục cho mỗi lịch **đang bật** khác có thể khớp cùng lần quẹt (giao nhau về ngày hiệu lực, thứ, giờ; chung user trực tiếp hoặc qua nhóm; chung máy) mà ra profile khác trên máy đó. Lịch không chỉ định `target_os_username` tính theo profile mặc định đang bật của máy, như Agent đánh giá. Hai lịch cùng một zone chưa có máy chỉ bị cảnh báo khi cả hai chỉ định hai profile khác nhau (`workstations` rỗng).
  - `missing_profile` kèm `target_os_username` (`null` = profile mặc định), tối đa một mục: các máy thuộc target không có profile cần dùng ở trạng thái bật.
- Chỉ xét máy `enrolled`; tính trên zone, thành viên nhóm và profile ở thời điểm gọi.

`end_time` cho phép `24:00`; `start_time < end_time` trong cùng ngày (D-011). Cảnh báo xung đột profile không chặn lưu: đó là cấu hình hợp lệ, chỉ từ chối tại máy khi hai lịch cùng khớp một lúc (BR-016).

### Nhật ký, Phiên, Cảnh báo (FR-072, FR-062)
| Method | Path | Mô tả | Request | Response |
|---|---|---|---|---|
| GET | `/audit-logs` | Lọc nhật ký | `?user_id=`, `?workstation_id=`, `?zone_id=`, `?from=`, `?to=`, `?outcome=`, `?reason=`, `?card_uid=` (tra qua blind index), `?card_unowned=true` (thẻ hiện không thuộc về ai, D-038) | 200 trang, sắp theo `occurred_at` giảm dần; **không** chứa UID |
| GET | `/audit-logs/{id}` | Chi tiết, kèm UID đã giải mã | — | 200 |
| GET | `/sessions` | Phiên đang chạy trong khoảng `from`–`to`, kể cả bắt đầu từ trước (D-041) | `?workstation_id=`, `?zone_id=` (zone hiện tại của máy), `?user_id=`, `?status=`, `?from=`, `?to=` | 200 trang `Session[]` (kèm `end_source`) |
| GET | `/ingest-rejects` | Mục nhật ký không áp dụng được (D-015) | `?workstation_id=`, `?resolved=false` | 200 trang |
| POST | `/ingest-rejects/{id}/resolve` | Đánh dấu đã xem | `{note?}` | 200 |
| GET | `/admin-audit-logs` | Nhật ký thao tác Admin (D-020) | `?admin_id=`, `?entity_type=`, `?entity_id=`, `?from=`, `?to=` | 200 trang |
| GET | `/workstation-alerts` | Cảnh báo từ máy (`snapshot_signature_invalid`, `edge_db_recovered`, `key_version_mismatch`, `teardown_failed_stuck_resource`) | `?workstation_id=`, `?from=` | 200 trang |

Quy ước chung của các danh sách trên (M3.3, D-026): trang `{items, next_cursor}`, mới nhất trước, hòa thời gian thì xếp theo `id` (con trỏ giữ thời gian tới micro giây nên không lặp hay sót bản ghi giữa hai trang); `from` tính cả, `to` không tính, cả hai ISO 8601.
- `/audit-logs`: `zone_id` và `workstation_id` lọc theo ảnh chụp máy lưu kèm bản ghi (máy đổi zone sau đó không làm đổi lịch sử); `user_id` theo ảnh chụp user; `card_uid` nhận mọi cách viết mà chuẩn hóa UID chấp nhận, sai thì 400 `INVALID_UID`. Mỗi mục có `has_card_uid` thay cho UID.
- `/ingest-rejects`: `?resolved=` nhận `false` (mặc định), `true`, `all`. `resolve` gọi lại là no-op, giữ người và ghi chú lần đầu; được ghi `admin_audit_logs` (`ingest_reject.resolve`). `raw_record` không chứa UID thô: `card_uid` được thay bằng `"[redacted]"` kèm `card_uid_index`.
- `/sessions` lọc thời gian theo `started_at`; mỗi mục kèm `user {id, external_id, full_name}` và `workstation {id, mqtt_identity}`.

`occurred_at` là giờ của máy trạm; Dashboard hiển thị kèm `received_at` để thấy bản ghi đến muộn hoặc máy lệch giờ.

### Hệ thống
| Method | Path | Mô tả | Response |
|---|---|---|---|
| GET | `/system/health` | Tình trạng Server: CSDL, kết nối broker, worker snapshot, hạn CRL | 200 `{status: "ok", version: "0.1.0-12", db: "ok", mqtt: "ok", outbox_backlog: 0, crl_next_update: "2036-11-09T…", warnings: []}`; `warnings` có `crl_expiring` khi còn dưới 30 ngày (S9), `snapshot_build_failed` khi có máy không dựng được snapshot ở lần reconcile gần nhất (xem log server). `version` là phiên bản bundle đang cài (`dev` khi chạy từ mã nguồn). `outbox_backlog` = số domain event chưa xử lý, `null` khi không đọc được. `mqtt` ∈ `ok`, `down`, `disabled` (`disabled` khi không cấu hình `MQTT_URL`); `mqtt: "down"` làm `status` thành `degraded` nhưng mã HTTP vẫn 200 (503 chỉ khi CSDL không trả lời) |

## 6. Endpoint Đăng Ký Dành Cho Agent (ADR-002 §7)

### `POST /workstations/enroll`
Không cần xác thực; giới hạn tần suất theo IP.
```json
// Request
{ "machine_id": "3f9a…", "hostname": "lab-a-pc07", "mac_address": "52:54:00:12:34:56",
  "csr_pem": "-----BEGIN CERTIFICATE REQUEST-----…", "agent_version": "1.0.0" }
// 201 Created
{ "request_id": "e2b0…", "fetch_code": "q9Zk…(43 ký tự base64url)", "poll_interval_sec": 5 }
```
400 `INVALID_CSR` nếu CSR không phải Ed25519 hoặc chữ ký CSR sai. Trùng MAC/`machine_id` **không** trả lỗi: yêu cầu vẫn được tạo và gắn cờ cho Admin (D-014).

### `GET /workstations/enroll/{request_id}/status`
Header `Authorization: Bearer <fetch_code>`.

| Trạng thái | Response 200 |
|---|---|
| Chờ duyệt | `{ "status": "pending", "poll_interval_sec": 5 }` |
| Đã duyệt | `{ "status": "approved", "mqtt_identity": "ws-07", "key_version": 1, "client_cert_pem": "…", "k_m": "<64 hex>", "broker": {"host": "…", "port": 8883} }` |
| Bị từ chối | `{ "status": "rejected" }` (Agent dừng hỏi; kỹ thuật viên dùng `nfc-agent reenroll`) |

401 `INVALID_FETCH_CODE` khi mã sai hoặc đã hết hiệu lực (sau Hello đầu tiên của máy). Trả `K_m` nhiều lần trước khi hết hiệu lực là chủ ý, để mất gói trả lời không làm máy kẹt (D-014).

## Error Format

```json
{
  "error": {
    "code": "REFERENCED_BY_SCHEDULE",
    "message": "Zone 'Lab A' đang được 3 lịch tham chiếu",
    "details": [{"schedule_id": "…", "name": "CTDL - Nhóm 1"}]
  }
}
```

## Error Codes

| Code | HTTP | Khi nào | Nguồn |
|---|---|---|---|
| `VALIDATION_ERROR` | 400 | Dữ liệu sai định dạng hoặc vi phạm VR; `details` liệt kê từng trường | VR-001…012 |
| `INVALID_UID` | 400 | UID không phải hex 4/7/10 byte | VR-007 |
| `RANDOM_UID_NOT_SUPPORTED` | 400 | UID ngẫu nhiên (4 byte, byte đầu `08`); thẻ này không dùng được với cơ chế so khớp UID tĩnh | VR-013, D-021 |
| `INVALID_CSR` | 400 | CSR sai định dạng, sai thuật toán | ADR-002 |
| `INVALID_CREDENTIALS` | 401 | Sai username/password | FR-080 |
| `UNAUTHORIZED` | 401 | Chưa đăng nhập, JWT hết hạn, admin bị vô hiệu hóa | INV-016 |
| `INVALID_FETCH_CODE` | 401 | Mã tải credential sai hoặc hết hiệu lực | D-014 |
| `NOT_FOUND` | 404 | Không có tài nguyên | — |
| `DUPLICATE` | 409 | Trùng mã user, tên zone/nhóm/admin, `mqtt_identity` | INV-002, INV-003, INV-016 |
| `CARD_ALREADY_BOUND` | 409 | UID đang thuộc user khác | INV-001, VR-002 |
| `REFERENCED_BY_SCHEDULE` | 409 | Xóa đối tượng còn lịch tham chiếu | BR-017 |
| `INVALID_STATE_TRANSITION` | 409 | Chuyển trạng thái không hợp lệ (thẻ, yêu cầu đăng ký, máy) | INV-006, INV-010 |
| `DUPLICATE_REQUIRES_REINSTALL` | 409 | Duyệt yêu cầu có cờ trùng thành máy mới | D-014, INV-009 |
| `LAST_ACTIVE_ADMIN` | 409 | Vô hiệu hóa admin hoạt động cuối cùng | — |
| `RATE_LIMITED` | 429 | Vượt giới hạn tần suất | — |
| `CSRF_HEADER_REQUIRED` | 403 | Request ghi thiếu header `X-Requested-With: dashboard` | Mục Authentication |
| `INTERNAL_ERROR` | 500 | Lỗi không lường trước; chi tiết chỉ ghi log server, không trả về client | — |
| `HTTP_ERROR` | 4xx khác | Lỗi giao thức chung do framework (413, 415…) | — |

## Idempotency & Concurrency

| Thao tác | Cơ chế | Xử lý khi gửi lại / xung đột |
|---|---|---|
| `POST /cards` | UID duy nhất (blind index) | Gắn lại thẻ `unbound` của cùng UID; đang có chủ thì 409 |
| `POST /enrollment-requests/{id}/approve` | Trạng thái yêu cầu | Cùng tham số trả lại kết quả cũ (200); khác tham số 409 |
| `POST /workstations/enroll` | Không idempotent | Gửi lại tạo yêu cầu mới; trùng `machine_id` với yêu cầu đang chờ được gắn cờ nên Admin thấy ngay |
| Ingest outbox (MQTT) | `entry_id` | `ON CONFLICT DO NOTHING` (XINV-006) |
| Sửa user, lịch, zone | Không khóa lạc quan | Ghi sau thắng. Chấp nhận cho MVP một vai trò với vài admin; mỗi thay đổi đều sinh event dựng lại snapshot nên trạng thái cuối luôn được phân phối đúng |

## Retry Policy

| Client → Endpoint | Chiến lược | Ghi chú |
|---|---|---|
| Agent → `POST /workstations/enroll` | Thử lại khi lỗi mạng/5xx | Backoff có jitter như MQTT (1s → 60s, ADR-002 §6) |
| Agent → `GET …/status` | Hỏi định kỳ `poll_interval_sec` | Lỗi mạng thì backoff; 401 thì dừng và ghi log |
| Dashboard → API | Không tự thử lại thao tác ghi | Hiển thị lỗi cho Admin; danh sách máy tự làm mới mỗi 10s (NFR-P03) |

Server không gọi hệ thống bên ngoài nào qua HTTP (Mosquitto là hạ tầng nội bộ, dùng MQTT).

## Rate Limiting

| Endpoint | Giới hạn | Cửa sổ |
|---|---|---|
| `POST /auth/login` | 5 lần sai theo username + IP, sau đó khóa tạm | 15 phút |
| `POST /workstations/enroll` | 10 yêu cầu theo IP | 1 phút |
| `GET /workstations/enroll/{id}/status` | 30 yêu cầu theo `request_id` | 1 phút |
| Còn lại (Admin đã đăng nhập) | Không giới hạn | — |

## Versioning Strategy

Versioning trên URL (`/api/v1`). Chỉ thêm trường mới trong cùng phiên bản; đổi nghĩa hoặc xóa trường thì tăng lên `/api/v2` và giữ v1 cho tới khi Dashboard chuyển hết. Hai endpoint đăng ký của Agent cần ổn định lâu nhất vì Agent cài trong Master Image cập nhật chậm hơn Server.
