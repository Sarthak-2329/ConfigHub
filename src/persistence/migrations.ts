import { initialSecurity } from '../application/access.js';
import { loadSecurity, saveSecurity } from './security.js';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import type { Pool, PoolClient } from 'pg';
import { fields, initialRevision, Resolver, validText, type Revision } from '../core/model.js';
import { appendHistory, writeState } from './state.js';
import { current, revisionAt } from './queries.js';
import { transaction } from './transaction.js';

export function validateRevision(value: unknown, expected: number): asserts value is Revision {
  fields(value, ['version', 'parentVersion', 'reason', 'author', 'timestamp', 'snapshot']);
  if (
    value.version !== expected ||
    value.parentVersion !== (expected === 1 ? null : expected - 1) ||
    typeof value.author !== 'string' ||
    !value.author.trim() ||
    !validText(value.reason, 300) ||
    !value.reason.trim() ||
    typeof value.timestamp !== 'string' ||
    !Number.isFinite(Date.parse(value.timestamp)) ||
    new Date(value.timestamp).toISOString() !== value.timestamp ||
    new Resolver(value.snapshot).version !== expected
  ) {
    throw new Error('Invalid revision metadata or snapshot version');
  }
}

// A search path such as "tenant, public" must never pick up a different
// workspace's legacy table or migration ledger from a fallback schema.
async function checkSchema(client: PoolClient) {
  const { rowCount } = await client.query(`
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname <> current_schema() AND c.oid IN (
      to_regclass('config_identity'),to_regclass('config_binding'),to_regclass('config_grant'),to_regclass('config_credential'),to_regclass('config_scope'),to_regclass('config_audit'),to_regclass('config_organization'),to_regclass('config_scope_revision'),to_regclass('config_revision'),to_regclass('config_migration'),
      to_regclass('config_history'),to_regclass('config_head'),
      to_regclass('config_tenant'),to_regclass('config_definition'),to_regclass('config_override')
    )`);
  if (rowCount) throw new Error('Ambiguous ConfigHub search path. Select one schema.');
}

async function hasLegacy(client: PoolClient) {
  const { rows } = await client.query<{ exists: boolean }>(`
    SELECT to_regclass('config_revision') IS NOT NULL AS exists`);
  return rows[0].exists;
}

async function initialize(client: PoolClient, fresh: () => Revision): Promise<number | null> {
  let head: Revision;
  const legacy = await hasLegacy(client);
  if (legacy) {
    await client.query('LOCK TABLE config_revision IN SHARE ROW EXCLUSIVE MODE');
    let last: Revision | undefined;
    // Keyset pages keep the application from buffering the entire archive.
    for (;;) {
      const cursor: number | null = last?.version ?? null;
      const page = await client.query<{ version: string; revision: unknown }>(
        `
        SELECT version,revision FROM config_revision
        WHERE $1::bigint IS NULL OR version > $1 ORDER BY version LIMIT 50`,
        [cursor],
      );
      if (!page.rowCount) break;
      for (const row of page.rows) {
        const expected: number = (last?.version ?? 0) + 1;
        try {
          if (row.version !== String(expected)) throw new Error('Invalid version sequence');
          validateRevision(row.revision, expected);
        } catch (cause) {
          throw new Error(`Invalid legacy revision ${row.version} (expected ${expected})`, {
            cause,
          });
        }
        last = row.revision;
      }
      // One insert per page. Verification below rejects lossy conversions.
      await client.query(
        `INSERT INTO config_history(version,parent_version,author,reason,created_at,snapshot)
        SELECT version,"parentVersion",author,reason,"timestamp",snapshot
        FROM jsonb_to_recordset($1) AS r(version bigint,"parentVersion" bigint,author text,
          reason text,"timestamp" timestamptz,snapshot jsonb)`,
        [JSON.stringify(page.rows.map((row) => row.revision))],
      );
    }
    if (!last) throw new Error('Empty legacy table. Inspect the database before initializing.');
    head = last;
    // A Phase 1 writer must fail visibly rather than create a second history.
    await client.query(`CREATE TRIGGER config_legacy_read_only
      BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON config_revision
      FOR EACH STATEMENT EXECUTE FUNCTION config_reject_mutation()`);
  } else {
    head = fresh();
    validateRevision(head, 1);
    await appendHistory(client, head);
  }
  await writeState(client, head.snapshot);
  const root = head.snapshot.tenants.find((t) => t.parentId === null)!;
  await client.query('INSERT INTO config_head(version,root_id) VALUES ($1,$2)', [
    head.version,
    root.id,
  ]);
  return legacy ? head.version : null;
}

async function initializeSecurity(client: PoolClient) {
  const head = (await client.query<Revision>(current)).rows[0];
  await saveSecurity(client, await loadSecurity(client), initialSecurity(head.snapshot));
  return null;
}
const migrations = [
  { version: 1, file: '001_relational.sql', apply: initialize },
  { version: 2, file: '002_security.sql', apply: initializeSecurity },
];
type Applied = { version: number; name: string; checksum: string; imported_through: string | null };

