import { ConfigHubClient } from '../../src/client/sdk/client.js';
import { api, assert, eventually, headers, lab, proof, scrape, set, sleep, stream } from './lab.js';

// Disposable schema plus two separate compiled Node processes. No fault routes in the server.
const h = await lab();
const clients: ConfigHubClient[] = [];
const sockets: Awaited<ReturnType<typeof stream>>[] = [];
const gate = await h.db.connect();
const deadline = setTimeout(() => {
  throw Error('Fault test exceeded 90s');
}, 90000);
try {
  const { sdk, scoped, identity } = await h.accounts();
  const a = await h.start('faultA', 1);
  let b = await h.start('faultB');
  const read = (host: string) => api(host, 'definitions');
  const version = async () => JSON.parse((await read(b.base)).body).version as number;
  const lock = async () => {
    await gate.query('BEGIN');
    await gate.query('SELECT * FROM config_head FOR UPDATE');
  };
  const release = async () => gate.query('ROLLBACK');
  const blocked = async () =>
    (
      await h.db.query(
        `SELECT 1 FROM pg_stat_activity WHERE application_name='confighub-faultA' AND wait_event_type='Lock' AND query LIKE '%FOR UPDATE%'`,
      )
    ).rowCount === 1;
  const changes = (v: number) => ({ expectedVersion: v, changes: [set(50 + v)] });
  assert.equal(
    (await api(a.base, 'tenants/horizon/effective', undefined, scoped.headers)).status,
    403,
  );
  assert.equal(
    (await api(b.base, 'tenants/horizon/effective', undefined, scoped.headers)).status,
    403,
  );
  const review = await api(a.base, 'changes/preview', changes(1));
  const body = {
    ...changes(1),
    previewToken: JSON.parse(review.body).previewToken,
    reason: 'race',
  };
  const pair = await Promise.all([a, b].map((server) => api(server.base, 'changes/publish', body)));
  assert.deepEqual(pair.map((r) => r.status).sort(), [201, 409]);
  assert.equal(await version(), 2);
  console.log(
    'Competing reviews across processes: 201 + 409. Both isolated the hidden organization.',
  );

  const channel = await stream(b.base);
  sockets.push(channel);
  assert.equal(await channel.next(), 2);
  let emitted = false;
  const next = channel.next().then((v) => {
    emitted = true;
    return v;
  });
  await lock();
  const write = api(a.base, 'changes', { ...changes(2), reason: 'blocked writer' });
  await eventually(blocked);
  const probe = await fetch(a.base + '/readyz');
  assert.equal(probe.status, 503);
  assert.equal((await fetch(a.base + '/livez')).status, 200);
  assert(!emitted);
  assert.equal(await version(), 2);
  const started = performance.now();
  await release();
  assert.equal((await write).status, 201);
  assert.equal(await next, 3);
  console.log(
    'Single-connection pool exhausted, readiness 503, liveness 200, no early hint. Unlock to B hint ms',
    Math.round(performance.now() - started),
  );
  channel.close();
  await eventually(async () => (await scrape(b.base)).confighub_sse_active === 0);
  await eventually(async () => (await fetch(a.base + '/readyz')).ok);

  // Lose the response while a validated write waits in PostgreSQL. Read history to reconcile.
  await lock();
  const cancel = new AbortController();
  const lost = api(
    a.base,
    'changes',
    { ...changes(3), reason: 'lost response' },
    headers,
    cancel.signal,
  ).then(
    () => false,
    () => true,
  );
  await eventually(blocked);
  cancel.abort();
  assert(await lost);
  await release();
  await eventually(async () => (await version()) === 4);
  const rows = JSON.parse((await api(b.base, 'history')).body).items;
  assert.equal(rows.filter((r: { reason: string }) => r.reason === 'lost response').length, 1);
  console.log('Interrupted response reconciled to one committed revision.');

  const bearer = { Authorization: 'Bearer ' + sdk.token };
  for (let i = 0; i < 4; i++)
    clients.push(
      new ConfigHubClient({
        baseUrl: b.base,
        tenantId: 'mum',
        apiKey: sdk.token,
        pollMs: 1000,
        timeoutMs: 1500,
      }),
    );
  await Promise.all(clients.map((c) => c.initialize()));
  await eventually(async () => clients.every((c) => c.status().stream === 'connected'));
  b.child.kill('SIGKILL');
  await b.exit;
  await Promise.allSettled(clients.map((c) => c.refresh()));
  for (const c of clients) assert.throws(() => c.view());
  assert.equal(
    (await api(a.base, 'changes', { ...changes(4), reason: 'during downtime' })).status,
    201,
  );
  const restart = performance.now();
  b = await h.start('faultB', 10, b.port);
  await eventually(async () =>
    clients.every(
      (c) =>
        c.status().stream === 'connected' && c.view().get('booking.cutoffMinutes', 'number') === 54,
    ),
  );
  const recoveryMs = Math.round(performance.now() - restart);
  console.log(
    'Four SDK clients denied reads on failure, reconnected and converged in ms',
    recoveryMs,
  );
  const pinned = clients[0].view();
  b.child.kill('SIGKILL');
  await b.exit;
  await identity.manage(proof, 'revoke', { id: sdk.id });
  await identity.manage(proof, 'grants', { id: scoped.id, role: null, roots: [] });
  b = await h.start('faultB', 10, b.port);
  await eventually(async () => clients.every((c) => c.status().state === 'unauthorized'));
  assert.throws(() => pinned.get('booking.cutoffMinutes', 'number'));
  for (const s of [a, b]) {
    assert.equal((await api(s.base, 'sdk/v1/tenants/mum/snapshot', undefined, bearer)).status, 401);
    assert.equal((await api(s.base, 'me', undefined, scoped.headers)).status, 401);
  }
  await eventually(async () => (await scrape(b.base)).confighub_sse_active === 0);
  console.log(
    'Revocation while B offline rejected old grants, captured views and SDK credentials.',
  );
  await lock();
  const pending = api(a.base, 'changes', { ...changes(5), reason: 'drain' });
  await eventually(blocked);
  const stopping = a.stop();
  await sleep(150);
  await release();
  assert.equal((await pending).status, 201);
  await stopping;
  assert.equal(await version(), 6);
  await b.stop();
  assert.equal((await h.store.verify()).version, 6);
  console.log('Drained a queued publication before clean exit. Head and archive verified.');
} finally {
  clearTimeout(deadline);
  for (const s of sockets) s.close();
  await Promise.allSettled(clients.map((c) => c.close()));
  await gate.query('ROLLBACK');
  gate.release();
  await h.close();
}
