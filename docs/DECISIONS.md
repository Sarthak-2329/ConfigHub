# Design decisions

## 1. Resolve overrides at read time

**Question.** What happens when a parent setting changes for thousands of descendants?

Store only explicit overrides and walk toward the root. Children without local overrides pick up their nearest ancestor automatically. Storing a materialized value per descendant could speed reads, but would require invalidating or rebuilding derived state on every affected branch. The current cost depends on tree height. Benchmark realistic depth and read volume before adding a cache.

## 2. Use one optimistic version for the workspace

Consider two platform administrators starting at global v7. Both can submit changes against v7. ConfigHub locks the head row and compares the submitted version before preparing the change. The winner appends v8 and the loser gets a conflict. An editor must reopen the draft to base it on v8.

Scoped clients now compare their own sequence against the projection under this same lock. Admin writers retain the global check. A separate write lock per tenant would reduce contention between independent branches. A child also depends on parent changes and shared definitions, so deciding whether an edit is still valid would require tracking more dependencies. The global version keeps this rule easy to explain at the cost of unrelated conflicts. The lock covers validation, relational updates, the history insert and the head update. This makes the critical section longer. A stale request fails before applying any changes.

## 3. Publish whole snapshots

Each history row has relational audit metadata and one JSONB snapshot. Current reads use the live tables. An invalid batch never writes a prefix. A reader can reconstruct v42 with one row and no event replay. A rollback is another append, so a consumer that accepts only higher versions will still observe the restoration.

The cost is copying and storing unchanged data. Each batch scans collections for lookups and replacements, and history grows without retention. An event log with periodic checkpoints could reduce duplication but would add replay, compatibility and recovery work. Measure revision size and query cost before choosing that design.

## 4. Treat SSE as an invalidation signal

The browser needs to learn that a new revision exists. A small one-way event and a normal HTTP read meet that need. A WebSocket would add bidirectional connection management. Durable event replay would require retaining events and defining delivery semantics.

A hint can be lost between a commit and notification. Reconnecting or polling the store recovers the current head. This is appropriate for a latest-state console. A consumer that must process every transition should not use the stream as an audit feed. The shared poll reduces database queries per connected browser, while sending each event still costs work per subscriber.

## 5. Capture a stable SDK view

A service might read `booking.enabled` and `booking.cutoffMinutes` during one booking. Reading a mutable global cache twice could combine settings from different revisions. Capturing one view pins both reads to one validated set of values. The next operation can take a fresh view without blocking on the network.

The packaged client blocks reads on a failed network check by default. A bounded offline policy can permit continued use. A 401 or 403 clears the active entry, stops synchronization, invalidates getters and queues cache deletion. The application cannot revoke an earlier copy of a primitive.

## 6. Keep a single application and a shared domain

The server uses the TypeScript resolver for both the console and SDK projections. The v1 SDK only consumes typed effective values. Separate implementations would make it easy for fallback rules or bounds to diverge. The store interface also makes it possible to test the same append contract against memory and PostgreSQL.

Only administrators can fetch the entire tree. The service projects the shared resolver's output for granted subtrees. SDK callers receive one tenant's values. React hides unavailable controls for usability. Authorization always happens on the server.

## 7. Keep the demo explicit

`npm run demo` forces ephemeral storage, regardless of local database configuration. Binding to loopback and rejecting an in-memory production launch reduce accidental exposure. The in-memory launcher uses fixed synthetic logins. Direct PostgreSQL initialization requires explicit first-user bootstrap. A separate deployment job can provision synthetic logins on a new database with an explicit demo flag and randomly generated password. A build artifact proves compilation and packaging. It does not establish deployment readiness.

## 8. Lock the resource that represents the decision

During initialization there may be no head row to lock. The transaction advisory lock from Phase 1 still protects migrations, including against a legacy writer during cutover. Ordinary publication uses `SELECT ... FOR UPDATE` on the singleton head. The same row can answer health checks without sorting history.

A second writer at read committed waits and checks the updated version. A separate statement then reads the relational base. Combining a waiting lock and independent aggregates in one statement could pair a newly locked head with older data. Serializable transactions would need a retry policy, while the shared head already serializes every supported mutation.

