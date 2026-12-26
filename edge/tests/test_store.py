"""edge.db store: snapshot apply rules, atomic write-ahead, sessions, outbox, recovery (ADR-003, D-005, D-017)."""

import json
import os
import sqlite3
from datetime import datetime

import pytest

from nfc_agent.domain.clock import DEPLOYMENT_TZ
from nfc_agent.domain.evaluation import evaluate
from nfc_agent.domain.model import Outcome
from nfc_agent.infra import crypto
from nfc_agent.infra.identity import Identity
from nfc_agent.infra.store import ApplyResult, PendingSession, Store

KM = bytes(range(32))
IDENT = Identity("ws-01", 2, KM)
NOW = datetime(2026, 11, 11, 8, 0, tzinfo=DEPLOYMENT_TZ).timestamp()
U, C, G, S = (
    "6f1c2a3b-4d5e-4f60-8a1b-2c3d4e5f6a7b",
    "0b7e4d21-3c4b-4a5d-9e6f-7a8b9c0d1e2f",
    "1b2c3d4e-5f60-4a1b-8c2d-3e4f5a6b7c8d",
    "3a9d5e10-2b4c-4d6e-8f10-1a2b3c4d5e6f",
)
UID = "1F0820CF"


def snapshot_bytes(version=13, key_version=2, workstation="ws-01", card_status="active") -> bytes:
    snap = {
        "schema": "snapshot-v1",
        "workstation_id": workstation,
        "version": version,
        "key_version": key_version,
        "uid_scheme": "hmac-sha256-v1",
        "created_at": NOW - 60,
        "parameters": {"lease_duration_sec": 86400, "warning_before_sec": 300, "max_session_duration_sec": 43200},
        "users": [{"id": U, "external_id": "SV001", "full_name": "Nguyễn Văn A", "status": "active", "group_ids": [G]}],
        "cards": [{"match_key": crypto.card_match_key(KM, UID), "card_id": C, "user_id": U, "status": card_status}],
        "schedules": [
            {
                "id": S,
                "subject_type": "group",
                "subject_id": G,
                "valid_from": "2026-09-01",
                "valid_to": None,
                "days_mask": 127,
                "start_minute": 420,
                "end_minute": 690,
                "target_os_username": None,
            }
        ],
        "profiles": [{"os_username": "student", "status": "enabled", "is_default": True}],
    }
    return json.dumps(snap, ensure_ascii=False).encode()


def signed(raw: bytes) -> tuple[bytes, str]:
    return raw, crypto.sign(KM, "snapshot-v1", raw)


@pytest.fixture
def store(tmp_path):
    s, report = Store.open(tmp_path / "edge.db", IDENT, "boot-1", clock=lambda: NOW)
    assert report is None
    yield s
    s.close()


@pytest.mark.skipif(os.name == "nt", reason="POSIX file modes")
@pytest.mark.parametrize("existing", [False, True])
def test_database_files_are_readable_by_the_owner_only(tmp_path, existing):
    path = tmp_path / "edge.db"
    if existing:  # left by a version that used the default umask
        sqlite3.connect(path).execute("CREATE TABLE t (x)").connection.close()
        path.chmod(0o644)
    s, _ = Store.open(path, IDENT, "boot-1", clock=lambda: NOW)
    modes = {p.name: p.stat().st_mode & 0o777 for p in tmp_path.iterdir()}
    s.close()
    assert modes == {"edge.db": 0o600, "edge.db-wal": 0o600, "edge.db-shm": 0o600}


def test_fresh_store_has_no_data_and_mirrors_identity(store):
    assert not store.lease().has_snapshot and store.snapshot_view() is None
    meta = store._db.execute("SELECT * FROM agent_meta").fetchone()
    assert (meta["mqtt_identity"], meta["local_key_version"], meta["boot_id"]) == ("ws-01", 2, "boot-1")
    assert store._db.execute("PRAGMA journal_mode").fetchone()[0] == "wal"
    assert store._db.execute("PRAGMA synchronous").fetchone()[0] == 2  # FULL


