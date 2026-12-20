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
| `npm run typecheck` | Check server, SDK, frontend, tests and tool configuration with strict TypeScript |
| `npm test` | Run Vitest and Supertest. The database case requires `TEST_DATABASE_URL` |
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

```sh
docker compose up -d --wait postgres
npm run dev
```

Compose binds PostgreSQL 16 to loopback and keeps data in a named volume. Stop it with `docker compose down`. The server creates `config_revision` and inserts v1 if absent. An existing PostgreSQL database can also be selected directly with `DATABASE_URL`. The renamed Compose defaults use a fresh volume. See the [upgrade notes](docs/PHASE-01-REPORT.md#compatibility) before switching an older workspace.

### Integration test

Use a separate disposable UTF-8 PostgreSQL database with permission to create schemas. The test creates a unique schema, uses independent pools and drops that schema in cleanup. It never falls back to the application URL. The test command does not load the root `.env` automatically.

```powershell
$env:TEST_DATABASE_URL = 'postgresql://USER:PASSWORD@127.0.0.1:5432/TEST_DATABASE'
npm test
```

```sh
TEST_DATABASE_URL='postgresql://USER:PASSWORD@127.0.0.1:5432/TEST_DATABASE' npm test
```

## HTTP contract

| Method | Path | Successful result |
| --- | --- | --- |
| GET | `/api/health` | Store status and latest version |
| GET | `/api/snapshot` | Current snapshot of all tenants, definitions and overrides |
| GET | `/api/tenants/:id/effective` | Version and settings with source and inheritance flags |
| GET | `/api/revisions` | Revision metadata, newest first |
| GET | `/api/revisions/:version` | One revision including its snapshot |
| POST | `/api/changes` | 201 and the newly committed revision |
| POST | `/api/rollback/:version` | 201 and a new revision containing the selected earlier state |
| GET | `/api/stream` | SSE version hints, starting with the current head |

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
- [Roadmap and Phase 2 prerequisites](docs/ROADMAP.md)
