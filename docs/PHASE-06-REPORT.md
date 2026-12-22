# Phase 6 · Operational validation

**Outcome.** All six original phases are implemented and locally exercised. ConfigHub now has a repeatable two-instance deployment, diagnostics, local performance evidence, failure exercises and an offline recovery procedure. This closes the original engineering roadmap within its local scope. The work did not publish a container, push a branch, trigger hosted CI or expose a public service.

[Project overview and diagrams](PROJECT-OVERVIEW.md) · [Start the deployment](DEPLOYMENT-GUIDE.md) · [Operate and recover](OPERATIONS-RUNBOOK.md) · [Performance evidence](PERFORMANCE-REPORT.md) · [Resume examples](PROJECT-OVERVIEW.md#potential-resume-bullets)

## Baseline and findings

The baseline at `270ef01` was a functional application with typed inheritance, atomic PostgreSQL updates, scoped access and history, SDK recovery, review tokens and a React editor. The original 170 tests across 20 files passed independently on Windows with PostgreSQL 15.4, together with type checks, production build and repeat migration verification. The audit followed requests from console and SDK through HTTP, service and domain layers to both persistence adapters and reviewed the five prior reports.

| Finding | Change and reasoning |
| --- | --- |
| Development Compose provided PostgreSQL only. Direct servers assumed loopback. | Added a separate loopback HTTPS edge, two copies of the same application, private PostgreSQL, named volumes and a migration job. Preserved the database-free and direct workflows. |
| App startup combined migration and serving. A restricted role initially failed on the override guard's `FOR SHARE`. | Separated privileged initialization from read-only startup verification. Granted the minimum column-level `UPDATE(key)` needed by that locking read. The immutable trigger still rejects definition updates. Reviewed publishes passed using the runtime role. |
| Health, stderr messages and process exit gave limited information about degraded behavior. | Added distinct liveness and readiness, request-correlated structured output, protected metrics, a bounded drain and disconnected-subscriber cleanup. |
| Cross-process review, revocation, failure recovery and interrupted writes needed exercise on independent processes. | Added isolated HTTP, SDK, lock and deployment scenarios. Reconciled a lost response through history. No unsafe automatic publication retry was added. |
| The cost of processing each active grant was unclear. | Timed application phases, sampled PostgreSQL locks and captured actual query plans. Reused immutable indexes inside one before/after comparison. Kept every grant check and revalidation step. |
| A restored database could revive access revoked after backup. | Added full archive checks and a guarded offline quarantine operation. Verified a real backup, restore, credential failure case and access reset. |
| The test toolchain had dependency advisories. | Reviewed the affected development packages and updated Vitest to 4.1.12. Reinstalled from the lockfile, reran the suites and checked both audit scopes. |

## Deployment and security review

The image uses a digest-pinned Node 24 Debian slim base, a build stage and an independent production dependency install. The runtime contains compiled server and React assets, migrations and the initialization entry point. The smoke test observed UID 1000 and no installed Vitest. Application containers run read-only with capabilities dropped. The reference stack used PostgreSQL 16.16 and Caddy 2.11.9. Only the TLS proxy has a published port on `127.0.0.1`. The named database and CA volumes survive ordinary teardown.

- **Identity and proxy.** The stack generates independent secrets. Demo accounts share one generated initial password only when explicitly seeded. A private proof, exact Host and forwarded HTTPS protocol constrain the proxy hop. Production sessions use the `__Host-` cookie prefix, Secure, HttpOnly and SameSite Strict. Existing Origin, CSRF, Fetch Metadata, no-cross-origin and bearer rules remain. The edge rejected an unexpected origin and a body larger than 256 KiB. It returned security headers and delivered live SSE over verified TLS.
- **Abuse and privilege boundaries.** Login counters allow ten attempts per observed address per process per minute. Caddy overwrites the supplied address. Each process has its own bounded table. Restarts, multiple processes and NAT limit this protection. A shared enforcement policy and scrypt resource budgets remain open. The migration job alone receives the privileged database password among app components. The shared runtime role can read application tables. Organization isolation is enforced by application policy.
- **Telemetry.** The Express middleware generates request IDs and records normalized routes, method, status, duration and instance. Async context correlates nested transaction, authentication, publication and stream events. Tests rejected sensitive input in logs and proved a throwing diagnostic sink did not change commit, audit or broadcast. Metric labels exclude identities, URLs, request IDs and versions. The edge refuses access to private probes and metrics. Direct scraping requires a dedicated bearer secret. The booking example logs the decision and connectivity state without the raw setting. The [runbook](OPERATIONS-RUNBOOK.md#inspect-a-running-stack) includes PromQL and direct inspection without requiring a monitoring stack.
- **Availability.** The database probe checks the installed ledger against the build and confirms required state. Startup performs deeper verification. The deployment removes unhealthy upstreams after health detection. There is a short convergence interval. A disconnected client must recheck state. A graceful drain has a hard deadline, so a success response can still be lost.
- **Dependency review.** The original npm audit reported three development findings involving `vitest`, `@vitest/mocker` and `tinypool`. Full and production-only npm audits reported zero findings after the update. The new runtime instrumentation uses `@prometheus-io/client`. These results reflect npm's advisory data at check time. No OS image vulnerability scan or external security assessment was performed.

## Validation matrix

| Check | Actual local result |
| --- | --- |
| Initial baseline | 170/170 tests, 20 files, PostgreSQL included. Build, migration and verification passed. |
| Windows, Node 26.3.0, npm 11.16.0, PostgreSQL 15.4 | Fresh `npm ci` and `npm run build` passed, including strict TypeScript, SDK declarations, emitted Node application and Vite 6.4.6 production build (38 modules). 177/177 tests in 21 files, no skips. The final test run took 10.26 seconds. |
| Windows, Node 22.24.0 | Repeated all 177 tests with PostgreSQL using the installed dependencies. The installed SDK demonstration passed. |
| Docker Linux, Node 24.24.0, PostgreSQL 16.16 | Lockfile build stage, migrations, archive verification, 177/177 tests in 21 files and SDK package demonstration passed. The recorded Linux test runs reported 8.63 and 8.88 seconds. |
| Migrations | Repeated TypeScript and compiled migration on a fresh disposable database. Verification returned v1 and no legacy import. Migration drift made readiness return 503 while liveness stayed 200. Restoring the expected checksum in the isolated test recovered readiness. |
| SDK package | Packed `@confighub/sdk@0.4.0` locally, installed offline in the booking example and checked its types. One process accepted, rejected after inherited update, blocked during outage, recovered to rejection and blocked on revocation. |
| Container deployment | Compose configuration and image build passed. The isolated HTTPS smoke and extended fault run exercised both apps, a restart, upstream loss, database outage and complete down/up with retained v2 and two history records. Compiled verification checked both snapshots. |
| Browser | Manually exercised the local development console with two tabs and a second role. The HTTPS path was checked programmatically using a dedicated CA file. No system trust change or graphical browser run on the local CA was needed for the automated test. |
| CI configuration | Local actionlint 1.7.9 and Compose configuration validation passed. The [workflow](../.github/workflows/ci.yml) defines Node 22 and 24 on Ubuntu and Windows, PostgreSQL integration on Ubuntu and a separate container smoke job. Hosted jobs have not been run. Load, recovery and destructive fault exercises stay outside routine PR checks. |

The seven new [operational cases](../tests/operations.test.ts) cover log correlation and redaction, sink failure, protected metrics, health and drain behavior, proxy spoofing, unsafe configuration and migration drift. The existing [PostgreSQL failure assertions](../tests/postgres.test.ts) now check structured SQLSTATE output. The larger experiments run separately from the 177 Vitest cases.

### Browser walkthrough

Starting with synthetic admin v1, tab A previewed the Northstar cutoff change from 45 to 55. The preview showed the protected Bangalore override and inherited Mumbai value. Tab B published 50 as v2. Tab A detected the conflict, explicitly kept 55, rebased against 50 and added `booking.enabled=false`. The preview showed two structural changes, five effective changes and three affected tenants. One publish created v3. History compared v1 and v3. A confirmed restore of v1 created v4 and the other tab refreshed to 45 and enabled. Signing in as the Northstar editor exposed only Northstar and its two children. Direct HTTP isolation tests also checked 403 for Horizon.

### Multi-instance and fault evidence

| Exercise | Observation |
| --- | --- |
| Verified TLS through Caddy | A session and preview worked across different instance headers. A two-change publication sent a hint. An external SDK with a 60-second polling interval observed 45 → 57 during the short stream test. Revocation blocked reads. Scoped requests excluded Horizon and logout invalidated the session. |
| Two independent Node processes, same reviewed version | Concurrent publication returned 201 and 409. Both processes denied the hidden organization. |
| Head locked and single-connection pool busy | `pg_stat_activity` confirmed a lock waiter. Readiness returned 503 and liveness 200. B still read v2 with no premature hint. Releasing the lock allowed v3 and B received its hint 962 ms after release in this drill. |
| Injected database failure | Existing immediate and deferred database-trigger tests showed unchanged persisted state, no successor revision and no post-commit broadcast on failure. |
| Lost client response | Aborted a client while its validated write waited in PostgreSQL. The completed write appeared once as v4. The client could not infer failure from the interruption. See [outcome reconciliation](OPERATIONS-RUNBOOK.md#handle-interruption-or-shutdown). |
| Process kill and network failure | Four SDK clients blocked new reads after failed refresh. A changed the parent while B was offline. All four reconnected to B and observed 54 within 880 ms of starting its replacement in one run. |
| Revocation during outage | Stopped B again, revoked the SDK credential and replaced the human grant. After restart both endpoints refused old access, captured SDK getters failed and the stream count reached zero. |
| Draining and slow subscribers | The queued write finished at v6 before clean shutdown and database verification. SSE tests simulated socket backpressure, disconnect, stalled checks, five-second expiry and timer release. No sustained WAN impairment was emulated. |
| Paused upstream | After a 6.5-second wait, six checks reached only app B. Stopping the disposable database removed both upstreams. Six requests then received 5xx without a backend identifier. Both recovered after database restart. |

## Performance and bottlenecks

The [full report](PERFORMANCE-REPORT.md) records each run, exact endpoint mix, durations, warm-up, p50/p95/p99, success rates, CPU, memory, pool occupancy, transaction timings and propagation delay. Raw [before](evidence/before.json), [after](evidence/after.json) and [query plans](evidence/plans.txt) are retained.

On one Windows workstation with an i5-12500H, Node 26.3.0 and PostgreSQL 15.4, the closed-loop driver used direct HTTP, 15/105/405 tenants, up to 14 grants, 16 streams and 15 changes per batch. Twelve runs per algorithm yielded 5,760 attempts in total, **5,472 successes, 288 expected conflicts and zero unexpected errors**. Each paired race had one winner. These were short synthetic runs.

| 405 tenants after optimization | Attempts/s | Successful responses/s | p95 ms |
| --- | --- | --- | --- |
| One process, repeats 1 and 2 | 67.00 / 69.08 | 63.65 / 65.62 | 94.33 / 94.46 |
| Two processes, repeats 1 and 2 | 115.17 / 96.25 | 109.41 / 91.44 | 68.63 / 77.56 |

The single-process mean grant-evolution phase dropped from 30.98 and 33.53 ms to 23.94 and 24.61 ms. Smaller workloads showed mixed overall throughput. The shared writer lock, whole-snapshot validation, grant comparisons, definition projection rebuilds and full history remain significant costs. A busy pool reached ten connections and five waiters. The locked query timer includes round-trip costs. The lock samples confirm waiting but cannot isolate its exact duration. No write scaling conclusion follows from the mixed workload.

Cross-process SSE probes after optimization took approximately 1.69–2.01 seconds after the writer response. Keeping [PostgreSQL polling](DECISIONS.md#18-coordinate-through-committed-postgresql-state) preserves the existing recovery path and suits this demonstration. The measurements did not justify another broker, a replay model, a shared authorization cache or an additional index.

## Backup and recovery

The [disposable recovery drill](../scripts/ops/recovery.ts) used PostgreSQL 15.4, two new databases and a custom dump. The source contained two organizations, four revisions, one retired binding, a revoked session, a revoked SDK credential, three active grants and seven audit records.

| Measurement | Observed once |
| --- | ---: |
| Dump size | 40,685 bytes |
| Dump duration | 176 ms |
| From start of destination creation through restore, archive scan, inventory and access checks | 798 ms |
| From the same start through quarantine, new administrator login and head verification | 2,067 ms |

All 14 sorted table digests matched the backup-time inventory. The current revision matched and the credentials revoked before backup remained denied. A different SDK key revoked **after** backup was accepted on the fenced copy. The quarantine transaction revoked all old credentials, retired grants, disabled and invalidated previous logins and created a fresh administrator with a recorded audit action. Old access failed and the fresh login succeeded at v4. The fixture databases and dump were removed.

The timings exclude manual investigation, reconciliation, credential rollout and traffic cutover. A proposed configuration RPO of 24 hours and end-to-end RTO of 60 minutes require operational validation. No scheduled backups or guarantees exist. Prior permissions must be reconciled before reopening. See [recovery procedure](OPERATIONS-RUNBOOK.md#back-up-and-restore).

## File inventory

All paths below are relative to the repository root.

| Area | Added | Modified |
| --- | --- | --- |
| Deployment | `Dockerfile`, `.dockerignore`, `compose.deploy.yaml`, `deploy/Caddyfile`, `deploy/env.example`, `deploy/env.mjs`, `deploy/generate.mjs`, `deploy/init.mjs`, `deploy/check.mjs`, `deploy/smoke.mjs` | `.env.example`, `.gitignore` |
| Runtime and HTTP | `src/operations.ts` | `src/server/app.ts`, `index.ts`, `options.ts`, `stream.ts` |
| Application | — | `src/application/access.ts`, `config-service.ts`, `identity.ts`, `review.ts`, `store.ts` |
| PostgreSQL | `src/persistence/recovery.ts` | `src/persistence/cli.ts`, `migrations.ts`, `postgres.ts`, `queries.ts`, `transaction.ts` |
| SDK example | — | `examples/booking/index.mjs`, `scripts/sdk-demo.ts` |
| Verification | `scripts/ops/lab.ts`, `load.ts`, `faults.ts`, `recovery.ts`, `tests/operations.test.ts` | `tests/postgres.test.ts`, `.github/workflows/ci.yml`, `package.json`, `package-lock.json` |
| Documentation | `docs/DEPLOYMENT-GUIDE.md`, `OPERATIONS-RUNBOOK.md`, `PERFORMANCE-REPORT.md`, `PROJECT-OVERVIEW.md`, `PHASE-06-REPORT.md` and `docs/evidence/{before.json,after.json,plans.txt}` | `README.md`, `docs/ARCHITECTURE.md`, `DATABASE-DESIGN.md`, `DECISIONS.md`, `ROADMAP.md`, `SECURITY-DESIGN.md` |

## Remaining boundaries

One Docker host, database and proxy still concentrate failure risk. The measurements are local, short and synthetic. The system has no automatic database failover, coordinated login throttle, external identity recovery, automatic backup schedule or demonstrated production recovery objective. No public certificate lifecycle, remote client network, hosted runner or long soak was validated. Next steps depend on an actual deployment target, data classification, recovery objectives and traffic model. See [work beyond the original roadmap](ROADMAP.md#beyond-the-original-scope).
