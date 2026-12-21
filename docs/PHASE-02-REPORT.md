# Phase 2 report · Transactional persistence

ConfigHub now uses normalized PostgreSQL tables for the active workspace and an immutable snapshot for each historical revision. The API still uses a single expected workspace version. The in-memory demo and loopback restriction remain in place. Phase 3 will address access control. See the [schema and recovery guide](DATABASE-DESIGN.md) and [architecture](ARCHITECTURE.md).

## Audit of the Phase 1 design

The starting point was commit `25f9e42`. The original suite passed 90 tests with PostgreSQL before the changes. The original adapter stored each entire revision in `config_revision(version bigint PRIMARY KEY, revision jsonb NOT NULL)`.

| Question | Phase 1 finding | Phase 2 response |
| --- | --- | --- |
| What was worth keeping? | One row per version made historical lookups, coherent snapshots and rollback straightforward. The domain already validated ordered batches and resolved inheritance. | Keep snapshot history, the resolver, expected versions, rollback as a new append and post-commit SSE. |
| What did every edit cost? | Even a one-value change copied the full document. The historical archive grew without retention. | Update affected live rows on ordinary edits. Keep the full archive for now. Normalization adds live storage and does not solve archive growth. |
| What did reads require? | Fetching a tenant's effective settings loaded the entire workspace. History listing removed the snapshot with JSONB subtraction on each document. | Retrieve ancestor paths and scoped assignments. Project metadata columns directly. Provide versioned tenant, definition and override endpoints. |
| Could two editors overwrite one another? | Cooperating writers already serialized the version check and insert under a transaction advisory lock. The base and rollback target were read before the transaction. | Use a head row for coordination and check the version before building the candidate. Hold that lock through all related changes and commit. |
| Which rules survived direct SQL? | A primary key protected revision numbers. PostgreSQL knew little about parents, keys, scalar types, bounds or the embedded version. | Add relational references, checks, unique keys, value validation triggers, a protected root and a consecutive revision chain. |
| How was the installation recognized? | Startup created a table if absent and attempted to insert v1 each time. An empty or incomplete legacy table could be mistaken for an installation needing seed data. | Identify applied migrations explicitly, validate the old chain and refuse to seed an existing empty legacy table. Verify a lossless import before committing. |

## Implementation decisions

- **Current state.** `config_tenant`, `config_definition` and `config_override` serve live reads. A foreign key requires a parent exactly one level shallower. This makes cycles impossible without a fixed hierarchy limit. The head's deferred root reference and the unique depth-zero index enforce exactly one root after initialization.
- **Read consistency.** One statement returns a committed version and all data for each projection. The API adds `GET /api/tenants`, `GET /api/definitions` and `GET /api/tenants/:id/overrides`. Existing HTTP contracts remain available. The SDK and console required no changes.
- **Publication.** At read committed, the store locks `config_head`, compares the submitted version and loads the base in the next statement. The application validates the ordered batch on a copy. The store updates live rows, appends `config_history` and advances the head on one connection. A commit failure rejects the operation before local SSE publication. An unrelated edit can conflict because one head covers the whole tree.
- **Rollback.** Read the selected archive inside the same transaction. Check the current expected version and restore as a new successor. A structural restore may rebuild all live rows, including definitions whose keys have since been reused. Old snapshots stay immutable.
- **History.** A full snapshot per revision keeps lookup and restoration independent of event replay. A change log would require stable replay semantics. Checkpoints would add another recovery path. Measure actual archive growth before committing to either.
- **Demo.** The memory adapter exposes the same projections and rechecks the version after asynchronous preparation, immediately before its synchronous append.

## Upgrade evidence

