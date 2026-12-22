import assert from 'node:assert/strict';
import { simulate, encode, reconstruct } from './history-lab.js';

import { Client } from 'pg';

async function roundTrip(db: Client, rows: string[]) {
  await db.query('BEGIN');
  try {
    await db.query(
      'CREATE TEMP TABLE history_sample (version bigint PRIMARY KEY, payload jsonb NOT NULL) ON COMMIT DROP',
    );
    await db.query(
      'INSERT INTO pg_temp.history_sample SELECT n,item FROM unnest($1::jsonb[]) WITH ORDINALITY AS data(item,n)',
      [rows],
    );
    const size = await db.query<{ bytes: number }>(
      "SELECT pg_total_relation_size('pg_temp.history_sample')::float8 AS bytes",
    );
    const read = await db.query<{ payload: string }>(
      'SELECT payload::text FROM pg_temp.history_sample ORDER BY version',
    );
    return { allocated: size.rows[0].bytes, stored: read.rows.map((r) => r.payload) };
  } finally {
    await db.query('ROLLBACK');
  }
}

const db = process.env.TEST_DATABASE_URL
  ? new Client({ connectionString: process.env.TEST_DATABASE_URL })
  : undefined;
await db?.connect();
try {
  console.log(process.platform, process.arch, process.version);
  for (const [tenants, count, width] of [
    [15, 30, 1],
    [105, 100, 1],
    [105, 100, 20],
  ]) {
    const entries = simulate(tenants, count, width);
    for (const interval of [1, count, 10]) {
      const rows = encode(entries, interval);
      const bytes = rows.reduce((total, row) => total + Buffer.byteLength(row), 0);
      const measured = db ? await roundTrip(db, rows) : null;
      const times: number[] = [];
      for (const { snapshot } of entries) {
        const start = performance.now();
        const actual = reconstruct(measured?.stored ?? rows, snapshot.version, interval);
        times.push(performance.now() - start);
        assert.deepEqual(actual, snapshot);
      }
      times.sort((a, b) => a - b);
      console.log(
        JSON.stringify({
          tenants,
          count,
          width,
          interval,
          bytes,
          allocated: measured?.allocated,
          maxReplay: interval - 1,
          medianMs: +((times[count / 2 - 1] + times[count / 2]) / 2).toFixed(3),
          verified: times.length,
        }),
      );
    }
  }
} finally {
  await db?.end();
}
