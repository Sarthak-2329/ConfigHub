# Phase 5 report · Reviewing and restoring configuration

ConfigHub now supports a complete draft, review, publish, compare and restore workflow in the existing React console. A reviewed publication creates one successor and one publication audit record. A restore can also retire access grants. The [design](CHANGE-MANAGEMENT-DESIGN.md) includes request contracts, three sequence diagrams, algorithms, complexity and the alternatives considered. The [two-tab demonstration](DEVELOPMENT.md#review-a-concurrent-edit-and-restore-it) runs without PostgreSQL.

## Starting point

The starting revision was `f9c6d4c` on `main`. The Phase 1–4 reports and source agreed on the main boundaries. The resolver owned inheritance and validation. The store owned normalized PostgreSQL state, locking and an append-only JSONB archive. Security used live grants and local version mappings. The SDK used immutable views, conditional reads, stream hints and fallback polling. The baseline build and all 148 tests in 17 files passed with a disposable PostgreSQL instance.

| Gap or failure case | Phase 5 change and rationale |
| --- | --- |
| The write service accepted batches but the console submitted one operation and discarded useful context on a conflict. | Keep the original workspace and ordered operations in one tab. Allow individual edits, removal, discard, dependent creations and validation. A separate live view can advance during review. |
| Comparing raw JSON hid the distinction between deleting an assignment and losing a value. | Compare sorted identifier maps, then resolve effective values and sources. Surface the direct edits, affected descendants and protected descendants independently. Treat a missing row separately from `false`, `0` or `""`. |
| A visible version alone could miss a parent change masked by a local override. | Bind the review to the authorized base, exact ordered operations and visible result. Recompute it under the head lock. A removal that would expose a different value now fails with 409 even at the same scoped version. |
| A blanket retry could overwrite a newer edit or resurrect an intermediate value. | Classify base, latest and final proposed state per resource. Require explicit decisions on conflicts. Drop redundant writes when the whole proposed result is present. Revalidate the resolved batch and show a fresh preview. |
| Definition changes could invalidate old assignments or change the meaning of values. | Permit reviewed same-type revisions. Check the default and all surviving overrides at that step. Reject direct deletion and implicit type conversions. Preserve the catalog in each historical snapshot. |
| Unbounded history grew with the archive and free-text reasons can disclose other tenants. | Use descending keyset pages bound to the session, grant and filters. Show verified actors, actions and reasons to administrators. Scoped readers get local versions and permitted historical values only. Ignore older refreshes even when the oldest row on the page changes. |
| Restoring a snapshot could replace an active placement or change which grants would retire after review. | Require an administrator, a current preview, reason and explicit confirmation. Check ownership, placement age, root and types again in the transaction. Bind affected grant IDs to the review. Derive the legacy exception from the original security migration even after a full binding rotation. |

## How to explain the publication boundary

An editor can validate a proposed batch on a private copy. The server resolves both states and removes unauthorized branches and source identifiers before generating the visible diff. Preview and conflict analysis do not append history, audit a successful publication or publish SSE hints.

The preview token authenticates what the caller saw. It cannot reserve a version or grant access. A publisher waits for the workspace head lock, reloads the current permissions and base, applies all operations in order, checks the expected version and verifies the recomputed review. Any failure aborts the transaction. On success the live projection, history, head, grant mappings and audit advance together. The HTTP layer signals the stream after commit. Clients can then fetch their own current view.

For example, one editor proposes 55 while another publishes 50 over 45. Keeping 55 means the first editor must explicitly review **50 → 55**. A fresh review can still lose a later race. For a scoped actor the service compares only permitted state and never returns the unrelated global head.

Restoring v1 while v3 is current appends v4 with parent v3 and the configuration from v1. Current users, credentials and permissions remain authoritative. An absent tenant that returns gets a fresh identity. Revoked grants remain revoked. A conflicting active placement blocks the restore. Archives older than migration 002 lack identity evidence. A permitted restore of those records rotates placements and may prevent a direct return to an archive containing retired identities.

## Verification

Local runs used Windows x64, npm 11.16.0, Node.js 26.3.0 and PostgreSQL 15.4. The suite and installed SDK demonstration were also run with Node.js 22.24.0. PostgreSQL tests used isolated schemas and independent pools on disposable loopback clusters.

| Check | Observed result |
| --- | --- |
| Baseline `npm test` and `npm run build` | 148/148 passed. Strict TypeScript, SDK, server and Vite builds passed. |
| Final `npm test` with `TEST_DATABASE_URL` | 170/170 passed in 20 files, no skips. The additional Node 22 Vitest run also passed 170/170. |
| Final `npm run build` | `npm run typecheck`, standalone SDK declarations, server emit and optimized React build passed. Vite 6.4.6 transformed 38 modules. |
| `npm run db:migrate` then `node dist/persistence/cli.js migrate` | Fresh install and repeat both verified version 1 with `importedThrough: null`. No new migration required. |
| `npm run db:verify` and `node dist/persistence/cli.js verify` | Both verified the same fresh head. Database tests also exercised legacy import, failed upgrades, retry and drift detection. |
| `npm run sdk:demo` | Included `sdk:pack-test`, offline consumer installation of `@confighub/sdk@0.4.0` and strict consumer type checking. Five decisions passed in one process. The installed consumer demo also passed on Node 22. |
| `npm run db:explain` | Captured real plans for unfiltered, action-filtered and grant-local pages on a rollback-only fixture. |
| `npm run history:measure` with `TEST_DATABASE_URL` | Nine strategy/workload combinations. All 690 reconstructed states matched their reference after JSONB round trips. |
| Browser | Completed the two-tab walkthrough below against the compiled UI and in-memory demo API. |

**Regression coverage.** The 22 additional cases include nine [comparison and draft tests](../tests/comparison.test.ts), nine [HTTP and PostgreSQL review tests](../tests/review.test.ts), two [history experiment tests](../tests/history-lab.test.ts), one [legacy migration case](../tests/migrations.test.ts) and one [bounded history refresh case](../tests/workspace.test.ts). Earlier tests were retained and adapted to submit reviewed restores and exercise the current editor helpers. Reused-ID scenarios now verify rejection of a conflicting active identity before retiring it separately and restoring the absent resource.

The PostgreSQL race sent reviewed writes against one version from independent pools. Exactly one returned 201 and the other 409. Other tests covered a grant revoked before publication, a new affected grant before restore, dependency and numeric validation, transaction failures, cursor tampering, interleaved publication while paging and scoped comparisons. Stream tests checked no notification on preview or failure and one signal on accepted publication. The SDK suite retained stable views, retry, cache and revocation coverage.

### Browser walkthrough

1. Started the compiled demo on loopback and signed in as the synthetic administrator in two tabs. Tab A drafted Northstar's cutoff from 45 to 55. The preview identified Mumbai (`mum`) as inheriting the change and Bangalore (`blr`) as protected at 30.
2. Tab B published 50 as v2. Tab A flagged v1 as stale. Its three-way display showed 45, 50 and 55. Selected **Keep proposed change** and **Rebase and preview**. The new review started at 50.
3. Continued editing and added `booking.enabled = false`. The preview showed two structural changes, five effective changes and three affected tenants. Published both as one v3 with a reason.
4. Inspected actor and reason, compared v1 with v3 and opened the v1 effective settings. Previewed restoring v1, entered a reason and confirmed. The other tab advanced to v4 and showed 45 and `true` again.

On a fresh demo after the final build, a second browser run removed the explicit `blr` cutoff of 30. Preview showed 45 from `northstar` while the live table still showed 30. Publishing created v2 and the table displayed 45 as inherited. The reverse preview showed 45 → 30 and a disabled confirmation button. Entering the reason and checking the confirmation box allowed the restore. The console showed v3 with the local override at 30 and retained both previous revisions. History identified the verified administrator and both reasons.

Both browser runs used the in-memory demo. PostgreSQL concurrency and multi-page traversal were checked through tests.

### Query plans

For a 20-item page with one lookahead, the global primary key scan returned 21 rows and joined the audit index 21 times. The scoped primary key scan returned 21 rows with 21 heap fetches. With one restore per ten synthetic entries the action-filtered plan read 201 history rows and filtered out 450 audit rows. Keep the current indexes for now. Test more selective filters and the write cost of an additional index before adopting one. See the [fixture and plans](DATABASE-DESIGN.md#phase-5-history-pages).

## History experiment

**Decision.** Keep immutable full snapshots as the authority. Periodic checkpoints saved space in these fixtures and limited replay to nine batches. They add reconstruction, compatibility and recovery requirements for every historical read and restore. The prototype is isolated in [history-lab.ts](../scripts/history-lab.ts) and [history-measure.ts](../scripts/history-measure.ts). The application never reads these records. No production revision was compacted, deleted or rewritten.

### Reproduction and measurement boundaries

Run `npm run history:measure` after installation. For the storage measurement, first export a disposable `TEST_DATABASE_URL` as described in the [database instructions](DEVELOPMENT.md#integration-tests-and-query-plans). Without it the script reports serialized sizes and local reconstruction timings only.

- Each workload starts at v1 with five definitions and the specified total number of tenants. Each subsequent revision writes one or twenty numeric cutoff overrides in a deterministic rotation among synthetic Northstar branches. The first snapshot counts toward the listed revisions.
- Full records contain the whole snapshot. Events start with v1 and store one ordered operation batch per later version. Checkpoint 10 stores snapshots at v1, v11 and so on. All records carry a version and a canonical SHA-256 checksum of the reconstructed state.
- JSON bytes are total UTF-8 serialized record bytes. Each strategy was inserted into a fresh temporary table with a bigint primary key and JSONB payload. PostgreSQL allocation uses `pg_total_relation_size`, including indexes and TOAST allocation. Each transaction was rolled back. Compression, page rounding and fixed allocation affect these results.
- The script fetched the ordered records first. For each target it decoded and validated the nearest snapshot, applied the suffix with the domain engine and checked ordering, versions and checksums. The median measures this local work with `performance.now()`. Database fetch and the subsequent deep equality assertion are excluded. There was one pass per combination on Node 26.3.0. These are local observations with runtime and cache variation.

| Tenants | Revisions | Edits per batch | Strategy | JSON bytes | PostgreSQL KiB | Max batches replayed | Median ms |
| ---: | ---: | ---: | --- | ---: | ---: | ---: | ---: |
| 15 | 30 | 1 | Full | 68,793 | 88 | 0 | 0.161 |
| 15 | 30 | 1 | Events | 7,016 | 64 | 29 | 1.136 |
| 15 | 30 | 1 | Checkpoint 10 | 11,476 | 64 | 9 | 0.275 |
| 105 | 100 | 1 | Full | 1,039,395 | 320 | 0 | 0.397 |
| 105 | 100 | 1 | Events | 25,206 | 80 | 99 | 12.123 |
| 105 | 100 | 1 | Checkpoint 10 | 117,400 | 136 | 9 | 1.388 |
| 105 | 100 | 20 | Full | 1,151,239 | 336 | 0 | 0.216 |
| 105 | 100 | 20 | Events | 172,517 | 96 | 99 | 12.895 |
| 105 | 100 | 20 | Checkpoint 10 | 261,911 | 152 | 9 | 1.220 |

In the 105-tenant single-edit run, checkpoints used 136 KiB versus 320 KiB for full snapshots. The median reconstruction took 1.388 ms versus 0.397 ms. Events alone used 80 KiB and could require 99 batches. Increasing the batch width to 20 raised event payloads from 25,206 to 172,517 bytes. A small edit generally favors event storage because a full snapshot repeats every unchanged row. Byte counts here describe the archive payload and sample table. They do not measure WAL, total database writes, lock duration, production latency or throughput.

Full snapshots need one indexed point read and carry their historical definitions. Replay needs an initial state, unbroken ordering and compatible operation semantics. A checkpoint bounds replay and limits which targets depend on a damaged event. Tests injected missing, out-of-order and corrupted records. A later valid checkpoint can be read independently but cannot repair the intervening history. The prototype covers synthetic override batches only. It has no recovery procedure for real catalog changes, ownership transitions or historical permissions. See the [trade-off table](CHANGE-MANAGEMENT-DESIGN.md#storage-alternatives).

## File inventory

| Area | Added | Modified |
| --- | --- | --- |
| Domain | `src/core/comparison.ts`, `conflicts.ts` | `src/core/model.ts` |
| Application | `src/application/history.ts`, `review.ts` | `src/application/access.ts`, `config-service.ts`, `store.ts` |
| HTTP and storage | — | `src/server/app.ts`, `src/persistence/memory.ts`, `postgres.ts`, `queries.ts`, `security.ts` |
| Browser | `web/src/draft.ts`, `DiffView.tsx`, `History.tsx` | `web/src/Editor.tsx`, `main.tsx`, `style.css`, `workspace.ts` |
| Tools | `scripts/history-lab.ts`, `history-measure.ts` | `package.json`, `scripts/explain.ts` |
| Tests | `tests/comparison.test.ts`, `review.test.ts`, `history-lab.test.ts` | Under `tests/`, `api.test.ts`, `http.test.ts`, `migrations.test.ts`, `postgres.test.ts`, `security-postgres.test.ts`, `session.ts`, `sse.test.ts`, `store.test.ts`, `workspace.test.ts` |
| Documentation | `docs/CHANGE-MANAGEMENT-DESIGN.md`, `PHASE-05-REPORT.md` | `README.md` and under `docs/`, `ARCHITECTURE.md`, `DATABASE-DESIGN.md`, `DECISIONS.md`, `ROADMAP.md`, `SECURITY-DESIGN.md` |

## Compatibility, limitations and next steps

- Drafts live in one tab. Reload, sign-out and lost access can discard them. There is no shared draft or server-side approval record. New publications use the review endpoint in the console. The existing `POST /api/changes` still permits ordinary direct writes with a reason and expected version for compatibility. A supplied token is enforced. Definition revisions and restores always require review.
- `GET /api/revisions` with no query returns the newest 20 visible rows. Consumers that need all rows must follow `/api/history` cursors. Restore clients must now preview and explicitly confirm. Audit reasons remain administrator-only. No dependency or SDK protocol changes were required.
- Large scopes or topology edits may require resolving all visible tenant/key pairs. Repeating impact analysis inside the lock increases contention. A changed definition rebuilds the live relational projection. Some protected reads and writes still load grant version arrays.
- The local runs did not exercise Linux, hosted CI, external deployment, a real backup recovery or production load. Keep the preview on loopback with synthetic settings.
- Before [Phase 6](ROADMAP.md#before-phase-6), define representative tree sizes, grant counts, edit rates and recovery objectives. Measure lock waits, filtered history and slow-client recovery. Rehearse an isolated backup restore with retired identities and revoked credentials before considering archive changes or broader deployment.
