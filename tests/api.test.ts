import { seed } from '../src/core/model';
import type { Effective, Override } from '../src/core/model';
import { describe, it, expect, beforeEach } from 'vitest';
import { adminRequest as request, session } from './session';
import { createApp } from '../src/server/app';
import { MemoryStore } from '../src/persistence/memory';
import { ConfigClient } from '../src/client/config-client';
describe('configuration API', () => {
  let app: ReturnType<typeof createApp>;
  beforeEach(async () => {
    const store = new MemoryStore();
    await session(store);
    app = createApp(store);
  });
  it('returns versioned sections in the memory demo', async () => {
    await request(app).get('/api/tenants').expect(200, { version: 1, tenants: seed.tenants });
    await request(app)
      .get('/api/definitions')
      .expect(200, { version: 1, definitions: seed.definitions });
    await request(app)
      .get('/api/tenants/blr/overrides')
      .expect(200, { version: 1, overrides: [seed.overrides[1]] });
    await request(app).get('/api/tenants/unknown/overrides').expect(404);
  });
  const change = { kind: 'set', tenantId: 'northstar', key: 'booking.cutoffMinutes', value: 55 };
  it('publishes a new revision and preserves child overrides', async () => {
    const response = await request(app)
      .post('/api/changes')
      .send({ expectedVersion: 1, reason: 'New cutoff', changes: [change] });
    expect(response.status).toBe(201);
    expect(response.body.version).toBe(2);
    const r = await request(app).get('/api/tenants/mum/effective');
    expect(r.body.settings.find((s: Effective) => s.key === change.key).value).toBe(55);
  });
  it('rejects one concurrent stale writer', async () => {
    const [a, b] = await Promise.all([
      request(app)
        .post('/api/changes')
        .send({ expectedVersion: 1, reason: 'A', changes: [change] }),
      request(app)
        .post('/api/changes')
        .send({ expectedVersion: 1, reason: 'B', changes: [change] }),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
  });
  it('rolls back as a new version rather than rewinding', async () => {
    await request(app)
      .post('/api/changes')
      .send({ expectedVersion: 1, reason: 'Change', changes: [change] });
    const {
      body: { previewToken },
    } = await request(app).post('/api/rollback/1/preview').send({ expectedVersion: 2 }).expect(200);
    const r = await request(app)
      .post('/api/rollback/1')
      .send({ expectedVersion: 2, reason: 'Undo', previewToken, confirmed: true });
    expect(r.status).toBe(201);
    expect(r.body.version).toBe(3);
    expect(r.body.snapshot.overrides.find((o: Override) => o.tenantId === 'northstar').value).toBe(
      45,
    );
  });
  it('rejects invalid batch and keeps original revision', async () => {
    const r = await request(app)
      .post('/api/changes')
      .send({
        expectedVersion: 1,
        reason: 'Invalid',
        changes: [change, { ...change, value: 'bad' }],
      });
    expect(r.status).toBe(400);
    expect((await request(app).get('/api/snapshot')).body.version).toBe(1);
  });
  it('client keeps a stable read view across a sync', async () => {
    const fakeFetch = async () => {
      const r = await request(app).get('/api/snapshot');
      return new Response(JSON.stringify(r.body), { status: r.status });
    };
    const client = new ConfigClient('http://test', 'mum', fakeFetch);
    await client.sync();
    const before = client.view();
    await request(app)
      .post('/api/changes')
      .send({ expectedVersion: 1, reason: 'Change', changes: [change] });
    await client.sync();
    expect(before.get(change.key)).toBe(45);
    expect(client.view().get(change.key)).toBe(55);
  });
});
