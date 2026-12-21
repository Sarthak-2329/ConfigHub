# Phase 1 · Foundation audit and hardening

## Scope and baseline

The supplied workspace contained a small Express server, one configuration model, two stores in one file, a polling client, a single React entry point, three test files, a Compose definition and one CI job. It had no Git metadata. The review covered application code, tests, browser styling, scripts, compiler configuration, lockfile metadata, CI and documentation before implementation.

The original build and all 12 baseline tests passed on Windows once loopback access was available. Nearest-ancestor resolution, clone-before-apply, ordinary optimistic conflicts, append-only rollback, stable captured views and basic SSE delivery were already present. The work preserved these behaviors and extended the cases that enforce them.

## Findings and changes

| Finding | Change and rationale | Evidence |
| --- | --- | --- |
| Naming differed across UI, package, docs, server and database defaults. The startup command used POSIX environment assignment and depended on a TypeScript loader. | Unified ConfigHub naming, added an explicit demo command and compiled the API separately from static files. | Fresh install, production build and startup smoke |
| Controllers duplicated revision construction, commit and notification. Store implementations were coupled to the HTTP directory. | Moved publication into one application service, defined a store contract and separated adapters. Domain errors describe invalid, missing and conflicting data. HTTP selects the status. | API and store suites |
| Missing versions appeared as conflicts. Coercing version paths with Number accepted noncanonical forms. Body parser and URI failures could return 500. | Validate safe positive versions, reject unsupported fields and malformed input, and return a consistent message envelope. | `tests/http.test.ts` |
| Set and unset did not distinguish malformed IDs from absent resources. Extra definition fields could survive into storage. Some strings worked only in memory. | Validate tenant and setting identifiers everywhere, reconstruct allowed fields, enforce numeric bounds and reject text incompatible with JSONB. | Validation and HTTP suites |
| The resolver kept references to caller-owned data. Missing parents could silently fall back to defaults. Duplicate rows could overwrite map entries. Empty definitions bypassed tenant checks. | Validate the entire graph and override references before indexing. Own the index data, freeze new snapshots and keep persisted reads detached. | Core, validation, client and store suites |
| Store commits checked the head but could accept inconsistent revision, snapshot or parent numbers from internal callers. The PostgreSQL adapter used candidate data after awaits. | Enforce exact append invariants, capture the payload before waiting and compare the head under the transaction lock. Share transaction cleanup. | Same contract exercised against memory and separate PostgreSQL pools |
| History loaded complete snapshots only to strip them in the controller. Every stream polled for a full revision. Late storage errors could write to closed responses. | Project metadata at storage, poll for the version once per active stream group, guard writes and release connections, timers and backpressured sockets. | Real loopback SSE and controlled timer tests |
| A draft could silently use a newer version or different tenant after a refresh. Separate snapshot and history calls could disagree. A late details response could open the wrong revision. String inputs required nonempty values. | Bind drafts to the opening workspace, disable stale submissions, serialize reads, request an exact history revision, cancel abandoned details reads and allow explicit empty strings. | Workspace tests and two-tab browser smoke |
| SDK sync trusted unvalidated network objects. Closing polling left pending work able to publish later. Invalid intervals could start tight loops. | Validate before swapping a single resolver. Share pending syncs, check abort after decoding, validate intervals and support an explicit restart. | Client suite and SDK smoke |
| The demo lacked a production guard. Ignore rules were narrow and CI had no database or Windows coverage. | Restrict binds to loopback, reject production memory mode, label unauthenticated access, expand ignore patterns and configure Windows and Linux checks. | Options tests, Git ignore validation and workflow schema checks |

## Verification record

Tests ran on Windows and in a Linux Node 22 Bookworm slim container. Both environments used Node 22.24.0 for the full suite. The Windows host also ran the database-free suite with Node 26.3.0. The Windows npm version was 11.16.0.

