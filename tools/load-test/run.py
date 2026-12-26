"""Drives the experiments. usage: python run.py [N=40] [enroll] [edits] [broker] [backlog] [chaos]   (see README)
Results: out/results.json (summaries) + ws/<nn>/events.jsonl (raw)."""
import collections, json, os, random, subprocess, sys, time, urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
N = int(sys.argv[1]) if len(sys.argv) > 1 else 40
STEPS = sys.argv[2:] or ["enroll", "edits", "broker", "backlog", "chaos"]
PY = sys.executable
CERTS = HERE / "pki/certs"
(HERE / "out").mkdir(exist_ok=True)
RES = json.loads((HERE / "out/results.json").read_text()) if (HERE / "out/results.json").exists() else {}
ACTIVE = [f"04{i:012X}" for i in range(1, 301)]  # 300 people, 7-byte UIDs
random.seed(1)


def summary(xs):
    xs = sorted(xs)
    q = lambda p: round(xs[min(len(xs) - 1, max(0, -(-len(xs) * p // 100) - 1))], 3)
    return {"n": len(xs), "min": q(0), "median": q(50), "p95": q(95), "max": q(100)} if xs else {"n": 0}


def save(key, value):
    RES[key] = value
    (HERE / "out/results.json").write_text(json.dumps(RES, indent=1))
    print(key, json.dumps(value), flush=True)


def psql(q):
    r = subprocess.run(["docker", "exec", "dev-postgres-1", "psql", "-U", "nfclab", "-d", "load_test", "-tA", "-c", q],
                       capture_output=True, text=True, check=True)
    return r.stdout.split()


# ---------------------------------------------------------------- processes
server = None


def start_server():
    global server
    env = {**os.environ, "PORT": "18000", "DATABASE_URL": "postgres://nfclab:nfclab-dev@127.0.0.1:15432/load_test",
           "JWT_SECRET": "load-test-secret-load-test-secret-00", "KEYS_DIR": str(HERE / "keys"),
           "CONTRACTS_DIR": str(REPO / "contracts"), "CA_CERT_FILE": str(CERTS / "ca.crt"),
           "CA_KEY_FILE": str(CERTS / "ca/ca.key"), "CRL_FILE": str(CERTS / "crl.pem"),
           "BROKER_HOST": "127.0.0.1", "BROKER_PORT": "18883", "MQTT_URL": "mqtts://127.0.0.1:18883",
           "MQTT_CA": str(CERTS / "ca.crt"), "MQTT_CERT": str(CERTS / "nfc-server.crt"), "MQTT_KEY": str(CERTS / "nfc-server.key")}
    server = subprocess.Popen(["node", os.environ.get("SERVER_DIST", "server/dist") + "/main.js"], cwd=HERE, env=env, stdout=open(HERE / "out/server.log", "a"),
                              stderr=subprocess.STDOUT)
    for _ in range(150):
        try:
            urllib.request.urlopen("http://127.0.0.1:18000/api/v1/system/health", timeout=2)
            return
        except urllib.error.HTTPError:
            return
        except OSError:
            time.sleep(0.2)
    raise SystemExit("server did not start, see out/server.log")


agents = {}


def start_agent(n):
    env = {**os.environ, "PYTHONPATH": str(REPO / "edge"), "PYTHONDONTWRITEBYTECODE": "1"}
    base = HERE / f"ws/{n:02d}"
    base.mkdir(parents=True, exist_ok=True)
    agents[n] = subprocess.Popen([PY, "agent_sim.py", str(n), str(base), str(CERTS / "ca.crt")], cwd=HERE, env=env,
                                 stdin=subprocess.PIPE, stderr=open(base / "stderr.txt", "a"), text=True)


def tell(n, cmd):
    try:
        agents[n].stdin.write(cmd + "\n")
        agents[n].stdin.flush()
    except OSError:
        pass  # killed by the chaos step


def events(since=0.0):
    for n in range(1, N + 1):
        f = HERE / f"ws/{n:02d}/events.jsonl"
        if f.exists():
            for line in f.read_text(encoding="utf-8").splitlines():
                try:
                    e = json.loads(line)
                except ValueError:
                    continue  # line cut by a kill
                if e["t"] >= since:
                    yield e


def wait(cond, timeout, what):
    end = time.time() + timeout
    while time.time() < end:
        if cond():
            return True
        time.sleep(0.1)
    print("TIMEOUT:", what, flush=True)
    return False


# ---------------------------------------------------------------- REST
cookie = ""  # the session cookie is Secure, and this script talks plain HTTP on loopback, so it is carried by hand


def api(method, path, body=None):
    global cookie
    req = urllib.request.Request("http://127.0.0.1:18000/api/v1" + path, method=method,
                                 data=None if body is None else json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json", "X-Requested-With": "dashboard", "Cookie": cookie})
    with urllib.request.urlopen(req, timeout=60) as r:
        cookie = (r.headers.get("Set-Cookie") or cookie).split(";")[0]
        raw = r.read()
        return json.loads(raw) if raw else None


def all_synced():
    return psql("SELECT count(*) FROM sync_states s JOIN workstation_statuses w USING (workstation_id) "
                "WHERE desired_version = acked_version AND connectivity = 'online'") == [str(N)]


def version_now():
    v = {}
    for e in events():
        if e["ev"] == "snapshot":
            v[e["n"]] = e["version"]
    return v


# ---------------------------------------------------------------- experiments
def enroll():
    t0 = time.time()
    for n in range(1, N + 1):
        start_agent(n)
    wait(lambda: len(api("GET", "/enrollment-requests?status=pending")) == N, 60, "all requests pending")
    pend = api("GET", "/enrollment-requests?status=pending")
    zone = api("POST", "/zones", {"name": "Load lab", "location": "sim"})["id"]
    csv = "external_id,full_name,email,groups,card_uid\n" + "".join(
        f"SV{i:04d},Nguyen Van {i},,L{i % 8 + 1},{u}\n" for i, u in enumerate(ACTIVE))
    api("POST", "/imports/roster", {"csv": csv, "apply": True})
    for g in api("GET", "/groups"):
        api("POST", "/schedules", {"name": g["name"], "subject": {"type": "group", "id": g["id"]},
            "target": {"type": "zone", "id": zone}, "valid_from": "2026-01-01",
            "days_of_week": ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY", "SUNDAY"], "start_time": "00:00", "end_time": "23:00"})
    ta = time.time()
    r = api("POST", "/enrollment-requests/approve-batch", {"zone_id": zone, "request_ids": [p["id"] for p in pend], "name_prefix": "sim-"})
    tb = time.time()
    wait(all_synced, 120, "all synced after approval")
    ev = list(events(t0))
    submit = [e["ms"] / 1000 for e in ev if e["ev"] == "http" and e["method"] == "POST" and e["status"] == 201]
    first = {}
    for e in ev:
        if e["ev"] == "snapshot" and e["applied"]:
            first.setdefault(e["n"], e["t"] - ta)
    last = {e["n"]: e["t"] - ta for e in ev if e["ev"] == "snapshot" and e["applied"]}
    save("enroll", {"batch_approve_request_s": round(tb - ta, 3), "submit_http_s": summary(submit),
        "approve_click_to_first_snapshot_s": summary(first.values()), "approve_click_to_last_snapshot_s": summary(last.values()),
        "snapshot_bytes": max(e["bytes"] for e in ev if e["ev"] == "snapshot")})


def edits(rounds=30):
    """Admin saves a schedule -> machine has applied it. Random phase against the server's 2 s tick."""
    scheds = api("GET", "/schedules")
    s = scheds[0]
    lat, slowest, http = [], [], []
    for i in range(rounds):
        time.sleep(random.uniform(0.5, 3.5))
        before = version_now()
        t0 = time.time()
        api("PATCH", f"/schedules/{s['id']}", {"end_time": "22:30" if i % 2 else "22:00"})
        http.append(time.time() - t0)
        got = {}

        def done():
            for e in events(t0):
                if e["ev"] == "snapshot" and e["applied"] and e["version"] > before[e["n"]]:
                    got.setdefault(e["n"], e["t"] - t0)
            return len(got) == N
        wait(done, 60, f"round {i}")
        lat += got.values()
        slowest.append(max(got.values()) if len(got) == N else 60)
    save("edit_zone_schedule", {"rounds": rounds, "http_response_s": summary(http), "save_to_applied_per_machine_s": summary(lat),
        "save_to_last_machine_applied_s": summary(slowest), "missing": rounds * N - len(lat)})


def after_restart(t_up, timeout):
    """Per machine: broker up -> connected, broker up -> first lease or snapshot after connecting."""
    conn, trust = {}, {}

    def done():
        for e in events(t_up - 1):
            if e["ev"] == "connected":
                conn.setdefault(e["n"], e["t"] - t_up)
            elif e["ev"] in ("lease", "snapshot") and e["n"] in conn and e["t"] - t_up >= conn[e["n"]]:
                trust.setdefault(e["n"], e["t"] - t_up)
        return len(trust) == N
    wait(done, timeout, "reconnect")
    return conn, trust


def broker_down():
    subprocess.run(["docker", os.environ.get("BROKER_STOP", "kill"), "load-test-mosquitto"], check=True, capture_output=True)


def broker_up():
    subprocess.run(["docker", "start", "load-test-mosquitto"], check=True, capture_output=True)
    return time.time()


def broker():
    """env BROKER_PLAN: "down_seconds:rounds,..."; env BROKER_STOP: kill (default, power loss) or stop (systemctl restart)."""
    plan = [tuple(map(int, p.split(":"))) for p in os.environ.get("BROKER_PLAN", "2:8,60:5").split(",")]
    for down, rounds in plan:
        c_all, t_all, hello_lost = [], [], 0
        for _ in range(rounds):
            broker_down()
            time.sleep(down)
            t_up = broker_up()
            c, t = after_restart(t_up, 150)
            c_all += c.values()
            t_all += t.values()
            hello_lost += sum(1 for n in t if t[n] - c[n] > 5)
            time.sleep(random.uniform(3, 8))
        save(f"broker_kill_down_{down}s" + os.environ.get("TAG", ""), {"rounds": rounds, "up_to_connected_s": summary(c_all), "up_to_lease_s": summary(t_all),
            "hello_answered_later_than_5s": hello_lost, "missing": rounds * N - len(t_all)})


def audit_check(since):
    decided = collections.Counter(e["entry"] for e in events(since) if e["ev"] == "swipe")
    time.sleep(2)
    got = set(psql(f"SELECT entry_id FROM audit_logs WHERE occurred_at >= to_timestamp({since})"))
    return {"swipes_decided": len(decided), "on_server": len(got), "missing_on_server": len(set(decided) - got),
            "on_server_but_not_logged_locally": len(got - set(decided)), "ingest_rejects": int(psql("SELECT count(*) FROM ingest_rejects")[0])}


def drained():
    last = {}
    for e in events():
        if "outbox" in e:
            last[e["n"]] = e["outbox"]
        elif e["ev"] == "swipe":
            last[e["n"]] = 1
    return all(last.get(n) == 0 for n in range(1, N + 1))


def backlog(per_machine=200):
    """Broker down, every machine keeps deciding; then all send their backlog at once."""
    t0 = time.time()
    broker_down()
    time.sleep(3)
    for n in range(1, N + 1):
        for _ in range(per_machine):
            tell(n, "swipe " + (random.choice(ACTIVE) if random.random() < 0.8 else "04FFFFFFFFFF01"))
    wait(lambda: sum(e["ev"] == "swipe" for e in events(t0)) >= N * per_machine, 300, "offline swipes")
    ev = [e for e in events(t0) if e["ev"] == "swipe"]
    t_up = broker_up()
    ok = wait(drained, 300, "drain")
    last_ack = max((e["t"] for e in events(t_up) if e["ev"] == "ack"), default=0)
    save("backlog", {"outcomes": dict(collections.Counter(e["reason"] for e in ev)), "offline_decisions": sum(not e["online"] for e in ev),
        "decide_and_persist_ms": summary([e["ms"] for e in ev]), "drained": ok, "broker_up_to_last_ack_s": round(last_ack - t_up, 1), **audit_check(t0)})


def chaos(minutes=5):
    """Swipes at random while broker, server and agents are killed without warning (TerminateProcess / docker kill)."""
    t0 = time.time()
    end = t0 + minutes * 60
    kills = collections.Counter()
    next_kill = t0 + 10
    while time.time() < end:
        tell(random.randint(1, N), "swipe " + random.choice(ACTIVE))
        time.sleep(random.uniform(0, 0.1))
        if time.time() >= next_kill:
            what = random.choice(["broker", "server", "agents", "agents"])
            kills[what] += 1
            if what == "broker":
                broker_down(); time.sleep(random.uniform(0, 3)); broker_up()
            elif what == "server":
                server.kill(); server.wait(); time.sleep(random.uniform(0, 3)); start_server()
            else:
                for n in random.sample(range(1, N + 1), 5):
                    agents[n].kill(); agents[n].wait(); start_agent(n)
                    kills["agent processes"] += 1
            next_kill = time.time() + random.uniform(5, 20)
    print("chaos over, draining", flush=True)
    ok = wait(drained, 240, "drain after chaos")
    save("chaos", {"minutes": minutes, "kills": dict(kills), "drained": ok, **audit_check(t0),
        "duplicate_entry_ids_on_server": int(psql("SELECT count(*) - count(DISTINCT entry_id) FROM audit_logs")[0])})


if __name__ == "__main__":
    start_server()
    proxy = subprocess.Popen(["node", "proxy.js"], cwd=HERE)
    try:
        api("POST", "/auth/login", {"username": "load", "password": "load-test-pass-1"})
        if "enroll" not in STEPS:
            for n in range(1, N + 1):
                start_agent(n)
            wait(all_synced, 120, "all synced at start")
        for step in STEPS:
            print("==", step, time.strftime("%H:%M:%S"), flush=True)
            globals()[step]()
    finally:
        for n in agents:
            tell(n, "quit")
        time.sleep(3)
        for p in [*agents.values(), proxy, server]:
            if p.poll() is None:
                p.kill()
