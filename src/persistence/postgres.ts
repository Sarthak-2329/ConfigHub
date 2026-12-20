import { Pool, type PoolClient } from 'pg';
import { initialRevision, type Revision } from '../core/model.js';
import { checkAppend, checkExpected, type Metadata, type Store } from '../application/store.js';

const latest = 'SELECT version FROM config_revision ORDER BY version DESC LIMIT 1';

export class PostgresStore implements Store {
  private readonly pool: Pool;
  constructor(connectionString: string) {
    this.pool = new Pool({ connectionString, connectionTimeoutMillis: 5000 });
    this.pool.on('error', (err) => console.error('Idle PostgreSQL connection failed', err.message));
  }
  private async transaction(work: (client: PoolClient) => Promise<void>) {
    const client = await this.pool.connect();
    let discard = false;
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(82641001)');
      await work(client);
      await client.query('COMMIT');
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        discard = true;
      }
      throw error;
    } finally {
      client.release(discard);
    }
  }
  init() {
    return this.transaction(async (client) => {
      await client.query(
        'CREATE TABLE IF NOT EXISTS config_revision (version BIGINT PRIMARY KEY, revision JSONB NOT NULL)',
      );
      const initial = initialRevision();
      await client.query(
        'INSERT INTO config_revision(version,revision) VALUES ($1,$2) ON CONFLICT DO NOTHING',
        [initial.version, initial],
      );
    });
  }
  async latestVersion() {
    const { rows } = await this.pool.query<{ version: string }>(latest);
    return Number(rows[0].version);
  }
  async current() {
    const { rows } = await this.pool.query<{ revision: Revision }>(
      'SELECT revision FROM config_revision ORDER BY version DESC LIMIT 1',
    );
    return rows[0].revision;
  }
  async list() {
    const { rows } = await this.pool.query<{ metadata: Metadata }>(
      "SELECT revision - 'snapshot' AS metadata FROM config_revision ORDER BY version DESC",
    );
    return rows.map((row) => row.metadata);
  }
  async at(version: number) {
    const { rows } = await this.pool.query<{ revision: Revision }>(
      'SELECT revision FROM config_revision WHERE version=$1',
      [version],
    );
    return rows[0]?.revision;
  }
  async commit(revision: Revision, expected: number) {
    checkAppend(revision, expected);
    const payload = JSON.stringify(revision);
    await this.transaction(async (client) => {
      const { rows } = await client.query<{ version: string }>(latest);
      checkExpected(Number(rows[0].version), expected);
      await client.query('INSERT INTO config_revision(version,revision) VALUES ($1,$2)', [
        revision.version,
        payload,
      ]);
    });
  }
  async close() {
    await this.pool.end();
  }
}
