# Developing ConfigHub

[Project home](../README.md) · [API reference](API-REFERENCE.md) · [SDK examples](../src/client/README.md) · [HTTPS guide](DEPLOYMENT-GUIDE.md)

## Run the demo

Use Node 24 (see [.nvmrc](../.nvmrc)) and npm. Check `node -v` and `npm -v`. Node below 22.12 fails the engine requirement. If npm reports EBADENGINE or EBADDEVENGINES, switch runtimes, reopen the terminal and run `npm ci` again. Run these commands from the project root in PowerShell or a POSIX shell.

```sh
npm ci
npm run demo
```

Open [the console](http://127.0.0.1:5173/) and check [API health](http://127.0.0.1:4000/api/health). No database or environment file is required. Demo mode ignores `DATABASE_URL` and resets to version 1 when the API restarts. Stop with Ctrl+C.

### Demo walkthrough

The development-only in-memory server creates the following synthetic users with the shared password `ConfigHub-demo!`. Direct PostgreSQL migrations create **no default accounts**. The separate Docker initialization job uses a generated password.

| Username | Access |
| --- | --- |
| `admin` | Platform administrator for the whole tree, access management, audit and rollback |
| `editor` | Editor for Northstar, including Development (`blr`), Staging (`ns-stage`) and Production (`mum`) |
| `viewer` | Read-only access to Northstar |
| `horizon` | Editor for Horizon and its Development, Staging and Production tenants |

The demo uses a synthetic booking business with two organizations and three environments under each. Trace `booking.cutoffMinutes` to see the nearest override, filter for `boolean` settings and compare the waitlist flag in Staging and Production. Development sets retries to zero. The maintenance message defaults to an empty string.

1. Sign in as `editor` and select Northstar. Edit `booking.cutoffMinutes` from 45 to 51, save to the draft, then **Validate and preview**. Inspect the protected Development override, give a reason and publish. Production inherits 51. Development keeps its local 30.
2. Sign out. As `viewer`, check Production and open History. You can inspect scoped versions without access to editing or global rollback.
3. As `horizon`, check that Production still uses 60 and the local version remains 1. To see live updates, use independent browser profiles for different accounts. Tabs in one profile share a cookie.
4. As `admin`, inspect **Access** for users, grants, credentials and audit records. Adding a tenant directly under Global creates an organization. Use only fictional data and disposable credentials.
5. Try **Live clients** to compare simulated caches. The console itself uses authenticated server-sent events. A structural rollback may revoke affected assignments. See the [security policy](SECURITY-DESIGN.md).

### Review a concurrent edit and restore it

1. Sign in as `admin` and open the console in a second tab in the same browser. Start from a fresh demo. In tab A, edit Northstar's `booking.cutoffMinutes` to 55 and save to the draft. Preview the change.
2. In tab B, change that same value to 50, save it to a draft, preview it, enter a reason and publish. Tab A flags its original v1 as stale.
3. In tab A choose **Check conflicts**. Compare base 45, latest 50 and proposed 55. Choose **Keep proposed change** and **Rebase and preview**. You can also accept the latest value or drop an operation.
4. Choose **Continue editing in Settings**, set `booking.enabled` to false and save to the draft. Edit or remove individual entries as needed. Preview both operations, supply a reason and publish them as one revision.
5. In **History** choose **From** on v1 and **To** on v3, then **Compare revisions**. Use **View** to inspect each tenant's historical effective values. **Preview restore** on v1 shows the impact against v3. Provide a reason and check the confirmation box to create v4. The original revisions remain available.

Drafts live in one browser tab. Closing the draft panel keeps its operations. Discarding, signing out, losing access or reloading can lose the draft. **+ Override** can target tenants and keys created earlier in the same batch. Administrators can use the **Edit definition** button to revise defaults, descriptions and numeric bounds. All surviving overrides must be valid at that step. Type conversion and direct definition removal are unsupported.

## Run the HTTPS deployment

Install Docker with Linux containers and a recent Compose plugin. From the project root run the following. Generate the private environment file only once.

```sh
npm ci
npm run deploy:env -- --demo
npm run deploy:up
```

Follow the [local CA instructions](DEPLOYMENT-GUIDE.md#https-trust) before opening [the HTTPS console](https://localhost:8443). Use `admin` and the generated `INITIAL_PASSWORD` from `.env.deploy`. Omit `--demo` when generating the file to provision only the administrator on a fresh database.

Caddy routes to two non-root Node processes sharing a private PostgreSQL instance. The [walkthrough](DEPLOYMENT-GUIDE.md#short-demonstration) covers a conflict, a multi-change publish, SDK updates, history, isolation, metrics and restart. `npm run deploy:down` retains history and CA volumes. Keep generated files private. This single-host installation has no automatic failover for PostgreSQL or the proxy.

## Commands

| Command | Behavior |
| --- | --- |
| `npm run demo` | Start Vite and a forced in-memory API |
| `npm run dev` | Start Vite and watch the API source, using PostgreSQL if configured |
| `npm run server` | Run only the API from TypeScript |
| `npm run db:migrate` | Initialize or upgrade the selected database and verify the result |
| `npm run admin:bootstrap` | Create the first PostgreSQL administrator explicitly, once, on loopback |
| `npm run db:verify` | Check the ledger, current state, head snapshot and retained legacy revisions without writes |
| `npm run db:verify-archive` | Verify the migration ledger, live state and every stored snapshot on a quiescent database |
| `npm run deploy:smoke` | Build and check a fresh isolated two-app HTTPS deployment, then remove its volumes |
| `npm run deploy:faults` | Also pause an instance and interrupt the disposable database |
| `npm run ops:load` | Exercise mixed workloads and write measurements to `.local-ops/load.json` |
| `npm run ops:faults` | Run the two-process PostgreSQL, client failure and shutdown drill |
| `npm run ops:recovery` | Create, back up, restore and quarantine a test fixture in two new databases |
| `npm run history:measure` | Compare full, incremental and checkpoint history. Set `TEST_DATABASE_URL` for temporary JSONB storage and readback measurements |
| `npm run db:explain` | Run representative query plans against a disposable test database |
| `npm run typecheck` | Check server, SDK, frontend, tests and tool configuration with strict TypeScript |
| `npm test` | Run Vitest and Supertest. The database cases require `TEST_DATABASE_URL` |
| `npm run test:browser` | After building, test a fresh compiled demo using installed Edge on Windows or Chrome on Linux |
| `npm run build` | Type-check, build the SDK, compile the Node server and produce the optimized React build |
| `npm run build:sdk` | Emit the standalone Node library and declarations to `src/client/dist` |
| `npm run sdk:pack-test` | Pack locally, install offline in the booking example and type-check the installed consumer |
| `npm run sdk:demo` | Run the package check and an authenticated live booking, outage and revocation walkthrough |
| `npm run sdk:measure` | Measure authenticated HTTP body sizes, request counts and local timings on synthetic data |
| `npm start` | Serve the compiled API and UI together at [port 4000](http://127.0.0.1:4000/) by default |

Run `npm run build` first for the `ops:*` commands. They require a dedicated disposable loopback `TEST_DATABASE_URL`. Recovery additionally needs `CREATEDB` and PostgreSQL client tools. Read the [isolation and recovery requirements](OPERATIONS-RUNBOOK.md#repeat-the-isolated-exercises).

For a local production-build smoke test, run `npm run build` then `npm start`. The server runs emitted JavaScript and serves only `dist/web` as static content. Leave `NODE_ENV` unset for a database-free smoke test.

## Environment and PostgreSQL

Copy [.env.example](../.env.example) to `.env` in the project root if needed. PowerShell users can run `Copy-Item .env.example .env` and POSIX users can run `cp .env.example .env`. Keep any existing file. Process variables take precedence.

| Variable | Default | Purpose |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | API bind address. Direct mode accepts loopback only. Container mode requires explicit HTTPS proxy configuration |
| `PORT` | `4000` | API port, 1–65535. Vite proxies `/api` there. Reserve 5173 for Vite |
| `DATABASE_URL` | unset | PostgreSQL connection URL for the app. If absent, revisions live in memory |
| `POSTGRES_PORT` | `5432` | Compose host port. Use the same port in local database URLs |
| `POSTGRES_PASSWORD` | unset | Required to initialize the Compose development database |
| `TEST_DATABASE_URL` | unset | Optional disposable database for integration tests. Set in the test process environment |
| `NODE_ENV` | unset | `production` rejects in-memory storage. Browser login in production mode requires HTTPS and Secure cookies |

See [deployment variables](DEPLOYMENT-GUIDE.md#deployment-variables) for log level, instance ID, pool limit, protected metrics and explicit proxy configuration. Keep the development `.env` and deployment `.env.deploy` separate.

For local persistence, choose a unique development password. In `.env`, set `POSTGRES_PASSWORD` and use the same password, URL-encoded, in `DATABASE_URL=postgresql://confighub:URL_ENCODED_PASSWORD@127.0.0.1:5432/confighub`. If another local PostgreSQL server already occupies port 5432, set `POSTGRES_PORT=15432` and change the port in `DATABASE_URL` to 15432. Never put credentials in the frontend or commit the file.

### Fresh database or upgrade

**Before upgrading, stop all old servers and back up the database.** Direct PostgreSQL startup applies pending migrations by default. `MIGRATE_ON_START=false` requires prior initialization. The HTTPS stack has a dedicated migration job. The upgrade keeps `config_revision` for verification and makes it read-only. Migration 002 adds security tables, preserves previous revisions and starts with no grants. Review existing global definitions and root branches before granting access. Read the [migration and recovery procedure](DATABASE-DESIGN.md#migration-and-recovery) first.

For a new local PostgreSQL 16 instance, use the Compose command below. Skip the first command if using an existing database. Run all commands from the repository root.

```sh
docker compose up -d --wait postgres
npm run db:migrate
npm run db:verify
```

The migration commands require `DATABASE_URL`. Fresh initialization creates the relational tables and v1. On upgrade the commands report the active version and the last imported legacy version. A second run checks the migration ledger and leaves committed data intact. If validation fails, keep the original database and inspect the failure before retrying.

Compose binds to loopback and uses a named volume. Stop with `docker compose down` to retain it. For a compiled installation, ship the repository's `migrations/` directory alongside `dist/` and the runtime dependencies. The compiled commands are `node dist/persistence/cli.js migrate` and `node dist/persistence/cli.js verify`.

### First PostgreSQL administrator

After migration, choose a new login and a unique password of 12–256 characters. Use a local `DATABASE_URL` with no query parameters. Pass `CONFIGHUB_ADMIN` and `CONFIGHUB_ADMIN_PASSWORD` only to the one-time command. Never commit them. For example, in PowerShell 7 use the following.

```powershell
$env:CONFIGHUB_ADMIN = 'operator'
$env:CONFIGHUB_ADMIN_PASSWORD = Read-Host 'Initial password' -MaskInput
try { npm run admin:bootstrap } finally {
  Remove-Item Env:CONFIGHUB_ADMIN_PASSWORD
  Remove-Item Env:CONFIGHUB_ADMIN
}
npm run dev
```

In Bash use a subshell so the variables do not persist in the parent shell.

```bash
(
  export CONFIGHUB_ADMIN=operator
  read -rs -p 'Initial password ' CONFIGHUB_ADMIN_PASSWORD
  export CONFIGHUB_ADMIN_PASSWORD
  npm run admin:bootstrap
)
npm run dev
```

The compiled equivalent is `node dist/persistence/cli.js bootstrap`. Bootstrap refuses to run once an identity exists. For subsequent launches use `npm run dev`. A newly provisioned user can sign in but has no configuration rights until assigned a grant. Replacing a grant revokes existing sessions. A disabled account loses its grant. The browser development proxy preserves the incoming host for origin checks.

### Integration tests and query plans

Use a separate disposable UTF-8 PostgreSQL database with permission to create schemas. Integration tests use isolated schemas and independent pools. The plan script creates a synthetic workspace in a transaction and rolls it back. Both commands read `TEST_DATABASE_URL` from the process environment and never fall back to the application URL.

```powershell
$env:TEST_DATABASE_URL = 'postgresql://USER:PASSWORD@127.0.0.1:5432/TEST_DATABASE'
npm test
npm run db:explain
```

```sh
export TEST_DATABASE_URL='postgresql://USER:PASSWORD@127.0.0.1:5432/TEST_DATABASE'
npm test
npm run db:explain
```


## Browser regression

Run `npm run build` and `npm run test:browser`. Install desktop Chrome or Edge first. `playwright-core` does not download browsers. To choose a different installed channel set `$env:BROWSER_CHANNEL='chrome'` in PowerShell or prefix the command with `BROWSER_CHANNEL=msedge` in a POSIX shell. The script starts its own loopback API on a temporary port, signs in with synthetic users and closes the process. Add `-- --screenshots` only to intentionally replace the seven images in `docs/screenshots`.

## Live booking service

Run `npm run sdk:demo` from the repository root after `npm ci`. It packs the private ESM library, installs the tarball into [a separate booking app](../examples/booking/index.mjs) and launches an isolated loopback server. It creates a temporary administrator, signs in and issues an exact-tenant credential. The same consumer process accepts a booking 50 minutes ahead, rejects it when a parent raises the cutoff, blocks during an outage, recovers on restart and blocks after revocation. It uses synthetic data, requires no database and prints no credentials.

To connect the example to your own running preview, run `npm run sdk:pack-test`. Sign in as an administrator, open **Access**, select `mum` and issue a disposable credential. Set `CONFIGHUB_API_KEY` in the example process environment only. Optional variables are `CONFIGHUB_URL` (default `http://127.0.0.1:4000`) and `CONFIGHUB_TENANT` (default `mum`). Run `npm --prefix examples/booking start`. Edit Northstar's cutoff and then revoke the credential under **Access**. Stop with Ctrl+C. Keep credentials out of browser bundles, logs and URLs.


## Troubleshooting

- A refused listener usually means another server owns 4000 or 5173. Stop that process or choose a free API `PORT` before starting both listeners.
- If PostgreSQL fails to initialize, check the host and port, URL encoding, database ownership and server reachability. Use `npm run db:verify` to inspect an initialized database. Back up an existing database before applying pending migrations. Keep passwords out of diagnostics.
- With no `TEST_DATABASE_URL`, Vitest skips database cases. A fresh direct migration uses the original five-tenant catalog with no users. The richer nine-tenant environment is for memory and fresh Docker demo installs. Switching launch flags will never replace existing history.
- A 429 response asks the caller to wait 60 seconds. Multiple tabs share a cookie. Use a separate profile to compare different roles and sign in again after changing a grant.
