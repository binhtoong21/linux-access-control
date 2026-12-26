#!/usr/bin/env bash
# Removes the container and the database; stops nothing else.
docker rm -fv load-test-mosquitto
docker exec dev-postgres-1 psql -U nfclab -d postgres -c 'DROP DATABASE IF EXISTS load_test WITH (FORCE)'
