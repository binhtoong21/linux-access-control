#!/usr/bin/env python3
# PyGObject (gi) is a Linux system package (python3-gi, gir1.2-lightdm-1) and its modules are generated at runtime,
# so a dev venv on Windows cannot resolve them. The greeter only runs on the workstation.
# pyright: reportMissingImports=false, reportMissingModuleSource=false, reportAttributeAccessIssue=false
"""Lab Custom Greeter (ADR-005 §3–5): waits for the agent's push events and logs the shared profile in.

Runs as user `lightdm` under LightDM, started through lab-greeter-wrapper.sh. Holds no business logic: the agent
decides; the greeter shows the result (greeter_state, greeter_view) and drives LightDM. Password fallback is for
technicians (D-007.2).
"""

import json
import signal
import socket
import sys
import threading
import time

import gi

gi.require_version("Gtk", "3.0")
gi.require_version("LightDM", "1")
from gi.repository import GLib, Gtk, LightDM  # noqa: E402
from greeter_state import GreeterState  # noqa: E402
from greeter_view import GreeterView  # noqa: E402

PUSH_SOCK = "/run/nfc/greeter-push.sock"
STARTUP_HANDSHAKE = 1.2  # seconds before greeter_ready (ADR-005 §4, S6/S7)
REFRESH_MS = 250
WELCOME_MS = 1500  # the screen goes black once the session starts: leave time to read the welcome (D-034, D-036)


class LabGreeter:
    def __init__(self):
        self.state = GreeterState(time.monotonic())
        self.view = GreeterView(self.on_password, self.on_form_closed)
        self.mode = None  # authentication in progress: None | "card" | "password"
        self.password = ""
        self.start_id = None  # delayed session start of a card login

        self.greeter = LightDM.Greeter()
        self.greeter.connect("show-prompt", self.on_prompt)
        self.greeter.connect("authentication-complete", self.on_auth_complete)
        self.greeter.connect_to_daemon_sync()
        self.session_key = self._pick_session()
        self.view.connect("destroy", Gtk.main_quit)
        self.view.show_all()
        GLib.timeout_add(REFRESH_MS, self._refresh)
        threading.Thread(target=self._ipc_loop, daemon=True).start()

    def _refresh(self):
        self.view.set_machine(self.state.machine)
        self.view.set_screen(self.state.screen(time.monotonic()))
        return True

    @staticmethod
    def _pick_session():
        keys = [s.get_key() for s in LightDM.get_sessions()]
        return next((k for k in ("ubuntu", "ubuntu-xorg", "gnome") if k in keys), keys[0] if keys else "ubuntu")

    # ---------------------------------------------------------------- agent events
    def _ipc_loop(self):
        time.sleep(STARTUP_HANDSHAKE)
        while True:
            try:
                with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
                    s.connect(PUSH_SOCK)
                    s.sendall(b'{"action": "greeter_ready"}\n')
                    GLib.idle_add(self._on_link, True)
                    buf = b""
                    while chunk := s.recv(4096):
                        buf += chunk
                        while b"\n" in buf:
                            line, buf = buf.split(b"\n", 1)
                            if line.strip():
                                GLib.idle_add(self._on_event, json.loads(line))
            except (OSError, ValueError):
                pass
            GLib.idle_add(self._on_link, False)
            time.sleep(0.5)  # agent not up yet or restarted: keep trying, fallback stays usable

    def _on_link(self, up):
        if up:
            self.state.connected()
        else:
            self.state.disconnected(time.monotonic())
        return False

    def _on_event(self, ev):
        if isinstance(ev, dict):
            self.state.on_event(ev, time.monotonic())
            if ev.get("event") == "card_granted":
                self.view.close_form()
                self._authenticate("card", ev.get("os_username"))
            self._refresh()
        return False

    # ---------------------------------------------------------------- technician form
    def on_password(self, user, password):
        self.state.clear_result()
        self._authenticate("password", user, password)

    def on_form_closed(self):
        if self.mode == "password":
            self.mode, self.password = None, ""
            try:
                self.greeter.cancel_authentication()
            except GLib.Error as exc:
                print(f"cancel authentication: {exc}", file=sys.stderr)

    # ---------------------------------------------------------------- LightDM
    def _authenticate(self, mode, user, password=""):
        if self.start_id is not None:  # a newer login replaces one still showing its welcome
            GLib.source_remove(self.start_id)
            self.start_id = None
        self.mode, self.password = mode, password
        if not isinstance(user, str) or not user:  # "" would make LightDM prompt for a name
            self._failed()
            return
        try:
            if self.greeter.get_in_authentication():
                self.greeter.cancel_authentication()
            self.greeter.authenticate(user)
        except GLib.Error as exc:
            print(f"authenticate: {exc}", file=sys.stderr)
            self._failed()

    def on_prompt(self, greeter, _text, _prompt_type):
        # Card logins are already authorized by pam_nfc.so; only the technician fallback types a password.
        if self.mode is None:
            return
        try:
            greeter.respond(self.password)
        except GLib.Error as exc:
            print(f"respond: {exc}", file=sys.stderr)
            self._failed()

    def on_auth_complete(self, greeter):
        if self.mode is None:  # a cancelled authentication also completes
            return
        if not greeter.get_is_authenticated():
            self._failed()
        elif self.mode == "card":
            self.start_id = GLib.timeout_add(WELCOME_MS, self._start_session)
        else:
            self._start_session()

    def _start_session(self):
        self.start_id = None
        try:
            self.greeter.start_session_sync(self.session_key)
        except GLib.Error as exc:
            print(f"start session: {exc}", file=sys.stderr)
            self._failed("Không mở được phiên làm việc")
        else:
            self.mode, self.password = None, ""
        return False

    def _failed(self, form_text="Sai tài khoản hoặc mật khẩu"):
        mode, self.mode, self.password = self.mode, None, ""
        if mode == "password":
            self.view.form_failed(form_text)
        elif mode == "card":
            self.state.login_failed(time.monotonic())
            self._refresh()


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))  # clean exit 0 when LightDM hands over (S10)
    lab_greeter = LabGreeter()
    Gtk.main()
