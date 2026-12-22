import { describe, it, expect, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/server/app';
import { VersionStream } from '../src/server/stream';
import { MemoryStore } from '../src/persistence/memory';
import { ConfigService } from '../src/application/config-service';
import { IdentityService } from '../src/application/identity';
import { token } from '../src/application/access';
import { adminRequest, proof, session } from './session';
import { seed } from '../src/core/model';
import { database, url } from './database';
import type { Store } from '../src/application/store';
const key = 'booking.cutoffMinutes';
const set = (tenantId: string, value: number) => ({ kind: 'set', tenantId, key, value });
const draft = (expectedVersion: number, ...changes: unknown[]) => ({ expectedVersion, changes });
const publish = (payload: object, previewToken: string) => ({
  ...payload,
  previewToken,
  reason: 'Review approved',
});

async function fixture(store: Store = new MemoryStore()) {
  await store.init();
  await session(store);
  const stream = new VersionStream(store);
  const app = createApp(store, stream);
  const editor = await session(store, 'TENANT_EDITOR', ['northstar'], token());
  return {
    store,
    stream,
    app,
    admin: adminRequest(app),
    editor,
    scoped: request.agent(app).set(editor.headers),
  };
}
it('previews without revision, audit or notification, rejects changed operations, commits one batch and signals once', async () => {
  const { admin, store, stream } = await fixture();
  const signal = vi.spyOn(stream, 'publish');
  const body = draft(1, set('northstar', 55), { kind: 'unset', tenantId: 'blr', key });
  const preview = (await admin.post('/api/changes/preview').send(body).expect(200)).body;
  expect(preview).toMatchObject({
    valid: true,
    changes: body.changes,
    diff: { affected: ['blr', 'mum', 'northstar'] },
  });
  expect((await store.current()).snapshot).toEqual(seed);
  expect(await store.access((c) => c.audit())).toEqual([]);
  await admin
    .post('/api/changes/publish')
    .send({ ...body, reason: 'test' })
    .expect(400);
  await admin
    .post('/api/changes/publish')
    .send(publish(draft(1, ...body.changes.slice().reverse()), preview.previewToken))
    .expect(409);
  await admin
    .post('/api/changes/preview')
    .send(draft(1, set('mum', 0), set('blr', 999)))
    .expect(400);
  expect(signal).not.toHaveBeenCalled();
  expect(await store.list()).toHaveLength(1);
  await admin.post('/api/changes/publish').send(publish(body, preview.previewToken)).expect(201);
  expect(signal.mock.calls).toEqual([[2]]);
  expect(await store.access((c) => c.audit())).toHaveLength(1);
  await admin.post('/api/changes/publish').send(publish(body, preview.previewToken)).expect(409);
  expect(signal).toHaveBeenCalledTimes(1);
});
it('authorizes the full draft and returns only the projected impact and scoped comparisons', async () => {
  const { admin, scoped, app, store } = await fixture();
  const viewer = await session(store, 'TENANT_VIEWER', ['northstar'], token());
  const body = draft(1, set('northstar', 30));
  await request(app).post('/api/changes/preview').send(body).expect(401);
  await request(app).post('/api/changes/preview').set(viewer.headers).send(body).expect(403);
  await scoped
    .post('/api/changes/preview')
    .send(draft(1, set('mum', 0), set('horizon', 2)))
    .expect(403);
  await scoped
    .post('/api/changes/preview')
    .send(draft(1, { kind: 'revise', definition: seed.definitions[0] }))
    .expect(403);
  await scoped.post('/api/rollback/1/preview').send({ expectedVersion: 1 }).expect(403);
  await admin
    .post('/api/changes')
    .send({ ...draft(1, set('horizon', 18)), reason: 'hidden' })
    .expect(201);
  const preview = (await scoped.post('/api/changes/preview').send(body).expect(200)).body;
  expect(JSON.stringify(preview.diff)).not.toMatch(/horizon|global|hidden/);
  expect(preview.diff.affected).toEqual(['mum', 'northstar']);
  expect(preview.diff.protected).toHaveLength(1);
  await scoped.post('/api/changes/publish').send(publish(body, preview.previewToken)).expect(201);
  const comparison = (await scoped.get('/api/revisions/compare?from=1').expect(200)).body;
  expect(comparison).toEqual({ from: 1, to: 2, diff: preview.diff });
  await scoped.get('/api/revisions/compare?from=1&to=3').expect(404);
  await scoped.get('/api/history?action=publish').expect(403);
  expect((await scoped.get('/api/history').expect(200)).body.items).toEqual([
    { version: 2 },
    { version: 1 },
  ]);
});
it('binds reviews to the identity and recomputes masked inherited impact even when the visible version stays unchanged', async () => {
  const { app, admin, store } = await fixture();
  const a = await session(store, 'TENANT_EDITOR', ['blr'], token());
  const b = await session(store, 'TENANT_EDITOR', ['blr'], token());
  const body = draft(1, { kind: 'unset', tenantId: 'blr', key });
  const preview = await request(app)
    .post('/api/changes/preview')
    .set(a.headers)
    .send(body)
    .expect(200);
  const req = publish(body, preview.body.previewToken);
  await request(app).post('/api/changes/publish').set(b.headers).send(req).expect(409);
  await admin
    .post('/api/changes')
    .send({ ...draft(1, set('northstar', 12)), reason: 'hidden parent' })
    .expect(201);
  await request(app).post('/api/changes/publish').set(a.headers).send(req).expect(409);
  const updated = (
    await request(app).post('/api/changes/preview').set(a.headers).send(body).expect(200)
  ).body;
  expect(updated.diff.effective[0].after).toEqual({ source: null, value: 12 });
  expect(JSON.stringify(updated)).not.toContain('northstar');
});
it('requires explicit rollback consent and preserves revoked permissions, old history and unrelated active users', async () => {
  const { admin, store, editor, scoped } = await fixture();
  await admin
    .post('/api/changes')
    .send({ ...draft(1, set('mum', 0)), reason: 'first' })
    .expect(201);
  const restore = await admin
    .post('/api/rollback/1/preview')
    .send({ expectedVersion: 2 })
    .expect(200);
  const review = publish({ expectedVersion: 2 }, restore.body.previewToken);
  await admin.post('/api/rollback/1').send(review).expect(400);
  await admin
    .post('/api/rollback/1')
    .send({ ...review, confirmed: true, reason: ' ' })
    .expect(400);
  await new IdentityService(store).manage(proof, 'grants', {
    id: editor.id,
    role: null,
    roots: [],
  });
  await admin
    .post('/api/rollback/1')
    .send({ ...review, confirmed: true })
    .expect(201);
  await scoped.get('/api/snapshot').expect(401);
  expect(await store.latestVersion()).toBe(3);
  expect((await store.at(2))?.snapshot.overrides.at(-1)?.value).toBe(0);
  const page = (await admin.get('/api/history?action=rollback').expect(200)).body;
  expect(page.items).toHaveLength(1);
  expect(page.items[0]).toMatchObject({
    actor: expect.any(String),
    author: 'PLATFORM_ADMIN fixture',
    version: 3,
    reason: 'Review approved',
  });
});
it('binds keyset cursors to scope and filters and survives intervening publications', async () => {
  const { admin, scoped } = await fixture();
  const write = async (v: number) =>
    admin
      .post('/api/changes')
      .send({ ...draft(v, set('mum', v)), reason: 'sample' })
      .expect(201);
  for (let i = 1; i < 5; i++) await write(i);
  const { items, nextCursor } = (await admin.get('/api/history?limit=2').expect(200)).body;
  expect(items.map((r: { version: number }) => r.version)).toEqual([5, 4]);
  await write(5);
  const next = '/api/history?limit=2&cursor=' + nextCursor;
  await scoped.get(next).expect(400);
  await admin.get(next + '&action=publish').expect(400);
  await admin.get(next + '&through=4').expect(400);
  await admin.get(next + 'x').expect(400);
  for (const limit of ['0', '51', 'NaN', '2.2'])
    await admin.get('/api/history?limit=' + limit).expect(400);
  const older = (await admin.get(next).expect(200)).body;
  expect(older.items.map((r: { version: number }) => r.version)).toEqual([3, 2]);
  expect(
    (await admin.get('/api/history?limit=2&cursor=' + older.nextCursor)).body.items[0].version,
  ).toBe(1);
});

describe.skipIf(!url)('transactional reviews', () => {
  database(
    'competes across independent pools, classifies a stale batch and revalidates after rebase',
    async ({ pg }) => {
      const { admin, editor } = await fixture(pg.first);
      const other = adminRequest(createApp(pg.second));
      const body = draft(1, set('mum', 50));
      const proposed = draft(1, set('mum', 51), set('blr', 4));
      const token = (await admin.post('/api/changes/preview').send(body).expect(200)).body
        .previewToken;
      const second = (await other.post('/api/changes/preview').send(proposed).expect(200)).body
        .previewToken;
      const results = await Promise.all([
        admin.post('/api/changes/publish').send(publish(body, token)),
        other.post('/api/changes/publish').send(publish(proposed, second)),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      const stale = results[0].status === 201 ? proposed : body;
      const conflicts = (await other.post('/api/changes/rebase').send(stale).expect(200)).body;
      expect(conflicts.items[0].status).toBe('conflict');
      if (stale === proposed) expect(conflicts.items[1].status).toBe('compatible');
      const next = { ...stale, expectedVersion: 2 };
      const preview = (await admin.post('/api/changes/preview').send(next).expect(200)).body;
      await other
        .post('/api/changes/publish')
        .send(publish(next, preview.previewToken))
        .expect(201);
      const page = (await other.get('/api/history?limit=1&action=publish').expect(200)).body;
      expect(page.items[0]).toMatchObject({ version: 3, actor: expect.any(String) });
      expect(
        (
          await admin
            .get('/api/history?limit=1&action=publish&cursor=' + page.nextCursor)
            .expect(200)
        ).body.items[0].version,
      ).toBe(2);
      const scoped = new ConfigService(pg.second, editor.proof);
      const local = await scoped.history({ limit: '1' });
      expect(local.items).toEqual([{ version: 3 }]);
      expect((await scoped.history({ limit: '1', cursor: local.nextCursor })).items).toEqual([
        { version: 2 },
      ]);
      const batch = draft(3, set('mum', 23));
      const review = await scoped.preview(batch);
      await new IdentityService(pg.first).manage(proof, 'grants', {
        id: editor.id,
        role: null,
        roots: [],
      });
      await expect(scoped.publish(publish(batch, review.previewToken))).rejects.toMatchObject({
        status: 401,
      });
      expect(await pg.second.latestVersion()).toBe(3);
    },
    15000,
  );
  database(
    'keeps historical definitions intact on revision and rechecks retirement impact at restore',
    async ({ pg }) => {
      const { admin } = await fixture(pg.first);
      const body = draft(
        1,
        { kind: 'revise', definition: { ...seed.definitions[0], defaultValue: 90, max: 110 } },
        { kind: 'tenant', tenant: { id: 'new', parentId: 'mum', name: 'New' } },
        set('new', 1),
      );
      const preview = (await admin.post('/api/changes/preview').send(body).expect(200)).body;
      await admin
        .post('/api/changes/publish')
        .send(publish(body, preview.previewToken))
        .expect(201);
      expect((await pg.second.current()).snapshot.definitions[0].defaultValue).toBe(90);
      expect((await pg.second.at(1))?.snapshot.definitions[0].defaultValue).toBe(60);
      await admin
        .post('/api/changes/preview')
        .send(draft(2, { kind: 'revise', definition: { ...seed.definitions[0], min: 5 } }))
        .expect(400);
      const previewRestore = async () =>
        (await admin.post('/api/rollback/1/preview').send({ expectedVersion: 2 }).expect(200)).body;
      const old = await previewRestore();
      const member = await session(pg.second, 'TENANT_VIEWER', ['new'], token());
      const restore = async (previewToken: string) =>
        admin
          .post('/api/rollback/1')
          .send({ expectedVersion: 2, confirmed: true, reason: 'undo', previewToken });
      expect((await restore(old.previewToken)).status).toBe(409);
      expect((await restore((await previewRestore()).previewToken)).status).toBe(201);
      await expect(new ConfigService(pg.second, member.proof).hint()).rejects.toMatchObject({
        status: 401,
      });
      expect((await pg.first.verify()).version).toBe(3);
    },
    15000,
  );
});

it('never accepts an unreviewed, retargeted or stale restore', async () => {
  const { admin, store } = await fixture();
  for (const v of [1, 2])
    await admin
      .post('/api/changes')
      .send({ ...draft(v, set('mum', v)), reason: 'edit' })
      .expect(201);
  const body = { expectedVersion: 3, reason: 'restore', confirmed: true };
  await admin.post('/api/rollback/1').send(body).expect(400);
  const { previewToken } = (
    await admin.post('/api/rollback/1/preview').send({ expectedVersion: 3 }).expect(200)
  ).body;
  await admin
    .post('/api/rollback/2')
    .send({ ...body, previewToken })
    .expect(409);
  await admin
    .post('/api/changes')
    .send({ ...draft(3, set('mum', 12)), reason: 'intervening' })
    .expect(201);
  await admin
    .post('/api/rollback/1')
    .send({ ...body, previewToken })
    .expect(409);
  expect(await store.latestVersion()).toBe(4);
});
it('keeps hidden parent edits visible only through permitted values in scoped history and rebase', async () => {
  const { store, admin, app } = await fixture();
  const user = await session(store, 'TENANT_EDITOR', ['mum'], token());
  const client = request.agent(app).set(user.headers);
  await admin
    .post('/api/changes')
    .send({ ...draft(1, set('horizon', 14)), reason: 'Secret account' })
    .expect(201);
  await admin
    .post('/api/changes')
    .send({ ...draft(2, set('northstar', 53)), reason: 'Secret owner' })
    .expect(201);
  const comparison = (await client.get('/api/revisions/compare?from=1&to=2').expect(200)).body;
  expect(comparison.diff).toMatchObject({
    overrides: [],
    affected: ['mum'],
    effective: [{ before: { source: null, value: 45 }, after: { source: null, value: 53 } }],
  });
  const result = (
    await client
      .post('/api/changes/rebase')
      .send(draft(1, set('mum', 0)))
      .expect(200)
  ).body;
  expect(result).toMatchObject({
    latestVersion: 2,
    items: [{ reason: 'Inherited value or source changed', status: 'conflict' }],
  });
  expect(JSON.stringify([comparison, result])).not.toMatch(/horizon|northstar|Secret|global/);
  await client
    .post('/api/changes/rebase')
    .send(draft(1, set('horizon', 1)))
    .expect(403);
  await client
    .post('/api/changes/rebase')
    .send(draft(3, set('mum', 1)))
    .expect(404);
});
