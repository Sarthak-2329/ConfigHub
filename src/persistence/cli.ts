import { existsSync } from 'node:fs';
import { PostgresStore } from './postgres.js';

if (existsSync('.env')) process.loadEnvFile('.env');
if (!process.env.DATABASE_URL)
  throw new Error('Set DATABASE_URL to the target PostgreSQL database.');
const action = process.argv[2];
if (action !== 'migrate' && action !== 'verify') throw new Error('Choose migrate or verify.');
const store = new PostgresStore(process.env.DATABASE_URL);
try {
  if (action === 'migrate') await store.init();
  console.log('ConfigHub database verified', await store.verify());
} finally {
  await store.close();
}
