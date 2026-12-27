"""`nfc-agent profile`: what it changes and, above all, which accounts it refuses to touch (D-045)."""

from subprocess import CompletedProcess

import pytest

from nfc_agent.app.profile_setup import ProfileSetup, SetupError


class Machine:
    """Answers the system commands the way Ubuntu 22.04 does, over a small in-memory account."""

    def __init__(self, root, uid=None, groups=(), password="P", sudo=False):
        self.root, self.uid, self.groups, self.password, self.sudo = root, uid, set(groups), password, sudo
        self.sshd_broken = False
        self.changes = []
        for d in ("etc", "run", "usr/sbin", "var/spool/cron/crontabs", "var/lib/systemd/linger"):
            (root / d).mkdir(parents=True)

    def install_sshd(self):
        (self.root / "usr/sbin/sshd").touch()

    def __call__(self, *cmd):
        out, rc = "", 0
        match cmd:
            case ("getent", "passwd", name):
                rc = 0 if self.uid is not None else 2
                out = f"{name}:x:{self.uid}:{self.uid}::/home/{name}:/bin/bash\n"
            case ("id", "-nG", _):
                out = " ".join(self.groups)
            case ("passwd", "-S", name):
                out = f"{name} {self.password} 11/11/2026 0 99999 7 -1\n"
            case ("sudo", "-l", "-U", name):
                out = "may run the following" if self.sudo else f"User {name} is not allowed to run sudo on pc.\n"
            case (tool, "-T") if tool.endswith("sshd"):
                rule = self.root / "etc/ssh/sshd_config.d/00-nfc-agent.conf"
                rc = 255 if self.sshd_broken and rule.exists() else 0
                out = "port 22\n" + (rule.read_text().lower() if rule.exists() else "")
            case _:
                self.changes.append(cmd[0])
                if cmd[0] == "useradd":
                    self.uid, self.groups, self.password = 1001, {"labstudent"}, "L"
                elif cmd[0] == "usermod":
                    self.groups.add("labstudent")
                elif cmd[0] == "passwd":
                    self.password = "L"
                elif cmd[0] == "loginctl":
                    (self.root / "var/lib/systemd/linger" / cmd[-1]).unlink()
        return CompletedProcess(cmd, rc, out, "boom" if rc else "")


def missing(setup):
    return [what for ok, what in setup.check() if not ok]


@pytest.mark.parametrize("ssh", [True, False])
def test_new_account_passes_check_and_a_second_run_changes_nothing(tmp_path, ssh):
    pc = Machine(tmp_path)
    if ssh:
        pc.install_sshd()
    setup = ProfileSetup("student", tmp_path, pc)
    assert missing(setup) == ["account student exists"]
    assert setup.add()
    assert missing(setup) == []
    assert ("systemctl" in pc.changes) == ssh
    assert setup.add() == []


def test_account_prepared_by_hand_gets_only_what_is_missing(tmp_path):
    pc = Machine(tmp_path, uid=1001, groups=["labstudent"], password="L")
    pc.install_sshd()
    (tmp_path / "etc/cron.deny").write_text("other")
    (tmp_path / "var/lib/systemd/linger/student").touch()
    setup = ProfileSetup("student", tmp_path, pc)
    assert missing(setup) == ["SSH closed", "cron closed", "nothing kept running after logout (linger off)"]
    assert len(setup.add()) == 3
    assert missing(setup) == []
    assert (tmp_path / "etc/cron.deny").read_text() == "other\nstudent\n"


@pytest.mark.parametrize(
    "account",
    [
        dict(uid=1000, groups=["sudo"], sudo=True),
        dict(uid=1001, groups=["labstudent"], password="L", sudo=True),
        dict(uid=33, password="L"),
        dict(uid=1002),  # someone's own account: a usable password and not in the group
    ],
)
def test_refuses_accounts_that_are_not_for_sharing(tmp_path, account):
    pc = Machine(tmp_path, **account)
    with pytest.raises(SetupError):
        ProfileSetup("someone", tmp_path, pc).add()
    assert pc.changes == []
    assert list((tmp_path / "etc").iterdir()) == []


def test_refuses_the_account_running_the_command(tmp_path, monkeypatch):
    monkeypatch.setenv("SUDO_USER", "tech")
    pc = Machine(tmp_path, uid=1000, password="L")
    with pytest.raises(SetupError, match="you are using"):
        ProfileSetup("tech", tmp_path, pc).add()
    assert pc.changes == []


@pytest.mark.parametrize("name", ["", "Student", "-rf", "a/b", "student\n", "a" * 33])
def test_refuses_bad_names(tmp_path, name):
    with pytest.raises(SetupError):
        ProfileSetup(name, tmp_path, Machine(tmp_path))


def test_broken_ssh_configuration_is_rolled_back(tmp_path):
    pc = Machine(tmp_path)
    pc.install_sshd()
    pc.sshd_broken = True
    with pytest.raises(SetupError, match="unchanged"):
        ProfileSetup("student", tmp_path, pc).add()
    assert list((tmp_path / "etc/ssh/sshd_config.d").iterdir()) == []
    assert "systemctl" not in pc.changes


def test_allow_files_are_reported_but_never_edited(tmp_path):
    pc = Machine(tmp_path)
    (tmp_path / "etc/cron.allow").write_text("student\n")
    (tmp_path / "etc/at.allow").write_text("teacher\n")
    setup = ProfileSetup("student", tmp_path, pc)
    setup.add()
    assert missing(setup) == ["cron closed"]
    assert (tmp_path / "etc/cron.allow").read_text() == "student\n"
    assert not (tmp_path / "etc/cron.deny").exists()


def test_leftover_crontab_is_reported_and_kept(tmp_path):
    pc = Machine(tmp_path)
    crontab = tmp_path / "var/spool/cron/crontabs/student"
    crontab.write_text("* * * * * x\n")
    setup = ProfileSetup("student", tmp_path, pc)
    setup.add()
    assert missing(setup) == ["no crontab left behind"]
    assert crontab.exists()