class TestApplySnapshot:
    def test_applied_then_duplicate_then_older(self, store):
        assert store.apply_snapshot(*signed(snapshot_bytes(13)), NOW) == (ApplyResult.APPLIED, None)
        assert store.apply_snapshot(*signed(snapshot_bytes(13)), NOW + 5) == (ApplyResult.DUPLICATE, None)
        assert store.apply_snapshot(*signed(snapshot_bytes(12)), NOW + 6) == (ApplyResult.REJECTED, "older_version")
        lease = store.lease()
        assert lease.trusted_until == NOW + 86400 and lease.last_sync_local_time == NOW  # duplicate did not renew

    def test_bad_signature_is_rejected_and_alerted(self, store):
        raw, sig = signed(snapshot_bytes())
        result = store.apply_snapshot(raw.replace(b'"active"', b'"inactive"', 1), sig, NOW)
        assert result == (ApplyResult.REJECTED, "signature_invalid")
        assert store.snapshot_view() is None
        alert = store.outbox_batch()[0]
        assert alert["event_type"] == "security_alert" and alert["payload"]["kind"] == "snapshot_signature_invalid"

    def test_key_version_mismatch(self, store):
        assert store.apply_snapshot(*signed(snapshot_bytes(key_version=1)), NOW)[1] == "key_version_mismatch"

    def test_a_snapshot_signed_with_the_old_key_after_a_reinstall_is_dropped_without_an_alert(self, store):
        """M3 E2E: after a reinstall the broker delivered the retained snapshot of key_version 1, signed with the old
        K_m; the agent (key_version 2) raised snapshot_signature_invalid for something that was not an attack."""
        old_km = bytes(reversed(range(32)))
        raw = snapshot_bytes(14, key_version=1)
        assert store.apply_snapshot(raw, crypto.sign(old_km, "snapshot-v1", raw), NOW) == (
            ApplyResult.REJECTED,
            "key_version_mismatch",
        )
        assert store.meta()["last_apply_error"] == "key_version_mismatch"
        assert store.snapshot_view() is None
        assert store.outbox_batch() == []
        # A wrong signature on the current key version is still an alert.
        raw = snapshot_bytes(14)
        assert store.apply_snapshot(raw, crypto.sign(old_km, "snapshot-v1", raw), NOW)[1] == "signature_invalid"
        assert store.outbox_batch()[0]["payload"]["kind"] == "snapshot_signature_invalid"

    def test_other_workstation(self, store):
        assert store.apply_snapshot(*signed(snapshot_bytes(workstation="ws-02")), NOW)[1] == "schema_invalid"

    def test_profiles_need_local_presence(self, store):
        """D-009: the snapshot enables 'student', but it is unusable until Auto-Discovery saw the account."""
        store.apply_snapshot(*signed(snapshot_bytes()), NOW)
        key = crypto.card_match_key(KM, UID)
        assert evaluate(key, NOW, store.snapshot_view(), store.lease(), None).reason == "profile_not_found"
        store.set_present_profiles(["student"])
        assert evaluate(key, NOW, store.snapshot_view(), store.lease(), None).granted

    def test_discovery_does_not_override_server_flags(self, store):
        store.set_present_profiles(["student", "labuser"])
        store.apply_snapshot(*signed(snapshot_bytes()), NOW)
        store.set_present_profiles(["student", "labuser"])
        profiles = store.snapshot_view().profiles
        assert set(profiles) == {"student"}  # labuser is local only, not in the snapshot
        assert profiles["student"].enabled and profiles["student"].is_default


def _granted(store):
    store.apply_snapshot(*signed(snapshot_bytes()), NOW)
    store.set_present_profiles(["student"])
    key = crypto.card_match_key(KM, UID)
    d = evaluate(key, NOW, store.snapshot_view(), store.lease(), None)
    assert d.outcome is Outcome.GRANTED
    return d


