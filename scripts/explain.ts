import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Client } from 'pg';
import { initialRevision, seed, type Snapshot } from '../src/core/model.js';
import { appendHistory, writeState } from '../src/persistence/state.js';
import * as queries from '../src/persistence/queries.js';

// No user rows are read. The entire fixture, including its schema, is rolled back.
const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error('Set TEST_DATABASE_URL to a disposable test database.');
const db = new Client({ connectionString });
const schema = 'confighub_plan_' + randomUUID().replaceAll('-', '');
const sample: Snapshot = {
  version: 1000,
  tenants: Array.from({ length: 2048 }, (_, i) => ({
    id: 't' + (i + 1),
    name: 'Tenant ' + (i + 1),
    parentId: i ? 't' + Math.floor((i + 1) / 2) : null,
  })),
  definitions: Array.from({ length: 128 }, (_, i) => ({
    key: 'k' + i,
    description: 'Limit',
    type: 'number',
    defaultValue: 0,
    min: 0,
  })),
  overrides: Array.from({ length: 16384 }, (_, i) => ({
    tenantId: 't' + (1 + Math.floor(i / 8)),
    key: 'k' + (i % 128),
    value: i,
  })),
};

async function explain(label: string, statement: string, params: (string | null)[] = []) {
  const { rows } = await db.query<{ 'QUERY PLAN': string }>(
    'EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, SUMMARY OFF) ' + statement,
    params,
  );
  console.log('\n' + label + '\n' + rows.map((row) => row['QUERY PLAN']).join('\n'));
}

await db.connect();
try {
  await db.query('BEGIN');
  await db.query('CREATE SCHEMA ' + schema);
  await db.query('SET LOCAL search_path TO ' + schema);
  console.log((await db.query('SHOW server_version')).rows[0]);
  await db.query(readFileSync('migrations/001_relational.sql', 'utf8'));
  await writeState(db, sample);
  await db.query(
    `INSERT INTO config_history
    SELECT n,nullif(n-1,0),'fixture','sample',now(),jsonb_set($1::jsonb,'{version}',to_jsonb(n))
    FROM generate_series(1,999) AS n`,
    [seed],
  );
  await appendHistory(db, {
    ...initialRevision(),
    version: 1000,
    parentVersion: 999,
    snapshot: sample,
  });
  await db.query("INSERT INTO config_head(version,root_id) VALUES (1000,'t1')");
  await db.query('SET CONSTRAINTS ALL IMMEDIATE');
  await db.query(
    'ANALYZE config_tenant,config_definition,config_override,config_history,config_head',
  );
  await explain('Active version', queries.latest);
  await explain('Current revision', queries.current);
  await explain('Tenant overrides', queries.tenantOverrides, ['t2048']);
  await explain('Effective input', queries.forTenant, ['t2048']);
  await explain('Child lookup', 'SELECT id FROM config_tenant WHERE parent_id=$1', ['t8']);
  await explain('Definition lookup', 'SELECT * FROM config_definition WHERE key=$1', ['k15']);
  await explain('Setting references', 'SELECT tenant_id FROM config_override WHERE key=$1', [
    'k15',
  ]);
  await db.query(readFileSync('migrations/002_security.sql', 'utf8'));
  const user = randomUUID(),
    grant = randomUUID();
  await db.query("INSERT INTO config_identity VALUES ($1,'example','Example','fixture',false)", [
    user,
  ]);
  await db.query("INSERT INTO config_grant(id,user_id,role) VALUES ($1,$2,'TENANT_EDITOR')", [
    grant,
    user,
  ]);
  await db.query('INSERT INTO config_scope_revision SELECT $1,n,n FROM generate_series(1,1000) n', [
    grant,
  ]);
  await db.query(
    `INSERT INTO config_audit(actor,type,display,action,resource,revision,reason)
    SELECT $1,'PLATFORM_ADMIN','Example',CASE WHEN n%10=0 THEN 'rollback' ELSE 'publish' END,'fixture',n,'sample' FROM generate_series(1,1000) n`,
    [user],
  );
  await db.query('ANALYZE config_audit,config_scope_revision');
  await explain('History page', queries.historyPage, ['700', '21', null]);
  await explain('Restores page', queries.historyPage, ['700', '21', 'rollback']);
  await explain('Scoped page', queries.scopedPage, [grant, '700', '21']);
  await explain('All metadata', queries.history);
  await explain('Historical revision', queries.revisionAt, ['700']);
} finally {
  try {
    await db.query('ROLLBACK');
  } finally {
    await db.end();
  }
}
