"""LocalSession lifecycle (ADR-008, session-expiry.md, swipe-login.md recovery table, INV-014/015/017).

A session only ends in the store once the OS session is really gone (INV-017). Deadlines use both the UTC
`expires_at` and the CLOCK_BOOTTIME `boottime_limit`; whichever comes first wins (INV-015).
"""

from __future__ import annotations

import logging
import time
from collections.abc import Callable
from typing import Protocol

from ..domain.clock import local_datetime
from ..domain.evaluation import EXTEND_MIN_SEC
from ..domain.model import CurrentSession, Decision, Outcome
from ..infra.logind import LogindError, OsSession, TeardownResult
from ..infra.store import SessionExtension, SessionRow, Store

log = logging.getLogger("nfc_agent.sessions")

PENDING_TIMEOUT = 60.0  # pending session never shown up on seat0 -> discarded
CREATED_AFTER_TOLERANCE = 0.5  # monotonic->UTC conversion slack when comparing with decided_at
BUSY_NOTICE_EVERY = 15.0  # seconds (CLOCK_BOOTTIME) between two "machine in use" notices on the same desktop


class OsPort(Protocol):
    def gui_session(self, username: str) -> OsSession | None: ...

    def teardown(self, username: str, on_stuck: Callable[[], None] | None = None) -> TeardownResult: ...

    def restore_home(self, username: str) -> bool: ...

    def notify(self, username: str, title: str, body: str) -> None: ...


