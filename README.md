# ConfigHub

ConfigHub is a local configuration management platform for tenant hierarchies. Define a typed setting once, override it on a branch, and see which value each tenant inherits. Every accepted batch produces one numbered revision that can be inspected or restored.

**Development only.** The API and console have no authentication or tenant access controls. Anyone who can reach them can read and change the entire workspace, including history. Keep them on loopback and use fictional data only. These restrictions apply to both storage modes.

## Run the demo

Use Node.js 22.12 or later and npm. Run these commands from the project root in PowerShell or a POSIX shell.

```sh
npm ci
npm run demo
```

Open [the console](http://127.0.0.1:5173/) and check [API health](http://127.0.0.1:4000/api/health). No database or environment file is required. Demo mode ignores `DATABASE_URL` and resets to version 1 when the API restarts. Stop with Ctrl+C.

### A five-minute walkthrough

1. Open two tabs. Bangalore has a local `booking.cutoffMinutes` of 30. Mumbai inherits 45 from Northstar. Global uses the definition default of 60.
2. Open the Bangalore cutoff editor in one tab. In the other, change the Northstar cutoff to 55 and enter a reason. The first draft becomes stale. Close it and compare Mumbai (55) with Bangalore (30).
3. In Bangalore choose **Remove override and inherit**. The cutoff becomes 55. An explicit zero would stay zero.
4. Open **History** and restore v1. In this sequence the restore creates v4. The two intermediate revisions remain available.
5. Open **Live clients**, disconnect the simulated Mumbai client, publish a change in the other tab and reconnect. The cards simulate local caches. The console itself receives real server-sent events.

## Commands

| Command | Behavior |
| --- | --- |
| `npm run demo` | Start Vite and a forced in-memory API |
| `npm run dev` | Start Vite and watch the API source, using PostgreSQL if configured |
| `npm run server` | Run only the API from TypeScript |
| `npm run db:migrate` | Initialize or upgrade the selected database and verify the result |
| `npm run db:verify` | Check the ledger, current state, head snapshot and retained legacy revisions without writes |
| `npm run db:explain` | Run representative query plans against a disposable test database |
| `npm run typecheck` | Check server, SDK, frontend, tests and tool configuration with strict TypeScript |
| `npm test` | Run Vitest and Supertest. The database cases require `TEST_DATABASE_URL` |
| `npm run build` | Type-check, compile the Node server and produce the optimized React build |
| `npm start` | Serve the compiled API and UI together at [port 4000](http://127.0.0.1:4000/) by default |

For a local production-build smoke test, run `npm run build` then `npm start`. The server runs emitted JavaScript and serves only `dist/web` as static content. Leave `NODE_ENV` unset for a database-free smoke test.

## Environment and PostgreSQL

Copy [.env.example](.env.example) to `.env` in the project root if needed. PowerShell users can run `Copy-Item .env.example .env` and POSIX users can run `cp .env.example .env`. Keep any existing file. Process variables take precedence.

| Variable | Default | Purpose |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | API bind address. Only this address, `localhost` and `::1` are accepted |
| `PORT` | `4000` | API port, 1–65535. Vite proxies `/api` there. Reserve 5173 for Vite |
| `DATABASE_URL` | unset | PostgreSQL connection URL for the app. If absent, revisions live in memory |
| `POSTGRES_PORT` | `5432` | Compose host port. Use the same port in local database URLs |
| `POSTGRES_PASSWORD` | unset | Required to initialize the Compose development database |
| `TEST_DATABASE_URL` | unset | Optional disposable database for integration tests. Set in the test process environment |
| `NODE_ENV` | unset | `production` rejects in-memory storage. The preview still lacks authentication with PostgreSQL |

For local persistence, choose a unique development password. In `.env`, set `POSTGRES_PASSWORD` and use the same password, URL-encoded, in `DATABASE_URL=postgresql://confighub:URL_ENCODED_PASSWORD@127.0.0.1:5432/confighub`. If another local PostgreSQL server already occupies port 5432, set `POSTGRES_PORT=15432` and change the port in `DATABASE_URL` to 15432. Never put credentials in the frontend or commit the file.

### Fresh database or upgrade

**Before upgrading, stop all old servers and back up the database.** ConfigHub automatically applies pending migrations when it starts with PostgreSQL. The upgrade keeps `config_revision` for verification and makes it read-only. A previous server cannot keep writing alongside Phase 2. Read the [migration and recovery procedure](docs/DATABASE-DESIGN.md#migration-and-recovery) first.

For a new local PostgreSQL 16 instance, use the Compose command below. Skip the first command if using an existing database. Run all commands from the repository root.

```sh
docker compose up -d --wait postgres
npm run db:migrate
npm run db:verify
npm run dev
```

The migration commands require `DATABASE_URL`. Fresh initialization creates the relational tables and v1. On upgrade the commands report the active version and the last imported legacy version. A second run checks the migration ledger and leaves committed data intact. If validation fails, keep the original database and inspect the failure before retrying.

Compose binds to loopback and uses a named volume. Stop with `docker compose down` to retain it. For a compiled installation, ship the repository's `migrations/` directory alongside `dist/` and the runtime dependencies. The compiled commands are `node dist/persistence/cli.js migrate` and `node dist/persistence/cli.js verify`.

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

| Method | Path | Successful result |
| --- | --- | --- |
| GET | `/api/health` | Store status and latest version |
| GET | `/api/snapshot` | Current snapshot of all tenants, definitions and overrides |
| GET | `/api/tenants` | Current version and ordered tenants |
| GET | `/api/definitions` | Current version and ordered setting definitions |
| GET | `/api/tenants/:id/overrides` | Current version and explicit assignments at this tenant only |
| GET | `/api/tenants/:id/effective` | Version and settings with source and inheritance flags |
| GET | `/api/revisions` | Revision metadata, newest first |
| GET | `/api/revisions/:version` | One revision including its snapshot |
| POST | `/api/changes` | 201 and the newly committed revision |
| POST | `/api/rollback/:version` | 201 and a new revision containing the selected earlier state |
| GET | `/api/stream` | SSE version hints, starting with the current head |

Each list response contains `version` and one array named `tenants`, `definitions` or `overrides`. A tenant with no local overrides returns an empty array. An unknown tenant returns 404. A single response reflects one committed version. For related reads across endpoints, check the versions or use one `/api/snapshot` response.

Send JSON with `Content-Type: application/json`. For example, on a fresh workspace, POST this batch to `/api/changes`.

```json
{
  "expectedVersion": 1,
  "reason": "Align Bangalore with the new Northstar cutoff",
  "changes": [
    { "kind": "set", "tenantId": "northstar", "key": "booking.cutoffMinutes", "value": 55 },
    { "kind": "unset", "tenantId": "blr", "key": "booking.cutoffMinutes" }
  ]
}
```

To undo that batch, POST `{"expectedVersion":2,"reason":"Restore original cutoffs"}` to `/api/rollback/1`. The result has `version: 3` and `parentVersion: 2`.

- A request may contain 1–100 ordered changes and a nonblank reason of up to 300 characters. The JSON body limit is 256 KiB. Unknown fields are rejected.
- The other change kinds are `{"kind":"tenant","tenant":{"id":"pune","name":"Pune","parentId":"northstar"}}` and `{"kind":"definition","definition":{"key":"limit","type":"number","description":"Quota","defaultValue":5,"min":0,"max":10}}`.
- IDs and keys are case-sensitive, 1–96 ASCII characters, beginning with a letter or digit. Remaining characters may also include `_`, `.` and `-`. Tenant names are nonblank and at most 100 characters. Descriptions are required strings of at most 500 characters.
- Types are `boolean`, `string` and `number`. Strings can be empty and have a 4,000-character limit. Numbers must be finite and meet optional inclusive bounds. Text limits count UTF-16 code units. NUL and lone surrogates are rejected.
- Versions are positive safe integers. URL versions use decimal digits without leading zeros. The request must name the version originally reviewed.
- Errors have the form `{"message":"…"}`. Expect 400 for invalid input, 404 for missing resources, 409 for duplicate identifiers or version conflicts, 413 for oversized bodies, 415 for unsupported media or encoding, and 500 for unexpected failures. On a conflict, reload and review before retrying.

## Source SDK

```ts
import { ConfigClient } from './src/client/config-client';

const client = new ConfigClient('http://127.0.0.1:4000', 'mum');
try {
  await client.sync();
  const view = client.view();
  console.log(view.version, view.get('booking.enabled'), view.get('booking.cutoffMinutes'));
} finally {
  client.close();
}
```

For a long-running process, `startPolling(3000)` syncs immediately and schedules refreshes. Capture one view per unit of work. An older view keeps its original values. Call `close()` during shutdown. See [architecture](docs/ARCHITECTURE.md) for failure and reconnect behavior.

## Further reading

- [Architecture and data flow](docs/ARCHITECTURE.md)
- [Design decisions and trade-offs](docs/DECISIONS.md)
- [Phase 1 audit, verification and limitations](docs/PHASE-01-REPORT.md)
- [Relational database design and recovery](docs/DATABASE-DESIGN.md)
- [Phase 2 audit, tests and measured query plans](docs/PHASE-02-REPORT.md)
- [Roadmap and Phase 3 prerequisites](docs/ROADMAP.md)
