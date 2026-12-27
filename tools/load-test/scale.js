// Server side only, for more machines than this PC can simulate: how long from saving a change until the broker has
// delivered the new snapshot of every affected workstation. The workstations are database rows; one MQTT client reads all topics.
// usage: node scale.js [rounds=30] [sizes=40,100,200,400]      (after setup.sh; empty database load_test)
// A third of the rounds change something every machine has; set SERVER_DIST to compare another build. Results: out/scale.json.
const { spawn } = require('node:child_process');
const { readFileSync, writeFileSync, openSync, mkdirSync } = require('node:fs');
const path = require('node:path');
const here = __dirname, repo = path.join(here, '../..'), dist = path.join(here, process.env.SERVER_DIST || 'server/dist');
const need = (m) => require(path.join(here, 'server/node_modules', m));
const { Pool } = need('pg'), mqtt = need('mqtt');
const { loadUidVault } = require(path.join(dist, 'shared/crypto/uid-vault.js'));

const ROUNDS = Number(process.argv[2] || 30), SIZES = (process.argv[3] || '40,100,200,400').split(',').map(Number);
const PER_ROOM = 40, ROOMS = 10, USERS = 2000, GROUPS = 200, GROUP_SIZE = 40; // each room: 20 classes a week, 4 classes per person
const DATABASE_URL = 'postgres://nfclab:nfclab-dev@127.0.0.1:15432/load_test', certs = path.join(here, 'pki/certs');
const pool = new Pool({ connectionString: DATABASE_URL });
const q = async (text, params) => (await pool.query(text, params)).rows;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stats = (xs) => {
  const s = [...xs].sort((a, b) => a - b), at = (p) => Math.round(s[Math.max(0, Math.ceil((s.length * p) / 100) - 1)]) / 1000;
  return { n: s.length, median: at(50), p95: at(95), max: at(100) };
};

async function seed() {
  const vault = loadUidVault(path.join(here, 'keys'), 'k1');
  await q(`INSERT INTO zones (name, location) SELECT 'Room ' || lpad(i::text, 2, '0'), 'sim' FROM generate_series(1, ${ROOMS}) i`);
  await q(`INSERT INTO users (external_id, full_name) SELECT 'SV' || lpad(i::text, 5, '0'), 'Nguyen Van ' || i FROM generate_series(1, ${USERS}) i`);
  await q(`INSERT INTO groups (name) SELECT 'Class ' || lpad(i::text, 3, '0') FROM generate_series(1, ${GROUPS}) i UNION ALL SELECT 'Technicians'`);
  await q(`INSERT INTO group_members (group_id, user_id)
    SELECT g.id, u.id FROM (SELECT id, row_number() OVER (ORDER BY name) - 1 AS n FROM groups WHERE name LIKE 'Class%') g
    JOIN (SELECT id, row_number() OVER (ORDER BY external_id) - 1 AS n FROM users) u ON (u.n * 7 + (g.n / 50) * 13) % 50 = g.n % 50`);
  await q(`INSERT INTO group_members (group_id, user_id) SELECT g.id, u.id FROM groups g, (SELECT id FROM users ORDER BY external_id LIMIT 5) u WHERE g.name = 'Technicians'`);
  for (const [i, u] of (await q('SELECT id FROM users ORDER BY external_id')).entries()) {
    const uid = '04' + (i + 1).toString(16).toUpperCase().padStart(12, '0'), e = vault.encrypt(uid);
    await q(`INSERT INTO cards (uid_encrypted, uid_iv, uid_auth_tag, encryption_key_id, uid_index, uid_length, owner_id, status)
      VALUES ($1, $2, $3, $4, $5, 7, $6, 'active')`, [e.ciphertext, e.iv, e.authTag, e.keyId, vault.index(uid), u.id]);
  }
  // Mon-Fri, four sessions a day in every room, each with its own class; technicians may use every room.
  await q(`INSERT INTO schedules (name, subject_type, subject_group_id, target_type, target_zone_id, valid_from, days_of_week, start_minute, end_minute)
    SELECT g.name, 'group', g.id, 'zone', z.id, '2026-01-01', ARRAY[(ARRAY['MONDAY','TUESDAY','WEDNESDAY','THURSDAY','FRIDAY'])[g.n % 20 / 4 + 1]],
           420 + 150 * (g.n % 4), 560 + 150 * (g.n % 4)
    FROM (SELECT id, name, (row_number() OVER (ORDER BY name) - 1)::int AS n FROM groups WHERE name LIKE 'Class%') g
    JOIN (SELECT id, row_number() OVER (ORDER BY name) - 1 AS n FROM zones) z ON z.n = g.n / 20`);
  await q(`INSERT INTO schedules (name, subject_type, subject_group_id, target_type, target_zone_id, valid_from, days_of_week, start_minute, end_minute)
    SELECT 'Technicians', 'group', g.id, 'zone', z.id, '2026-01-01', ARRAY['MONDAY','TUESDAY','WEDNESDAY','THURSDAY','FRIDAY','SATURDAY'], 360, 1320
    FROM groups g, zones z WHERE g.name = 'Technicians'`);
}

async function growTo(n) {
  await q(`WITH w AS (INSERT INTO workstations (mqtt_identity, machine_id, mac_address, hostname, public_key, zone_id)
      SELECT 'sim-' || lpad(i::text, 3, '0'), md5(i::text), ('02:00:00:00:' || lpad(to_hex(i / 256), 2, '0') || ':' || lpad(to_hex(i % 256), 2, '0'))::macaddr,
             'sim-' || i, 'none', (SELECT id FROM zones ORDER BY name OFFSET (i - 1) / ${PER_ROOM} LIMIT 1)
      FROM generate_series((SELECT count(*) FROM workstations) + 1, $1::int) i RETURNING id)
    INSERT INTO workstation_profiles (workstation_id, os_username, display_name, is_default) SELECT id, 'student', 'student', true FROM w`, [n]);
}