## 9. Separate live data from historical evidence

A JSONB document made bootstrap and restoration straightforward, but even asking for a tenant's overrides depended on a whole workspace read. Normalizing current tenants, definitions and assignments gives PostgreSQL real keys and selective queries. Scalar JSONB preserves the distinctions among false, zero and an empty string.

Duplicating the current state in history is deliberate. An append-only log could reduce storage but would require replay. Checkpoints would bound replay at the cost of maintaining two recovery mechanisms. For now the service pays for one full snapshot per commit and verifies that the active one matches the live projection during migration and on demand.

## 10. Make hierarchy cycles impossible by construction

A parent reference alone allows two tenants to reference one another. The composite foreign key requires each parent to be one level closer to depth zero. Following a cycle would require a strictly decreasing nonnegative integer to return to its starting value. The extra depth column and unique index buy a local database check even for bulk inserts. Future reparenting would require revising descendant depths atomically.

The [database design](DATABASE-DESIGN.md) covers the exact constraints, SQL plans, legacy verification and recovery boundaries.

## 11. Separate identity from a mutable tenant name

Grants refer to immutable binding UUIDs. A restored or recycled textual tenant ID alone conveys no access. Destructive restores invalidate affected grants, including the historical mapping. Reassignment requires an administrator, which costs extra operational work in exchange for a clear ownership boundary.

## 12. Use revocable sessions and scoped versions

An online authorization check lets logout, disabling, grant replacement and machine revocation take effect on the next authenticated operation. Signed self-contained tokens would move part of the check out of the database, but immediate revocation would still require a lookup or a short validity window. Per-grant version mappings keep unrelated activity out of API responses and notifications, at the cost of work under the global writer lock. See [security design](SECURITY-DESIGN.md) for the threat model and failure cases.

## 13. Revalidate a complete, scoped representation

The authenticated endpoint hashes a deterministic body for one grant. Unrelated commits leave the tag stable. Including the content in the opaque version protects against reuse of the same grant-local ordinal after a restore. A conditional hit avoids retransmitting the body. The server still authenticates and builds the projection. An early global version check could reveal another organization's activity.

