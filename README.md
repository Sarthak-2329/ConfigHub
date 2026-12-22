# ConfigHub

ConfigHub is a local configuration management platform for tenant hierarchies. Define a typed setting once, override it on a branch, and see which value each tenant inherits. Every accepted batch produces one numbered revision that can be inspected or restored.

[Project overview and diagrams](docs/PROJECT-OVERVIEW.md) · [Deployment guide](docs/DEPLOYMENT-GUIDE.md) · [Operations runbook](docs/OPERATIONS-RUNBOOK.md) · [Benchmarks](docs/PERFORMANCE-REPORT.md) · [Final validation](docs/PHASE-06-REPORT.md)

**Local reference implementation.** Browser users sign in with a server-side session. Machine clients use separate scoped credentials. Keep development listeners on loopback. The separate HTTPS deployment publishes only its loopback proxy. Use synthetic, non-sensitive settings only. ConfigHub does not provide secrets management.

## Choose a starting point

| Goal | What to run |
| --- | --- |
| Inspect inheritance and review a conflict | [Development demo](#run-the-demo) with no database |
| See a separate service change a booking decision | `npm ci` then `npm run sdk:demo` |
| Demonstrate shared state, HTTPS, SSE and restart | [Two-instance deployment](#run-the-https-deployment) |
| Review the engineering evidence | [Phase 6 report](docs/PHASE-06-REPORT.md) and [raw runs](docs/evidence/) |

The final local suite passed 177 tests across 21 files with PostgreSQL. A separate mixed workload covered 15, 105 and 405 tenants on one and two processes. See the [measurement conditions](docs/PERFORMANCE-REPORT.md) before interpreting the results.

## Run the demo

Use Node.js 22.12 or later and npm. Run these commands from the project root in PowerShell or a POSIX shell.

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
| `editor` | Editor for Northstar, including Development (`blr`) and Production (`mum`) |
| `viewer` | Read-only access to Northstar |
| `horizon` | Editor for Horizon and its Development and Production tenants |

1. Sign in as `editor` and select Northstar. Edit `booking.cutoffMinutes` from 45 to 51, save to the draft, then **Validate and preview**. Inspect the protected Development override, give a reason and publish. Production inherits 51. Development keeps its local 30.
2. Sign out. As `viewer`, check Production and open History. You can inspect scoped versions without access to editing or global rollback.
3. As `horizon`, check that Production still uses 60 and the local version remains 1. To see live updates, use independent browser profiles for different accounts. Tabs in one profile share a cookie.
4. As `admin`, inspect **Access** for users, grants, credentials and audit records. Adding a tenant directly under Global creates an organization. Use only fictional data and disposable credentials.
5. Try **Live clients** to compare simulated caches. The console itself uses authenticated server-sent events. A structural rollback may revoke affected assignments. See the [security policy](docs/SECURITY-DESIGN.md).

### Review a concurrent edit and restore it

1. Sign in as `admin` and open the console in a second tab in the same browser. Start from a fresh demo. In tab A, edit Northstar's `booking.cutoffMinutes` to 55 and save to the draft. Preview the change.
2. In tab B, change that same value to 50, save it to a draft, preview it, enter a reason and publish. Tab A flags its original v1 as stale.
3. In tab A choose **Check conflicts**. Compare base 45, latest 50 and proposed 55. Choose **Keep proposed change** and **Rebase and preview**. You can also accept the latest value or drop an operation.
4. Choose **Continue editing in Settings**, set `booking.enabled` to false and save to the draft. Edit or remove individual entries as needed. Preview both operations, supply a reason and publish them as one revision.
5. In **History** choose **From** on v1 and **To** on v3, then **Compare revisions**. Use **View** to inspect each tenant's historical effective values. **Preview restore** on v1 shows the impact against v3. Provide a reason and check the confirmation box to create v4. The original revisions remain available.

Drafts live in one browser tab. Closing the draft panel keeps its operations. Discarding, signing out, losing access or reloading can lose the draft. **+ Override** can target tenants and keys created earlier in the same batch. Administrators can use **Definition** to revise defaults, descriptions and numeric bounds. All surviving overrides must be valid at that step. Type conversion and direct definition removal are unsupported.

## Run the HTTPS deployment

Install Docker with Linux containers and a recent Compose plugin. From the project root run the following. Generate the private environment file only once.

```sh
npm ci
npm run deploy:env -- --demo
npm run deploy:up
```

Follow the [local CA instructions](docs/DEPLOYMENT-GUIDE.md#https-trust) before opening [the HTTPS console](https://localhost:8443). Use `admin` and the generated `INITIAL_PASSWORD` from `.env.deploy`. Omit `--demo` when generating the file to provision only the administrator on a fresh database.

Caddy routes to two non-root Node processes sharing a private PostgreSQL instance. The [walkthrough](docs/DEPLOYMENT-GUIDE.md#short-demonstration) covers a conflict, a multi-change publish, SDK updates, history, isolation, metrics and restart. `npm run deploy:down` retains history and CA volumes. Keep generated files private. This single-host installation has no automatic failover for PostgreSQL or the proxy.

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
| `npm run build` | Type-check, build the SDK, compile the Node server and produce the optimized React build |
| `npm run build:sdk` | Emit the standalone Node library and declarations to `src/client/dist` |
| `npm run sdk:pack-test` | Pack locally, install offline in the booking example and type-check the installed consumer |
| `npm run sdk:demo` | Run the package check and an authenticated live booking, outage and revocation walkthrough |
| `npm run sdk:measure` | Measure authenticated HTTP body sizes, request counts and local timings on synthetic data |
| `npm start` | Serve the compiled API and UI together at [port 4000](http://127.0.0.1:4000/) by default |

Run `npm run build` first for the `ops:*` commands. They require a dedicated disposable loopback `TEST_DATABASE_URL`. Recovery additionally needs `CREATEDB` and PostgreSQL client tools. Read the [isolation and recovery requirements](docs/OPERATIONS-RUNBOOK.md#repeat-the-isolated-exercises).

For a local production-build smoke test, run `npm run build` then `npm start`. The server runs emitted JavaScript and serves only `dist/web` as static content. Leave `NODE_ENV` unset for a database-free smoke test.

## Environment and PostgreSQL

Copy [.env.example](.env.example) to `.env` in the project root if needed. PowerShell users can run `Copy-Item .env.example .env` and POSIX users can run `cp .env.example .env`. Keep any existing file. Process variables take precedence.

| Variable | Default | Purpose |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | API bind address. Direct mode accepts loopback only. Container mode requires explicit HTTPS proxy configuration |
| `PORT` | `4000` | API port, 1–65535. Vite proxies `/api` there. Reserve 5173 for Vite |
| `DATABASE_URL` | unset | PostgreSQL connection URL for the app. If absent, revisions live in memory |
| `POSTGRES_PORT` | `5432` | Compose host port. Use the same port in local database URLs |
| `POSTGRES_PASSWORD` | unset | Required to initialize the Compose development database |
| `TEST_DATABASE_URL` | unset | Optional disposable database for integration tests. Set in the test process environment |
| `NODE_ENV` | unset | `production` rejects in-memory storage. Browser login in production mode requires HTTPS and Secure cookies |

See [deployment variables](docs/DEPLOYMENT-GUIDE.md#deployment-variables) for log level, instance ID, pool limit, protected metrics and explicit proxy configuration. Keep the development `.env` and deployment `.env.deploy` separate.

For local persistence, choose a unique development password. In `.env`, set `POSTGRES_PASSWORD` and use the same password, URL-encoded, in `DATABASE_URL=postgresql://confighub:URL_ENCODED_PASSWORD@127.0.0.1:5432/confighub`. If another local PostgreSQL server already occupies port 5432, set `POSTGRES_PORT=15432` and change the port in `DATABASE_URL` to 15432. Never put credentials in the frontend or commit the file.

### Fresh database or upgrade

**Before upgrading, stop all old servers and back up the database.** Direct PostgreSQL startup applies pending migrations by default. `MIGRATE_ON_START=false` requires prior initialization. The HTTPS stack has a dedicated migration job. The upgrade keeps `config_revision` for verification and makes it read-only. Migration 002 adds security tables, preserves previous revisions and starts with no grants. Review existing global definitions and root branches before granting access. Read the [migration and recovery procedure](docs/DATABASE-DESIGN.md#migration-and-recovery) first.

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

## HTTP contract

See the [complete access matrix](docs/SECURITY-DESIGN.md#access-matrix). Only health and login are public API operations. Direct operational endpoints `/readyz`, `/livez` and token-protected `/metrics` are blocked at the deployment proxy. For browser login POST JSON containing `login` and `password` to `/api/login` with `X-ConfigHub: 1`. Send the returned HttpOnly cookie on subsequent requests. Read `csrf` from `/api/me` and supply `X-CSRF-Token` on every authenticated POST, including `/api/logout` with `{}`. Browser clients must use the same origin. Machine credentials use `Authorization: Bearer <token>` without a cookie.

| Method | Path | Successful result |
| --- | --- | --- |
| GET | `/api/health` | Status and demo flag, no version |
| GET | `/api/snapshot` | Full admin snapshot or scoped forest with resolved settings |
| GET | `/api/tenants` | Current version and ordered tenants |
| GET | `/api/definitions` | Current version and ordered setting definitions |
| GET | `/api/tenants/:id/overrides` | Current version and explicit assignments at this tenant only |
| GET | `/api/tenants/:id/effective` | Version and settings with source and inheritance flags |
| GET | `/api/history` | Keyset page with `items` and `nextCursor`. Supports `limit` (1–50), `through`, `cursor` and administrator-only `action=publish` or `action=rollback` |
| GET | `/api/revisions` | Compatibility array of the newest 20 visible revisions. Supplying page parameters returns the paginated shape |
| GET | `/api/revisions/compare?from=1&to=2` | Scoped structural and effective diff. Omit `to` for the current view |
| GET | `/api/revisions/:version` | One authorized view of a revision |
| POST | `/api/changes/preview` | Validate the ordered batch and return its authorized impact and review token |
| POST | `/api/changes/rebase` | Classify conflicts against the latest permitted state without writing |
| POST | `/api/changes/publish` | Require the token, revalidate under lock and return 201 on commit |
| POST | `/api/changes` | Existing direct batch endpoint. A supplied token is checked. Definition revisions always require one |
| POST | `/api/rollback/:version/preview` | Review an earlier version against the current head and ownership |
| POST | `/api/rollback/:version` | Require preview token, reason and `confirmed: true`. Create a successor and return 201 |
| GET | `/api/sdk/v1/tenants/:id/snapshot` | SDK credential only. 200 with typed effective settings and ETag or 304 after authorization |
| GET | `/api/stream` | SSE hints for the caller’s view |

Each list response contains `version` and one array named `tenants`, `definitions` or `overrides`. A tenant with no local overrides returns an empty array. An unknown tenant returns 404. A single response reflects one committed version. For related reads across endpoints, check the versions or use one `/api/snapshot` response.

Administrators see the global numeric version. Scoped users and legacy machine clients see grant-local numbers. The v1 SDK reads an opaque string. A write must use the version observed by that caller. Only administrators can publish structural changes or roll back. Authentication failures return 401, access failures 403 and login throttling 429.

Send JSON with `Content-Type: application/json`. For example, as a platform administrator on a fresh workspace, POST this batch to `/api/changes`.

```json
{
  "expectedVersion": 1,
  "reason": "Align the child with the new Northstar cutoff",
  "changes": [
    { "kind": "set", "tenantId": "northstar", "key": "booking.cutoffMinutes", "value": 55 },
    { "kind": "unset", "tenantId": "blr", "key": "booking.cutoffMinutes" }
  ]
}
```

For a reviewed write, POST the same `expectedVersion` and `changes` without the reason to `/api/changes/preview`. Include the returned `previewToken` and a reason with those same operations at `/api/changes/publish`. A conflict requires a new review. The console uses this workflow.

To undo the example batch, POST `{"expectedVersion":2}` to `/api/rollback/1/preview`. Review the response and send `{"expectedVersion":2,"reason":"Restore original cutoffs","confirmed":true,"previewToken":"<returned token>"}` to `/api/rollback/1`. The result has `version: 3` and `parentVersion: 2`. An active tenant identity or type conflict rejects the restore.

- A request may contain 1–100 ordered changes and a nonblank reason of up to 300 characters. The JSON body limit is 256 KiB. Unknown fields are rejected.
- The other change kinds are `{"kind":"tenant","tenant":{"id":"pune","name":"Pune","parentId":"northstar"}}` and `{"kind":"definition","definition":{"key":"limit","type":"number","description":"Quota","defaultValue":5,"min":0,"max":10}}`.
- Use `kind: "revise"` with a complete same-key, same-type definition for a reviewed catalog update. Constraints are checked against the default and every explicit assignment.
- IDs and keys are case-sensitive, 1–96 ASCII characters, beginning with a letter or digit. Remaining characters may also include `_`, `.` and `-`. Tenant names are nonblank and at most 100 characters. Descriptions are required strings of at most 500 characters.
- Types are `boolean`, `string` and `number`. Strings can be empty and have a 4,000-character limit. Numbers must be finite and meet optional inclusive bounds. Text limits count UTF-16 code units. NUL and lone surrogates are rejected.
- Publication and history versions are positive safe integers. URL versions use decimal digits without leading zeros. The request must name the version originally reviewed.
- Errors have the form `{"message":"…"}`. Expect 400 for invalid input, 404 for missing resources, 409 for duplicate identifiers or version conflicts, 413 for oversized bodies, 415 for unsupported media or encoding, and 500 for unexpected failures. On a conflict, reload and review before retrying.

## Node SDK

Run `npm run sdk:demo` from the repository root after `npm ci`. It packs the private ESM library, installs the tarball into [a separate booking app](examples/booking/index.mjs) and launches an isolated loopback server. It creates a temporary administrator, signs in and issues an exact-tenant credential. The same consumer process accepts a booking 50 minutes ahead, rejects it when a parent raises the cutoff, blocks during an outage, recovers on restart and blocks after revocation. It uses synthetic data, requires no database and prints no credentials.

To connect the example to your own running preview, run `npm run sdk:pack-test`. Sign in as an administrator, open **Access**, select `mum` and issue a disposable credential. Set `CONFIGHUB_API_KEY` in the example process environment only. Optional variables are `CONFIGHUB_URL` (default `http://127.0.0.1:4000`) and `CONFIGHUB_TENANT` (default `mum`). Run `npm --prefix examples/booking start`. Edit Northstar's cutoff and then revoke the credential under **Access**. Stop with Ctrl+C. Keep credentials out of browser bundles, logs and URLs.

To use the library in a separate Node 22.12+ ESM project, install the archive with `npm install /path/to/confighub-sdk-0.4.0.tgz`. The package check writes the archive under `src/client/`.

```ts
import { ConfigHubClient } from '@confighub/sdk';

const apiKey = process.env.CONFIGHUB_API_KEY;
if (!apiKey) throw new Error('Missing SDK credential');
const client = new ConfigHubClient({
  baseUrl: 'http://127.0.0.1:4000', tenantId: 'mum', apiKey,
  onError: error => console.error(error.code)
});
try {
  await client.initialize();
  const view = client.view();
  const enabled = view.get('booking.enabled', 'boolean');
  const cutoff = view.get('booking.cutoffMinutes', 'number');
  console.log(enabled && 50 >= cutoff);
} finally {
  await client.close();
}
```

Keep one client open per scope in a service. Capture a view per operation. Use `onUpdate` for new representations and `status()` for connectivity, age and errors. The default combines bearer-authenticated SSE with conditional polling. A failed network refresh blocks reads by default. A 401 or 403 invalidates all captured getters. Replace the credential and recreate the client. File storage and bounded offline reads are separate opt-ins. Disconnected clients cannot discover revocation immediately. See the [SDK policy](docs/SDK-DESIGN.md) before enabling either.

The original source-only `ConfigClient` and numeric effective-value endpoint remain for existing callers. Use the packaged client for the new freshness and recovery guarantees.

## Further reading

- [Drafts, review tokens, conflicts and safe restoration](docs/CHANGE-MANAGEMENT-DESIGN.md)
- [Phase 5 test results and storage measurements](docs/PHASE-05-REPORT.md)
- [Security design, access matrix and walkthrough](docs/SECURITY-DESIGN.md)
- [Phase 3 implementation and verification](docs/PHASE-03-REPORT.md)
- [Architecture and data flow](docs/ARCHITECTURE.md)
- [Design decisions and trade-offs](docs/DECISIONS.md)
- [Phase 1 audit, verification and limitations](docs/PHASE-01-REPORT.md)
- [Relational database design and recovery](docs/DATABASE-DESIGN.md)
- [Phase 2 audit, tests and measured query plans](docs/PHASE-02-REPORT.md)
- [SDK lifecycle, API and consistency](docs/SDK-DESIGN.md)
- [Phase 4 verification and measurements](docs/PHASE-04-REPORT.md)
- [Completed roadmap and open operational work](docs/ROADMAP.md)
