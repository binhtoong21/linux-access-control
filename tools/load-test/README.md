# 40 simulated workstations against the real server

Every simulated workstation is its own process running the real edge code: enrollment over HTTPS, the SQLite store, MQTT over mTLS, the login
decision and the signed outbox. Only the card reader, PAM, the greeter and logind are replaced. The server is built from the current sources,
PostgreSQL and Mosquitto run in Docker. All processes share one clock.

It does not show the delay of a real network, the CPU of a lab PC, or the time of the reader, PAM and GNOME.

    bash setup.sh                      # needs the container dev-postgres-1; builds the server here, PKI, keys, database load_test, container load-test-mosquitto
    ../../edge/.venv/Scripts/python run.py 40                    # every step, about 15 minutes (edge/.venv/bin/python on Linux)
    ../../edge/.venv/Scripts/python run.py 40 edits              # one step on machines that are already enrolled
    node scale.js                      # server side only, up to 400 machines, about 15 minutes; needs an empty database, so not after run.py
    bash reset.sh                      # empty database and machines, then start again from "enroll"
    bash cleanup.sh                    # removes the container and the database

Ports 18000 (server), 18443 (HTTPS) and 18883 (broker). The development database is not touched.

| Step | What happens |
|---|---|
| `enroll` | All machines ask at once, 300 people are imported, one batch approval |
| `edits` | 30 schedule edits for the whole zone, at a random moment of the server's 2 s cycle |
| `broker` | The broker is killed for 2 s (8 times) and 60 s (5 times); `BROKER_PLAN=2:8,60:3` changes this |
| `backlog` | 200 swipes per machine while the broker is down, then everything is sent |
| `chaos` | 5 minutes of swipes while broker, server and agents are killed at random; every decision logged on a machine is then looked up on the server |

Results: [S12](../../spike-results/s12-measurements.md) (`run.py`, 2026-12-26), [S13](../../spike-results/s13-building-scale.md) (`scale.js`, 2026-12-27).
