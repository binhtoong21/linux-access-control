"""What the login screen says: agent events in, one Screen out. Pure (no GTK, no I/O); callers pass a monotonic `now`.

Never raises on odd event content: a crash here would drop the workstation to the stock greeter, without card login.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date

RESULT_SECONDS = 6.0  # denied, unreadable card, failed login
WAIT_SECONDS = 30.0  # cap for "granted" and "teardown_wait", same as the one-time login permission
AGENT_GRACE = 10.0  # agent unreachable this long: say so (deployment.md, Bảng Tham Số)


@dataclass(frozen=True)
class Screen:
    tone: str  # "neutral" | "ok" | "warn" | "danger"
    icon: str  # "card" | "ok" | "warn" | "denied"
    title: str
    hint: str


def _warn(title: str, hint: str) -> Screen:
    return Screen("warn", "warn", title, hint)


def _danger(title: str, hint: str) -> Screen:
    return Screen("danger", "denied", title, hint)


IDLE = Screen("neutral", "card", "Đặt thẻ lên đầu đọc", "Giữ yên đến khi màn hình phản hồi")
PREPARING = _warn("Đang chuẩn bị máy", "Vui lòng chờ, không cần quẹt lại")
AGENT_LOST = _warn("Máy chưa sẵn sàng", "Vui lòng chờ. Nếu kéo dài, hãy báo kỹ thuật viên")
NO_READER = _warn("Không tìm thấy đầu đọc thẻ", "Kiểm tra dây cắm hoặc báo kỹ thuật viên")
NO_DATA = _warn("Máy chưa thể nhận thẻ", "Vui lòng dùng máy khác hoặc báo kỹ thuật viên")
UNREAD = _warn("Chưa đọc được thẻ", "Nhấc thẻ ra rồi đặt lại")
BROKEN = _danger("Máy gặp sự cố", "Vui lòng dùng máy khác hoặc báo kỹ thuật viên")
LOGIN_FAILED = _danger("Chưa đăng nhập được", "Nhấc thẻ ra rồi đặt lại. Nếu vẫn lỗi, hãy báo kỹ thuật viên")
OTHER_DENIED = _danger("Không thể đăng nhập", "Vui lòng báo kỹ thuật viên")


def _misconfigured(reason: str) -> Screen:
    return _danger("Máy chưa được cấu hình cho bạn", f"Báo kỹ thuật viên mã lỗi: {reason}")


DENIED = {  # reason codes of CR-001 (ADR-005 §3)
    "unknown_card": _danger("Thẻ không dùng được trên máy này", "Xem lại lịch và vị trí máy, hoặc hỏi người quản lý"),
    "card_disabled": _danger("Thẻ đã bị khóa", "Liên hệ người quản lý nếu bạn cần mở lại"),
    "user_inactive": _danger("Tài khoản đang tạm khóa", "Liên hệ người quản lý để được hỗ trợ"),
    "no_schedule": _danger("Bạn chưa có lịch dùng máy này", "Xem lại lịch hoặc hỏi người quản lý"),
    "out_of_schedule": _danger("Ngoài giờ sử dụng của bạn", "Xem lại lịch hoặc hỏi người quản lý"),
    "workstation_busy": _danger("Máy đang có người dùng", "Vui lòng chọn máy khác"),
    "already_active": _danger("Bạn đang đăng nhập trên máy này", "Không cần quẹt lại thẻ"),
    "ambiguous_profile": _misconfigured("ambiguous_profile"),
    "profile_disabled": _misconfigured("profile_disabled"),
    "profile_not_found": _misconfigured("profile_not_found"),
    "data_stale": NO_DATA,
    "invalid_uid": UNREAD,
    "reader_error": UNREAD,
    "internal_error": BROKEN,
}


class GreeterState:
    def __init__(self, now: float):
        self.machine = ""
        self._lost_at: float | None = now
        self._reader = True
        self._data = "ok"
        self._result: tuple[Screen, float] | None = None

    def connected(self) -> None:
        self._lost_at = None

    def disconnected(self, now: float) -> None:
        if self._lost_at is None:
            self._lost_at = now

    def on_event(self, ev: dict, now: float) -> None:
        kind = ev.get("event")
        if kind == "card_granted":
            name = ev.get("display_name")
            title = f"Xin chào, {name}" if isinstance(name, str) and name else "Xin chào"
            self._result = (Screen("ok", "ok", title, "Đang mở máy, bạn có thể nhấc thẻ ra"), now + WAIT_SECONDS)
        elif kind == "card_denied":
            reason = ev.get("reason")
            if reason == "reader_error" and self._result is not None and self._result[0].tone == "ok":
                return  # the card moved while the desktop is opening: the login goes on
            screen = DENIED.get(reason, OTHER_DENIED) if isinstance(reason, str) else OTHER_DENIED
            self._result = (screen, now + RESULT_SECONDS)
        elif kind == "teardown_wait":
            self._result = (PREPARING, now + WAIT_SECONDS)
        elif kind == "teardown_failed":
            self._result = (BROKEN, now + RESULT_SECONDS)
        elif kind == "machine_status":
            machine, data = ev.get("machine"), ev.get("data")
            self.machine = machine if isinstance(machine, str) else ""
            self._reader = ev.get("reader") is not False
            self._data = data if isinstance(data, str) else "ok"

    def login_failed(self, now: float) -> None:
        self._result = (LOGIN_FAILED, now + RESULT_SECONDS)

    def clear_result(self) -> None:
        self._result = None

    def screen(self, now: float) -> Screen:
        if self._result is not None:
            screen, until = self._result
            if now < until:
                return screen
            self._result = None
        if self._lost_at is not None and now - self._lost_at >= AGENT_GRACE:
            return AGENT_LOST
        if not self._reader:
            return NO_READER
        if self._data != "ok":
            return NO_DATA
        return IDLE


_DAYS = ("Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu", "Thứ Bảy", "Chủ Nhật")


def vietnamese_date(day: date) -> str:
    return f"{_DAYS[day.weekday()]}, {day.day}/{day.month}/{day.year}"
