import { restore } from './session';
import { adminRequest, session } from './session';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { describe, expect, vi } from 'vitest';
import { applyChanges, Resolver, seed, type Snapshot } from '../src/core/model';
import { createApp } from '../src/server/app';
import { Operations } from '../src/operations';
import { VersionStream } from '../src/server/stream';
import { batch, database, extra, url } from './database';
import { subscribe } from './stream-client';

describe.skipIf(!url)('PostgreSQL publication', () => {
  database(
    'uses versioned projections and matches the domain across deep paths and falsy values',
    async ({ pg }) => {
      const { first, service } = pg;
      await first.init();
      await session(first);
      const api = adminRequest(createApp(first));
      const { snapshot } = await service.publish(batch);
      await api.get('/api/tenants').expect(200, { version: 2, tenants: snapshot.tenants });
      await api
        .get('/api/definitions')
        .expect(200, { version: 2, definitions: snapshot.definitions });
      await api.get('/api/tenants/office/overrides').expect(200, {
        version: 2,
        overrides: [{ tenantId: 'office', key: 'booking.enabled', value: false }],
      });
      await api.get('/api/tenants/mum/overrides').expect(200, { version: 2, overrides: [] });
      for (const path of ['effective', 'overrides']) {
        await api.get('/api/tenants/bad%20id/' + path).expect(400);
        await api.get('/api/tenants/lost/' + path).expect(404);
      }
      await api
        .get('/api/tenants/office/effective')
        .expect(200, { version: 2, settings: new Resolver(snapshot).all('office') });
      expect((await first.forTenant('office')).tenants.map((t) => t.id)).toEqual([
        'global',
        'northstar',
        'blr',
        'district',
        'office',
      ]);
      const changes = Array.from({ length: 100 }, (_, i) => ({
        kind: 'tenant',
        tenant: { id: 't' + i, name: 'Level ' + i, parentId: i ? 't' + (i - 1) : 'office' },
      }));
      const deeper = await service.publish({ expectedVersion: 2, reason: 'deep', changes });
      expect((await first.current()).snapshot).toEqual(deeper.snapshot);
      await api
        .get('/api/tenants/t99/effective')
        .expect(200, { version: 3, settings: new Resolver(deeper.snapshot).all('t99') });
    },
  );

  database(
    'rolls back additions and handles reusing IDs and keys on a different branch',
    async ({ pg }) => {
      const { first, second, service } = pg;
      await first.init();
      await session(first);
      const created = await service.publish(batch);
      const edited = await service.publish({
        expectedVersion: 2,
        reason: 'move overrides',
        changes: [
          { kind: 'set', tenantId: 'northstar', key: 'booking.cutoffMinutes', value: 5 },
          { kind: 'unset', tenantId: 'blr', key: 'booking.cutoffMinutes' },
          { kind: 'unset', tenantId: 'office', key: 'booking.enabled' },
          { kind: 'set', tenantId: 'district', key: 'rate', value: 1 },
        ],
      });
      expect(await second.current()).toEqual(edited);
      await expect(restore(service, 2, 1, 'stale')).rejects.toMatchObject({ kind: 'conflict' });
      const reset = await restore(service, 3, 1, 'undo');
      expect(await second.current()).toEqual(reset);
      expect(reset.snapshot).toEqual({ ...seed, version: 4 });
      await expect(first.overrides('office')).rejects.toMatchObject({ kind: 'missing' });
      await service.publish({
        expectedVersion: 4,
        reason: 'another shape',
        changes: [
          { kind: 'tenant', tenant: { id: 'district', name: 'Different', parentId: 'mum' } },
          {
            kind: 'definition',
            definition: { key: 'rate', type: 'boolean', defaultValue: false, description: '' },
          },
          { kind: 'set', tenantId: 'district', key: 'rate', value: true },
        ],
      });
      await expect(restore(service, 5, 2, 'unsafe replacement')).rejects.toMatchObject({
        kind: 'conflict',
      });
      expect(await second.latestVersion()).toBe(5);
      await restore(service, 5, 4, 'retire reused identifiers');
      await restore(service, 6, 2, 'restore branch');
      expect(await second.current()).toMatchObject({
        version: 7,
        parentVersion: 6,
        snapshot: { ...created.snapshot, version: 7 },
      });
      expect(await first.at(2)).toEqual(created);
      expect(await first.at(3)).toEqual(edited);
      expect((await second.list()).map((r) => r.version)).toEqual([7, 6, 5, 4, 3, 2, 1]);
      expect((await first.verify()).version).toBe(7);
    },
  );

  database(
    'changes one existing override without rewriting the other overrides',
    async ({ pg }) => {
      const { first, db, service } = pg;
      await first.init();
      await session(first);
      async function identity() {
        const { rows } = await db.query(
          'SELECT tenant_id, xmin::text,ordinal FROM config_override ORDER BY ordinal',
        );
        return rows;
      }
      const [northstar, ...siblings] = await identity();
      const revision = await service.publish({
        expectedVersion: 1,
        reason: 'order',
        changes: [{ kind: 'set', tenantId: 'northstar', key: 'booking.cutoffMinutes', value: 35 }],
      });
      const rows = await identity();
      expect(rows.slice(0, 2)).toEqual(siblings);
      expect(rows[2].tenant_id).toBe(northstar.tenant_id);
      expect(rows[2].xmin).not.toBe(northstar.xmin);
      expect(await first.current()).toEqual(revision);
      const restored = await restore(service, 2, 1, 'previous order');
      expect(await first.current()).toEqual(restored);
    },
  );

  database(
    'delivers a remote pool commit to a live SSE client through the shared poll',
    async ({ pg }) => {
      const { first, second, service } = pg;
      await first.init();
      await session(first);
      await second.init();
      const stream = new VersionStream(second);
      const server = createApp(second, stream).listen(0, '127.0.0.1');
      await once(server, 'listening');
      try {
        const client = await subscribe(
          'http://127.0.0.1:' + (server.address() as AddressInfo).port,
        );
        await client.expectVersion(1);
        await service.publish(batch);
        await client.expectVersion(2);
        expect(await second.current()).toEqual(await first.current());
        await client.cancel();
      } finally {
        stream.close();
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    },
    15000,
  );
  database(
    'discards a bad final change and does not notify for an invalid batch',
    async ({ pg }) => {
      const { first, second } = pg;
      await first.init();
      await session(first);
      const stream = new VersionStream(first);
      const publish = vi.spyOn(stream, 'publish');
      const api = adminRequest(createApp(first, stream));
      const changes = [...extra, { kind: 'set', tenantId: 'district', key: 'rate', value: 3 }];
      await api
        .post('/api/changes')
        .send({ ...batch, changes })
        .expect(400);
      expect(publish).not.toHaveBeenCalled();
      expect((await second.current()).snapshot).toEqual(seed);
      expect(await second.list()).toHaveLength(1);
    },
  );

  database(
    'rolls back a later SQL failure and a deferred commit failure including restore',
    async ({ pg }) => {
      const { first, second, db, service } = pg;
      await first.init();
      await session(first);
      const stream = new VersionStream(
        first,
        new Operations({ level: 'error', sink: (line) => console.error(line) }),
      );
      const publish = vi.spyOn(stream, 'publish');
      const api = adminRequest(createApp(first, stream));
      // Force a failure only after the projected tenant was actually inserted.
      await db.query(`CREATE FUNCTION reject_insert() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF EXISTS(SELECT FROM config_tenant WHERE id='office') THEN
          RAISE EXCEPTION 'after current state' USING ERRCODE='P0021';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER reject_insert BEFORE INSERT ON config_history
        FOR EACH ROW EXECUTE FUNCTION reject_insert()`);
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        await api
          .post('/api/changes')
          .send(batch)
          .expect(500, { message: 'Unexpected server error' });
        expect(log).toHaveBeenCalledWith(expect.stringContaining('"sqlState":"P0021"'));
        expect((await second.current()).snapshot).toEqual(seed);
        expect(await second.at(2)).toBeUndefined();
        await db.query('DROP TRIGGER reject_insert ON config_history');
        const added = await service.publish(batch);
        await db.query(`CREATE CONSTRAINT TRIGGER reject_commit AFTER UPDATE ON config_head
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION config_reject_mutation()`);
        const { previewToken } = await service.preview({ expectedVersion: 2 }, 1);
        await api
          .post('/api/rollback/1')
          .send({ expectedVersion: 2, reason: 'undo', previewToken, confirmed: true })
          .expect(500);
        expect(log).toHaveBeenCalledWith(expect.stringContaining('"sqlState":"23514"'));
        expect(publish).not.toHaveBeenCalled();
        expect(await second.current()).toEqual(added);
        expect(await second.at(3)).toBeUndefined();
        await db.query('DROP TRIGGER reject_commit ON config_head');
        await api
          .post('/api/rollback/1')
          .send({ expectedVersion: 2, reason: 'retry', previewToken, confirmed: true })
          .expect(201);
        expect(publish.mock.calls).toEqual([[3]]);
        expect((await second.current()).snapshot).toEqual({ ...seed, version: 3 });
      } finally {
        log.mockRestore();
      }
    },
  );

  database(
    'keeps readers on the old version during commit and serializes two HTTP instances',
    async ({ pg }) => {
      const { first, second, db } = pg;
      await Promise.all([first.init(), second.init()]);
      await session(first);
      const gate = await db.connect();
      const stream = new VersionStream(first);
      const publish = vi.spyOn(stream, 'publish');
      const server = createApp(first, stream).listen(0, '127.0.0.1');
      await once(server, 'listening');
      const other = adminRequest(createApp(second));
      const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
      const started: Promise<request.Response>[] = [];
      try {
        const client = await subscribe(base);
        await client.expectVersion(1);
        const { pid } = (await gate.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'))
          .rows[0];
        // Pause the real writer after the head UPDATE, before PostgreSQL can finish COMMIT.
        await db.query(`CREATE FUNCTION wait_at_commit() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN PERFORM pg_advisory_xact_lock(8921,${pid}); RETURN NEW; END $$;
        CREATE CONSTRAINT TRIGGER gate AFTER UPDATE ON config_head
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION wait_at_commit()`);
        await gate.query('BEGIN');
        await gate.query('SELECT pg_advisory_xact_lock(8921,$1)', [pid]);
        const winner = adminRequest(server)
          .post('/api/changes')
          .send(batch)
          .then((r) => r);
        started.push(winner);
        async function blockedBy(blocker: number) {
          const result = await db.query<{ pid: number }>(
            `SELECT pid FROM pg_stat_activity
          WHERE $1 = ANY(pg_blocking_pids(pid))`,
            [blocker],
          );
          if (!result.rowCount) throw new Error('Waiting for lock contention');
          return result.rows[0].pid;
        }
        const writer = await vi.waitFor(() => blockedBy(pid), { timeout: 4000, interval: 20 });
        const loser = other
          .post('/api/changes')
          .send({ ...batch, reason: 'competitor' })
          .then((r) => r);
        started.push(loser);
        await vi.waitFor(() => blockedBy(writer), { timeout: 4000, interval: 20 });
        const before: Snapshot = (await other.get('/api/snapshot').expect(200)).body;
        expect(before).toEqual(seed);
        await other.get('/api/tenants/office/effective').expect(404);
        expect(await second.latestVersion()).toBe(1);
        expect(await second.list()).toHaveLength(1);
        expect(publish).not.toHaveBeenCalledWith(2);
        await gate.query('COMMIT');
        expect((await winner).status).toBe(201);
        expect((await loser).status).toBe(409);
        await client.expectVersion(2);
        expect((await second.current()).snapshot).toEqual(applyChanges(seed, extra));
        expect(await second.list()).toHaveLength(2);
        await client.cancel();
      } finally {
        await gate.query('ROLLBACK');
        gate.release();
        await Promise.allSettled(started);
        stream.close();
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    },
    15000,
  );
});