class TestWriteAhead:
    def test_granted_writes_audit_and_pending_together(self, store):
        d = _granted(store)
        entry = store.record_swipe(
            d, occurred_at=NOW, card_uid=UID, data_version=13, pending=PendingSession("sess-1", "boot-1", 1000.0)
        )
        pending = store.pending_session()
        assert pending.entry_id == entry and pending.status == "pending" and pending.expires_at == d.expires_at
        rec = store.outbox_batch()[-1]
        assert rec["event_type"] == "swipe_decision" and rec["payload"]["card_uid"] == UID
        assert rec["payload"]["user"]["external_id"] == "SV001"

    def test_failed_session_insert_rolls_back_audit(self, store):
        """INV-014 + D-005: when the session cannot be written, its audit entry must not survive alone."""
        d = _granted(store)
        store.record_swipe(
            d, occurred_at=NOW, card_uid=UID, data_version=13, pending=PendingSession("sess-1", "boot-1", 1000.0)
        )
        before = store.outbox_count()
        with pytest.raises(sqlite3.IntegrityError):  # same session id twice
            store.record_swipe(
                d,
                occurred_at=NOW + 1,
                card_uid=UID,
                data_version=13,
                pending=PendingSession("sess-1", "boot-1", 1001.0),
            )
        assert store.outbox_count() == before
        assert store.pending_session().session_id == "sess-1"

    def test_a_second_granted_swipe_replaces_the_unused_pending_session(self, store):
        """Found in the M3 E2E on vm2: a card tapped twice before PAM used the first permission crashed the
        second swipe (one pending session only) and lost its audit entry (BR-007)."""
        d = _granted(store)
        first = store.record_swipe(
            d, occurred_at=NOW, card_uid=UID, data_version=13, pending=PendingSession("sess-1", "boot-1", 1000.0)
        )
        second = store.record_swipe(
            d, occurred_at=NOW + 1, card_uid=UID, data_version=13, pending=PendingSession("sess-2", "boot-1", 1001.0)
        )
        pending = store.pending_session()
        assert (pending.session_id, pending.entry_id) == ("sess-2", second)
        old = store._db.execute("SELECT status, ended_at FROM local_sessions WHERE session_id = 'sess-1'").fetchone()
        assert (old["status"], old["ended_at"]) == ("discarded", NOW + 1)
        entries = [r["entry_id"] for r in store.outbox_batch() if r["event_type"] == "swipe_decision"]
        assert entries[-2:] == [first, second]
        assert not any(r["event_type"] == "session_ended" for r in store.outbox_batch())

    def test_session_lifecycle_reports_events(self, store):
        d = _granted(store)
        store.record_swipe(
            d, occurred_at=NOW, card_uid=UID, data_version=13, pending=PendingSession("sess-1", "boot-1", 1000.0)
        )
        store.activate_session("sess-1", "c12", NOW + 5)
        assert store.active_session().os_session_id == "c12" and store.pending_session() is None
        store.end_session("sess-1", "forced_logout", "schedule_expired", "reported", NOW + 100)
        types = [r["event_type"] for r in store.outbox_batch()]
        assert types[-2:] == ["session_started", "session_ended"]
        assert store.active_session() is None

    def test_reconstructed_end_never_before_start(self, store):
        """reboot.md / INV-007: ended_at = max(started_at, last_alive_at)."""
        d = _granted(store)
        store.record_swipe(
            d, occurred_at=NOW, card_uid=UID, data_version=13, pending=PendingSession("sess-1", "boot-1", 1000.0)
        )
        store.activate_session("sess-1", "c12", NOW + 5)
        store.end_session("sess-1", "abandoned", "workstation_rebooted", "reconstructed", NOW - 300)
        assert store.outbox_batch()[-1]["payload"]["ended_at"] == NOW + 5

    def test_cumulative_ack(self, store):
        store.record_alert("edge_db_recovered", {"n": 1})
        store.record_alert("edge_db_recovered", {"n": 2})
        first, second = store.outbox_batch()
        assert store.ack_outbox(first["outbox_seq"]) == 1
        assert [r["entry_id"] for r in store.outbox_batch()] == [second["entry_id"]]
        assert store.ack_outbox(first["outbox_seq"]) == 0  # replayed ACK is harmless


