import { Pool, type PoolClient } from 'pg';
import { check, immutable, type Revision, type Snapshot } from '../core/model.js';
import {
  checkAppend,
  checkExpected,
  type BuildRevision,
  type Metadata,
  type Section,
  type Store,
} from '../application/store.js';
import { transaction } from './transaction.js';
import { migrate, verify } from './migrations.js';
import { writeState, appendHistory } from './state.js';
import * as sql from './queries.js';

async function readRevision(db: Pool | PoolClient, version: number) {
  const { rows } = await db.query<Revision>(sql.revisionAt, [version]);
  return rows.at(0);
}

export class PostgresStore implements Store {
  private readonly pool: Pool;
  constructor(connectionString: string) {
    this.pool = new Pool({ connectionString, connectionTimeoutMillis: 5000 });
    this.pool.on('error', (err) => console.error('Idle PostgreSQL connection failed', err.message));
  }
  init() {
    return migrate(this.pool);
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
  async tenants() {
    const { rows } = await this.pool.query<Section<'tenants'>>(sql.allTenants);
    return rows[0];
  }
  async definitions() {
    const { rows } = await this.pool.query<Section<'definitions'>>(sql.allDefinitions);
    return rows[0];
  }
  async overrides(id: string) {
    const { rows } = await this.pool.query<Section<'overrides'>>(sql.tenantOverrides, [id]);
    check(rows.length, 'Tenant not found', 'missing');
    return rows[0];
  }
  async forTenant(id: string) {
    const { rows } = await this.pool.query<Snapshot>(sql.forTenant, [id]);
    check(rows.length, 'Tenant not found', 'missing');
    return rows[0];
  }
  async list() {
    return (await this.pool.query<Metadata>(sql.history)).rows;
  }
  at(version: number) {
    return readRevision(this.pool, version);
  }

  async commit(proposal: Revision | BuildRevision, expected: number) {
    // Take ownership of direct store submissions before yielding to the pool.
    const candidate = typeof proposal === 'function' ? proposal : structuredClone(proposal);
    return transaction(this.pool, async (client) => {
      const head = await client.query<{ version: number }>(sql.lockHead);
      checkExpected(head.rows[0].version, expected);
      // A separate statement sees the committed state of any writer we waited for.
      const base = (await client.query<Revision>(sql.current)).rows[0].snapshot;
      const revision =
        typeof candidate === 'function'
          ? await candidate(immutable(base), (version) => readRevision(client, version))
          : candidate;
      checkAppend(revision, expected);
      await writeState(client, revision.snapshot, base);
      await appendHistory(client, revision);
      const root = revision.snapshot.tenants.find((t) => t.parentId === null)!;
      const advanced = await client.query(
        'UPDATE config_head SET version=$1,root_id=$2 WHERE singleton AND version=$3',
        [revision.version, root.id, expected],
      );
      if (advanced.rowCount !== 1) throw new Error('Failed to advance workspace head');
      return revision;
    });
  }
  async close() {
    await this.pool.end();
  }
}
