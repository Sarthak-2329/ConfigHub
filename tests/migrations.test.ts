import { restore, session } from './session';
import { randomUUID } from 'node:crypto';
import { describe, expect } from 'vitest';
import { applyChanges, initialRevision, seed, type Revision } from '../src/core/model';
import { PostgresStore } from '../src/persistence/postgres';
import { batch, database, extra, url } from './database';

const legacyDDL =
  'CREATE TABLE config_revision(version bigint PRIMARY KEY,revision jsonb NOT NULL)';
const legacyInsert = 'INSERT INTO config_revision(version,revision) VALUES ($1,$2)';

describe.skipIf(!url)('PostgreSQL migrations', () => {
  database('serializes fresh initialization and leaves a later head unchanged', async ({ pg }) => {
    const { first, second, db, service } = pg;
    await Promise.all([first.init(), second.init(), first.init()]);
    expect((await first.current()).snapshot).toEqual(seed);
    expect(await first.verify()).toEqual({ version: 1, importedThrough: null });
    await session(first);
    const next = await service.publish(batch);
    await Promise.all([second.init(), first.init()]);
    expect(await second.current()).toEqual(next);
    expect((await db.query('SELECT version FROM config_migration ORDER BY version')).rows).toEqual([
      { version: 1 },
      { version: 2 },
    ]);
    expect((await first.list()).map((r) => r.version)).toEqual([2, 1]);
  });

  database(
    'imports all pages and preserves unordered tenants, metadata and old versions',
    async ({ pg }) => {
      const { db, first, second, service } = pg;
      await db.query(legacyDDL);
      const initial = initialRevision();
      const revisions: Revision[] = [initial];
      for (let version = 2; version <= 52; version++) {
        const snapshot =
          version === 2
            ? applyChanges(seed, extra)
            : applyChanges(revisions.at(-1)!.snapshot, [
                { kind: 'set', tenantId: 'district', key: 'rate', value: version / 100 },
              ]);
        revisions.push({
          version,
          parentVersion: version - 1,
          author: 'legacy',
          timestamp: initial.timestamp,
          reason: 'Revision ' + version,
          snapshot: { ...snapshot, tenants: [...snapshot.tenants].reverse() },
        });
      }
      await db.query(
        `INSERT INTO config_revision SELECT (r->>'version')::bigint,r
      FROM jsonb_array_elements($1) r`,
        [JSON.stringify(revisions)],
      );
      await Promise.all([first.init(), second.init()]);
      expect(await first.current()).toEqual(revisions.at(-1));
      expect(await first.list()).toEqual(
        revisions.map(({ snapshot: _, ...meta }) => meta).reverse(),
      );
      const archived = await Promise.all(revisions.map((r) => first.at(r.version)));
      expect(archived).toEqual(revisions);
      expect(
        (await db.query('SELECT revision FROM config_revision ORDER BY version')).rows.map(
          (r) => r.revision,
        ),
      ).toEqual(revisions);
      await expect(db.query(legacyInsert, [53, initial])).rejects.toMatchObject({ code: '23514' });
      await session(first);
      const restored = await restore(service, 52, 2, 'restore');
      expect(restored.snapshot).toEqual({ ...revisions[1].snapshot, version: 53 });
      await first.init();
      expect(await second.verify()).toEqual({ version: 53, importedThrough: 52 });
      expect(await second.current()).toEqual(restored);
    },
  );

  database(
    'keeps the pre-security restore exception anchored to the migration head',
    async ({ pg }) => {
      const { first, service, db } = pg;
      const initial = initialRevision();
      const second = {
        ...initial,
        version: 2,
        parentVersion: 1,
        snapshot: applyChanges(seed, extra),
      };
      await db.query(legacyDDL);
      await db.query(legacyInsert, [1, initial]);
      await db.query(legacyInsert, [2, second]);
      await first.init();
      await session(first);
      await service.publish({
        expectedVersion: 2,
        reason: 'post-migration',
        changes: [{ kind: 'set', tenantId: 'blr', key: 'booking.enabled', value: true }],
      });
      await restore(service, 3, 1, 'reviewed legacy restore');
      // v4 assigned all-new identities. v3 was already covered by identity controls.
      await expect(service.preview({ expectedVersion: 4 }, 3)).rejects.toMatchObject({
        kind: 'conflict',
      });
      expect(await first.latestVersion()).toBe(4);
      await expect(service.preview({ expectedVersion: 4 }, 1)).resolves.toMatchObject({
        valid: true,
      });
    },
  );

  database(
    'fails atomically on broken history, retains the source and permits repair and retry',
    async ({ pg }) => {
      const { db, first } = pg;
      await db.query(legacyDDL);
      await expect(first.init()).rejects.toThrow('Empty legacy');
      const initial = initialRevision();
      await db.query(legacyInsert, [1, initial]);
      const bad = { ...initial, version: 3, parentVersion: 2, snapshot: { ...seed, version: 3 } };
      await db.query(legacyInsert, [3, bad]);
      await expect(first.init()).rejects.toThrow('expected 2');
      const broken = {
        ...initial,
        version: 2,
        parentVersion: 1,
        snapshot: { ...seed, version: 2, tenants: [] },
      };
      await db.query(legacyInsert, [2, broken]);
      await expect(first.init()).rejects.toThrow('Invalid legacy revision 2');
      expect(
        (
          await db.query(
            "SELECT to_regclass('config_history') AS history,to_regclass('config_migration') AS ledger",
          )
        ).rows[0],
      ).toEqual({ history: null, ledger: null });
      expect(
        (await db.query('SELECT revision FROM config_revision ORDER BY version')).rows.map(
          (r) => r.revision,
        ),
      ).toEqual([initial, broken, bad]);
      await db.query('UPDATE config_revision SET revision=$1 WHERE version=2', [
        { ...broken, snapshot: { ...seed, version: 2 } },
      ]);
      await first.init();
      expect(await first.current()).toEqual(bad);
    },
  );

  database('rejects a lossy import even if the parsed JS document looks valid', async ({ pg }) => {
    const { db, first } = pg;
    await db.query(legacyDDL);
    await db.query(legacyInsert, [1, initialRevision()]);
    await db.query(`UPDATE config_revision SET revision=jsonb_set(revision,
      '{snapshot,overrides,0,value}','45.000000000000000000001')`);
    await expect(first.init()).rejects.toThrow('Legacy history comparison failed');
    expect((await db.query("SELECT to_regclass('config_head') AS head")).rows[0].head).toBeNull();
  });

  database('refuses a legacy table from a fallback schema', async ({ pg }) => {
    const { db } = pg;
    await db.query(legacyDDL);
    const original = (await db.query('SELECT current_schema() AS name')).rows[0].name;
    const blank = 'confighub_empty_' + randomUUID().replaceAll('-', '');
    const connection = new URL(url!);
    connection.searchParams.set('options', '-c search_path=' + blank + ',' + original);
    const store = new PostgresStore(connection.href);
    await db.query('CREATE SCHEMA ' + blank);
    try {
      await expect(store.init()).rejects.toThrow('Ambiguous ConfigHub');
      expect(
        (await db.query("SELECT to_regclass('config_migration') AS ledger")).rows[0].ledger,
      ).toBeNull();
    } finally {
      await store.close();
      await db.query('DROP SCHEMA ' + blank + ' CASCADE');
    }
  });

  database(
    'detects ledger drift and current state divergence without reseeding',
    async ({ pg }) => {
      const { db, first } = pg;
      await first.init();
      await db.query("UPDATE config_tenant SET name='Changed' WHERE id='global'");
      await expect(first.verify()).rejects.toThrow('differs from history');
      await db.query("UPDATE config_migration SET checksum='invalid'");
      await expect(first.init()).rejects.toThrow('modified migration');
      expect((await first.current()).snapshot.tenants[0].name).toBe('Changed');
    },
  );
});
