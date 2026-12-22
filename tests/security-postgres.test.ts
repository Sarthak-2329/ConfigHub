import { restore } from './session';
import { describe, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { ConfigService } from '../src/application/config-service';
import { IdentityService, bootstrap } from '../src/application/identity';
import { token, digest } from '../src/application/access';
import { PostgresStore } from '../src/persistence/postgres';
import { appendHistory, writeState } from '../src/persistence/state';
import { initialRevision, applyChanges, type Revision } from '../src/core/model';
import { database, url } from './database';
import { session, proof, raw } from './session';

const set = (id: string, value: number) => ({
  kind: 'set',
  tenantId: id,
  key: 'booking.cutoffMinutes',
  value,
});
const batch = (expectedVersion: number, ...changes: unknown[]) => ({
  expectedVersion,
  reason: 'Review',
  changes,
});
describe.skipIf(!url)('PostgreSQL security boundary', () => {
  database(
    'upgrades a real Phase 2 ledger without rewriting history, fails atomically and retries',
    async ({ pg }) => {
      const { db, first, second } = pg;
      const sql = readFileSync('migrations/001_relational.sql', 'utf8').replaceAll('\r\n', '\n');
      await db.query(sql);
      await db.query(
        `CREATE TABLE config_migration(version integer PRIMARY KEY,name text NOT NULL,checksum text NOT NULL,imported_through bigint,applied_at timestamptz NOT NULL DEFAULT now())`,
      );
      await db.query(
        "INSERT INTO config_migration(version,name,checksum) VALUES (1,'001_relational.sql',$1)",
        [digest(sql)],
      );
      const a = initialRevision();
      const b: Revision = {
        ...a,
        version: 2,
        parentVersion: 1,
        reason: 'Legacy details',
        snapshot: applyChanges(a.snapshot, [set('horizon', 89)]),
      };
      const legacy = await db.connect();
      try {
        await appendHistory(legacy, a);
        await appendHistory(legacy, b);
        await writeState(legacy, b.snapshot);
      } finally {
        legacy.release();
      }
      await db.query("INSERT INTO config_head(version,root_id) VALUES(2,'global')");
      await db.query('CREATE TABLE config_scope (marker text)');
      await expect(first.init()).rejects.toThrow();
      expect(
        (await db.query("SELECT to_regclass('config_identity') AS rel")).rows[0].rel,
      ).toBeNull();
      expect((await db.query('SELECT version FROM config_migration')).rows).toEqual([
        { version: 1 },
      ]);
      expect(await first.current()).toEqual(b);
      await db.query('DROP TABLE config_scope');
      await Promise.all([first.init(), second.init()]);
      expect(await first.at(1)).toEqual(a);
      expect(await second.at(2)).toEqual(b);
      expect(await second.verify()).toEqual({ version: 2, importedThrough: null });
      expect((await db.query('SELECT * FROM config_identity')).rowCount).toBe(0);
      const viewer = await session(first, 'TENANT_VIEWER', ['mum']);
      const scoped = new ConfigService(second, viewer.proof);
      expect(await scoped.read('history')).toEqual([{ version: 1 }]);
      expect(JSON.stringify(await scoped.read('revision', undefined, 1))).not.toMatch(
        /Legacy|northstar|horizon|system/,
      );
      await expect(scoped.read('revision', undefined, 2)).rejects.toThrow('Revision not found');
      await first.init();
      expect(await scoped.hint()).toBe(1);
    },
    15000,
  );

  database(
    'serializes revocation ahead of a queued editor in independent pools',
    async ({ pg }) => {
      const { db, first, second } = pg;
      await first.init();
      await session(first);
      const editor = await session(first, 'TENANT_EDITOR', ['northstar'], token());
      const service = new ConfigService(second, editor.proof);
      const gate = await db.connect();
      const operations: Promise<unknown>[] = [];
      try {
        await gate.query('BEGIN');
        const pid = (await gate.query('SELECT pg_backend_pid() AS pid FROM config_head FOR UPDATE'))
          .rows[0].pid;
        async function waiter(blocker: number) {
          const { rows } = await db.query(
            'SELECT pid FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))',
            [blocker],
          );
          expect(rows.length).toBeGreaterThan(0);
          return rows[0].pid;
        }
        const revoke = new IdentityService(first).manage(proof, 'grants', {
          id: editor.id,
          role: null,
          roots: [],
        });
        operations.push(revoke);
        const revoker = await vi.waitFor(() => waiter(pid), { timeout: 4000, interval: 25 });
        const edit = service.publish(batch(1, set('mum', 39)));
        const denied = expect(edit).rejects.toMatchObject({ status: 401 });
        operations.push(denied);
        await vi.waitFor(() => waiter(revoker), { timeout: 4000, interval: 25 });
        await gate.query('COMMIT');
        await revoke;
        await denied;
        expect(await first.latestVersion()).toBe(1);
        await expect(service.read('snapshot')).rejects.toMatchObject({ status: 401 });
        expect((await db.query('SELECT action FROM config_audit')).rows).toEqual([
          { action: 'grant.changed' },
        ]);
      } finally {
        await gate.query('ROLLBACK');
        gate.release();
        await Promise.allSettled(operations);
      }
    },
    15000,
  );

  database(
    'rejects stale bindings, retires grants on structural rollback and never transfers history to reused IDs',
    async ({ pg }) => {
      const { first, second, service } = pg;
      await first.init();
      await session(first);
      const make = (parentId: string) => ({
        kind: 'tenant',
        tenant: { id: 'shared', name: 'Service', parentId },
      });
      await service.publish(batch(1, make('northstar'), set('shared', 33)));
      const before = await session(first, 'TENANT_EDITOR', ['shared'], token());
      const prior = await first.access(
        async ({ security: s }) => s.bindings.find((b) => b.tenantId === 'shared')!,
      );
      const admin = new IdentityService(first);
      const c = await admin.manage(proof, 'credentials', {
        binding: prior.id,
        label: 'Machine',
        days: 7,
      });
      if (!('token' in c)) throw new Error('Missing credential');
      const machine = new ConfigService(second, { kind: 'sdk', digest: digest(c.token) });
      expect(await machine.hint()).toBe(1);
      await restore(service, 2, 1, 'Remove branch');
      await service.publish(batch(3, make('horizon'), set('shared', 97)));
      await expect(machine.hint()).rejects.toMatchObject({ status: 401 });
      await expect(new ConfigService(second, before.proof).read('snapshot')).rejects.toMatchObject({
        status: 401,
      });
      await expect(
        admin.manage(proof, 'grants', { id: before.id, role: 'TENANT_EDITOR', roots: [prior.id] }),
      ).rejects.toThrow('Invalid tenant scope');
      const other = await session(first, 'TENANT_VIEWER', ['shared'], token());
      const scoped = new ConfigService(second, other.proof);
      expect(await scoped.read('history')).toEqual([{ version: 1 }]);
      expect(JSON.stringify(await scoped.read('revision', undefined, 1))).not.toMatch(
        /northstar|33/,
      );
      await expect(restore(service, 4, 2, 'Restore older owner')).rejects.toMatchObject({
        kind: 'conflict',
      });
      expect(await first.latestVersion()).toBe(4);
      expect(await scoped.hint()).toBe(1);
      await restore(service, 4, 3, 'Retire the replacement first');
      await expect(scoped.read('history')).rejects.toMatchObject({ status: 401 });
      expect((await first.at(4))?.snapshot.overrides.at(-1)?.value).toBe(97);
      expect((await second.verify()).version).toBe(5);
    },
    15000,
  );

  database(
    'commits the actor and reason with the revision, protects digests and rolls back on audit failure',
    async ({ pg }) => {
      const { first, second, db, service, connectionString } = pg;
      await first.init();
      const admin = await session(first);
      const editor = await session(first, 'TENANT_EDITOR', ['mum'], token());
      const agent = new ConfigService(second, editor.proof);
      await service.publish(batch(1, set('horizon', 65)));
      expect(await agent.hint()).toBe(1);
      const result = await agent.publish(batch(1, set('mum', 44)));
      expect(result.version).toBe(2);
      expect(await first.latestVersion()).toBe(3);
      const identity = new IdentityService(first);
      await identity.manage(proof, 'account', {
        id: editor.id,
        disabled: true,
        display: 'Changed',
      });
      const audit = await db.query('SELECT * FROM config_audit WHERE revision=3');
      expect(audit.rows[0]).toMatchObject({
        actor: editor.id,
        type: 'TENANT_EDITOR',
        display: 'TENANT_EDITOR fixture',
        reason: 'Review',
        action: 'publish',
      });
      expect((await first.at(3))?.author).toBe('TENANT_EDITOR fixture');
      await expect(db.query('DELETE FROM config_audit')).rejects.toMatchObject({ code: '23514' });
      const credential = (
        await db.query('SELECT * FROM config_credential WHERE user_id=$1', [admin.id])
      ).rows[0];
      expect(credential.digest).toBe(digest(raw));
      expect(JSON.stringify(credential)).not.toContain(raw);
      await db.query(
        'CREATE TRIGGER fail_audit BEFORE INSERT ON config_audit FOR EACH STATEMENT EXECUTE FUNCTION config_reject_mutation()',
      );
      await expect(service.publish(batch(3, set('global', 50)))).rejects.toThrow(
        'Unsupported INSERT',
      );
      expect(await second.latestVersion()).toBe(3);
      await expect(
        db.query(
          `INSERT INTO config_history SELECT 4,3,author,reason,created_at,jsonb_set(snapshot,'{version}','4') FROM config_history WHERE version=3`,
        ),
      ).rejects.toThrow('requires an audit event');
      expect(await first.at(4)).toBeUndefined();
      const restarted = new PostgresStore(connectionString);
      try {
        await restarted.init();
        expect(await new IdentityService(restarted).profile(proof)).toMatchObject({ id: admin.id });
        expect((await restarted.verify()).version).toBe(3);
      } finally {
        await restarted.close();
      }
    },
    15000,
  );

  database(
    'persists scrypt users and machine revocations through fresh pools',
    async ({ pg }) => {
      const { first, second, db } = pg;
      await first.init();
      const user = { login: 'local', display: 'Local', password: 'example-long-password' };
      await bootstrap(first, user);
      const identity = new IdentityService(second);
      const auth = await identity.login({ login: user.login, password: user.password });
      const p = { kind: 'session' as const, digest: digest(auth.token) };
      const id = await new IdentityService(first).profile(p);
      expect(id.role).toBe('PLATFORM_ADMIN');
      const binding = (await db.query("SELECT id FROM config_binding WHERE tenant_id='mum'"))
        .rows[0].id;
      const c = await identity.manage(p, 'credentials', { binding, label: 'Synthetic', days: 2 });
      if (!('token' in c)) throw new Error('Missing token');
      const value = (await db.query('SELECT digest FROM config_credential WHERE id=$1', [c.id]))
        .rows[0];
      expect(value.digest).toBe(digest(c.token));
      const sdk = new ConfigService(first, { kind: 'sdk', digest: value.digest });
      expect(await sdk.hint()).toBe(1);
      const effective = await sdk.read('effective', 'mum');
      expect(effective).toMatchObject({ tenantId: 'mum', version: 1 });
      expect(JSON.stringify(effective)).not.toMatch(/northstar|horizon|global/);
      await db.query(
        "UPDATE config_credential SET created=now()-interval '1 day',expires=now()-interval '1 minute' WHERE id=$1",
        [c.id],
      );
      await expect(sdk.read('effective', 'mum')).rejects.toMatchObject({ status: 401 });
      await identity.manage(p, 'revoke', { id: c.id });
      await expect(sdk.hint()).rejects.toMatchObject({ status: 401 });
      expect(
        (
          await db.query(
            "SELECT count(*)::int n FROM config_audit WHERE action='credential.revoked'",
          )
        ).rows[0].n,
      ).toBe(1);
    },
    15000,
  );
});
