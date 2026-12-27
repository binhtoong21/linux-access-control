"""`nfc-agent profile add|check`: prepare a shared account and close the ways around the card (D-045)."""

from __future__ import annotations

import os
import re
import subprocess
from pathlib import Path

from .agent import PROFILE_GROUP

NAME = re.compile(r"[a-z_][a-z0-9_-]{0,31}")  # same rule as workstation_profiles.os_username
SSHD_RULE = f"# Shared accounts log in with a card only (nfc-agent).\nDenyGroups {PROFILE_GROUP}\n"


class SetupError(Exception):
    """Nothing further was changed; the message tells the technician what to do."""


def _run(*cmd: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(cmd, capture_output=True, text=True, env={**os.environ, "LC_ALL": "C"})


class ProfileSetup:
    def __init__(self, account: str, root: Path = Path("/"), run=_run) -> None:
        if not NAME.fullmatch(account):
            raise SetupError(f"{account!r} is not a valid account name")
        self.account = account
        self.run = run
        self.sshd = root / "usr/sbin/sshd"
        self.sshd_rule = root / "etc/ssh/sshd_config.d/00-nfc-agent.conf"
        self.sshd_runtime = root / "run/sshd"
        self.etc = root / "etc"
        self.crontab = root / "var/spool/cron/crontabs" / account
        self.linger = root / "var/lib/systemd/linger" / account

    def _do(self, *cmd: str) -> str:
        done = self.run(*cmd)
        if done.returncode != 0:
            raise SetupError(f"`{' '.join(cmd)}` failed: {done.stderr.strip()}")
        return done.stdout

    def _uid(self) -> int | None:
        entry = self.run("getent", "passwd", self.account)
        return int(entry.stdout.split(":")[2]) if entry.returncode == 0 else None

    def _in_group(self) -> bool:
        return PROFILE_GROUP in self.run("id", "-nG", self.account).stdout.split()

    def _locked(self) -> bool:
        return self._do("passwd", "-S", self.account).split()[1] == "L"

    def _has_sudo(self) -> bool:
        # Anything but a clear "no" counts as yes: this decides whether an account may be locked.
        return "is not allowed to run sudo" not in self.run("sudo", "-l", "-U", self.account).stdout

    def _ssh_closed(self) -> bool:
        if not self.sshd.exists():
            return self.sshd_rule.exists()  # in place already if SSH is installed later
        self.sshd_runtime.mkdir(mode=0o755, exist_ok=True)  # sshd -T needs it even when the service never ran
        rules = (line.split() for line in self._do(str(self.sshd), "-T").splitlines())
        return any(rule[:1] == ["denygroups"] and PROFILE_GROUP in rule[1:] for rule in rules)

    def _names(self, file: str) -> list[str] | None:
        path = self.etc / file
        return path.read_text().split() if path.exists() else None

    def _jobs_closed(self, tool: str) -> bool:
        allowed = self._names(f"{tool}.allow")
        if allowed is not None:
            return self.account not in allowed  # the .deny file is not even read
        denied = self._names(f"{tool}.deny")
        if denied is None:
            return tool == "at"  # with neither file, `at` is for root only and `crontab` is for everyone
        return self.account in denied

    def check(self) -> list[tuple[bool, str]]:
        uid = self._uid()
        if uid is None:
            return [(False, f"account {self.account} exists")]
        return [
            (uid >= 1000, "ordinary account (UID 1000 or above)"),
            (self._in_group(), f"in group {PROFILE_GROUP}"),
            (self._locked(), "password locked"),
            (not self._has_sudo(), "no sudo rights"),
            (self._ssh_closed(), "SSH closed"),
            (self._jobs_closed("cron"), "cron closed"),
            (self._jobs_closed("at"), "at closed"),
            (not self.crontab.exists(), "no crontab left behind"),
            (not self.linger.exists(), "nothing kept running after logout (linger off)"),
        ]

    def _refuse_personal_account(self, uid: int) -> None:
        if uid < 1000 or self.account == "nobody":
            raise SetupError(f"{self.account} is a system account")
        if self.account == os.environ.get("SUDO_USER"):
            raise SetupError(f"{self.account} is the account you are using")
        if self._has_sudo():
            raise SetupError(f"{self.account} has sudo rights; a shared account must not")
        if not self._in_group() and not self._locked():
            raise SetupError(
                f"{self.account} has a password and may belong to someone; "
                f"if it is meant to be shared, run `sudo passwd -l {self.account}` first"
            )

    def add(self) -> list[str]:
        """Bring the account to a state `check` accepts, touching only what is missing. Returns what changed."""
        changed = []
        uid = self._uid()
        if uid is not None:
            self._refuse_personal_account(uid)
        self._do("groupadd", "-f", PROFILE_GROUP)
        if uid is None:
            self._do("useradd", "-m", "-s", "/bin/bash", "-G", PROFILE_GROUP, self.account)
            changed.append(f"created account {self.account}")
        elif not self._in_group():
            self._do("usermod", "-aG", PROFILE_GROUP, self.account)
            changed.append(f"added to group {PROFILE_GROUP}")
        if not self._locked():
            self._do("passwd", "-l", self.account)
            changed.append("locked the password")
        if not self._ssh_closed():
            self._close_ssh()
            changed.append(f"closed SSH ({self.sshd_rule})")
        for tool in ("cron", "at"):
            if not self._jobs_closed(tool) and self._names(f"{tool}.allow") is None:
                self._deny(self.etc / f"{tool}.deny")
                changed.append(f"closed {tool} (/etc/{tool}.deny)")
        if self.linger.exists():
            self._do("loginctl", "disable-linger", self.account)
            changed.append("turned linger off")
        return changed

    def _close_ssh(self) -> None:
        old = self.sshd_rule.read_bytes() if self.sshd_rule.exists() else None
        self.sshd_rule.parent.mkdir(mode=0o755, parents=True, exist_ok=True)
        self.sshd_rule.write_text(SSHD_RULE)
        self.sshd_rule.chmod(0o644)
        if not self.sshd.exists():
            return
        try:
            closed = self._ssh_closed()
            reason = "sshd_config does not include sshd_config.d"
        except SetupError as err:
            closed, reason = False, str(err)
        if not closed:  # never leave a configuration sshd might refuse to start with
            if old is None:
                self.sshd_rule.unlink()
            else:
                self.sshd_rule.write_bytes(old)
            raise SetupError(f"could not close SSH, its configuration is unchanged: {reason}")
        self._do("systemctl", "try-reload-or-restart", "ssh.service")

    def _deny(self, path: Path) -> None:
        text = path.read_text() if path.exists() else ""
        if text and not text.endswith("\n"):
            text += "\n"
        path.write_text(text + self.account + "\n")
        path.chmod(0o644)  # crontab does not run as root
