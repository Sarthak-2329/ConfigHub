import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { MemoryStore } from '../src/persistence/memory.js';
import { bootstrap } from '../src/application/identity.js';
import { createApp } from '../src/server/app.js';
import { VersionStream } from '../src/server/stream.js';

// An isolated, authenticated server. No test principals, database URLs or saved secrets.
export async function exampleHost() {
  const store = new MemoryStore();
  await store.init();
  const password = randomUUID();
  await bootstrap(store, { login: 'operator', display: 'Example operator', password });
  async function listen(port = 0) {
    const stream = new VersionStream(store);
    const server = createApp(store, stream).listen(port, '127.0.0.1');
    await once(server, 'listening');
    return {
      port: (server.address() as AddressInfo).port,
      async stop() {
        stream.close();
        const done = once(server, 'close');
        server.close();
        server.closeAllConnections();
        await done;
      },
    };
  }
  let active: Awaited<ReturnType<typeof listen>> | undefined = await listen();
  const port = active.port;
  const baseUrl = 'http://127.0.0.1:' + port;
  async function stop() {
    await active?.stop();
    active = undefined;
  }
  const headers = new Headers({ 'content-type': 'application/json', 'x-confighub': '1' });
  async function request(path: string, body?: unknown) {
    const res = await fetch(baseUrl + '/api/' + path, {
      headers,
      method: body ? 'POST' : 'GET',
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error('Example setup failed on ' + path + ' (HTTP ' + res.status + ')');
    return res;
  }
  try {
    const login = await request('login', { login: 'operator', password });
    headers.set('cookie', login.headers.get('set-cookie')!.split(';')[0]);
    await login.text();
    headers.set('x-csrf-token', (await (await request('me')).json()).csrf);
    const { bindings } = (await (await request('admin')).json()) as {
      bindings: { tenantId: string; id: string }[];
    };
    const binding = bindings.find((row) => row.tenantId === 'mum')!.id;
    const { token, id } = (await (
      await request('admin/credentials', { binding, label: 'Booking example', days: 1 })
    ).json()) as { token: string; id: string };
    const initial = (await (await request('definitions')).json()) as {
      version: number;
      definitions: unknown[];
    };
    let version = initial.version;
    async function publish(changes: unknown[]) {
      const revision = await (
        await request('changes', { expectedVersion: version, reason: 'SDK example', changes })
      ).json();
      version = revision.version;
    }
    return {
      baseUrl,
      apiKey: token,
      tenantId: 'mum',
      count: initial.definitions.length,
      stop,
      async restart() {
        if (!active) active = await listen(port);
      },
      async revoke() {
        await (await request('admin/revoke', { id })).text();
      },
      change: (value: number) =>
        publish([{ kind: 'set', tenantId: 'northstar', key: 'booking.cutoffMinutes', value }]),
      publish,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}
