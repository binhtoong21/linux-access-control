#!/usr/bin/env python3
"""Shows one state of the login screen without LightDM or the agent: greeter_preview.py <state> | --list (needs GTK)."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "greeter"))
from greeter_state import AGENT_GRACE, DENIED, GreeterState  # noqa: E402

EVENTS = {
    "idle": {},
    "granted": {"event": "card_granted", "display_name": "Nguyễn Thị Phương Thảo (B21DCCN001)"},
    "granted_long": {
        "event": "card_granted",
        "display_name": "Công Tằng Tôn Nữ Hoàng Nguyễn Thị Phương Thảo Quỳnh Hương (B21DCCN001)",
    },
    "wait": {"event": "teardown_wait"},
    "failed": {"event": "teardown_failed"},
    "reader": {"event": "machine_status", "machine": "lab-a-01", "reader": False, "data": "ok"},
    "data": {"event": "machine_status", "machine": "lab-a-01", "reader": True, "data": "stale"},
    "agent": {},
    "form": {},
    "form_error": {},
    "form_busy": {},
    **{f"denied_{r}": {"event": "card_denied", "reason": r} for r in DENIED},
}


def main() -> None:
    name = sys.argv[1] if len(sys.argv) > 1 else "idle"
    if name not in EVENTS:
        print("\n".join(EVENTS))
        return
    from greeter_view import GreeterView, Gtk

    state = GreeterState(0.0)
    if name != "agent":
        state.connected()
    state.on_event({"event": "machine_status", "machine": "lab-a-01", "reader": True, "data": "ok"}, 0.0)
    state.on_event(EVENTS[name], 0.0)

    view = GreeterView(lambda _user, _password: None)
    view.connect("destroy", Gtk.main_quit)
    view.set_machine(state.machine)
    view.set_screen(state.screen(AGENT_GRACE if name == "agent" else 0.0))
    view.show_all()
    if name.startswith("form"):
        view.open_form()
    if name == "form_error":
        view._user.set_text("labadmin")
        view.form_failed("Sai tài khoản hoặc mật khẩu")
    if name == "form_busy":
        view._user.set_text("labadmin")
        view._submit(None)
    Gtk.main()


if __name__ == "__main__":
    main()
