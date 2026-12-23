import { it, expect, vi } from 'vitest';
import request from 'supertest';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { AccessError, token, digest } from '../src/application/access';
import { ConfigService } from '../src/application/config-service';
import { IdentityService, bootstrap } from '../src/application/identity';
import { MemoryStore } from '../src/persistence/memory';
import { createApp } from '../src/server/app';
import { VersionStream } from '../src/server/stream';
import { ConfigClient } from '../src/client/config-client';
import { adminRequest, session, headers, proof, raw } from './session';
import { subscribe } from './stream-client';

const user = { login: 'operator', display: 'Operator', password: 'synthetic-test-code' };
const set = (tenantId: string, value = 50) => ({
  kind: 'set',
  tenantId,
  key: 'booking.cutoffMinutes',
  value,
});
const batch = (...changes: unknown[]) => ({
  expectedVersion: 1,
  reason: 'Private reason',
  changes,
});
async function fixture() {
  const store = new MemoryStore();
  const admin = await session(store);
  const editor = await session(store, 'TENANT_EDITOR', ['northstar'], token());
  const viewer = await session(store, 'TENANT_VIEWER', ['mum'], token());
  const app = createApp(store);
  const scoped = (h: Record<string, string>) => request.agent(app).set(h);
  return {
    store,
    app,
    admin,
    editor,
    viewer,
    edit: scoped(editor.headers),
    view: scoped(viewer.headers),
    root: adminRequest(app),
  };
}
it('uses scrypt, opaque cookies and login CSRF, and rejects disabled accounts and logged-out sessions', async () => {
  const store = new MemoryStore();
  await bootstrap(store, user);
  await expect(bootstrap(store, user)).rejects.toThrow('already');
  const app = createApp(store);
  const login = (password: string) =>
    request(app).post('/api/login').set('X-ConfigHub', '1').send({ login: user.login, password });
  await request(app).post('/api/login').send(user).expect(403);
  await login('bad').expect(401);
  const r = await login(user.password).expect(200);
  const cookie = r.headers['set-cookie'][0];
  expect(cookie).toMatch(/HttpOnly/);
  expect(cookie).toMatch(/SameSite=Strict/);
  const browser = request.agent(app).set('Cookie', cookie.split(';')[0]);
  const me = (await browser.get('/api/me').expect(200)).body;
  expect(me).toMatchObject({ display: user.display, role: 'PLATFORM_ADMIN' });
  const security = await store.access(async (c) => c.security);
  expect(security.users[0].password).not.toContain(user.password);
  expect(security.credentials[0].digest).toBe(digest(cookie.split(';')[0].split('=')[1]));
  expect(JSON.stringify(me)).not.toContain('password');
  await browser.post('/api/logout').send({}).expect(403);
  await browser.post('/api/logout').set('X-CSRF-Token', me.csrf).send({}).expect(200);
  await browser.get('/api/me').expect(401);
  const again = await login(user.password).expect(200);
  await session(store);
  await adminRequest(app)
    .post('/api/admin/account')
    .send({ id: me.id, display: 'Renamed', disabled: true })
    .expect(200);
  await request(app)
    .get('/api/me')
    .set('Cookie', again.headers['set-cookie'][0].split(';')[0])
    .expect(401);
  await login(user.password).expect(401);
}, 15000);
it('limits login attempts, rejects foreign origins and protects every configuration route', async () => {
  const { app, store } = await fixture();
  for (const path of [
    'me',
    'tenants',
    'definitions',
    'snapshot',
    'revisions',
    'revisions/1',
    'tenants/mum/effective',
    'tenants/mum/overrides',
    'stream',
    'admin',
    'admin/audit',
  ])
    await request(app)
      .get('/api/' + path)
      .expect(401);
  for (const path of ['changes', 'rollback/1', 'logout', 'admin/users'])
    await request(app)
      .post('/api/' + path)
      .send({})
      .expect(401);
  expect((await request(app).get('/api/health')).body).not.toHaveProperty('version');
  await adminRequest(app)
    .post('/api/changes')
    .set('Origin', 'https://other.invalid')
    .send(batch(set('global')))
    .expect(403);
  await request(app)
    .post('/api/changes')
    .set('Cookie', headers.Cookie)
    .set('X-CSRF-Token', 'wrong')
    .send(batch(set('global')))
    .expect(403);
  for (let i = 0; i < 11; i++)
    await request(app)
      .post('/api/login')
      .set('X-ConfigHub', '1')
      .send({})
      .expect(i < 10 ? 400 : 429);
  await request(app)
    .post('/api/login')
    .set('X-ConfigHub', '1')
    .send({})
    .expect(429)
    .expect('Retry-After', '60');
  expect(await store.latestVersion()).toBe(1);
});
it('expires browser sessions and uses Secure cookies in production', async () => {
  const { store, app } = await fixture();
  await store.access(async ({ security: s }) => {
    s.credentials[0].expires = new Date(0).toISOString();
  }, true);
  await adminRequest(app).get('/api/me').expect(401);
  const fresh = new MemoryStore();
  await bootstrap(fresh, user);
  vi.stubEnv('NODE_ENV', 'production');
  try {
    const result = await request(createApp(fresh))
      .post('/api/login')
      .set('X-ConfigHub', '1')
      .send({ login: user.login, password: user.password })
      .expect(200);
    expect(result.headers['set-cookie'][0]).toMatch(/__Host-confighub=.*Secure/);
  } finally {
    vi.unstubAllEnvs();
  }
});
it('authorizes individual operations inside the service and rejects mixed batches, escalation and author spoofing', async () => {
  const { edit, editor, view, root, store } = await fixture();
  const invalid = [
    set('horizon'),
    set('missing'),
    set('global'),
    { kind: 'tenant', tenant: { id: 'x', parentId: 'mum', name: 'X' } },
    {
      kind: 'definition',
      definition: { key: 'x', type: 'boolean', defaultValue: true, description: '' },
    },
  ];
  for (const change of invalid) {
    await edit
      .post('/api/changes')
      .send(batch(set('blr'), change))
      .expect(403, { message: 'Access denied' });
  }
  await expect(
    new ConfigService(store, editor.proof).publish(batch(set('horizon'))),
  ).rejects.toBeInstanceOf(AccessError);
  for (const agent of [edit, view]) {
    await agent.post('/api/rollback/1').send({ reason: 'test', expectedVersion: 1 }).expect(403);
    await agent.get('/api/admin').expect(403);
    await agent.get('/api/admin/audit').expect(403);
    for (const action of ['credentials', 'account', 'users', 'grants', 'organizations', 'revoke'])
      await agent
        .post('/api/admin/' + action)
        .send({ id: editor.id, role: 'PLATFORM_ADMIN', roots: [] })
        .expect(403);
    for (const path of ['effective', 'overrides'])
      for (const id of ['horizon', 'unknown', 'global'])
        await agent
          .get('/api/tenants/' + id + '/' + path)
          .expect(403, { message: 'Access denied' });
  }
  await view
    .post('/api/changes')
    .send(batch(set('mum')))
    .expect(403);
  await root
    .post('/api/changes')
    .send({ ...batch(set('mum')), author: 'spoofed' })
    .expect(400);
  expect(await store.latestVersion()).toBe(1);
  expect((await root.get('/api/admin/audit')).body).toHaveLength(0);
});
it('projects multiple roots, hides global metadata, ignores unrelated changes and preserves scoped conflicts', async () => {
  const { store, app, root, edit, view } = await fixture();
  const multi = await session(store, 'TENANT_VIEWER', ['blr', 'mum'], token());
  await root
    .post('/api/changes')
    .send(batch(set('horizon', 77)))
    .expect(201);
  const snapshot = (await request(app).get('/api/snapshot').set(multi.headers).expect(200)).body;
  expect(snapshot.tenants.map((t: { parentId: string | null }) => t.parentId)).toEqual([
    null,
    null,
  ]);
  expect(snapshot.version).toBe(1);
  expect((await view.get('/api/tenants/mum/effective')).body.settings[0]).toMatchObject({
    source: null,
    inherited: true,
    value: 45,
  });
  const response = await edit
    .post('/api/changes')
    .send(batch(set('northstar', 55)))
    .expect(201);
  expect(response.body.version).toBe(2);
  expect(response.text).not.toMatch(/global|horizon|77|Private reason|fixture/);
  expect(await store.latestVersion()).toBe(3);
  await edit
    .post('/api/changes')
    .send(batch(set('mum')))
    .expect(409);
  await view.get('/api/revisions').expect(200, [{ version: 2 }, { version: 1 }]);
  for (const path of [
    'snapshot',
    'tenants',
    'definitions',
    'revisions/1',
    'revisions/2',
    'tenants/mum/effective',
  ]) {
    const res = await view.get('/api/' + path).expect(200);
    expect(res.text).not.toMatch(/global|northstar|horizon|blr|77|Private reason|fixture/i);
  }
  await view.get('/api/revisions/3').expect(404);
  expect((await view.get('/api/revisions/1')).body.snapshot.effective[0].settings[0].value).toBe(
    45,
  );
  expect((await view.get('/api/revisions/2')).body.snapshot.effective[0].settings[0].value).toBe(
    55,
  );
});
it('provisions a human without ambient permissions and audits grant changes', async () => {
  const { root, app } = await fixture();
  const created = (await root.post('/api/admin/users').send(user).expect(200)).body;
  const signin = async () => {
    const login = await request(app)
      .post('/api/login')
      .set('X-ConfigHub', '1')
      .send({ login: user.login, password: user.password })
      .expect(200);
    return request.agent(app).set('Cookie', login.headers['set-cookie'][0].split(';')[0]);
  };
  const original = await signin();
  await original.get('/api/snapshot').expect(403);
  const dir = (await root.get('/api/admin')).body;
  const target = dir.bindings.find((b: { tenantId: string }) => b.tenantId === 'mum');
  await root
    .post('/api/admin/grants')
    .send({ id: created.id, role: 'TENANT_VIEWER', roots: [target.id] })
    .expect(200);
  await original.get('/api/me').expect(401);
  const assigned = await signin();
  await assigned.get('/api/tenants/mum/effective').expect(200);
  await assigned.get('/api/tenants/blr/effective').expect(403);
  expect((await root.get('/api/admin/audit')).text).toContain('grant.changed');
}, 10000);