class SessionManager:
    def __init__(
        self,
        store: Store,
        os_port: OsPort,
        *,
        wall: Callable[[], float],
        boottime: Callable[[], float],
        push: Callable[[dict], object] = lambda event: None,
        warning_before_sec: Callable[[], int] = lambda: 300,
    ):
        self._store, self._os, self._wall, self._boot, self._push = store, os_port, wall, boottime, push
        self._warning_before = warning_before_sec
        self._warned: set[str] = set()
        self._last_busy_notice: float | None = None
        self._orphans: dict[
            str, str
        ] = {}  # profile -> logind session id of a desktop nobody accounts for (teardown failed)

    # ------------------------------------------------------------------ queries
    def current(self, consumed_entry: str | None = None) -> CurrentSession | None:
        s = self._store.active_session()
        if s is None:
            p = self._store.pending_session()
            if p is not None and p.entry_id == consumed_entry:
                # PAM is starting this desktop even if logind has not published it yet.
                return CurrentSession(
                    p.session_id, p.user_id, self._deadline_utc(p), True, p.os_username, p.decided_at, True
                )
            return None
        return CurrentSession(
            s.session_id,
            s.user_id,
            self._deadline_utc(s),
            self._os.gui_session(s.os_username) is not None,
            s.os_username,
            s.decided_at,
        )

    def _deadline_utc(self, s: SessionRow) -> float:
        """Earlier of the two deadlines, expressed in UTC for CR-001 step 8."""
        return min(s.expires_at, self._wall() + (s.boottime_limit - self._boot()))

    def _expired(self, s: SessionRow) -> bool:
        return self._wall() >= s.expires_at or self._boot() >= s.boottime_limit

    def boottime_limit_for(self, expires_at: float) -> float:
        return self._boot() + (expires_at - self._wall())

    # ------------------------------------------------------------------ before granting a new login
    def make_room(self, decision: Decision) -> bool:
        """Close the session the decision replaces and leave nothing running under the profile about to be used (D-037).

        The profile is cleaned for every login, also when no session is known: a process may have outlived one that
        ended while the agent was down, or come from cron. It costs nothing when the user is already gone.
        False = teardown stuck, the new login must not go on.
        """
        old = self._store.active_session() if decision.replaces is not None else None
        users = {decision.target_os_username, old.os_username if old else None} - {None}
        for username in sorted(users):
            if not self._os.teardown(username, on_stuck=lambda: self._push({"event": "teardown_wait"})).clean:
                self._store.record_alert(
                    "teardown_failed_stuck_resource", {"session_id": old.session_id if old else None}
                )
                self._push({"event": "teardown_failed"})
                return False
        # Only now that nothing of the account runs. A failure (disk full) must not lock everybody out of the machine.
        if decision.target_os_username and not self._os.restore_home(decision.target_os_username):
            log.error(
                "settings of %s not restored: see journalctl -u nfc-home@%s",
                decision.target_os_username,
                decision.target_os_username,
            )
        if old is not None:
            self._store.end_session(old.session_id, "abandoned", decision.replaces, "reported", self._wall())
        return True

    # ------------------------------------------------------------------ periodic watch (every ~1 s)
    def tick(self) -> None:
        self._watch_pending()
        self._watch_active()
        self._retry_orphans()

    def _watch_pending(self) -> None:
        p = self._store.pending_session()
        if p is None:
            return
        gui = self._os.gui_session(p.os_username)
        if gui is not None and gui.created_at > p.decided_at - CREATED_AFTER_TOLERANCE:
            # Track even an expired desktop: _watch_active enforces its deadline and keeps it tracked if stuck.
            self._store.activate_session(p.session_id, gui.session_id, gui.created_at)
        elif self._expired(p) or self._wall() > p.decided_at + PENDING_TIMEOUT:
            if gui is not None and not self._os.teardown(p.os_username).clean:
                return  # never discard the only tracking while a GUI session remains (INV-017)
            self._store.discard_pending(p.session_id, self._wall())

    def _watch_active(self) -> None:
        s = self._store.active_session()
        if s is None:
            return
        gui = self._os.gui_session(s.os_username)
        if gui is None or gui.session_id != s.os_session_id:
            left_at = self._wall()
            # The desktop is gone, its background processes may not be (Ubuntu keeps them, D-037). Another desktop of
            # this profile means the next login already cleaned up: never touch it from here.
            if gui is None and not self._os.teardown(s.os_username).clean:
                return  # INV-017: retried on the next tick
            self._store.end_session(s.session_id, "completed", "user_logout", "reported", left_at)
            self._warned.discard(s.session_id)
            return
        if self._expired(s):
            result = self._os.teardown(s.os_username)
            if result.clean:  # INV-017: only record the end once the OS session is really gone
                self._store.end_session(s.session_id, "forced_logout", "schedule_expired", "reported", self._wall())
                self._warned.discard(s.session_id)
            return
        self._maybe_warn(s)

    def _maybe_warn(self, s: SessionRow | None) -> None:
        if s is None or s.session_id in self._warned:
            return
        remaining = self._deadline_utc(s) - self._wall()
        if remaining <= self._warning_before():
            self._warned.add(s.session_id)
            minutes = max(1, round(remaining / 60))
            self._os.notify(
                s.os_username, "Sắp hết giờ", f"Phiên sẽ tự đăng xuất sau khoảng {minutes} phút. Hãy lưu bài."
            )

    def extension_for(self, decision: Decision) -> SessionExtension | None:
        """D-033: a noop carrying a later deadline moves the stored UTC deadline there and the CLOCK_BOOTTIME deadline
        by the same amount.

        The amount is measured against the stored UTC deadline, not the effective one: after the wall clock was set
        back the effective deadline is earlier, and that gap must not count as an extension. The CLOCK_BOOTTIME
        deadline is shifted, never rebuilt from the wall clock, so a clock change grants nothing.
        """
        if decision.outcome is not Outcome.NOOP or decision.expires_at is None:
            return None
        s = self._store.active_session()
        if s is None:
            return None
        delta = decision.expires_at - s.expires_at
        if delta < EXTEND_MIN_SEC:
            return None
        return SessionExtension(s.session_id, s.expires_at, decision.expires_at, s.boottime_limit + delta)

    def extended(self, extension: SessionExtension) -> None:
        """Warn again before the new deadline."""
        self._warned.discard(extension.session_id)

    def notify_busy(self) -> None:
        """FR-013 / D-033.3: someone else swiped while this desktop is in use.

        The login screen is hidden behind the desktop, so the refusal is shown here.

        Rate-limited so a card held on the reader does not flood the person working.
        """
        s = self._store.active_session()
        if s is None:
            return
        now = self._boot()
        if self._last_busy_notice is not None and now - self._last_busy_notice < BUSY_NOTICE_EVERY:
            return
        self._last_busy_notice = now
        self._os.notify(
            s.os_username,
            "Máy đang có người dùng",
            "Một thẻ khác vừa được quẹt nhưng bị từ chối vì máy đang được dùng. "
            "Đăng xuất khi xong để người khác vào được.",
        )

    def remind_remaining(self, decision: Decision, extended: bool = False) -> None:
        """noop(already_active): tell the user the current deadline (BR-008a, D-033)."""
        s = self._store.active_session()
        if s is None:
            return
        deadline = self._deadline_utc(s)
        if extended:
            self._os.notify(s.os_username, "Đã gia hạn phiên", f"Phiên kéo dài tới {local_datetime(deadline):%H:%M}.")
        else:
            minutes = max(0, round((deadline - self._wall()) / 60))
            self._os.notify(s.os_username, "Bạn đang trong phiên của mình", f"Còn khoảng {minutes} phút.")

    # ------------------------------------------------------------------ startup recovery & planned shutdown
    def recover_when_possible(self, *args, sleep: Callable[[float], None] = time.sleep) -> None:
        """Wait for logind instead of dying: systemd gives up on a service that keeps failing at start (D-037)."""
        while True:
            try:
                return self.recover(*args)
            except LogindError as exc:
                log.warning("logind did not answer, session recovery waits: %s", exc)
                sleep(1.0)

    def recover(self, boot_id: str, previous: tuple[str, float] | None, profiles: list[str]) -> None:
        """swipe-login.md 'Recovery khi Agent khởi động lại' + D-017 (OS session with no LocalSession).

        `previous is None` means edge.db has no liveness (first start or rebuilt): handled like a reboot for what the
        store holds, but a desktop still running is never trusted blindly, it goes through the orphan check below.
        """
        now = self._wall()
        active, pending = self._store.active_session(), self._store.pending_session()
        rebooted = previous is None or previous[0] != boot_id
        if rebooted:
            last_alive = previous[1] if previous else now
            if active:
                self._store.end_session(
                    active.session_id, "abandoned", "workstation_rebooted", "reconstructed", last_alive
                )
            if pending:
                self._store.discard_pending(pending.session_id, now)
        else:
            self._recover_same_boot(active, pending, now)
        self._end_orphans(profiles)

    def _recover_same_boot(self, active: SessionRow | None, pending: SessionRow | None, now: float) -> None:
        if active:
            gui = self._os.gui_session(active.os_username)
            if gui is None:
                self._store.end_session(active.session_id, "abandoned", "os_session_lost", "reported", now)
            elif self._expired(active) and self._os.teardown(active.os_username).clean:
                self._store.end_session(active.session_id, "forced_logout", "schedule_expired", "reported", now)
        if pending:
            gui = self._os.gui_session(pending.os_username)
            fresh = gui is not None and gui.created_at > pending.decided_at - CREATED_AFTER_TOLERANCE
            if fresh and not self._expired(pending) and self._store.active_session() is None:
                self._store.activate_session(pending.session_id, gui.session_id, gui.created_at)
            else:
                self._store.discard_pending(pending.session_id, now)

    def _end_orphans(self, profiles: list[str]) -> None:
        """D-017: a desktop with no LocalSession has no deadline, so it is ended; a failed teardown is retried."""
        if self._store.active_session() is not None or self._store.pending_session() is not None:
            return
        for name in profiles:
            gui = self._os.gui_session(name)
            if gui is not None:
                self._orphans[name] = gui.session_id
        self._retry_orphans()

    def _retry_orphans(self) -> None:
        tracked = {s.os_session_id for s in (self._store.active_session(),) if s is not None}
        for name, os_session_id in sorted(self._orphans.items()):
            gui = self._os.gui_session(name)
            if gui is None or gui.session_id != os_session_id or gui.session_id in tracked:
                del self._orphans[name]  # the orphan is gone; whatever runs now is not ours to end
            elif self._os.teardown(name).clean:
                del self._orphans[name]
