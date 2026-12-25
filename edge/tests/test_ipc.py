"""One-time login permission (swipe-login.md principle 4) and the local sockets (Linux only)."""

import json
import os
import socket
import sys
import threading
import time

import pytest

from nfc_agent.infra.ipc import LOGIN_PERMISSION_TTL, AuthGate


class FakeClock:
    def __init__(self):
        self.t = 100.0

    def __call__(self):
        return self.t


def test_permission_is_single_use():
    gate = AuthGate()
    gate.stage("e1", "student")
    assert gate.consume("student") == (True, "student")
    assert gate.consume("student") == (False, "no_pending_login")
    assert gate.clear() == "e1"
    assert gate.clear() == "e1"


def test_clear_revokes_unused_permission_without_remembering_it_as_consumed():
    gate = AuthGate()
    gate.stage("e1", "student")
    assert gate.clear() is None
    assert gate.consume("student") == (False, "no_pending_login")


def test_permission_expires():
    clock = FakeClock()
    gate = AuthGate(clock)
    gate.stage("e1", "student")
    clock.t += LOGIN_PERMISSION_TTL + 0.1
    assert gate.consume("student") == (False, "expired")
    assert gate.clear() is None


def test_pam_user_must_match_target_profile():
    """ADR-005: PAM_USER must equal the profile the decision resolved; a mismatch does not burn the permission."""
    gate = AuthGate()
    gate.stage("e1", "student")
    assert gate.consume("labadmin") == (False, "user_mismatch")
    assert gate.consume("student") == (True, "student")


def test_empty_pam_user_gets_target_profile():
    gate = AuthGate()
    gate.stage("e1", "student")
    assert gate.consume("") == (True, "student")


linux_only = pytest.mark.skipif(sys.platform != "linux", reason="AF_UNIX + SO_PEERCRED")


@linux_only
def test_pam_channel_end_to_end(tmp_path):
    from nfc_agent.infra.ipc import PamServer

    gate = AuthGate()
    consumed = []
    server = PamServer(gate, tmp_path / "pam.sock", on_consumed=consumed.append)
    server.start()

    def ask(user):
        with socket.socket(socket.AF_UNIX) as s:
            s.connect(str(tmp_path / "pam.sock"))
            s.sendall(f"AUTH {user}\n".encode())
            return s.recv(256).decode().strip()

    expected_root = os.geteuid() == 0
    gate.stage("e1", "student")
    reply = ask("student")
    if expected_root:
        assert reply == "GRANTED student" and consumed == ["student"]
    else:
        assert reply == "DENIED not_root"  # non-root peers are refused (SO_PEERCRED)


@linux_only
def test_greeter_hub_pushes_after_ready(tmp_path):
    import grp

    from nfc_agent.infra.ipc import GreeterHub

    group = grp.getgrgid(os.getgid()).gr_name
    if os.geteuid() != 0:
        pytest.skip("chown to a group needs root/CAP_CHOWN")
    hub = GreeterHub(tmp_path / "push.sock", group)
    hub.start()
    with socket.socket(socket.AF_UNIX) as s:
        s.connect(str(tmp_path / "push.sock"))
        s.sendall(b'{"action": "greeter_ready"}\n')
        assert hub.ready.wait(2)
        assert hub.push({"event": "card_granted", "os_username": "student"})
        s.settimeout(2)
        assert json.loads(s.recv(256))["event"] == "card_granted"
    time.sleep(0.1)


@linux_only
def test_grant_waits_for_the_greeter_unless_replaced_or_old(tmp_path):
    """D-037: right after a logout there is no greeter for a few seconds."""
    from nfc_agent.infra.ipc import GRANT_HOLD, GreeterHub

    clock = FakeClock()
    hub = GreeterHub(tmp_path / "push.sock", group=None, clock=clock)
    hub.start()

    def first_events():
        with socket.socket(socket.AF_UNIX) as s:
            s.settimeout(0.5)
            s.connect(str(tmp_path / "push.sock"))
            s.sendall(b'{"action": "greeter_ready"}\n')
            try:
                return s.recv(1024).decode()
            except TimeoutError:
                return ""
            finally:
                s.shutdown(socket.SHUT_RDWR)

    def wait_disconnected():
        for _ in range(100):
            if not hub.ready.is_set():
                return
            time.sleep(0.02)

    grant = {"event": "card_granted", "os_username": "student"}
    assert not hub.push(grant)
    assert "card_granted" in first_events()
    wait_disconnected()
    assert first_events() == ""  # delivered once
    wait_disconnected()
    hub.push(grant)
    hub.push({"event": "card_denied", "reason": "reader_error"})  # a card brushing past revokes nothing
    assert "card_granted" in first_events()
    wait_disconnected()
    hub.push(grant)
    hub.forget_grant()
    assert first_events() == ""
    wait_disconnected()
    hub.push(grant)
    clock.t += GRANT_HOLD
    assert first_events() == ""


@linux_only
def test_every_ready_greeter_gets_the_current_status_once(tmp_path):
    from nfc_agent.infra.ipc import GreeterHub

    hub = GreeterHub(tmp_path / "push.sock", group=None)
    hub.start()
    hub.set_status({"event": "machine_status", "reader": False})  # before any greeter
    for expected in (False, True):
        with socket.socket(socket.AF_UNIX) as s:
            s.settimeout(2)
            s.connect(str(tmp_path / "push.sock"))
            s.sendall(b'{"action": "greeter_ready"}\n')
            lines = s.makefile()
            assert json.loads(lines.readline())["reader"] is expected
            hub.set_status({"event": "machine_status", "reader": expected})  # unchanged: not sent again
            hub.set_status({"event": "machine_status", "reader": not expected})
            assert json.loads(lines.readline())["reader"] is (not expected)
            lines.close()


@linux_only
def test_greeter_that_stops_reading_never_blocks_the_agent(tmp_path):
    from nfc_agent.infra.ipc import GreeterHub

    hub = GreeterHub(tmp_path / "push.sock", group=None)
    hub.start()
    with socket.socket(socket.AF_UNIX) as s:
        s.connect(str(tmp_path / "push.sock"))
        s.sendall(b'{"action": "greeter_ready"}\n')
        assert hub.ready.wait(2)
        sender = threading.Thread(target=lambda: [hub.push({"x": "y" * 4096}) for _ in range(2000)], daemon=True)
        sender.start()
        sender.join(5)
        assert not sender.is_alive() and not hub.push({})
