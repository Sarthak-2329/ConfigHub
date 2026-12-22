import { demoAccounts } from '../application/identity.js';
import { initialRevision } from '../core/model.js';
import { existsSync } from 'node:fs';
import express from 'express';
import { resolve } from 'node:path';
import { createApp } from './app.js';
import { VersionStream } from './stream.js';
import { MemoryStore } from '../persistence/memory.js';
import { PostgresStore } from '../persistence/postgres.js';
import { listenOptions, storageUrl } from './options.js';

// Node's Linux watcher tries to watch a missing file with --env-file-if-exists.
if (existsSync('.env')) process.loadEnvFile('.env');
const { host, port } = listenOptions(process.env);
const databaseUrl = storageUrl(process.env, process.argv.includes('--demo'));
function demoStore() {
  const first = initialRevision();
  first.snapshot = {
    ...first.snapshot,
    tenants: [
      ...first.snapshot.tenants.map((t) => ({
        ...t,
        name: t.id === 'blr' ? 'Development' : t.id === 'mum' ? 'Production' : t.name,
      })),
      { id: 'hz-dev', name: 'Development', parentId: 'horizon' },
      { id: 'hz-prod', name: 'Production', parentId: 'horizon' },
    ],
  };
  return new MemoryStore(first);
}
const store = databaseUrl ? new PostgresStore(databaseUrl) : demoStore();
await store.init();
if (!databaseUrl) await demoAccounts(store);
const stream = new VersionStream(store);
const app = createApp(store, stream, !databaseUrl);
if (process.argv.includes('--serve-web') || process.env.NODE_ENV === 'production') {
  app.use(express.static(resolve('dist/web')));
  app.get('/{*path}', (_req, res) => res.sendFile(resolve('dist/web/index.html')));
}
const server = app.listen(port, host, () => {
  console.log(
    `ConfigHub on http://${host === '::1' ? '[::1]' : host}:${port} (${databaseUrl ? 'PostgreSQL' : 'ephemeral demo'})`,
  );
  console.warn('Loopback preview. Use synthetic configuration data only.');
});
let stopping = false;
function shutdown() {
  if (stopping) return;
  stopping = true;
  stream.close();
  server.close(() => {
    void store.close().catch(() => {
      console.error('ConfigHub shutdown failed');
      process.exitCode = 1;
    });
  });
  setTimeout(() => process.exit(1), 5000).unref();
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, shutdown);