async function live() {
  const f = await fixture();
  const stream = new VersionStream(f.store);
  const server = createApp(f.store, stream).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  const close = async () => {
    stream.close();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  };
  const directory = (await f.root.get('/api/admin')).body;
  const binding = directory.bindings.find((b: { tenantId: string }) => b.tenantId === 'mum').id;
  const issue = async () =>
    (
      await f.root
        .post('/api/admin/credentials')
        .send({ label: 'Runner', days: 1, binding })
        .expect(200)
    ).body;
  return { ...f, stream, base, close, issue };
}
it('filters SSE hints, revalidates an active session and denies reconnect after revocation', async () => {
  const { viewer, store, base, close, stream } = await live();
  try {
    const watch = await subscribe(base, undefined, viewer.headers);
    await watch.expectVersion(1);
    const admin = new ConfigService(store, proof);
    await admin.publish(batch(set('horizon', 81)));
    stream.publish(2);
    expect(await new ConfigService(store, viewer.proof).hint()).toBe(1);
    await admin.publish({ ...batch(set('northstar', 58)), expectedVersion: 2 });
    stream.publish(3);
    await watch.expectVersion(2);
    const start = Date.now();
    await new IdentityService(store).logout(viewer.proof);
    await watch.expectClosed();
    expect(Date.now() - start).toBeLessThan(5000);
    expect((await fetch(base + '/api/stream', { headers: viewer.headers })).status).toBe(401);
  } finally {
    await close();
  }
}, 12000);
it('limits SDK access, pins reads, streams changes and invalidates previously captured views on revocation', async () => {
  const { issue, root, store, base, close, stream } = await live();
  try {
    const c = await issue();
    const auth = { Authorization: 'Bearer ' + c.token };
    const client = new ConfigClient(base, 'mum', c.token);
    await client.sync();
    const view = client.view();
    expect(view.get('booking.cutoffMinutes')).toBe(45);
    expect(JSON.stringify((await root.get('/api/admin')).body)).not.toContain(c.token);
    expect((await root.get('/api/admin/audit')).text).not.toContain(c.token);
    const res = await fetch(base + '/api/tenants/mum/effective', { headers: auth });
    expect(await res.text()).not.toMatch(/source|northstar|definition|horizon|global/);
    for (const path of [
      'snapshot',
      'tenants',
      'definitions',
      'admin',
      'me',
      'revisions',
      'tenants/blr/effective',
      'tenants/mum/overrides',
    ])
      expect((await fetch(base + '/api/' + path, { headers: auth })).status).toBe(403);
    expect(
      (
        await fetch(base + '/api/changes', {
          method: 'POST',
          headers: { ...auth, 'Content-Type': 'application/json' },
          body: JSON.stringify(batch(set('mum'))),
        })
      ).status,
    ).toBe(403);
    const sub = client.subscribe();
    const finished = expect(sub).rejects.toThrow(/unavailable/);
    const admin = new ConfigService(store, proof);
    await admin.publish(batch(set('northstar', 67)));
    stream.publish(2);
    await vi.waitFor(() => expect(client.version).toBe(2), { timeout: 3500 });
    expect(view.get('booking.cutoffMinutes')).toBe(45);
    expect(client.view().get('booking.cutoffMinutes')).toBe(67);
    const start = Date.now();
    await root.post('/api/admin/revoke').send({ id: c.id }).expect(200);
    await finished;
    expect(Date.now() - start).toBeLessThan(5000);
    expect(client.available).toBe(false);
    expect(() => view.get('booking.cutoffMinutes')).toThrow(/unavailable/);
    expect(() => client.view()).toThrow(/unavailable/);
    expect((await fetch(base + '/api/stream', { headers: auth })).status).toBe(401);
    const expired = await issue();
    await store.access(async ({ security }) => {
      security.credentials.find((k) => k.id === expired.id)!.expires = new Date(0).toISOString();
    }, true);
    expect(
      (await fetch(base + '/api/stream', { headers: { Authorization: 'Bearer ' + expired.token } }))
        .status,
    ).toBe(401);
  } finally {
    await close();
  }
}, 15000);
it('rejects treating a browser session as an API key', async () => {
  const { app } = await fixture();
  await request(app)
    .get('/api/snapshot')
    .set('Authorization', 'Bearer ' + raw)
    .expect(401);
});

it('makes old SDK views unavailable on a 403 while retaining the last authorized view on network failures', async () => {
  const calls = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({ version: 1, tenantId: 'mum', settings: [{ key: 'abc', value: false }] }),
    )
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(new Response(null, { status: 403 }));
  const client = new ConfigClient('http://local', 'mum', token(), calls);
  await client.sync();
  const captured = client.view();
  await expect(client.sync()).rejects.toThrow('offline');
  expect(captured.get('abc')).toBe(false);
  await expect(client.sync()).rejects.toThrow('unavailable');
  expect(() => captured.get('abc')).toThrow('unavailable');
  expect(client.available).toBe(false);
});
