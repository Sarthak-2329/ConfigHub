import { bootstrap } from '../application/identity.js';
import { existsSync } from 'node:fs';
import { PostgresStore } from './postgres.js';

if (existsSync('.env')) process.loadEnvFile('.env');
if (!process.env.DATABASE_URL)
  throw new Error('Set DATABASE_URL to the target PostgreSQL database.');
const action = process.argv[2];
if (action !== 'migrate' && action !== 'verify' && action !== 'bootstrap')
  throw new Error('Choose migrate, verify or bootstrap.');
if (action === 'bootstrap') {
  const url = new URL(process.env.DATABASE_URL);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.search)
    throw new Error('Bootstrap requires a local database URL without connection overrides');
}
const store = new PostgresStore(process.env.DATABASE_URL);
try {
  if (action === 'migrate') await store.init();
  console.log('ConfigHub database verified', await store.verify());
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
