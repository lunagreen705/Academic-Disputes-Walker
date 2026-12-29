#!/usr/bin/env bash
# Disposable local replica set. No application URI or user credentials are read.
set -euo pipefail
cd "$(dirname "$0")/.."
container=$(docker run --rm -d -p 127.0.0.1:27463:27463 mongo:7.0.14 \
  --replSet devrs --port 27463 --bind_ip_all)
trap 'docker stop "$container" >/dev/null' EXIT
node <<'JS'
const { MongoClient } = require('mongodb');
const client = new MongoClient('mongodb://127.0.0.1:27463/?directConnection=true', { serverSelectionTimeoutMS: 30000 });
client.db('admin').command({ replSetInitiate: {
    _id: 'devrs', members: [{ _id: 0, host: '127.0.0.1:27463' }]
} }).catch(error => { console.error(error.name); process.exitCode = 1; }).finally(() => client.close());
JS
WALKER_TEST_DB=1 node --test test/baseIntegration.test.js test/privateNotes.test.js
