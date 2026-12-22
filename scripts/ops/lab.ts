// Local-only harness. Never use DATABASE_URL or an existing application schema.
import { randomBytes, randomUUID } from 'node:crypto';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import { PostgresStore } from '../../src/persistence/postgres.js';
import { session, proof, headers } from '../../tests/session.js';
import { ConfigService } from '../../src/application/config-service.js';
import { IdentityService } from '../../src/application/identity.js';
export { headers, proof, assert, sleep };
export const key = 'booking.cutoffMinutes';
export const set = (value: number, tenantId = 'northstar') => ({
  kind: 'set' as const,
  tenantId,
  key,
  value,
});
export const metricsToken = randomBytes(32).toString('hex');

export function localUrl() {
  const url = new URL(process.env.TEST_DATABASE_URL ?? '');
  if (
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    url.search ||
    !['postgresql:', 'postgres:'].includes(url.protocol)
  )
    throw Error('Set a disposable loopback TEST_DATABASE_URL without query parameters');
  return url;
}
export async function lab() {
  const url = localUrl(),
    schema = 'ch_lab_' + randomUUID().replaceAll('-', '');
  const master = new Pool({ connectionString: url.href });
  await master.query('CREATE SCHEMA ' + schema);
  url.searchParams.set('options', '-c search_path=' + schema);
  const db = new Pool({ connectionString: url.href });
  const store = new PostgresStore(url.href);
  const instances = new Set<ReturnType<typeof fork>>();
  async function close() {
    for (const child of instances) if (child.exitCode === null && !child.signalCode) child.kill();
    await store.close();
    await db.end();
    try {
      await master.query('DROP SCHEMA ' + schema + ' CASCADE');
    } finally {
      await master.end();
    }
  }
  async function start(name: string, limit = 10, port = 0) {
    if (!port) {
      const temp = createServer().listen(0, '127.0.0.1');
      await once(temp, 'listening');
      port = (temp.address() as AddressInfo).port;
      temp.close();
      await once(temp, 'close');
    }
    const base = 'http://127.0.0.1:' + port;
    const child = fork('dist/server/index.js', [], {
      execArgv: [],
      silent: true,
      env: {
        ...process.env,
        NODE_ENV: 'test',
        DATABASE_URL: url.href,
        MIGRATE_ON_START: 'false',
        PORT: String(port),
        HOST: '127.0.0.1',
        PUBLIC_ORIGIN: '',
        PROXY_SECRET: '',
        LOG_LEVEL: 'error',
        INSTANCE_ID: name,
        METRICS_TOKEN: metricsToken,
        PG_POOL_MAX: String(limit),
      },
    });
    instances.add(child);
    child.stdout?.resume();
    child.stderr?.resume();
    const exit = once(child, 'exit').then(() => instances.delete(child));
    await eventually(async () => (await fetch(base + '/readyz')).ok);
    return {
      base,
      port,
      child,
      exit,
      stop: async () => {
        child.send('shutdown');
        const timer = setTimeout(() => child.kill(), 35000);
        try {
          await exit;
          assert.equal(child.exitCode, 0);
        } finally {
          clearTimeout(timer);
        }
      },
    };
  }
  try {
    await store.init();
    return {
      store,
      db,
      start,
      close,
      schema,
      service: new ConfigService(store, proof),
      async accounts() {
        await session(store);
        const scoped = await session(
          store,
          'TENANT_EDITOR',
          ['northstar'],
          randomBytes(32).toString('base64url'),
        );
        const identity = new IdentityService(store);
        const binding = await store.access(
          async ({ security }) => security.bindings.find((b) => b.tenantId === 'mum')!.id,
        );
        const sdk = await identity.manage(proof, 'credentials', { binding, days: 1, label: 'Lab' });
        assert('token' in sdk);
        return { scoped, identity, binding, sdk };
      },
    };
  } catch (err) {
    await close();
    throw err;
  }
}
export async function eventually(fn: () => Promise<boolean>, timeout = 12000) {
  const end = Date.now() + timeout;
  do {
    try {
      if (await fn()) return;
    } catch {
      /* instance may be restarting */
    }
    await sleep(75);
  } while (Date.now() < end);
  throw Error('Condition not met within ' + timeout + ' ms');
}
export async function api(
  base: string,
  path: string,
  body?: object,
  auth: Record<string, string> = headers,
  signal = AbortSignal.timeout(20000),
) {
  const response = await fetch(base + '/api/' + path, {
    method: body ? 'POST' : 'GET',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  const data = await response.text();
  return { status: response.status, body: data, headers: response.headers };
}
export async function scrape(base: string) {
  const response = await fetch(base + '/metrics', {
    headers: { authorization: 'Bearer ' + metricsToken },
  });
  assert.equal(response.status, 200);
  const values: Record<string, number> = {};
  for (const line of (await response.text()).split('\n')) {
    if (!line || line.startsWith('#')) continue;
    const [id, v] = line.split(' ');
    const metric = id.split('{')[0],
      key = id.match(/(?:phase|state)="([^"]+)"/)?.[1] ?? '';
    if (!id.includes('le="')) values[metric + key] = Number(v);
  }
  return values;
}
export async function stream(base: string, auth: Record<string, string> = headers) {
  const controller = new AbortController();
  const response = await fetch(base + '/api/stream', { headers: auth, signal: controller.signal });
  assert.equal(response.status, 200);
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  return {
    close: () => controller.abort(),
    async next() {
      for (;;) {
        const i = buffer.indexOf('\n\n');
        if (i < 0) {
          const r = await reader.read();
          if (r.done) return null;
          buffer += r.value;
          continue;
        }
        const frame = buffer.slice(0, i);
        buffer = buffer.slice(i + 2);
        if (frame.startsWith('id: ')) return Number(frame.split('\n')[0].slice(4));
      }
    },
  };
}