A delta could reduce bytes for a small edit to a large projection. It would also need a base identifier, ordered patches, gap detection, schema and grant transitions, reconstruction validation and a full recovery path. The [local measurements](PHASE-04-REPORT.md#measurements) show the cost of sending changed snapshots and the zero-body unchanged case. The current workload offers insufficient evidence to justify a patch protocol.

## 14. Separate liveness, data validity and permission

An SSE heartbeat indicates an open connection. Only the authenticated GET can validate a snapshot. Polling covers a missed event and reconnects always recheck the current representation. A single in-flight request avoids ordering opaque versions. Retries use jitter to spread out simultaneous recoveries, with a ceiling on the delay between attempts.

Local persistence and offline serving require separate choices. Signed plaintext records detect edits and bind validation time to the server, scope and credential. They expose values to filesystem readers. The default denies offline reads. An application accepting stale data must also accept delayed discovery of revocation. Read [the exact time rules](SDK-DESIGN.md#freshness-and-offline-reads) before choosing a budget.

## 15. Bind a review to its observable impact

Client-side drafts avoid a new persistence and access lifecycle. Drafts end with a lost session or tab. The server computes impact on demand. A session-bound token covers the reviewed projection and ordered operations. Recomputing the same result under the publication lock detects even a masked parent edit that would become visible only after an override is removed. The cost is more work while writers wait. The compatibility endpoint remains available for existing direct batches. Rollback and definition updates always require review.

## 16. Require deliberate conflict resolution

A three-way comparison separates independent edits from identical outcomes and incompatible changes. Carrying forward a proposed override can pin a value after its parent changed. The editor therefore exposes that decision, revalidates the resolved ordered batch and requires another review. Grant loss stops the request. Cursors and comparisons use the visible history sequence to avoid exposing other organizations' activity.

## 17. Keep full history while measuring replay

Full snapshots let a reader fetch one committed state and let a restore validate one historical document. The [storage experiment](PHASE-05-REPORT.md#history-experiment) found lower allocation for events and checkpoints on synthetic workloads. Replay costs, compatibility across resolver versions and recovery after a broken chain would become part of ordinary reads. The evidence supports retaining full history for this phase. The prototype remains under scripts.

## 18. Coordinate through committed PostgreSQL state

The UI and SDK need the most recent authorized state. Intermediate changes are available through history where permitted. Publishing a hint cannot grant access. Every connection rechecks its own credential and scope.

| Option | Delivery and failure recovery | Infrastructure and cost |
| --- | --- | --- |
| Shared head poll, selected | A local commit prompts a check. Another process polls every two seconds while subscribed. Reconnect reads current state. Intermediate versions can coalesce. | One shared head lookup per polling process plus per-subscriber authorization. Polling adds delay and steady database work. |
| [PostgreSQL LISTEN/NOTIFY](https://www.postgresql.org/docs/current/sql-notify.html) plus polling | Send a generic hint inside the committing transaction. It becomes eligible for delivery at commit. Listeners can miss messages while disconnected. Subscribe, read the current state and maintain periodic recovery checks. | No additional server. Requires a dedicated listening session per app, reconnection and health handling. It could reduce latency between instances. |
| [Redis Pub/Sub](https://redis.io/docs/latest/develop/pubsub/) | At-most-once hints with no disconnected replay. A crash between database commit and publish also loses a hint. Polling or authoritative reads remain necessary. | Adds a broker, credentials, networking and separate failure handling. |
| [Kafka](https://kafka.apache.org/41/getting-started/introduction/) or a durable log | Retained records support replay with offsets. Consumers must handle retries, ordering per partition and duplicates. Atomic handoff from PostgreSQL would require a design such as an outbox. | Adds durable broker storage, retention, access control, partition management and consumer operations. Useful when every transition has downstream work. |

The six post-change cross-process probes completed in approximately 1.69–2.01 seconds after the writer response. This is adequate for the local walkthrough. If a tighter freshness target emerges, measure LISTEN/NOTIFY with polling fallback first. None of these alternatives removes the need for authorization or fixes a serialized writer. See [performance evidence](PERFORMANCE-REPORT.md).

## 19. Terminate TLS at a single local edge

Caddy provides local CA issuance, active HTTP health checks, load balancing and streaming in a small configuration. Nginx can also terminate TLS and proxy SSE, with separate choices for certificate management, buffering and active upstream health. Caddy met the local requirements in the [tested stack](DEPLOYMENT-GUIDE.md). The edge remains a failure point. Trusting its private proof is appropriate only with isolated upstreams and protected secret distribution. The runtime role gets data permissions separately from migration ownership.

## 20. Make operations visible without changing transactions

The shared request context carries identifiers and timers across async calls. JSON logs support debugging while the database audit is the committed actor record. A protected Prometheus endpoint can be scraped directly or by a private collector. No monitoring containers are prerequisites. Limiting labels to route templates, status, instance and fixed categories keeps cardinality bounded. This sacrifices per-tenant dashboards and removes a source of cross-tenant disclosure.

## 21. Reuse resolver indexes only inside a publication

Repeated resolver construction was measurable during authorization projection. Share one immutable index per snapshot in that comparison. Continue checking every grant, binding, visible root and masked value. A cross-request cache would need invalidation on configuration and identity changes. Skipping grants based only on changed keys could miss an inherited change. The [paired local measurements](PERFORMANCE-REPORT.md#optimization-and-trade-offs) justify the smaller change.

## 22. Reset access after an offline restore

A consistent backup captures the truth at one time. The [recovery test](PHASE-06-REPORT.md#backup-and-recovery) showed that a later revocation can disappear after restoring an earlier archive. Without authoritative external identity reconciliation, the safe local procedure invalidates all old credentials and grants, disables the old identities and adds a new recovery administrator. This sacrifices immediate access and requires manual review. Ordinary configuration rollback leaves security state current.