def test_corrupt_db_is_quarantined_and_identity_restored(tmp_path):
    """D-017: rebuilding edge.db must take key_version from identity/, otherwise every snapshot is rejected."""
    path = tmp_path / "edge.db"
    path.write_bytes(b"this is not a sqlite database" * 100)
    s, report = Store.open(path, IDENT, "boot-9", clock=lambda: NOW)
    try:
        assert report is not None and (tmp_path / report.quarantined_as).exists()
        assert s._db.execute("SELECT local_key_version FROM agent_meta").fetchone()[0] == 2
        assert s.outbox_batch()[0]["payload"]["kind"] == "edge_db_recovered"
        assert s.apply_snapshot(*signed(snapshot_bytes(key_version=2)), NOW)[0] is ApplyResult.APPLIED
    finally:
        s.close()


def test_recovered_outbox_preserves_sequence_numbers(tmp_path):
    path = tmp_path / "edge.db"
    s, _ = Store.open(path, IDENT, "boot-1", clock=lambda: NOW)
    s.record_alert("security_alert", {"kind": "first"})
    s.record_alert("security_alert", {"kind": "second"})
    s.record_alert("security_alert", {"kind": "third"})
    assert [r["outbox_seq"] for r in s.outbox_batch()] == [1, 2, 3]
    # Advance seq: ack row 1 so the remaining rows have seq > 1
    assert s.ack_outbox(1) == 1
    assert [r["outbox_seq"] for r in s.outbox_batch()] == [2, 3]
    s.close()

    # Corrupt a non-outbox table page so quick_check fails and triggers quarantine & salvage
    data = bytearray(path.read_bytes())
    data[4096 : 4096 + len(b"this is not a sqlite database")] = b"this is not a sqlite database"
    path.write_bytes(data)

    s2, report = Store.open(path, IDENT, "boot-2", clock=lambda: NOW)
    try:
        assert report is not None and report.salvaged_outbox_entries == 2
        batch = s2.outbox_batch()
        # Restored rows keep their original seq
        assert [r["outbox_seq"] for r in batch[:2]] == [2, 3]
        # The alert row is recorded after the restore and gets a seq above the restored ones
        assert batch[2]["outbox_seq"] > 3
        assert batch[2]["payload"]["kind"] == "edge_db_recovered"

        # ack_outbox with a seq below the restored ones deletes nothing restored
        assert s2.ack_outbox(1) == 0
        assert [r["outbox_seq"] for r in s2.outbox_batch()] == [2, 3, batch[2]["outbox_seq"]]

        # New rows continue after the highest restored seq
        s2.record_alert("security_alert", {"kind": "fourth"})
        assert s2.outbox_batch()[-1]["outbox_seq"] == batch[2]["outbox_seq"] + 1
    finally:
        s2.close()


def test_recovered_outbox_preserves_high_water_mark_when_outbox_empty(tmp_path):
    path = tmp_path / "edge.db"
    s, _ = Store.open(path, IDENT, "boot-1", clock=lambda: NOW)
    s.record_alert("security_alert", {"kind": "first"})
    s.record_alert("security_alert", {"kind": "second"})
    s.record_alert("security_alert", {"kind": "third"})
    assert s.ack_outbox(3) == 3
    assert s.outbox_batch() == []
    s.close()

    # Corrupt a non-outbox table page so quick_check fails and triggers quarantine & salvage
    data = bytearray(path.read_bytes())
    data[4096 : 4096 + len(b"this is not a sqlite database")] = b"this is not a sqlite database"
    path.write_bytes(data)

    s2, report = Store.open(path, IDENT, "boot-2", clock=lambda: NOW)
    try:
        assert report is not None and report.salvaged_outbox_entries == 0
        batch = s2.outbox_batch()
        assert len(batch) == 1
        # The alert gets seq > 3
        alert = batch[0]
        assert alert["outbox_seq"] > 3
        assert alert["payload"]["kind"] == "edge_db_recovered"
        # Stale ACK for old db (seq <= 3) deletes nothing
        assert s2.ack_outbox(3) == 0
        assert [r["outbox_seq"] for r in s2.outbox_batch()] == [alert["outbox_seq"]]
    finally:
        s2.close()
