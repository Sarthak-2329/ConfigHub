# Performance report

## What the experiment answers

How much time does ConfigHub spend serving a mixed workload, which part of publication is expensive, and what changes with a second application process? The largest fixture used 405 tenants, 25 definitions, 400 explicit overrides and 14 active grants. **The single workspace lock remained a serialization point.** The second process helped the mixed workload in these short runs. The experiment does not establish independent write scalability or a capacity limit.

[Before measurements](evidence/before.json) · [After measurements](evidence/after.json) · [PostgreSQL plans](evidence/plans.txt) · [Driver](../scripts/ops/load.ts)

## Reproduce

Use a disposable loopback PostgreSQL database and set `TEST_DATABASE_URL` in the calling process using the [test instructions](DEVELOPMENT.md#integration-tests-and-query-plans). The role needs permission to create schemas. Use a URL without query parameters. Keep the cluster dedicated to the experiment.

```sh
npm ci
npm run build
npm run db:explain
npm run ops:load
```

The driver creates a UUID schema per run and starts one or two compiled Node child processes on ephemeral loopback ports. It uses generated test credentials, consumes each HTTP body and removes the schema on exit. `.local-ops/load.json` is overwritten after each completed run. The saved JSON files under `docs/evidence` are preserved. `ROUNDS` defaults to 12 and `REPEATS` to 2. The second repeat reverses the process-count order. Rebuilding after the optimization matters because the child uses `dist`. To reproduce the original algorithm in a separate checkout of this implementation, use the Phase 5 `src/application/access.ts` from `270ef01` with this phase's harness and metrics. The measured baseline had the same instrumentation and built a resolver for each projection.

The machine ran Windows 10.0.26300 x64, Node 26.3.0 and PostgreSQL 15.4 on a 12th Gen Intel Core i5-12500H with 16 logical processors and 15.692 GiB RAM. The client, application processes, database and other desktop processes shared one machine. The reference Docker deployment was present. Timed requests used direct HTTP on loopback with PostgreSQL, bypassing Caddy and TLS. Each process had a 10-connection pool. No database cache flush, CPU pinning or isolation from background activity was attempted.

## Workloads

The five seed tenants include the global root, two organizations and two existing children. New tenants are assigned breadth-first below the two organizations, using the fan-out parameter below for generated children. Depth counts edges from the root. Existing children can raise the actual degree of Northstar above the generator's fan-out. Overrides and history counts are initial sizes. The scoped editor and machine credential cover Northstar and Mumbai respectively. Other viewers cover different generated subtrees. The history starts with the seed, then a bulk fixture revision and single-parent edits before grant assignment.

| Tenants | Fan-out parameter | Max depth | Definitions | Overrides | Grants including admin and SDK | Initial revisions | Batch width | SSE streams |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 15 | 3 | 3 | 8 | 12 | 4 | 10 | 1 | 2 |
| 105 | 4 | 4 | 15 | 100 | 8 | 30 | 5 | 8 |
| 405 | 3 | 6 | 25 | 400 | 14 | 60 | 15 | 16 |

A cycle comprises three waves of six concurrent requests, followed by two overlapping publication attempts. Clients wait for each wave. The driver alternates endpoints in the two-process runs and keeps the SSE clients on the final process. It samples pool usage and PostgreSQL lock waits at cycle start and approximately 12 ms after dispatching the writes. A cycle waits for its samples. This controlled, closed-loop pattern includes sampling time and imposes a throughput ceiling on fast runs.

| Request | Count per cycle | Expected response |
| --- | ---: | --- |
| Effective values for rotating tenants | 4 | 200 |
| SDK snapshot of unchanged Mumbai with matching ETag | 4 | 304 after authentication and resolution |
| Scoped effective read | 3 | 200 |
| Rotating historical snapshot | 3 | 200 |
| History page with publish filter and limit 4 | 2 | 200 |
| Ordered draft preview including impact and token | 2 | 200 |
| Same-base reviewed publication race | 2 | One 201 and one 409 |

Each run includes a separate first effective read, one propagation probe and three untimed warm-up cycles. The first read is after readiness and before application traffic for the fixture. It is not a cold disk test. The main timing excludes setup, SSE connection establishment, warm-up, a subsequent definition revision and cleanup. Each measured run has 240 HTTP attempts, 228 successful responses including 304s, 12 expected conflicts, 12 actual publications and zero unexpected errors. The driver fails on a wrong status or write pair. Scrapes, probes and idle stream frames are excluded from request counts.

## Results after resolver reuse

Each row is a separate warmed run. Latency is end-to-end through body consumption, including expected conflicts. Percentiles use the nearest rank. The JSON also provides route-specific counts and percentiles. Short runs and 24 publication attempts per row make the tails particularly noisy.

| Tenants | Nodes | Run | Seconds | Attempts/s | Successes/s | p50 ms | p95 ms | p99 ms | First read ms |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 15 | 1 | 1 | 0.682 | 352.02 | 334.42 | 10.36 | 17.92 | 23.19 | 17.80 |
| 15 | 2 | 1 | 0.591 | 406.32 | 386.01 | 7.74 | 16.73 | 20.90 | 12.70 |
| 105 | 1 | 1 | 1.166 | 205.82 | 195.53 | 18.76 | 31.10 | 38.17 | 21.20 |
| 105 | 2 | 1 | 0.949 | 252.98 | 240.33 | 12.81 | 30.47 | 37.32 | 16.35 |
| 405 | 1 | 1 | 3.582 | 67.00 | 63.65 | 59.08 | 94.33 | 116.03 | 25.38 |
| 405 | 2 | 1 | 2.084 | 115.17 | 109.41 | 25.70 | 68.63 | 85.13 | 26.43 |
| 15 | 2 | 2 | 0.633 | 379.02 | 360.07 | 7.57 | 16.49 | 22.63 | 16.69 |
| 15 | 1 | 2 | 0.684 | 351.05 | 333.50 | 10.80 | 17.08 | 22.53 | 20.49 |
| 105 | 2 | 2 | 0.948 | 253.05 | 240.40 | 12.63 | 29.35 | 40.49 | 19.24 |
| 105 | 1 | 2 | 1.213 | 197.93 | 188.04 | 19.07 | 32.59 | 42.23 | 18.95 |
| 405 | 2 | 2 | 2.493 | 96.25 | 91.44 | 29.91 | 77.56 | 89.99 | 26.30 |
| 405 | 1 | 2 | 3.474 | 69.08 | 65.62 | 56.48 | 94.46 | 113.19 | 22.64 |

**Totals.** Each algorithm completed 2,880 measured requests across twelve runs. Each had 2,736 successes and 144 expected conflicts. The observed unexpected error fraction was 0/2,880 in each case. There were 288 paired races across the two datasets. Every pair produced one committed revision and one conflict.

## Resources, contention and propagation

CPU is the sum of application process user and system seconds between scrapes. RSS is the largest sampled sum across application processes. These exclude PostgreSQL and the driver. Busy and queued are the highest sampled values in any one pool. Lock samples count observations with at least one matching app backend waiting on a lock during `FOR UPDATE`. Each row has 24 samples. The two sample points deliberately include the likely contention period. They cannot estimate the fraction of all time spent waiting.

| Tenants | Nodes | Run | CPU s | RSS MiB | Busy / 10 | Queued | Lock samples / 24 | Mean head query ms | Mean transaction ms | SSE catch-up ms |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 15 | 1 | 1 | 0.56 | 99.1 | 6 | 0 | 1 | 5.57 | 12.88 | 43.2 |
| 15 | 2 | 1 | 0.75 | 167.1 | 3 | 0 | 1 | 5.23 | 12.53 | 2006.6 |
| 105 | 1 | 1 | 1.14 | 141.0 | 9 | 0 | 11 | 10.61 | 25.73 | 82.8 |
| 105 | 2 | 1 | 1.33 | 213.5 | 8 | 0 | 10 | 11.06 | 25.13 | 1940.2 |
| 405 | 1 | 1 | 3.58 | 177.6 | 10 | 3 | 12 | 29.86 | 75.00 | 114.6 |
| 405 | 2 | 1 | 2.92 | 324.0 | 10 | 5 | 11 | 26.82 | 60.03 | 1688.8 |
| 15 | 2 | 2 | 0.95 | 167.4 | 4 | 0 | 0 | 5.25 | 12.31 | 2005.5 |
| 15 | 1 | 2 | 0.70 | 98.3 | 6 | 0 | 1 | 5.84 | 13.37 | 56.6 |
| 105 | 2 | 2 | 1.36 | 211.3 | 7 | 0 | 9 | 10.81 | 24.70 | 1921.6 |
| 105 | 1 | 2 | 1.11 | 141.5 | 9 | 0 | 10 | 11.28 | 27.40 | 79.5 |
| 405 | 2 | 2 | 3.53 | 321.7 | 10 | 5 | 11 | 30.38 | 69.67 | 1703.1 |
| 405 | 1 | 2 | 3.33 | 155.6 | 10 | 3 | 12 | 33.07 | 82.63 | 113.6 |

Head timing spans the locked SELECT, server processing, transport and driver scheduling. The publication timer includes pool acquisition and rollback or commit, including losing writers. Pure lock wait duration was not isolated. The separate fault drill held the head row until `pg_stat_activity` showed a real lock waiter, verified readiness failure and released it deliberately.

SSE time starts after receiving the probe publication response and ends when the last subscriber's next version is read. A notification might already be buffered. The two-process probe uses a writer on A and subscribers on B, so it exercises the shared two-second database poll. There is one probe per run. The 1.69–2.01 second cross-process observations justify keeping this mechanism for a local demo that tolerates a poll interval. They are neither a delivery deadline nor a recovery guarantee.

## Optimization and trade-offs

Profiling showed `evolve` repeatedly validating and indexing both entire snapshots inside the grant loop. In the 405-tenant single-process runs this phase averaged 30.98 and 33.53 ms per successful publication. [The change](../src/application/access.ts) constructs at most one resolver for each side of the comparison per transaction. Each grant still uses its own roots, binding checks, projection, masking, equality check and local version decision. No authorization result or effective row is cached across requests.

| Tenants | Nodes | Run | Grant ms before | Grant ms after | Attempts/s before | Attempts/s after |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 15 | 1 | 1 | 0.55 | 0.47 | 363.28 | 352.02 |
| 15 | 2 | 1 | 0.81 | 0.60 | 364.32 | 406.32 |
| 105 | 1 | 1 | 4.90 | 3.31 | 195.99 | 205.82 |
| 105 | 2 | 1 | 5.83 | 3.81 | 226.32 | 252.98 |
| 405 | 1 | 1 | 30.98 | 23.94 | 62.23 | 67.00 |
| 405 | 2 | 1 | 34.76 | 22.48 | 95.29 | 115.17 |
| 15 | 2 | 2 | 0.70 | 0.58 | 380.44 | 379.02 |
| 15 | 1 | 2 | 0.56 | 0.46 | 349.31 | 351.05 |
| 105 | 2 | 2 | 5.38 | 4.04 | 247.84 | 253.05 |
| 105 | 1 | 2 | 4.75 | 3.54 | 178.26 | 197.93 |
| 405 | 2 | 2 | 36.80 | 26.84 | 90.74 | 96.25 |
| 405 | 1 | 2 | 33.53 | 24.61 | 61.04 | 69.08 |

The two single-process large runs dropped to 23.94 and 24.61 ms in that phase. Mixed throughput did not improve in every small run. Reusing immutable indexes has a bounded lifetime and avoids the invalidation risks of a global cache. A changed-subtree algorithm could do less work but would need to handle inherited fallback, hidden ancestors, catalog changes and retired identities. It was deferred. The original race, access, rollback and SDK suites passed after the change.

## Other observations

- On the 405-tenant final runs, mean base reads ranged from 5.16 to 12.87 ms, security loads from 6.11 to 9.17 ms, impact comparison from 3.11 to 3.34 ms and token computation from 2.19 to 2.42 ms. These timings overlap broader operations. Keep publication-time revalidation even when preview has just completed.
- The larger runs reached ten busy connections and up to five waiters in a pool. A second instance increases the possible aggregate connection count. Budget for the database and other clients before increasing pool size. Writers still queue on one head row.
- Each large run included one additional reviewed definition publication directly through the service. Elapsed times ranged from 113.85 to 126.30 ms. The database rebuilds the relational projection on a definition revision. The sample is too small for a latency contract.
- The large history relation occupied 729,088–737,280 bytes after the measured cycles, including indexes and TOAST. Each accepted revision stores a complete snapshot. The [Phase 5 storage experiment](PHASE-05-REPORT.md#history-experiment) measured the replay alternatives. No archive rewrite was performed.
- The independent `db:explain` fixture traced 12 rows for the t2048 lineage. An unfiltered page used a backward primary key scan of 21 rows. A grant page used a backward index-only scan with 21 heap fetches. The selective rollback filter scanned 201 history rows and discarded 450 audit rows. That fixture measures a different filter from the load driver's common publish filter. No index was added without measured operational benefit.

Before making capacity commitments, repeat with longer open-loop traffic, varied grants, slow links, realistic churn, cache states, independent client hardware and explicit resource limits. Include database CPU, I/O and WAL measurements, longer outage durations and tail distributions during deploys.
