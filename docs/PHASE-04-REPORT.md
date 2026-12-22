# Phase 4 report · Resilient Node SDK

## Outcome

A service can install a private npm archive, authenticate for one tenant, read a complete immutable view and follow changes across outages. A revocation blocks even getters captured before the denial. The [design guide](SDK-DESIGN.md) explains the [synchronization sequence](SDK-DESIGN.md#synchronization-sequence) and [state transitions](SDK-DESIGN.md#freshness-and-offline-reads). The [booking example](../examples/booking/index.mjs) uses both in a separate process.

## Baseline and prerequisites

The starting workspace included the Phase 3 implementation on top of commit `caa2d6f`. The audit covered application and database code, migrations, React views, the source SDK, tests, build configuration, CI and earlier reports. Phase 3 already supplied separate machine credentials, grant-bound tenant identities, deny-by-default routes, authorization inside coherent reads, revocation, scoped SSE and a shared domain resolver. No required authentication prerequisite was missing. The local application remains a loopback preview.

Before changing code, `npm run typecheck` and `npm run build` passed. The original 124 tests in 13 files passed with an isolated PostgreSQL 15.4 cluster. Existing tests remain in place.

| Original issue | Phase 4 change | Why it matters |
| --- | --- | --- |
| Numeric source client and unversioned effective endpoint | Dedicated v1 route and private TypeScript package. Existing endpoint and source client retained. | Wire changes are explicit and existing consumers can migrate separately. |
| Full transfer on every poll | Deterministic, grant-bound ETag and authenticated 304 | An unrelated write reveals no new tag. A visible parent edit reaches the child. |
| Higher-number comparisons across restarts | Opaque version plus content-bound ETag and one in-flight GET | A restore or re-created setting cannot strand the SDK waiting for an old counter. |
| A single stream attempt and basic interval polling | Reconnect with jitter, heartbeat deadline, conditional fallback and coalescing | The client recovers after dropped hints, stalled streams and brief outages. |
| No defined expiry during outages | Explicit read eligibility, offline opt-in, total age and credential expiry checks | Operators choose the maximum period of undetected revocation. |
| No persistent recovery path | Optional authenticated file record and atomic rename | A failed replacement preserves the prior complete cache file. |
| No independent consumption check | Pack, install offline, verify emitted bytes, type-check a consumer and exercise it over HTTP | Missing exports, declarations or accidental repository dependencies become observable. |

## How the design holds together

**Start from authorization.** The SDK gets only one exact tenant's effective scalar values, types and validation metadata. The server calls the same resolver used for ordinary effective reads. PostgreSQL reads grant state, the inherited path and scoped generation time inside a single repeatable-read transaction. A tag can save bytes only after these checks. Both successful statuses are private and disable HTTP storage.

**Publish a complete candidate.** The SDK validates every setting and checks its tenant, credential fingerprint, freshness and tag before replacing the active lookup. No asynchronous work occurs between preparing the replacement and making it visible. Listener exceptions are isolated. A failure can block reads without corrupting retained data. The next successful 304 renews the active entry. A pinned view keeps its own validation time and values.

**Make recovery independent of event history.** The initial stream hint and subsequent changes request the latest authorized snapshot. Repeated hints are coalesced. A missing event is covered by polling. A timeout, disconnect, 429 or 5xx schedules a bounded retry. Permanent errors halt automatic synchronization. A 401 or 403 cancels work and orders deletion after pending cache writes. The design requires no WebSocket, distributed cache or replay log.

**Treat time as part of the contract.** Freshness defaults to 30 seconds. A failed network check immediately blocks the default client. Offline serving needs explicit consent, is capped at 120 seconds from validation and ends at credential expiry if earlier. A restart cannot renew cache age. A confirmed denial overrides the entire budget. The stored data is plaintext. Filesystem access and clock integrity are trust boundaries.

During fault testing a recreated payload with a different JSON property insertion order exposed an ETag mismatch. The serializer now writes a fixed field order, and an integration assertion hashes the actual HTTP body. A second regression prevents an invalid response after a network failure from reopening a blocked view without successful revalidation.

## Reproduce the example

After `npm ci`, run `npm run sdk:demo` from the repository root. The script uses a fresh in-memory store on an ephemeral loopback port. It bootstraps a temporary administrator, signs in through the HTTP API, obtains the CSRF token and issues a one-tenant bearer. It sends the credential to the child through the process environment. The child imports only the installed npm package. No personal database, browser session or saved token is needed.

| Observed action in one consumer process | State | Booking 50 minutes ahead |
| --- | --- | --- |
| Read Northstar's inherited 45-minute cutoff for `mum` | Fresh and connected | Accept |
| Publish 55 at Northstar | Fresh and connected | Reject |
| Stop the HTTP listener and active streams | Unavailable | Block |
| Restart the listener with the same in-memory store and port | Fresh and reconnected | Reject with cutoff 55 |
| Revoke the credential through the administration API | Unauthorized | Block |

The harness waits for each observed decision and fails on a missing transition. The outage exercises network loss. Database backup restoration remains a separate exercise. For an interactive walkthrough, use an administrator-issued credential with the [README commands](../README.md#node-sdk). The existing Access UI already supports issuance and revocation. No frontend redesign was needed.

## Validation

Local environment was Windows x64 build 10.0.26300 on an Intel Core i5-12500H, npm 11.16.0, Vitest 3.2.7 and PostgreSQL 15.4. The main run used Node 26.3.0. A separate run used Node 22.24.0 to check the CI major version. Each database suite used disposable schemas and an isolated loopback cluster.

| Check | Observed result |
| --- | --- |
| `npm run typecheck` and `npm run build` | Passed. Strict TypeScript, independent SDK build, server emit and Vite 6.4.6 production bundle with 34 modules. |
| `npm run db:migrate` then `node dist/persistence/cli.js migrate` | Passed twice. Fresh head remained 1 and `importedThrough` was null. No new migration. |
| `npm run db:verify` and `node dist/persistence/cli.js verify` | Both passed against that database. Existing upgrade, rollback and failure cases also ran in Vitest. |
| `npm test` with `TEST_DATABASE_URL` on Node 26 | 148 of 148 passed in 17 files, including PostgreSQL integration. No skipped tests. |
| Same full Vitest suite on Node 22 | 148 of 148 passed in 17 files with PostgreSQL. No skipped tests. |
| `npm run build:sdk` and `npm run sdk:pack-test` | Passed. The final local archive had 14 files, about 10.0 kB packed and 35.7 kB unpacked. Offline installation, output comparisons and strict consumer type checks passed. |
| `npm run sdk:demo` | Five decisions verified. The same installed package also passed the example on Node 22. |
| `npm run sdk:measure` | Completed the authenticated body-size and live-update workloads below. |

### Test map

The 24 additional Vitest cases use controlled clocks, random values, headers and streams for timing faults, plus live HTTP and PostgreSQL for policy and transaction boundaries.

| File | Cases | Evidence |
| --- | ---: | --- |
| [SDK HTTP](../tests/sdk-http.test.ts) | 3 | Real 200 and 304 responses, exact body tag, credentials and cookie separation, cross-organization stability, inherited and masked changes, separate PostgreSQL pools, live update and revocation. |
| [Client](../tests/sdk-client.test.ts) | 9 | Pinned falsy values, removal and type changes, concurrent refresh, listeners, invalid rows, truncated transfers, malformed JSON, protocol mismatch, retry reset, jitter, Retry-After, timeout, shutdown and version collision. |
| [Cache](../tests/sdk-cache.test.ts) | 6 | Cold start, explicit offline startup, original age and 304 renewal, future and expired timestamps, clock reversal, corruption and tampering, scope separation, denial and interrupted file replacement. |
| [Stream](../tests/sdk-stream.test.ts) | 6 | Authenticated headers, duplicates, old and missed hints, idle timeout, EOF and reconnect, queued refresh, rate limit, pending download or cache write during denial, timer cleanup. |

The package installation and child-process demo are separate checks outside the Vitest count. Both CI jobs now invoke them. The local run did not execute hosted GitHub Actions or Linux.

## Measurements

Run `npm run sdk:measure` after installing the root dependencies. [The script](../scripts/sdk-measure.ts) uses authenticated Express over loopback and the memory store on Node 26.3.0 for the recorded run. The five seed settings are extended with deterministic false boolean flags in batches of at most 100. For each size one warm-up GET is excluded. Each group makes 20 sequential measured GETs. The changed group alternates the inherited cutoff between 55 and 45 before each GET. Setup and mutation requests are excluded from the GET latency measurement.

Bytes count HTTP response bodies consumed with Fetch. They exclude request and response headers, framing, TCP and any TLS. The median is measured from initiating the GET through reading the full body. A zero-byte body still costs a round trip and server work.

| Settings | Request group | Responses | Bytes each | Total body bytes | Median ms |
| ---: | --- | --- | ---: | ---: | ---: |
| 5 | Unconditional | 20 × 200 | 603 | 12,060 | 0.75 |
| 5 | Conditional unchanged | 20 × 304 | 0 | 0 | 1.05 |
| 5 | Conditional changed | 20 × 200 | 603 | 12,060 | 1.13 |
| 50 | Unconditional | 20 × 200 | 3,348 | 66,960 | 1.07 |
| 50 | Conditional unchanged | 20 × 304 | 0 | 0 | 1.19 |
| 50 | Conditional changed | 20 × 200 | 3,348 | 66,960 | 1.37 |
| 500 | Unconditional | 20 × 200 | 30,798 | 615,960 | 2.72 |
| 500 | Conditional unchanged | 20 × 304 | 0 | 0 | 3.10 |
| 500 | Conditional changed | 20 × 200 | 30,798 | 615,960 | 2.67 |

All 60 unchanged GETs had empty bodies. All 60 changed GETs transferred the full representation. The 304 medians were actually higher than the unconditional medians in this run. Each check still verifies the credential, resolves settings and computes a tag. These small local samples establish a body-transfer difference and give no evidence of a latency or CPU improvement.

### Polling and SSE

Two clients used the same 50-setting scope concurrently. The harness waited for initial synchronization and the first stream check, waited 500 ms, published one parent change and observed another 1,900 ms. This run lasted 2,464 ms with the change initiated at 544 ms. Delay starts before the publishing POST and ends when the consumer listener reads 55, so it includes publication time.

| Policy | 200 GETs | 304 GETs | Stream requests | Snapshot bytes | Stream body bytes | One observed delay |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Poll every 200 ms | 2 | 10 | 0 | 6,696 | 0 | 95.95 ms |
| SSE with 2,000 ms fallback | 2 | 1 | 1 | 6,696 | 70 | 17.49 ms |

Both consumers downloaded the same snapshot bytes. The SSE client used three snapshot requests plus one open stream. The polling client made twelve snapshot requests. The change caused the SSE fallback deadline to move past the observation window. These deliberately different intervals illustrate two policies. The single observed delay depends on where the edit landed in the polling cycle. Repeated runs can produce different counts and timings. No production scaling, throughput or availability conclusion follows.

### Decision on deltas

A one-value edit at 500 settings transferred 30,798 bytes. Patches could reduce this cost if changes are frequent and projections large. They also require checking the base, ordering patches, detecting gaps, handling key deletion and type changes, reconstructing coherent state and falling back to a full response after a restore or scope change. The full conditional approach gives one validation and recovery path. Revisit it with representative payloads and write frequencies in Phase 6.

## Files changed in Phase 4

This inventory compares against the local Phase 3 working tree, including its existing uncommitted work.

| Area | Added | Modified |
| --- | --- | --- |
| HTTP, authorization and data | — | `src/server/app.ts`, `src/application/config-service.ts`, `src/application/store.ts`, `src/persistence/memory.ts`, `src/persistence/postgres.ts` |
| Package | `src/client/package.json`, `src/client/tsconfig.json`, `src/client/README.md` and `src/client/sdk/` with `index.ts`, `client.ts`, `protocol.ts`, `errors.ts`, `transport.ts`, `cache.ts` | `src/client/config-client.ts` |
| Build and automation | `scripts/package-sdk.mjs` | `package.json`, `tsconfig.json`, `.gitignore`, `.github/workflows/ci.yml` |
| Example and experiments | `examples/booking/package.json`, `examples/booking/index.mjs`, `scripts/sdk-host.ts`, `scripts/sdk-demo.ts`, `scripts/sdk-measure.ts` | — |
| Tests | `tests/sdk-fixture.ts`, `tests/sdk-server.ts`, `tests/sdk-client.test.ts`, `tests/sdk-cache.test.ts`, `tests/sdk-stream.test.ts`, `tests/sdk-http.test.ts` | — |
| Documentation | `docs/SDK-DESIGN.md`, `docs/PHASE-04-REPORT.md` | `README.md`, `docs/ARCHITECTURE.md`, `docs/DECISIONS.md`, `docs/SECURITY-DESIGN.md`, `docs/ROADMAP.md` |

## Remaining limitations and Phase 5 preparation

- Offline reads improve availability at the cost of delayed revocation detection. A revoked client cannot erase values already copied. Local files are plaintext, can be replayed within their lifetime and need private permissions, one writer and a reliable host clock. A filesystem error can prevent deletion.
- The legacy source client keeps its previous behavior. Migrate long-running services to the packaged interface before relying on v1 time bounds. Package distribution is local only. No registry publication or remote push occurred.
- No hosted CI, Linux permission assertion, deployment TLS test, actual database-backup restore, browser walkthrough or high-availability exercise was performed in this phase. The tests simulate version resets and cover real relational rollback and revocation. Verify restored security records and rotate credentials before allowing traffic after a restore.
- Before Phase 5, define the visibility of revision diffs and inherited effects per role, decide how reviewers reconcile stale batches and document compatibility for key removal and type changes. Add fixtures that combine structural rollback, reused tenant IDs and authorized history. Keep restore rehearsal, grant-projection cost analysis and realistic concurrency workloads on the [roadmap](ROADMAP.md).
