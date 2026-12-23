import { ConfigHubClient } from '../src/client/dist/index.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
const { HTTPS_PORT, INITIAL_PASSWORD } = parseEnv(readFileSync(process.env.DEMO_ENV, 'utf8'));
const base = 'https://localhost:' + Number(HTTPS_PORT);
const stage = process.argv[2];
const auth = { 'x-confighub': '1', 'content-type': 'application/json', origin: base };
const get = (path, body, extra = {}) =>
  fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: { ...auth, ...extra },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
const instance = (response) => response.headers.get('x-confighub-instance');
async function json(path, body, status = 200) {
  const response = await get(path, body);
  assert.equal(response.status, status, path + ' status ' + response.status);
  return response.json();
}
async function login(login) {
  delete auth.cookie;
  delete auth['x-csrf-token'];
  const r = await get('/api/login', { login, password: INITIAL_PASSWORD });
  assert.equal(r.status, 200);
  const cookie = r.headers.get('set-cookie');
  assert(
    cookie?.startsWith('__Host-confighub=') &&
      cookie.includes('Secure') &&
      cookie.includes('HttpOnly') &&
      cookie.includes('SameSite=Strict'),
  );
  auth.cookie = cookie.split(';')[0];
  auth['x-csrf-token'] = (await json('/api/me')).csrf;
}
const checkBoth = async () => {
  const seen = new Set();
  for (let i = 0; i < 40; i++) {
    try {
      const r = await get('/api/health');
      await r.text();
      if (r.ok) seen.add(instance(r));
      if (seen.has('app-a') && seen.has('app-b')) return;
    } catch {
      /* Boot or recovery */
    }
    await sleep(300);
  }
  throw Error('Both backends did not become ready');
};
if (stage === 'paused' || stage === 'offline') {
  await sleep(6500);
  for (let i = 0; i < 6; i++) {
    const r = await get('/api/health');
    await r.text();
    if (stage === 'paused') {
      assert.equal(r.status, 200);
      assert.equal(instance(r), 'app-b');
    } else {
      assert(r.status >= 500);
      assert.equal(instance(r), null);
    }
  }
  console.log(stage, 'verified proxy excluded unready upstream(s)');
} else {
  await checkBoth();
  await login('admin');
  const current = await json('/api/snapshot');
  if (stage === 'initial') {
    assert.equal(current.version, 1);
    assert(current.tenants.some((t) => t.id === 'ns-stage'));
    assert(current.definitions.some((d) => d.key === 'api.timeoutMs'));
    const ui = await get('/');
    assert.match(await ui.text(), /ConfigHub/);
    assert.equal(ui.headers.get('x-frame-options'), 'DENY');
    assert(ui.headers.has('content-security-policy'));
    assert.equal((await get('/metrics')).status, 404);
    assert.equal((await get('/api/me', undefined, { origin: 'https://example.org' })).status, 403);
    assert.equal((await get('/api/changes', { reason: 'x'.repeat(262145) })).status, 413);
    const { bindings } = await json('/api/admin');
    const binding = bindings.find((b) => b.tenantId === 'mum').id;
    const credential = await json('/api/admin/credentials', {
      binding,
      label: 'Smoke SDK',
      days: 1,
    });
    const client = new ConfigHubClient({
      baseUrl: base,
      tenantId: 'mum',
      apiKey: credential.token,
      pollMs: 60000,
    });
    const until = async (predicate) => {
      for (let i = 0; i < 100; i++) {
        if (predicate()) return;
        await sleep(75);
      }
      throw Error('SDK did not converge');
    };
    await client.initialize();
    await until(() => client.status().stream === 'connected');
    assert.equal(client.view().get('booking.cutoffMinutes', 'number'), 45);
    const reader = (await get('/api/stream')).body.getReader();
    const next = async (version) => {
      let result = '';
      while (!result.includes('\n\n')) {
        const { value, done } = await reader.read();
        assert(!done);
        result += new TextDecoder().decode(value);
      }
      assert(result.includes('id: ' + version + '\n'));
    };
    await next(1);
    const batch = {
      expectedVersion: 1,
      changes: [
        { kind: 'set', tenantId: 'northstar', key: 'booking.cutoffMinutes', value: 57 },
        { kind: 'set', tenantId: 'mum', key: 'booking.enabled', value: false },
      ],
    };
    const a = await get('/api/changes/preview', batch);
    assert.equal(a.status, 200);
    const { previewToken } = await a.json();
    const b = await get('/api/changes/publish', {
      ...batch,
      reason: 'Container restart check',
      previewToken,
    });
    assert.notEqual(instance(a), instance(b));
    assert.equal(b.status, 201);
    await next(2);
    await reader.cancel();
    await until(() => client.view().get('booking.cutoffMinutes', 'number') === 57);
    await json('/api/admin/revoke', { id: credential.id });
    await until(() => client.status().state === 'unauthorized');
    assert.throws(() => client.view());
    await client.close();
    console.log('External HTTPS SDK refreshed over SSE and rejected revoked access.');
    await login('editor');
    for (let i = 0; i < 2; i++) {
      const scoped = await json('/api/snapshot');
      assert(!JSON.stringify(scoped).includes('horizon'));
      assert.equal((await get('/api/tenants/horizon/effective')).status, 403);
    }
    await json('/api/logout', {});
    assert.equal((await get('/api/me')).status, 401);
    console.log(
      'Verified TLS, secure sessions, headers, limits, cross-instance review, streamed commit, scoped access and logout.',
    );
  } else {
    assert.equal(current.version, 2);
    assert.equal((await json('/api/history')).items.length, 2);
    assert(
      (await json('/api/tenants/mum/effective')).settings.some(
        (s) => s.key === 'booking.cutoffMinutes' && s.value === 57,
      ),
    );
    console.log('Both instances available. Verified persisted v2, history and inherited setting.');
  }
}
