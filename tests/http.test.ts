import { beforeEach, expect, it, vi } from 'vitest';
import { adminRequest as request, session } from './session';
import { createApp } from '../src/server/app';
import { MemoryStore } from '../src/persistence/memory';
import { VersionStream } from '../src/server/stream';
import { seed } from '../src/core/model';

let store: MemoryStore;
let app: ReturnType<typeof createApp>;
beforeEach(async () => {
  store = new MemoryStore();
  await session(store);
  app = createApp(store);
});
const write = { kind: 'set', tenantId: 'blr', key: 'booking.cutoffMinutes', value: 65 };
const valid = { expectedVersion: 1, reason: 'test', changes: [write] };
const tenant = { kind: 'tenant', tenant: { id: 'child', name: 'New', parentId: 'blr' } };
const definition = {
  kind: 'definition',
  definition: { key: 'test', type: 'boolean', defaultValue: true, description: '' },
};

it.each([
  [400, {}],
  [400, []],
  [400, { ...valid, extra: true }],
  [400, { ...valid, reason: '  ' }],
  [400, { ...valid, reason: 'a'.repeat(301) }],
  [400, { ...valid, expectedVersion: '1' }],
  [400, { ...valid, expectedVersion: 0 }],
  [400, { ...valid, expectedVersion: 1.5 }],
  [400, { ...valid, changes: [] }],
  [400, { ...valid, changes: Array(101).fill(write) }],
  [400, { ...valid, changes: null }],
  [409, { ...valid, expectedVersion: 2 }],
] as const)('rejects malformed or conflicting request (%i) %#', async (status, body) => {
  const res = await request(app)
    .post('/api/changes')
    .send(JSON.stringify(body))
    .type('json')
    .expect(status);
  expect(res.body).toEqual({ message: expect.any(String) });
  expect(await store.latestVersion()).toBe(1);
});

it.each([
  [400, null],
  [400, []],
  [400, { kind: 'unknown' }],
  [400, { kind: 'tenant' }],
  [400, { ...write, tenantId: 'bad/id' }],
  [400, { ...write, key: '?' }],
  [400, { ...write, key: 'support.region', value: 'a\u0000b' }],
  [400, { ...write, key: 'support.region', value: '\ud800' }],
  [400, { ...write, key: 'support.region', value: 'a'.repeat(4001) }],
  [400, { ...write, key: 'booking.enabled', value: 'false' }],
  [400, { ...write, kind: 'unset' }],
  [400, { ...write, value: undefined }],
  [400, { kind: 'tenant', tenant: { ...tenant.tenant, id: 'bad id' } }],
  [400, { kind: 'tenant', tenant: { ...tenant.tenant, id: 'a'.repeat(97) } }],
  [400, { kind: 'tenant', tenant: { ...tenant.tenant, id: 'x', parentId: null } }],
  [404, { ...write, tenantId: 'absent' }],
  [404, { kind: 'unset', key: 'absent', tenantId: 'blr' }],
  [404, { kind: 'tenant', tenant: { ...tenant.tenant, id: 'x', parentId: 'lost' } }],
  [409, tenant],
  [409, definition],
] as const)('rejects entire batch (%i) %#', async (status, bad) => {
  const res = await request(app)
    .post('/api/changes')
    .send({ ...valid, changes: [tenant, definition, write, bad] })
    .expect(status);
  expect(res.body).toEqual({ message: expect.any(String) });
  expect((await store.current()).snapshot).toEqual(seed);
  expect(await store.list()).toHaveLength(1);
});

it('returns JSON for parse, media type, size, URL and route errors', async () => {
  const post = () => request(app).post('/api/changes');
  for (const response of [
    await post().type('json').send('{').expect(400),
    await post().send('bad').expect(415),
    await post()
      .type('json')
      .send(JSON.stringify('x'.repeat(262145)))
      .expect(413),
    await request(app).get('/api/tenants/%E0/effective').expect(400),
    await request(app).get('/api/tenants/x%20y/effective').expect(400),
    await request(app).get('/api/tenants/missing/effective').expect(404),
    await request(app).get('/api/missing').expect(404),
  ])
    expect(response.body).toEqual({ message: expect.any(String) });
  expect(await store.latestVersion()).toBe(1);
});

it('validates read and rollback targets, reason and expected version', async () => {
  for (const path of ['abc', '1.2', '0', '-1', '01', '1e1', '9007199254740992']) {
    await request(app)
      .get('/api/revisions/' + path)
      .expect(400);
    await request(app)
      .post('/api/rollback/' + path)
      .send({ reason: 'restore', expectedVersion: 1 })
      .expect(400);
  }
  await request(app).get('/api/revisions/9').expect(404);
  let previewToken: string | undefined;
  const rollback = (version: number, expectedVersion = 1, reason = 'restore') =>
    request(app)
      .post('/api/rollback/' + version)
      .send({ expectedVersion, reason, previewToken, confirmed: true });
  await rollback(9).expect(404);
  await rollback(1).expect(400);
  await request(app).post('/api/changes').send(valid).expect(201);
  await rollback(1).expect(409);
  await rollback(1, 2, ' ').expect(400);
  await request(app)
    .post('/api/rollback/1')
    .send({ ...valid, expectedVersion: 2 })
    .expect(400);
  previewToken = (
    await request(app).post('/api/rollback/1/preview').send({ expectedVersion: 2 }).expect(200)
  ).body.previewToken;
  const results = await Promise.all([rollback(1, 2), rollback(1, 2)]);
  expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
  expect(await store.current()).toMatchObject({
    version: 3,
    parentVersion: 2,
    snapshot: { ...seed, version: 3 },
  });
  expect((await store.at(1))?.snapshot).toEqual(seed);
  expect((await store.at(2))?.snapshot.overrides).toContainEqual({
    tenantId: write.tenantId,
    key: write.key,
    value: 65,
  });
  const history = await request(app).get('/api/revisions').expect(200);
  expect(history.body.map((r: { version: number }) => r.version)).toEqual([3, 2, 1]);
  expect(history.body[0]).not.toHaveProperty('snapshot');
});

it('does not expose unexpected store errors or turn them into JSON parse errors', async () => {
  vi.spyOn(store, 'current').mockRejectedValueOnce(new SyntaxError('internal detail'));
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await request(app)
      .post('/api/changes')
      .send(valid)
      .expect(500, { message: 'Unexpected server error' });
  } finally {
    log.mockRestore();
  }
  expect(await store.latestVersion()).toBe(1);
});

it('does not broadcast a write rejected at the commit boundary', async () => {
  const stream = new VersionStream(store);
  const publish = vi.spyOn(stream, 'publish');
  vi.spyOn(store, 'commit').mockRejectedValueOnce(new Error('write failed'));
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await request(createApp(store, stream)).post('/api/changes').send(valid).expect(500);
  } finally {
    log.mockRestore();
  }
  expect(publish).not.toHaveBeenCalled();
  expect(await store.latestVersion()).toBe(1);
});

it('answers a stream HEAD request without subscribing', async () => {
  const stream = new VersionStream(store);
  const connect = vi.spyOn(stream, 'connect');
  await request(createApp(store, stream))
    .head('/api/stream')
    .expect(200)
    .expect('Content-Type', /event-stream/);
  expect(connect).not.toHaveBeenCalled();
});