| Check | Observed result |
| --- | --- |
| `npm ci --no-fund --no-audit` and `npm ls --depth=0` | Passed. 174 packages installed on Windows after removing `concurrently`. npm warned about pending script approvals for two esbuild versions. No approval policy was changed. |
| `npm run typecheck` | Passed, including frontend, client, tests and tool configuration |
| `npm run build` | Passed on Windows and Linux. NodeNext emitted server JavaScript and Vite built 32 modules into `dist/web` |
| `npm test` with `TEST_DATABASE_URL`, Node 22 | **90 passed, 0 skipped, 8 files** on Windows with a temporary PostgreSQL 15.4 cluster, on Linux with PostgreSQL 16, and again on Windows with PostgreSQL 16. The test exercised concurrent initialization, competing appends, history, restoration and opening a new pool. The temporary cluster was stopped and removed. |
| `npm test` without database, Node 22 and 26 | **89 passed, 1 skipped, 8 files**. Only the PostgreSQL integration case skipped |
| `npm run demo` | Loaded in two browser tabs despite an intentionally unusable application database URL. The demo used memory. |
| Browser workflow | Both tabs opened the v1 Bangalore cutoff. The second tab published 0 as v2. The first displayed a stale warning and disabled Publish. Removing the override created v3 and revealed 45. Restoring v1 created v4 and restored 30 in both views. A separate smoke run on the final launcher published an empty string for `support.region` and displayed it as a local override. |
| `npm run dev` | The API on port 4098 and Vite proxy on 5173 both returned healthy v1 on Windows. The Linux rerun used the PostgreSQL adapter on API port 4019 and verified UI and health through the proxy. |
| `npm start` | Both platforms served the compiled UI and API. Windows checks also fetched CSS and JavaScript. An unknown API route returned 404. A server module path did not expose server source. An SDK view retained 45 while a new view saw 55 after a real write. |
| `docker compose config --quiet` | Passed. Started Docker Desktop and ran the PostgreSQL 16 service on an isolated network for Linux. Also verified `docker compose up -d --wait postgres` with `POSTGRES_PORT=15432` for Windows. Port 5432 was occupied and 5433 was unavailable. Temporary test containers, volumes and networks were removed. |
| GitHub Actions | Validated the workflow against the GitHub workflow JSON schema and resolved both v6 action manifests. Hosted jobs were not run. |
| Ignore rules | Checked sample environment files, private keys, dependencies, coverage, build output and the exception for `.env.example` using a disposable Git directory |

The initial sandbox blocked npm registry and loopback connections. Those checks were repeated with the required access. The separate database run used the installed PostgreSQL binaries. The first Linux smoke run exposed a missing-file error in Node watch mode when `.env` was absent. The process launcher also depended on `ps`, unavailable in the slim image. The final launcher loads `.env` only when present and runs Vite and Express in one process. A Linux CI startup step now covers the missing-file case. Hosted CI, load, failover and durability tests remain outstanding. No benchmark or deployment claim follows from the functional results.

## Compatibility

- The original API paths and successful response shapes remain. Strict validation rejects extra fields, unsafe versions and malformed identifiers. Missing references return 404 and duplicate IDs or keys return 409. Existing callers should inspect the status and message before retrying.
- The server uses the existing `config_revision` table format. The new Compose database, role and named volume have ConfigHub names. Compose does not migrate an older volume. Preserve the original database and point `DATABASE_URL` at it, or back it up and restore into the new development database. Check older snapshots for unexpected fields before adopting stricter validation.
- Development requires Node 22.12 or later. Build output for the UI moved to `dist/web`. Use `npm start` after building. Non-loopback hosts are intentionally refused.
- SDK polling now attempts a refresh immediately. The SDK still expects one monotonic history. Recreate it after restarting an in-memory workspace.

## File inventory

| Category | Paths |
| --- | --- |
| Updated project files | `README.md`, `.gitignore`, `package.json`, `package-lock.json`, `docker-compose.yml`, `.github/workflows/ci.yml`, `tsconfig.json`, `vite.config.ts`, `vitest.config.ts` |
| Added project files | `.env.example`, `tsconfig.server.json` |
| Updated backend and SDK | `src/core/model.ts`, `src/client/config-client.ts`, `src/server/app.ts`, `src/server/index.ts` |
| Added development entry point | `src/dev.ts` |
| Added backend modules | `src/application/config-service.ts`, `src/application/store.ts`, `src/persistence/memory.ts`, `src/persistence/postgres.ts`, `src/server/options.ts`, `src/server/stream.ts` |
| Removed after splitting | `src/server/store.ts` |
| Updated console | `web/index.html`, `web/src/main.tsx`, `web/src/style.css` |
| Added console modules | `web/src/Editor.tsx`, `web/src/use-workspace.ts`, `web/src/workspace.ts` |
| Updated tests | `tests/api.test.ts`, `tests/core.test.ts`, `tests/sse.test.ts` |
| Added tests | `tests/client.test.ts`, `tests/http.test.ts`, `tests/store.test.ts`, `tests/validation.test.ts`, `tests/workspace.test.ts` |
| Added documentation | `docs/ARCHITECTURE.md`, `docs/DECISIONS.md`, `docs/ROADMAP.md`, `docs/PHASE-01-REPORT.md` |

## Remaining risks

The most important gap is access control. All clients can see the entire history and edit every tenant. The fixed author label cannot identify a person. Never use real secrets. Whole snapshots, unbounded history, a global write sequence and per-client delivery costs limit scale. PostgreSQL assumes cooperating writers and trusted historical rows. SSE is best-effort and the SDK can retain stale data indefinitely. The console's detection of a reset demo history uses a timestamp. The API has no durable workspace identifier.

The original plan placed identity work in Phase 2. The revised [roadmap](ROADMAP.md) schedules it for Phase 3, after relational persistence. See [architecture](ARCHITECTURE.md) and [decisions](DECISIONS.md) for the consistency model and the trade-offs to explain in an interview.
