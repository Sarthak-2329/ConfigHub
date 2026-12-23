import type { Work } from '../application/store.js';
import { allow, evolve, type Audit } from '../application/access.js';
import { loadSecurity, saveSecurity } from './security.js';
import { Pool, type PoolClient } from 'pg';
import { check, immutable, type Revision, type Snapshot } from '../core/model.js';
import {
  checkAppend,
  checkExpected,
  type BuildRevision,
  type Metadata,
  type HistoryItem,
  type Section,
  type Store,
} from '../application/store.js';
import { transaction } from './transaction.js';
import { timed, type Operations } from '../operations.js';
import { migrate, verify, readinessProbe } from './migrations.js';
import { writeState, appendHistory } from './state.js';
import * as sql from './queries.js';

async function readRevision(db: Pool | PoolClient, version: number) {
  const { rows } = await db.query<Revision>(sql.revisionAt, [version]);
  return rows.at(0);
}

function sections(db: Pool | PoolClient) {
  return {
    async tenants() {
      const { rows } = await db.query<Section<'tenants'>>(sql.allTenants);
      return rows[0];
    },
    async definitions() {
      const { rows } = await db.query<Section<'definitions'>>(sql.allDefinitions);
      return rows[0];
    },
    async overrides(id: string) {
      const { rows } = await db.query<Section<'overrides'>>(sql.tenantOverrides, [id]);
      check(rows.length, 'Tenant not found', 'missing');
      return rows[0];
    },
    async forTenant(id: string) {
      const { rows } = await db.query<Snapshot>(sql.forTenant, [id]);
      check(rows.length, 'Tenant not found', 'missing');
      return rows[0];
    },
  };
}
export class PostgresStore implements Store {
  private readonly pool: Pool;
  readonly ready: () => Promise<boolean>;
  constructor(connectionString: string, ops?: Operations, max = 10) {
    this.pool = new Pool({
      connectionString,
      max,
      connectionTimeoutMillis: 3000,
      ...(ops && { statement_timeout: 15000 }),
      keepAlive: true,
      application_name: 'confighub-' + (ops?.instance ?? 'local'),
    });
    this.ready = readinessProbe(this.pool);
    ops?.attach(this.pool);
    this.pool.on('error', () => ops?.log('error', 'idle_connection_failure'));
  }
  init(fresh?: () => Revision) {
    return migrate(this.pool, fresh);
  }
  verify() {
    return verify(this.pool);
  }

  async latestVersion() {
    const { rows } = await this.pool.query<{ version: number }>(sql.latest);
    return rows[0].version;
  }
  async current() {
    const { rows } = await this.pool.query<Revision>(sql.current);
    return rows[0];
  }
  tenants() {
    return sections(this.pool).tenants();
  }
  definitions() {
    return sections(this.pool).definitions();
  }
  overrides(id: string) {
    return sections(this.pool).overrides(id);
  }
  forTenant(id: string) {
    return sections(this.pool).forTenant(id);
  }
  async list() {
    return (await this.pool.query<Metadata>(sql.history)).rows;
  }
  at(version: number) {
    return readRevision(this.pool, version);
  }

  access<T>(work: Work<T>, write = false, readerDigest?: string, skipVersions = false) {
    return transaction(
      this.pool,
      async (client) => {
        if (write) await client.query(sql.lockHead);
        const before = await loadSecurity(
          client,
          write ? undefined : readerDigest,
          !write && skipVersions,
        );
        const security = write ? structuredClone(before) : before;
        const result = await work({
          security,
          ...sections(client),
          current: async () => (await client.query<Revision>(sql.current)).rows[0],
          generatedAt: async (v) =>
            (
              await client.query<{ created_at: Date }>(
                'SELECT created_at FROM config_history WHERE version=$1',
                [v],
              )
            ).rows[0].created_at.toISOString(),
          at: (v) => readRevision(client, v),
          historyPage: async ({ grantId, through, limit, action }) =>
            (grantId
              ? await client.query<HistoryItem>(sql.scopedPage, [grantId, through, limit])
              : await client.query<HistoryItem>(sql.historyPage, [through, limit, action ?? null])
            ).rows,
          audit: async () =>
            (
              await client.query<Audit>(
                'SELECT actor,type,display,action,resource,timestamp,revision::float8,reason FROM config_audit ORDER BY event_id DESC LIMIT 200',
              )
            ).rows,
        });
        if (write) await saveSecurity(client, before, security);
        return result;
      },
      write ? 'READ COMMITTED' : 'REPEATABLE READ READ ONLY',
    );
  }
  async commit(proposal: Revision | BuildRevision, expected?: number) {
    // Take ownership of direct store submissions before yielding to the pool.
    const candidate = typeof proposal === 'function' ? proposal : structuredClone(proposal);
    return timed('publication_transaction', () =>
      transaction(this.pool, async (client) => {
        const head = await timed('head_query', () =>
          client.query<{ version: number }>(sql.lockHead),
        );
        const version = head.rows[0].version;
        if (expected !== undefined) checkExpected(version, expected);
        const before = await timed('load_security', () => loadSecurity(client));
        const security = structuredClone(before);
        // A separate statement sees the committed state of any writer we waited for.
        const base = (await timed('load_base', () => client.query<Revision>(sql.current))).rows[0]
          .snapshot;
        const revision =
          typeof candidate === 'function'
            ? await candidate(immutable(base), (version) => readRevision(client, version), security)
            : candidate;
        checkAppend(revision, version);
        if (typeof candidate !== 'function') {
          allow(!before.users.length);
          evolve(security, base, revision.snapshot);
        }
        await timed('write_projection', () => writeState(client, revision.snapshot, base));
        await appendHistory(client, revision);
        await saveSecurity(client, before, security);
        const root = revision.snapshot.tenants.find((t) => t.parentId === null)!;
        const advanced = await client.query(
          'UPDATE config_head SET version=$1,root_id=$2 WHERE singleton AND version=$3',
          [revision.version, root.id, version],
        );
        if (advanced.rowCount !== 1) throw new Error('Failed to advance workspace head');
        return revision;
      }),
    );
  }
  async close() {
    await this.pool.end();
  }
}
