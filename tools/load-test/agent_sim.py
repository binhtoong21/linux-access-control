"""One simulated workstation = one process running the REAL edge code: Enroller, HttpsTransport, Store (SQLite), SyncClient,
MqttLink (paho, mTLS), evaluate(). Replaced: PC/SC reader, PAM, greeter, logind (Linux only). The loop mirrors
Agent.run_forever. Every event is one JSON line with this host's wall clock, the same clock as run.py: no skew."""
import json, logging, queue, sys, threading, time, uuid
from pathlib import Path

from nfc_agent.app.sync import SyncClient
from nfc_agent.domain.evaluation import evaluate
from nfc_agent.infra import crypto
from nfc_agent.infra.enroll import Enroller, HttpsTransport, MachineFacts
from nfc_agent.infra.identity import IdentityMissing, load_credentials, load_identity
from nfc_agent.infra.mqtt import MqttLink
from nfc_agent.infra.store import PendingSession, Store

n, base, ca = int(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3])
base.mkdir(parents=True, exist_ok=True)
out = open(base / "events.jsonl", "a", encoding="utf-8", buffering=1)
logging.basicConfig(filename=base / "agent.log", level=logging.INFO, format="%(asctime)s %(name)s %(message)s")


def ev(kind, **kw):
    out.write(json.dumps({"t": time.time(), "n": n, "ev": kind, **kw}) + "\n")


class TimedTransport(HttpsTransport):
    def request(self, method, path, body=None, bearer=None):
        t = time.perf_counter()
        status, reply = super().request(method, path, body, bearer)
        ev("http", method=method, status=status, state=reply.get("status"), ms=(time.perf_counter() - t) * 1000)
        return status, reply


try:
    identity = load_identity(base / "identity")
except IdentityMissing:
    facts = MachineFacts(uuid.uuid5(uuid.NAMESPACE_DNS, f"load-{n}").hex, f"sim-{n:02d}", f"02:00:00:00:00:{n:02x}")
    ev("enroll_start")
    identity = Enroller(TimedTransport(f"https://127.0.0.1:18443/w{n}", ca), base, base / "identity", facts=lambda: facts).run()
    ev("enrolled", identity=identity.mqtt_identity)

boot_id = str(uuid.uuid4())
store, _ = Store.open(base / "edge.db", identity, boot_id)
store.set_present_profiles(["student"])
events: queue.Queue = queue.Queue()
sync = SyncClient(store, identity, boot_id, publish=lambda m: link.publish(m), profiles=lambda: ["student"])


def message(topic, payload, signature):
    leaf = topic.rsplit("/", 1)[1]
    before = store.meta()["version"]
    sync.on_message(topic, payload, signature)
    after = store.meta()["version"]
    if leaf == "snapshot":
        ev("snapshot", version=after, applied=after != before, bytes=len(payload))
    else:
        ev(leaf, outbox=store.outbox_count())


def connected():
    sync.on_connected()
    ev("connected", outbox=store.outbox_count())


def swipe(uid):
    t0 = time.perf_counter()
    now = time.time()
    d = evaluate(crypto.card_match_key(identity.km, uid), now, store.snapshot_view(), store.lease(), None)
    p = PendingSession(str(uuid.uuid4()), boot_id, 0.0) if d.granted else None
    entry = store.record_swipe(d, occurred_at=now, card_uid=uid, data_version=store.meta()["version"], pending=p)
    ms = (time.perf_counter() - t0) * 1000
    if p:
        store.discard_pending(p.session_id, now)
    ev("swipe", entry=entry, outcome=d.outcome.value, reason=d.reason, ms=ms, online=sync.connected)


link = MqttLink(identity, load_credentials(base / "identity"), ca,
                on_connected=lambda: events.put(connected),
                on_disconnected=lambda: events.put(lambda: (sync.on_disconnected(), ev("disconnected"))),
                on_message=lambda *a: events.put(lambda: message(*a)))
stop = threading.Event()


def commands():
    for line in sys.stdin:
        cmd, *args = line.split()
        if cmd == "swipe":
            events.put(lambda u=args[0]: swipe(u))
        elif cmd == "quit":
            break
    stop.set()


threading.Thread(target=commands, daemon=True).start()
link.start()
ev("started", version=store.meta()["version"])
next_tick = 0.0
while not stop.is_set():
    try:
        events.get(timeout=1.0)()
    except queue.Empty:
        pass
    except Exception as e:  # same policy as the agent: one event never kills the loop
        logging.exception("event failed")
        ev("error", error=repr(e))
    if time.monotonic() >= next_tick:
        sync.tick()
        next_tick = time.monotonic() + 1.0
link.stop()
store.close()
