import { expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { initialRevision, seed, type Revision } from '../src/core/model';
import { MemoryStore } from '../src/persistence/memory';
import { PostgresStore } from '../src/persistence/postgres';
import { ConfigService } from '../src/application/config-service';
import type { Store } from '../src/application/store';

function candidate(): Revision {
  return {
    ...initialRevision(),
    version: 2,
    parentVersion: 1,
    snapshot: { ...structuredClone(seed), version: 2 },
  };
}
async function exercise(first: Store, second: Store) {
  await Promise.all([first.init(), second.init()]);
  const revision = candidate();
  for (const invalid of [
    { ...revision, parentVersion: null },
    { ...revision, version: 3 },
    { ...revision, snapshot: seed },
  ]) {
    await expect(first.commit(invalid, 1)).rejects.toThrow('Inconsistent');
  }
  expect(await first.latestVersion()).toBe(1);
  const commits = Promise.allSettled([first.commit(revision, 1), second.commit(revision, 1)]);
  Object.assign(revision.snapshot.tenants[0], { name: 'modified after call' });
  const results = await commits;
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect(results.find((r) => r.status === 'rejected')).toMatchObject({
    reason: { kind: 'conflict' },
  });
  const current = await first.current();
  expect(current.snapshot).toEqual(candidate().snapshot);
  Object.assign(current.snapshot.tenants[0], { name: 'mutated read' });
  expect(await second.at(2)).toEqual({ ...candidate(), timestamp: current.timestamp });
  const service = new ConfigService(second);
  await service.publish({
    expectedVersion: 2,
    reason: 'publish',
    changes: [{ kind: 'set', tenantId: 'mum', key: 'support.region', value: '🌐' }],
  });
  const restored = await service.publish({ expectedVersion: 3, reason: 'undo' }, 1);
  expect(restored).toMatchObject({
    version: 4,
    parentVersion: 3,
    snapshot: { ...seed, version: 4 },
  });
  expect((await first.at(3))?.snapshot.overrides.at(-1)?.value).toBe('🌐');
  const history = await first.list();
  expect(history.map((row) => row.version)).toEqual([4, 3, 2, 1]);
  expect(history[0]).not.toHaveProperty('snapshot');
}
it('protects memory revisions and serializes writers', async () => {
  const store = new MemoryStore();
  await exercise(store, store);
});

const url = process.env.TEST_DATABASE_URL;
it.skipIf(!url)(
  'serializes two PostgreSQL pools and survives reopening',
  async () => {
    const schema = 'confighub_test_' + randomUUID().replaceAll('-', '');
    const connection = new URL(url!);
    connection.searchParams.set('options', '-c search_path=' + schema);
    const admin = new Pool({ connectionString: url });
    const first = new PostgresStore(connection.href);
    const second = new PostgresStore(connection.href);
    const reopened = new PostgresStore(connection.href);
    let created = false;
    try {
      await admin.query('CREATE SCHEMA ' + schema);
      created = true;
      await exercise(first, second);
      await reopened.init();
      expect(await reopened.latestVersion()).toBe(4);
      expect((await reopened.current()).snapshot).toEqual({ ...seed, version: 4 });
    } finally {
      await Promise.all([first.close(), second.close(), reopened.close()]);
      try {
        if (created) await admin.query('DROP SCHEMA ' + schema + ' CASCADE');
      } finally {
        await admin.end();
      }
    }
  },
  20000,
);
