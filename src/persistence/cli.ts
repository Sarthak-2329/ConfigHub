import { verifyArchive, quarantine } from './recovery.js';
import { bootstrap } from '../application/identity.js';
import { existsSync } from 'node:fs';
import { checkedDatabaseUrl } from './connection.js';
import { PostgresStore } from './postgres.js';

if (existsSync('.env')) process.loadEnvFile('.env');
const connection = checkedDatabaseUrl(process.env.DATABASE_URL);
const action = process.argv[2];
if (!['migrate', 'verify', 'bootstrap', 'verify-archive', 'quarantine'].includes(action))
  throw Error('Unknown database action');
if (action === 'bootstrap') {
  if (!process.env.CONFIGHUB_ADMIN || !process.env.CONFIGHUB_ADMIN_PASSWORD)
    throw new Error('Set CONFIGHUB_ADMIN and CONFIGHUB_ADMIN_PASSWORD for this one-time command.');
  const url = new URL(connection);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.search)
    throw new Error('Bootstrap requires a local database URL without connection overrides');
}
const store = new PostgresStore(connection);
try {
  if (action === 'migrate') await store.init();
  console.log('ConfigHub database verified', await store.verify());
  if (action === 'verify-archive' || action === 'quarantine')
    console.log('Archive checked', await verifyArchive(connection));
  if (action === 'quarantine') {
    await quarantine(
      connection,
      process.env.RECOVERY_CONFIRM,
      process.env.CONFIGHUB_ADMIN,
      process.env.CONFIGHUB_ADMIN_PASSWORD,
    );
    console.log('Recovery access reset. Keep traffic fenced pending reconciliation.');
  }
  if (action === 'bootstrap') {
    await bootstrap(store, {
      login: process.env.CONFIGHUB_ADMIN,
      display: process.env.CONFIGHUB_ADMIN,
      password: process.env.CONFIGHUB_ADMIN_PASSWORD,
    });
    console.log('Created administrator');
  }
} catch (error) {
  if (!(error instanceof Error && 'code' in error)) throw error;
  // Connection/driver errors can include credentials or database contents.
  console.error(
    'PostgreSQL operation failed. Check DATABASE_URL, server reachability, schema permissions and migration status.',
  );
  process.exitCode = 1;
} finally {
  await store.close();
}