function source(file: string) {
  const sql = readFileSync('migrations/' + file, 'utf8').replaceAll('\r\n', '\n');
  return { sql, checksum: createHash('sha256').update(sql).digest('hex') };
}

// Lighter than the full startup and recovery checks.
export function readinessProbe(pool: Pool) {
  const expected = migrations.map(({ file, version }) => ({
    version,
    name: file,
    checksum: source(file).checksum,
  }));
  return async () => {
    const { rows } = await pool.query<Applied>(`SELECT m.version,m.name,m.checksum
      FROM config_migration m CROSS JOIN config_head h JOIN config_history r ON r.version=h.version
      WHERE h.singleton AND to_regclass('config_credential') IS NOT NULL AND to_regclass('config_scope_revision') IS NOT NULL ORDER BY m.version`);
    return isDeepStrictEqual(rows, expected);
  };
}

async function ledger(client: PoolClient) {
  const { rows } = await client.query<Applied>('SELECT * FROM config_migration ORDER BY version');
  for (const [index, row] of rows.entries()) {
    const migration = migrations[index];
    if (
      !migration ||
      row.version !== migration.version ||
      row.name !== migration.file ||
      row.checksum !== source(migration.file).checksum
    ) {
      throw new Error(`Unknown or modified migration ${row.version}. Check the deployed files.`);
    }
  }
  return rows;
}

async function checkHead(client: PoolClient) {
  const { rows } = await client.query<{ version: string }>(`SELECT version FROM config_head
    WHERE version=(SELECT max(version) FROM config_history)`);
  if (rows.length !== 1) throw new Error('Missing workspace head or inconsistent history');
  return Number(rows[0].version);
}

async function verifyState(client: PoolClient, importedThrough: number | null, security = true) {
  const version = await checkHead(client);
  const live = (await client.query<Revision>(current)).rows[0];
  const archive = (await client.query<Revision>(revisionAt, [version])).rows[0];
  if (!live || !isDeepStrictEqual(live, archive))
    throw new Error('Current state differs from history');
  validateRevision(live, version);

  if (security) {
    const state = await loadSecurity(client);
    const bindings = new Map(state.bindings.map((b) => [b.tenantId, b]));
    if (
      bindings.size !== live.snapshot.tenants.length ||
      live.snapshot.tenants.some((t) => {
        const b = bindings.get(t.id);
        const parent = t.parentId && bindings.get(t.parentId);
        return (
          !b ||
          b.born > version ||
          (parent ? !b.orgId || (parent.orgId && parent.orgId !== b.orgId) : !!b.orgId)
        );
      })
    )
      throw new Error('Invalid tenant ownership');
    for (const g of state.grants) {
      const admin = g.role === 'PLATFORM_ADMIN';
      if (
        admin
          ? g.roots.length || g.versions.length
          : !g.roots.length ||
            !g.versions.length ||
            g.roots.some((id) => !state.bindings.some((b) => b.id === id && b.orgId)) ||
            g.versions.some((v, i) => v > version || (i > 0 && v <= g.versions[i - 1]))
      )
        throw new Error('Invalid scope');
    }
  }
  if (importedThrough !== null) {
    // Compare every original document including keys, scalar types and array order.
    const result = await client.query(
      `SELECT 1 FROM config_revision l
      FULL JOIN (SELECT * FROM config_history WHERE version <= $1) h USING(version)
      WHERE l.version IS NULL OR h.version IS NULL OR l.revision IS DISTINCT FROM
      jsonb_build_object('version',h.version,'parentVersion',h.parent_version,
        'reason',h.reason,'author',h.author,'snapshot',h.snapshot,
        'timestamp',to_char(h.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
      LIMIT 1`,
      [importedThrough],
    );
    if (result.rowCount) throw new Error('Legacy history comparison failed');
  }
  return { version, importedThrough };
}

export function migrate(pool: Pool, fresh = initialRevision) {
  return transaction(pool, async (client) => {
    // No head exists on a fresh database. Also serializes against the old adapter.
    await client.query('SELECT pg_advisory_xact_lock(82641001)');
    await checkSchema(client);
    await client.query(`CREATE TABLE IF NOT EXISTS config_migration (
      version integer PRIMARY KEY, name text NOT NULL, checksum text NOT NULL,
      imported_through bigint, applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    const applied = await ledger(client);
    for (const migration of migrations.slice(applied.length)) {
      const { sql, checksum } = source(migration.file);
      await client.query(sql);
      const imported = await migration.apply(client, fresh);
      await verifyState(client, imported, migration.version >= 2);
      await client.query(
        'INSERT INTO config_migration(version,name,checksum,imported_through) VALUES ($1,$2,$3,$4)',
        [migration.version, migration.file, checksum, imported],
      );
    }
    await checkHead(client);
  });
}

export function verify(pool: Pool) {
  return transaction(
    pool,
    async (client) => {
      await checkSchema(client);
      const applied = await ledger(client);
      if (applied.length !== migrations.length) throw new Error('Pending migrations');
      const imported = applied[0].imported_through;
      return verifyState(client, imported === null ? null : Number(imported));
    },
    'REPEATABLE READ READ ONLY',
  );
}
