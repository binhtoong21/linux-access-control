"""What the login screen says, without GTK (edge/greeter is not a package: LightDM runs it as a script)."""

import sys
from datetime import date
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "greeter"))
import greeter_state as gs  # noqa: E402

REASONS = (
    "unknown_card card_disabled user_inactive no_schedule out_of_schedule ambiguous_profile profile_disabled "
    "profile_not_found workstation_busy already_active data_stale invalid_uid reader_error internal_error"
).split()
GRANTED = {"event": "card_granted", "display_name": "An (SV001)"}


def denied(reason):
    return {"event": "card_denied", "reason": reason}


def status(reader=True, data="ok"):
    return {"event": "machine_status", "machine": "lab-a-01", "reader": reader, "data": data}


@pytest.fixture
def state():
    s = gs.GreeterState(0.0)
    s.connected()
    return s


@pytest.mark.parametrize("reason", REASONS)
def test_every_reason_has_its_own_text(state, reason):
    state.on_event(denied(reason), 0.0)
    assert state.screen(0.0) not in (gs.OTHER_DENIED, gs.IDLE)


@pytest.mark.parametrize(
    "ev", [{}, {"event": "new"}, {"event": ["x"]}, {"event": "machine_status", "machine": 1, "data": None}]
)
def test_unknown_events_are_ignored(state, ev):
    state.on_event(ev, 0.0)
    assert state.screen(0.0) == gs.IDLE and state.machine == ""


@pytest.mark.parametrize("reason", ["brand_new", None, ["x"]])
def test_unknown_reason_still_refuses_visibly(state, reason):
    state.on_event(denied(reason), 0.0)
    assert state.screen(0.0) == gs.OTHER_DENIED


def test_refusal_goes_back_to_idle(state):
    state.on_event(denied("no_schedule"), 0.0)
    assert state.screen(5.9) == gs.DENIED["no_schedule"]
    assert state.screen(6.0) == gs.IDLE


def test_granted_outlives_an_earlier_refusal(state):
    state.on_event(denied("reader_error"), 0.0)
    state.on_event(GRANTED, 1.0)
    assert state.screen(30.9).title == "Xin chào, An (SV001)"
    assert state.screen(31.0) == gs.IDLE


def test_new_result_replaces_the_old_one(state):
    state.on_event(GRANTED, 0.0)
    state.login_failed(1.0)
    assert state.screen(1.0) == gs.LOGIN_FAILED
    state.clear_result()
    assert state.screen(1.0) == gs.IDLE


def test_machine_problems_are_shown_until_they_end(state):
    state.on_event(status(reader=False, data="stale"), 0.0)
    assert state.machine == "lab-a-01" and state.screen(999.0) == gs.NO_READER
    state.on_event(denied("reader_error"), 1000.0)
    assert state.screen(1000.0) == gs.UNREAD
    state.on_event(status(data="none"), 1000.0)
    assert state.screen(1006.0) == gs.NO_DATA
    state.on_event(status(), 1007.0)
    assert state.screen(1007.0) == gs.IDLE


def test_agent_loss_is_shown_after_the_grace_period():
    state = gs.GreeterState(0.0)
    state.disconnected(5.0)  # every failed retry reports again; the first loss counts
    assert state.screen(9.9) == gs.IDLE
    assert state.screen(10.0) == gs.AGENT_LOST
    state.connected()
    assert state.screen(11.0) == gs.IDLE
    state.disconnected(20.0)
    state.disconnected(29.0)
    assert state.screen(29.9) == gs.IDLE and state.screen(30.0) == gs.AGENT_LOST


def test_vietnamese_date():
    assert gs.vietnamese_date(date(2026, 12, 9)) == "Thứ Tư, 9/12/2026"
    assert gs.vietnamese_date(date(2026, 12, 13)) == "Chủ Nhật, 13/12/2026"


def test_card_moving_while_the_desktop_opens_keeps_the_welcome(state):
    state.on_event(GRANTED, 0.0)
    state.on_event(denied("reader_error"), 1.0)
    assert state.screen(1.0).tone == "ok"
    state.login_failed(2.0)
    state.on_event(denied("reader_error"), 3.0)
    assert state.screen(3.0) == gs.UNREAD
