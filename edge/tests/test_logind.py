"""logind adapter with a fake command runner: what counts as logged out, and who gets killed (ADR-008, D-037)."""

import subprocess

import pytest

from nfc_agent.infra.logind import Logind, LogindError

PROPS = "Seat=seat0\nClass=user\nState=active\nType=x11\nTimestampMonotonic=5000000\n"


class Commands:
    def __init__(self, *, listing=(0, "c2 1001 student seat0\n", ""), props=(0, PROPS, "")):
        self.replies = {"list-sessions": listing, "show-session": props}
        self.calls: list[list[str]] = []

    def __call__(self, cmd):
        self.calls.append(cmd)
        code, out, err = self.replies.get(cmd[1], (0, "", ""))
        return subprocess.CompletedProcess(cmd, code, out, err)


def logind(run, gone_after=0):
    clock = {"t": 100.0, "checks": 0}
    os_ = Logind(run=run, sleep=lambda s: clock.update(t=clock["t"] + s), monotonic=lambda: clock["t"], wall=lambda: 0)

    def user_gone(_username):
        clock["checks"] += 1
        return clock["checks"] > gone_after

    os_.user_gone = user_gone
    return os_


def test_desktop_on_seat0_is_found():
    assert logind(Commands()).gui_session("student").session_id == "c2"


def test_no_session_means_logged_out():
    assert logind(Commands(listing=(0, "", ""))).gui_session("student") is None
    ended_meanwhile = Commands(props=(1, "", "Failed to get session path: No session 'c2' known"))
    assert logind(ended_meanwhile).gui_session("student") is None


@pytest.mark.parametrize("broken", [{"listing": (1, "", "timed out")}, {"props": (1, "", "Connection timed out")}])
def test_logind_failure_is_never_read_as_logged_out(broken):
    with pytest.raises(LogindError):
        logind(Commands(**broken)).gui_session("student")


def test_teardown_of_a_user_already_gone_runs_nothing():
    run = Commands()
    assert logind(run).teardown("student").clean and run.calls == []


def test_teardown_kills_by_uid_what_loginctl_cannot_reach():
    run = Commands()
    result = logind(run, gone_after=45).teardown("student")  # still there after the 2 s grace period
    assert result.clean and result.used_sigkill
    assert ["pkill", "-KILL", "-u", "student"] in run.calls


def test_polite_teardown_does_not_kill():
    run = Commands()
    result = logind(run, gone_after=3).teardown("student")
    assert result.clean and not result.used_sigkill and not any(c[0] == "pkill" for c in run.calls)


def test_restoring_the_home_restarts_the_unit_of_that_account():
    run = Commands()
    assert logind(run).restore_home("student")
    assert run.calls == [["systemctl", "restart", "nfc-home@student.service"]]
    run.replies["restart"] = (1, "", "failed")
    assert not logind(run).restore_home("student")
