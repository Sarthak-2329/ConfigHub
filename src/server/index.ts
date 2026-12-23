import { Operations } from '../operations.js';
import { demoAccounts } from '../application/identity.js';
import { demoRevision } from '../application/demo.js';
import { existsSync } from 'node:fs';
import express from 'express';
import { resolve } from 'node:path';
import { createApp } from './app.js';
import { VersionStream } from './stream.js';
import { MemoryStore } from '../persistence/memory.js';
import { PostgresStore } from '../persistence/postgres.js';
import { listenOptions, proxySettings, storageUrl } from './options.js';

// Node's Linux watcher tries to watch a missing file with --env-file-if-exists.
if (existsSync('.env')) process.loadEnvFile('.env');
const { host, port } = listenOptions(process.env);
const databaseUrl = storageUrl(process.env, process.argv.includes('--demo'));

const ops = new Operations({
  instance: process.env.INSTANCE_ID,
  level: process.env.LOG_LEVEL ?? 'info',
  token: process.env.METRICS_TOKEN,
});
const proxy = proxySettings(process.env);
const limit = Number(process.env.PG_POOL_MAX ?? 10);
if (!Number.isInteger(limit) || limit < 1 || limit > 100)
  throw new Error('PG_POOL_MAX must be an integer from 1 to 100.');
const store = databaseUrl
  ? new PostgresStore(databaseUrl, ops, limit)
  : new MemoryStore(demoRevision());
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
    console.error(
      'The API could not listen. Check HOST and PORT and stop other listeners using the same port.',
    );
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
  console.error(
    databaseUrl
      ? 'Unable to initialize PostgreSQL. Check DATABASE_URL, connectivity and permissions. Verify the migration ledger with npm run db:verify.'
      : 'Could not initialize the in-memory demo. Check the synthetic seed and account configuration.',
  );
  await store.close();
  process.exitCode = 1;
}
