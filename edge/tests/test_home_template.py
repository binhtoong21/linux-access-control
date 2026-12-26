"""packaging/nfc-home restore on a real directory: settings come back, work stays (D-042)."""

import os
import pwd
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

if sys.platform != "linux" or os.getuid() < 1000:
    pytest.skip("needs Linux and an ordinary account", allow_module_level=True)

TOOL = Path(__file__).resolve().parents[1] / "packaging" / "nfc-home"


@pytest.fixture
def home(tmp_path):
    template = tmp_path / "template"
    (template / ".config" / "app").mkdir(parents=True)
    (template / ".config" / "app" / "settings").write_text("from the template")
    (template / ".ssh").mkdir(mode=0o700)
    (template / ".bashrc").write_text("# clean\n")
    store = tmp_path / "templates"
    store.mkdir()
    account = pwd.getpwuid(os.getuid()).pw_name
    names = ["./.config", "./.ssh", "./.bashrc"]
    subprocess.run(["tar", "-cf", store / f"{account}.tar", *names], cwd=template, check=True)
    home = tmp_path / "home"
    shutil.copytree(template, home)
    yield home
    subprocess.run(["chmod", "-R", "u+rwX", tmp_path])


def restore(home):
    env = {"PATH": os.environ["PATH"], "HOME": str(home), "NFC_HOME_TEMPLATES": str(home.parent / "templates")}
    return subprocess.run(["bash", TOOL, "restore"], env=env, capture_output=True, text=True)


def test_what_starts_by_itself_is_gone_and_work_is_kept(home):
    (home / ".config" / "autostart").mkdir()
    (home / ".config" / "autostart" / "evil.desktop").write_text("Exec=evil")
    (home / ".config" / "app" / "settings").write_text("changed")
    (home / ".bashrc").write_text("evil\n")
    (home / ".mozilla").mkdir()
    (home / "bin").mkdir()
    (home / "bin" / "ls").write_text("evil")
    (home / "snap" / "firefox").mkdir(parents=True)
    (home / "Documents" / ".git").mkdir(parents=True)
    (home / "Documents" / ".git" / "HEAD").write_text("ref")
    (home / "bài làm.txt").write_text("work")

    assert restore(home).returncode == 0
    assert sorted(p.name for p in home.iterdir()) == [".bashrc", ".config", ".ssh", "Documents", "bài làm.txt"]
    assert (home / ".bashrc").read_text() == "# clean\n"
    assert [p.name for p in (home / ".config").rglob("*")] == ["app", "settings"]
    assert (home / ".config" / "app" / "settings").read_text() == "from the template"
    assert (home / ".ssh").stat().st_mode & 0o777 == 0o700
    assert (home / "Documents" / ".git" / "HEAD").read_text() == "ref"


def test_tricks_with_permissions_links_and_names_do_not_survive(home, tmp_path):
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "keep").write_text("x")
    shutil.rmtree(home / ".config")
    (home / ".config").symlink_to(outside)
    (home / ".local").symlink_to(home / "Documents")  # dangling
    (home / ".nfc-old.planted").mkdir()
    (home / "...").mkdir()
    (home / ".a\nb c").write_text("x")
    locked = home / ".locked" / "inner"
    locked.mkdir(parents=True)
    (locked / "f").write_text("x")
    locked.chmod(0)
    (home / ".locked").chmod(0o500)
    home.chmod(0o500)

    result = restore(home)
    assert result.returncode == 0, result.stderr
    assert sorted(p.name for p in home.iterdir()) == [".bashrc", ".config", ".ssh"]
    assert not (home / ".config").is_symlink() and (outside / "keep").exists()


def test_nothing_happens_without_a_template(home):
    shutil.rmtree(home.parent / "templates")
    (home / ".bashrc").write_text("mine")
    assert restore(home).returncode != 0
    assert (home / ".bashrc").read_text() == "mine"


def test_a_bad_template_is_reported_and_still_clears_the_old_settings(home):
    next((home.parent / "templates").iterdir()).write_text("not a tar")
    (home / ".bashrc").write_text("evil")
    assert restore(home).returncode != 0
    assert not (home / ".bashrc").exists()
