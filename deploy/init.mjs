// Runs only in the one-shot, privileged Compose initialization job.
import { demoRevision } from '../dist/application/demo.js';
import { Client } from 'pg';
import { PostgresStore } from '../dist/persistence/postgres.js';
import { bootstrap, demoAccounts } from '../dist/application/identity.js';

const { POSTGRES_PASSWORD, RUNTIME_PASSWORD, INITIAL_PASSWORD, SEED_DEMO } = process.env;
if (
  ![POSTGRES_PASSWORD, RUNTIME_PASSWORD, INITIAL_PASSWORD].every((v) =>
    /^[A-Za-z0-9_-]{32,128}$/.test(v ?? ''),
  )
)
  throw new Error('Generate deployment secrets first');
const connectionString = 'postgresql://postgres:' + POSTGRES_PASSWORD + '@postgres:5432/confighub';
const db = new Client({ connectionString });
const store = new PostgresStore(connectionString);
try {
  await db.connect();
  await store.init(SEED_DEMO === 'true' ? demoRevision : undefined);
  await store.verify();
  await db.query('BEGIN');
  const role = await db.query("SELECT 1 FROM pg_roles WHERE rolname='confighub_app'");
  if (!role.rowCount)
    await db.query('CREATE ROLE confighub_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE');
  // Password alphabet is restricted above. PostgreSQL role DDL does not accept bind parameters.
  await db.query("ALTER ROLE confighub_app PASSWORD '" + RUNTIME_PASSWORD + "'");
  await db.query(`REVOKE CREATE ON SCHEMA public FROM PUBLIC;
    GRANT USAGE ON SCHEMA public TO confighub_app;
    GRANT SELECT ON ALL TABLES IN SCHEMA public TO confighub_app;
    GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO confighub_app;
    GRANT UPDATE ON config_head TO confighub_app;
    GRANT INSERT ON config_history,config_audit,config_scope,config_scope_revision TO confighub_app;
    GRANT INSERT,UPDATE ON config_identity,config_organization,config_credential,config_binding,config_grant TO confighub_app;
    GRANT INSERT,DELETE ON config_definition,config_tenant TO confighub_app;
    -- FOR SHARE in config_check_override requires an UPDATE privilege. The immutable trigger still rejects UPDATE.
    GRANT UPDATE(key) ON config_definition TO confighub_app;
    GRANT INSERT,UPDATE,DELETE ON config_override TO confighub_app`);
  await db.query('COMMIT');
  if (!(await db.query('SELECT 1 FROM config_identity LIMIT 1')).rowCount) {
    if (SEED_DEMO === 'true') await demoAccounts(store, INITIAL_PASSWORD);
    else
      await bootstrap(store, {
        login: 'admin',
        display: 'Administrator',
        password: INITIAL_PASSWORD,
      });
  }
  console.log('Schema verified and access initialized');
} catch {
  console.error('Initialization failed. Check database, migration ledger and deployment secrets.');
  process.exitCode = 1;
} finally {
  await db.end();
  await store.close();
}
