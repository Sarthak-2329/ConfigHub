import { verifyArchive, quarantine } from './recovery.js';
import { bootstrap } from '../application/identity.js';
import { existsSync } from 'node:fs';
import { PostgresStore } from './postgres.js';

if (existsSync('.env')) process.loadEnvFile('.env');
if (!process.env.DATABASE_URL)
  throw new Error('Set DATABASE_URL to the target PostgreSQL database.');
const action = process.argv[2];
if (!['migrate', 'verify', 'bootstrap', 'verify-archive', 'quarantine'].includes(action))
  throw Error('Unknown database action');
if (action === 'bootstrap') {
  const url = new URL(process.env.DATABASE_URL);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.search)
    throw new Error('Bootstrap requires a local database URL without connection overrides');
}
const store = new PostgresStore(process.env.DATABASE_URL);
try {
  if (action === 'migrate') await store.init();
  console.log('ConfigHub database verified', await store.verify());
  if (action === 'verify-archive' || action === 'quarantine')
    console.log('Archive checked', await verifyArchive(process.env.DATABASE_URL));
  if (action === 'quarantine') {
    await quarantine(
      process.env.DATABASE_URL,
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
} finally {
  await store.close();
}
