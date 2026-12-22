import { it, expect, vi, describe } from 'vitest';
import request from 'supertest';
import { Operations } from '../src/operations';
import { MemoryStore } from '../src/persistence/memory';
import { VersionStream } from '../src/server/stream';
import { createApp } from '../src/server/app';
import { listenOptions, proxySettings } from '../src/server/options';
import { adminRequest, session, raw, headers } from './session';
import { database, url } from './database';
import { quarantine } from '../src/persistence/recovery';

const secret = 's'.repeat(43);
const config = {
  HOST: '0.0.0.0',
  NODE_ENV: 'production',
  PUBLIC_ORIGIN: 'https://localhost:8443',
  PROXY_SECRET: secret,
};
const batch = {
  expectedVersion: 1,
  reason: 'private-reason',
  changes: [{ kind: 'set', key: 'support.region', tenantId: 'mum', value: 'sensitive-example' }],
};
async function fixture(sink: (line: string) => void = () => {}) {
  const store = new MemoryStore();
  await session(store);
  const ops = new Operations({ instance: 'worker', level: 'info', token: secret, sink });
  const app = createApp(store, new VersionStream(store, ops));
  return { store, ops, app, admin: adminRequest(app) };
}
it('correlates committed and conflicting requests without logging raw fields or client IDs', async () => {
  const logs: string[] = [];
  const { admin } = await fixture((line) => logs.push(line));
  const preview = (
    await admin.post('/api/changes/preview').send({ changes: batch.changes, expectedVersion: 1 })
  ).body;
  const r = await admin
    .post('/api/changes/publish')
    .set('x-request-id', 'user-input')
    .send({ ...batch, previewToken: preview.previewToken })
    .expect(201);
  await admin.post('/api/changes').send(batch).expect(409);
  await admin.get('/api/tenants/secret-tenant/effective?name=private-query').expect(404);
  expect(r.headers['x-confighub-instance']).toBe('worker');
  const parsed = logs.map((l) => JSON.parse(l));
  expect(parsed).toContainEqual(
    expect.objectContaining({
      event: 'publication',
      outcome: 'committed',
      requestId: r.headers['x-request-id'],
    }),
  );
  expect(parsed).toContainEqual(
    expect.objectContaining({
      route: '/api/changes/publish',
      status: 201,
      durationMs: expect.any(Number),
      requestId: r.headers['x-request-id'],
    }),
  );
  expect(parsed).toContainEqual(
    expect.objectContaining({ event: 'publication', outcome: 'conflict' }),
  );
  for (const text of [
    'private-reason',
    'user-input',
    'sensitive-example',
    'secret-tenant',
    'private-query',
    secret,
    preview.previewToken,
    raw,
    headers['X-CSRF-Token'],
  ])
    expect(logs.join('')).not.toContain(text);
});
it('keeps publication durable and broadcasts even if logging fails', async () => {
  const { store, ops } = await fixture(() => {
    throw Error('sink unavailable');
  });
  const stream = new VersionStream(store, ops);
  const signal = vi.spyOn(stream, 'publish');
  await adminRequest(createApp(store, stream)).post('/api/changes').send(batch).expect(201);
  expect(signal).toHaveBeenCalledWith(2);
  expect(await store.latestVersion()).toBe(2);
  expect(await store.access((c) => c.audit())).toHaveLength(1);
});
it('requires a separate metrics token and keeps dimensions bounded', async () => {
  const { app, admin } = await fixture();
  await admin.get('/metrics').expect(404);
  await request(app)
    .get('/metrics')
    .set('Authorization', 'Bearer ' + raw)
    .expect(404);
  await request(app).get('/api/sdk/v1/tenants/privateid/snapshot').expect(401);
  await admin.get('/api/tenants/privateid/effective').expect(404);
  await admin
    .post('/api/changes/preview')
    .send({ changes: batch.changes, expectedVersion: 1 })
    .expect(200);
  await admin.post('/api/changes').send(batch).expect(201);
  const metrics = await request(app)
    .get('/metrics')
    .set('Authorization', 'Bearer ' + secret)
    .expect(200);
  for (const s of [
    'confighub_sdk_snapshots_total',
    '/api/tenants/:id/effective',
    'confighub_http_duration_seconds_bucket',
    'phase="review_token"',
    'phase="impact"',
    'confighub_publications_total',
    'process_resident_memory_bytes',
    'confighub_event_loop_utilization',
  ])
    expect(metrics.text).toContain(s);
  expect(metrics.text).not.toMatch(/privateid|private-reason|sensitive-example|requestId/);
  await request(createApp(new MemoryStore()))
    .get('/metrics')
    .set('Authorization', 'Bearer ' + secret)
    .expect(404);
});
it('keeps liveness independent from database failure and refuses new work during drain', async () => {
  const { app, ops, store } = await fixture();
  vi.spyOn(store, 'latestVersion').mockRejectedValueOnce(Error('database offline'));
  await request(app).get('/readyz').expect(503, { status: 'unavailable' });
  await request(app).get('/livez').expect(200);
  await request(app).get('/readyz').expect(200);
  ops.draining = true;
  await request(app).get('/readyz').expect(503);
  await request(app).get('/api/health').expect(503);
  await request(app).get('/livez').expect(200);
});
it('requires explicit proxy trust for a public bind and ignores spoofed forwarding headers', async () => {
  for (const overrides of [
    { PUBLIC_ORIGIN: '' },
    { PROXY_SECRET: '' },
    { PUBLIC_ORIGIN: 'http://localhost' },
    { NODE_ENV: 'test' },
  ])
    expect(() => listenOptions({ ...config, ...overrides })).toThrow();
  expect(listenOptions(config).host).toBe('0.0.0.0');
  vi.stubEnv('NODE_ENV', 'production');
  try {
    const store = new MemoryStore();
    const app = createApp(store, undefined, false, proxySettings(config));
    const forwarded = {
      Host: 'localhost:8443',
      'X-Forwarded-Proto': 'https',
      'X-Forwarded-Host': 'untrusted.example',
    };
    await request(app).get('/api/health').set(forwarded).expect(403);
    const trusted = { ...forwarded, 'X-ConfigHub-Proxy': secret, Origin: config.PUBLIC_ORIGIN };
    await request(app).get('/api/health').set(trusted).expect(200);
    await request(app)
      .get('/api/health')
      .set({ ...trusted, Host: 'untrusted.example' })
      .expect(403);
    await request(app)
      .get('/api/health')
      .set({ ...trusted, Origin: 'https://untrusted.example' })
      .expect(403);
  } finally {
    vi.unstubAllEnvs();
  }
});
it('rejects invalid observability options and unsafe recovery destinations before connecting', async () => {
  expect(() => new Operations({ instance: '\nspoof' })).toThrow();
  expect(() => new Operations({ level: 'verbose' })).toThrow();
  expect(() => new Operations({ token: 'guessable' })).toThrow();
  await expect(
    quarantine('postgresql://localhost/confighub', 'confighub', 'fresh', secret),
  ).rejects.toThrow('isolated');
});
describe.skipIf(!url)('PostgreSQL operational checks', () => {
  database(
    'fails readiness on migration drift and recovers when the ledger matches',
    async ({ pg }) => {
      await pg.first.init();
      const api = request(createApp(pg.first));
      await api.get('/readyz').expect(200);
      const { rows } = await pg.db.query('SELECT checksum FROM config_migration WHERE version=2');
      await pg.db.query("UPDATE config_migration SET checksum='changed' WHERE version=2");
      await api.get('/readyz').expect(503);
      await api.get('/livez').expect(200);
      await pg.db.query('UPDATE config_migration SET checksum=$1 WHERE version=2', [
        rows[0].checksum,
      ]);
      await api.get('/readyz').expect(200);
    },
  );
});
