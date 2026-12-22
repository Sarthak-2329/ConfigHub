import { Operations } from '../operations.js';
import { proxySettings } from './options.js';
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

const ops = new Operations({
  instance: process.env.INSTANCE_ID,
  level: process.env.LOG_LEVEL ?? 'info',
  token: process.env.METRICS_TOKEN,
});
const proxy = proxySettings(process.env);
const limit = Number(process.env.PG_POOL_MAX ?? 10);
if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('Invalid PG_POOL_MAX');
const store = databaseUrl ? new PostgresStore(databaseUrl, ops, limit) : demoStore();
async function start() {
  if (store instanceof PostgresStore) {
    if (!proxy && process.env.MIGRATE_ON_START !== 'false') await store.init();
    await store.verify();
  } else {
    await store.init();
    await demoAccounts(store);
  }
  const stream = new VersionStream(store, ops);
  const app = createApp(store, stream, !databaseUrl, proxy);
  if (process.argv.includes('--serve-web') || process.env.NODE_ENV === 'production') {
    app.use(express.static(resolve('dist/web')));
    app.get('/{*path}', (_req, res) => res.sendFile(resolve('dist/web/index.html')));
  }
  const server = app.listen(port, host, () =>
    ops.log('info', databaseUrl ? 'ready' : 'demo_ready'),
  );
  server.headersTimeout = 10000;
  server.requestTimeout = 30000;
  server.keepAliveTimeout = 5000;
  server.on('error', () => {
    ops.log('error', 'listener_failure');
    process.exitCode = 1;
    shutdown();
  });
  function shutdown() {
    if (ops.draining) return;
    ops.draining = true;
    ops.log('info', 'draining');
    stream.close();
    const deadline = setTimeout(() => {
      ops.log('error', 'shutdown_deadline');
      server.closeAllConnections();
      process.exit(1);
    }, 30000);
    deadline.unref();
    // Give the active health checker time to remove this upstream.
    setTimeout(
      () =>
        server.close(async () => {
          try {
            await ops.settled();
            await store.close();
            ops.log('info', 'shutdown_complete');
            clearTimeout(deadline);
            if (process.connected) process.disconnect();
          } catch {
            ops.log('error', 'shutdown_failure');
            process.exitCode = 1;
          }
        }),
      proxy ? 2500 : 0,
    );
  }
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, shutdown);
  process.on('message', (message) => {
    if (message === 'shutdown') shutdown();
  });
}
try {
  await start();
} catch {
  ops.log('error', 'initialization_failure');
  await store.close();
  process.exitCode = 1;
}