function startServer() {
  mkdirSync(path.join(here, 'out'), { recursive: true });
  const log = openSync(path.join(here, 'out/scale-server.log'), 'a');
  return spawn('node', [path.join(dist, 'main.js')], { cwd: here, stdio: ['ignore', log, log], env: { ...process.env, PORT: '18000', DATABASE_URL,
    JWT_SECRET: 'load-test-secret-load-test-secret-00', KEYS_DIR: path.join(here, 'keys'), CONTRACTS_DIR: path.join(repo, 'contracts'),
    CA_CERT_FILE: `${certs}/ca.crt`, CA_KEY_FILE: `${certs}/ca/ca.key`, CRL_FILE: `${certs}/crl.pem`, BROKER_HOST: '127.0.0.1', BROKER_PORT: '18883',
    MQTT_URL: 'mqtts://127.0.0.1:18883', MQTT_CA: `${certs}/ca.crt`, MQTT_CERT: `${certs}/nfc-server.crt`, MQTT_KEY: `${certs}/nfc-server.key` } });
}

let cookie = '';
async function api(method, url, body) {
  const r = await fetch('http://127.0.0.1:18000/api/v1' + url, { method, body: body && JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'dashboard', Cookie: cookie } });
  if (!r.ok) throw new Error(`${method} ${url}: ${r.status} ${await r.text()}`);
  cookie = (r.headers.get('set-cookie') || cookie).split(';')[0];
}

async function main() {
  if ((await q('SELECT count(*)::int AS n FROM users'))[0].n === 0) await seed();
  const seen = new Map(); // topic -> { at, bytes } of the newest message
  const client = mqtt.connect('mqtts://127.0.0.1:18883', { protocolVersion: 5, clientId: 'observer', ca: readFileSync(`${certs}/ca.crt`),
    cert: readFileSync(`${certs}/ws-dev-01.crt`), key: readFileSync(`${certs}/ws-dev-01.key`) });
  client.on('message', (topic, payload) => seen.set(topic, { at: performance.now(), bytes: payload.length }));
  await new Promise((resolve, reject) => client.on('connect', resolve).on('error', reject));
  await client.subscribeAsync('lab/workstation/+/snapshot', { qos: 1 });
  const all = async (count, what, limit = 120_000) => {
    for (const end = performance.now() + limit; seen.size < count; await sleep(5)) if (performance.now() > end) throw new Error(`${what}: ${seen.size}/${count}`);
  };
  const [room] = await q(`SELECT s.id, s.end_minute FROM schedules s JOIN zones z ON z.id = s.target_zone_id WHERE z.name = 'Room 01' AND s.name LIKE 'Class%' ORDER BY s.name LIMIT 1`);
  const [technician] = await q(`SELECT c.id, c.status FROM cards c JOIN users u ON u.id = c.owner_id WHERE u.external_id = 'SV00001'`);
  // Every round must be a real change, also after an earlier run: start from the opposite of what is stored.
  let late = room.end_minute === 560, enabled = technician.status === 'active';
  const changes = {
    one_room: { share: 1, expect: () => PER_ROOM, run: () => api('PATCH', `/schedules/${room.id}`, { end_time: (late = !late) ? '09:20' : '09:10' }) },
    whole_building: { share: 3, expect: (n) => n, run: () => api('POST', `/cards/${technician.id}/${(enabled = !enabled) ? 'enable' : 'disable'}`) },
  };
  const result = {};
  for (const n of SIZES) {
    await growTo(n);
    const have = (await q('SELECT count(DISTINCT workstation_id)::int AS n FROM snapshots'))[0].n;
    seen.clear();
    const server = startServer(); // its first reconcile builds the snapshots of the new machines
    try {
      for (let i = 0; ; i++) {
        try { await api('POST', '/auth/login', { username: 'load', password: 'load-test-pass-1' }); break; } catch (err) { if (i > 100) throw err; await sleep(200); }
      }
      while ((await q('SELECT count(DISTINCT workstation_id)::int AS n FROM snapshots'))[0].n < n) await sleep(200);
      await sleep(4000);
      result[n] = { new_machines: n - have };
      for (const [name, change] of Object.entries(changes)) {
        const last = [], http = [], work = [];
        for (let i = 0; i < Math.ceil(ROUNDS / change.share); i++) {
          await sleep(Math.random() * 2000); // random moment of the 2 s cycle
          seen.clear();
          const t0 = performance.now();
          await change.run();
          http.push(performance.now() - t0);
          await all(change.expect(n), `${name} ${n} round ${i}`);
          const at = [...seen.values()].map((m) => m.at - t0);
          last.push(Math.max(...at));
          result[n].snapshot_bytes = Math.max(...[...seen.values()].map((m) => m.bytes));
        }
        result[n][name] = { last_machine_s: stats(last), http_s: stats(http) };
        console.log(n, name, JSON.stringify(result[n][name]), 'bytes', result[n].snapshot_bytes);
      }
    } finally {
      server.kill();
      await new Promise((r) => server.once('exit', r));
    }
  }
  writeFileSync(path.join(here, `out/scale${process.env.TAG || ''}.json`), JSON.stringify(result, null, 1));
  client.end(true);
  await pool.end();
}
main().catch((err) => { console.error(err); process.exit(1); });