All database work used disposable fixtures. No existing user database was migrated. The exact [migration and recovery procedure](DATABASE-DESIGN.md#migration-and-recovery) includes rehearsal, backup and what to do if the commit outcome is uncertain.

The integration fixture imported 52 Phase 1 revisions in two pages while two pools initialized concurrently. It compared all 52 revisions, every metadata entry, tenant ordering and the retained source. A legacy insert was rejected. Restoring v2 produced v53 and a second initialization preserved the head and the original import boundary of 52.

Failure cases included an empty legacy table, missing v2, a snapshot without a root and a decimal that JavaScript would round. The tests exercised transactional failure, preservation of the original documents and a successful retry after repairing a fixture. Other tests rejected a fallback schema, detected an edited ledger checksum and detected a live tenant changed outside the store.

## Verification results

| Run | Observed result |
| --- | --- |
| Windows, Node 22.24.0, PostgreSQL 15.4 | `npm test` passed 107 of 107 tests in 11 files. |
| Linux containers, Node 22.24.0, PostgreSQL 16.16 | `npm ci` succeeded. `npm test` passed 107 of 107 tests in 11 files. |
| Windows, Node 26.3, no test database URL | 90 passed, 17 PostgreSQL tests skipped. |
| Windows and Linux | Strict `npm run typecheck` and `npm run build` succeeded. TypeScript emitted the server and Vite processed 32 modules. |
| Windows compiled server and legacy database | Migrated two revisions, verified the compiled CLI, restored v1 as v3, restarted the server and retrieved v2. Verification reported head 3 and import boundary 2. |
| Linux compiled server with `NODE_ENV=production` | Repeated fresh migration and verification retained v1. Served the UI and health endpoint on loopback. Published a false value, checked inheritance and restored. Verification reported v3 with no legacy import. |
| Windows `npm run demo` | An intentionally unusable `DATABASE_URL` was ignored. Vite served the UI on port 5173. The local API on port 4097 served a collection and accepted an empty-string override as v2. |
| CI configuration | Validated the workflow against the GitHub Actions workflow schema locally. Added repeat migration, compiled verification and a PostgreSQL startup smoke check to Linux CI. Hosted jobs were not run. |

The 17 additions comprise six migration tests, three SQL constraint tests, seven PostgreSQL publication tests and one memory-backed API test. The existing dual-pool contract test also exercises persistence after reopening. Without `TEST_DATABASE_URL`, 16 new database tests and one earlier database test are skipped. See the [reproduction commands](../README.md#integration-tests-and-query-plans).

### What the critical tests establish

1. **A real commit wait.** A test-only deferred trigger waits on a lock after the first writer has updated the head. The test observes the lock chain with `pg_blocking_pids` before checking the second backend. It sees v1, no new tenant and one history entry. No local v2 hint has fired. Releasing the lock yields one HTTP 201, one 409, a live v2 event and the complete new snapshot. Another test checks cross-pool delivery via polling.
2. **Three failure points.** An invalid final operation prevents the batch from publishing. A trigger then tests a SQL failure after a new tenant has been written. A deferred trigger rejects a restore during commit. Checks from another pool verify unchanged live and historical state. Failed attempts emit no local notification. Retrying the restore after removing the fault succeeds.
3. **Data integrity.** Direct SQL exercises duplicate keys, missing references, cycles, a second root, root removal, invalid scalar types and bounds, invalid version relationships and forbidden rewrites. Projections are compared with the shared resolver using falsy overrides and a chain of 100 additional levels.
4. **Restore and edit behavior.** A test reuses a tenant ID under another parent and a key with another type, then recovers the old branch at a higher version. A separate check compares row transaction IDs and ordinals to confirm that an ordinary override replacement leaves its siblings untouched.

## Query plan observations

`npm run db:explain` runs [the plan script](../scripts/explain.ts) in a temporary schema inside a rolled-back transaction. It loads a binary tree with 2,048 tenants, 128 numeric definitions and 16,384 assignments, then runs `ANALYZE`. The 1,000 history rows contain 999 small seed snapshots and one full synthetic snapshot. This is a query access fixture. It does not model 1,000 large changes.

On PostgreSQL 15.4 the initial recursive join scanned all 2,048 tenants in 11 loops and the assignment join scanned all 16,384 rows. The final query bounds each parent lookup to one row and supplies the path IDs as an array for the assignment lookup. The final runs used `EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, SUMMARY OFF)` on PostgreSQL 15.4 and 16.16.

| Operation | Observed access |
| --- | --- |
| Resolve inputs for `t2048` | Recursive union returned 12 tenants using nested parent lookups with `config_tenant_id_depth_key`. A bitmap scan through `config_override_pkey` matched 96 assignments. |
| Assignments for `t2048` | The compound primary key supported a bitmap lookup of 8 rows. |
| Children of `t8` and references to `k15` | `config_children` found 2 children. `config_override_definition` matched 128 assignments. |
| Single definition and head | Sequential scans on the 128-row definition table and one-row head. The planner discarded 127 definitions for the point lookup. |
| History | A backward primary-key index scan returned 1,000 metadata rows. A primary-key lookup returned one archived revision for v700. |
| Whole workspace | PostgreSQL 15 used sequential scans of live collections. PostgreSQL 16 used ordinal indexes for tenants and overrides and scanned definitions. Both read the active metadata by key. |

These observations describe row counts and access paths on this fixture. No latency or throughput gain was measured. A different distribution, cache state or server configuration can produce different plans.

## Files changed

| Area | Files |
| --- | --- |
| New database implementation | `migrations/001_relational.sql`, `src/persistence/cli.ts`, `src/persistence/migrations.ts`, `src/persistence/queries.ts`, `src/persistence/state.ts`, `src/persistence/transaction.ts` |
| Updated application and adapters | `src/application/config-service.ts`, `src/application/store.ts`, `src/persistence/memory.ts`, `src/persistence/postgres.ts`, `src/server/app.ts` |
| New tests and fixtures | `tests/constraints.test.ts`, `tests/database.ts`, `tests/migrations.test.ts`, `tests/postgres.test.ts`, `tests/stream-client.ts` |
| Updated tests | `tests/api.test.ts`, `tests/sse.test.ts`, `tests/store.test.ts` |
| Tools and workflow | Added `scripts/explain.ts`. Updated `package.json`, `tsconfig.json`, `tsconfig.server.json`, `.github/workflows/ci.yml`. No new dependencies. |
| Documentation | Added `docs/DATABASE-DESIGN.md` and `docs/PHASE-02-REPORT.md`. Updated `README.md`, `docs/ARCHITECTURE.md`, `docs/DECISIONS.md`, `docs/ROADMAP.md` and the roadmap reference in `docs/PHASE-01-REPORT.md`. |

## Remaining risks and Phase 3

The application is still unauthenticated. Keep it on loopback with synthetic data. The fixed author cannot establish accountability. Direct database access can bypass publication. One lock serializes writers, whole-workspace preparation still occurs on every edit and the history list has no pagination. Full snapshots and the retained import add disk and backup costs. SSE is best effort. A connection lost during commit can leave a client uncertain about the outcome.

The startup checks were HTTP smoke tests. No new interactive browser test, hosted CI run, realistic load test, failover exercise or restore from an operator backup was performed. Rehearse the migration and recovery on a representative copy before using any existing data.

For [Phase 3](ROADMAP.md#before-phase-3), define organizational ownership, parent visibility, actor identity and an access matrix for both users and SDKs. Include permissions for history, rollback, cached values, streams and revocation. Prepare negative tests using unrelated organizations before introducing authentication or authorization.
