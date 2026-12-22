import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/server/app';
import { VersionStream } from '../src/server/stream';
import { IdentityService } from '../src/application/identity';
import { ConfigService } from '../src/application/config-service';
import type { Store } from '../src/application/store';
import { session, proof } from './session';

export async function sdkServer(store: Store, reader = store) {
  await store.init();
  await session(store);
  const auth = new IdentityService(store);
  const config = new ConfigService(store, proof);
  async function issue(tenantId = 'mum') {
    const binding = await store.access(
      async ({ security }) => security.bindings.find((b) => b.tenantId === tenantId)!.id,
    );
    const c = await auth.manage(proof, 'credentials', {
      label: 'SDK integration',
      days: 1,
      binding,
    });
    if (!('token' in c)) throw new Error('Credential missing');
    return c;
  }
  const credential = await issue();
  const stream = new VersionStream(reader);
  const server = createApp(reader, stream).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  return {
    baseUrl,
    credential,
    issue,
    auth,
    stream,
    async change(tenantId: string, value: number) {
      const revision = await config.publish({
        expectedVersion: await store.latestVersion(),
        reason: 'SDK test',
        changes: [{ kind: 'set', tenantId, key: 'booking.cutoffMinutes', value }],
      });
      stream.publish(revision.version);
    },
    async revoke() {
      await auth.manage(proof, 'revoke', { id: credential.id });
    },
    async close() {
      stream.close();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}
