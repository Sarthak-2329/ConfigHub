# Explaining ConfigHub in an interview

## 30-second introduction

I built ConfigHub to answer a question a booking team might ask before a rollout. If we raise the cutoff for one organization, which environments change? The console traces the winning override, previews the affected tenants and catches conflicting edits. PostgreSQL commits an approved batch as one revision. A separate Node service uses that configuration without mixing versions inside a booking decision. I tested concurrent publication and recovery locally, including the risk of bringing a revoked key back with an old backup.

[Running example](../examples/booking/index.mjs) · [Demo configuration](../src/application/demo.ts) · [Recovery exercise](../scripts/ops/recovery.ts)

## Two-minute architecture walkthrough

1. **Start at the console.** Choose Production under Northstar. A typed catalog provides defaults. Only exceptions occupy override rows. A trace explains why the cutoff is 45, even though the catalog says 60. A scoped user sees only authorized ancestors. A draft captures its own base while the live page keeps refreshing. [Settings](../web/src/Settings.tsx) · [Draft model](../web/src/draft.ts) · [Resolver](../src/core/model.ts)
2. **Follow the request.** Express handles cookies, bearer tokens, CSRF and transport errors. The identity service loads active credentials. The configuration service checks the operation against a role and tenant bindings. A tenant path governs inheritance. Explicit grants govern access. [HTTP boundary](../src/server/app.ts) · [Identity](../src/application/identity.ts) · [Access](../src/application/access.ts)
3. **Explain one transaction.** A preview produces a candidate and a review token over the authorized before state, result and affected grants. Publication locks the workspace head, reads the latest state, checks permission again and recomputes the review. PostgreSQL commits the live rows, history, scope changes, audit and head together. The memory adapter queues writes for the development demo. [Review](../src/application/review.ts) · [Publication](../src/application/config-service.ts) · [PostgreSQL](../src/persistence/postgres.ts) · [Memory](../src/persistence/memory.ts)
4. **End at the consumer.** Each streaming process rechecks its subscribers. A hint triggers an authorized HTTP refresh. The SDK installs a validated representation and hands out immutable, version-pinned getters. A missed hint can be corrected by polling. A disconnected reader cannot learn about revocation immediately. [Stream](../src/server/stream.ts) · [SDK](../src/client/sdk/client.ts) · [Protocol](../src/client/sdk/protocol.ts)

## Demonstrate a publication

Run `npm run demo`. Sign in as `admin` in two tabs and leave a separate browser profile for `horizon`. See [setup](DEVELOPMENT.md) and the [executable walkthrough](../scripts/browser-check.mjs).

| Action | Observable result | What it proves |
| --- | --- | --- |
| In tab A preview Northstar's cutoff at 55. In B publish 50 from the same starting 45. | A must review the newer v2. | The draft kept its base. |
| In A retain 55, rebase, then add `booking.enabled=false` at Northstar. | Two structural edits, seven effective changes across four tenants. Development keeps 30. | Three cutoff changes plus four booking flag changes. |
| Publish once with a reason. | v3 contains both operations. Horizon Production still has 60 at scoped v1. | The global revision and each grant's visible sequence have different meanings. |
| Compare v1 with v3. Preview v1, confirm and restore. | v4 has v1 configuration. v2 and v3 remain inspectable. | Restore is an audited successor. |
| Issue a key for `mum` and start the [booking example](DEVELOPMENT.md#live-booking-service). Raise Northstar to 57, then revoke the key. | A booking 50 minutes ahead changes from accepted to rejected. Access denial blocks further reads when observed. | The SDK performs a real remote read, separate from the console's simulated clients. |

Use [the HTTP example](API-REFERENCE.md#reviewed-publication) for a shorter demonstration of removing a child override.

## Questions to expect

### How does inheritance work?

Start at the requested tenant. Look for an explicit key, walk parent pointers until a match, then use the definition default if none exists. A stored `false`, `0` or `""` wins. One lookup after indexing takes at most the path depth plus one tenant check. Computing an entire impact diff can involve every tenant and key. [Model](../src/core/model.ts) · [Impact comparison](../src/core/comparison.ts)

### Why PostgreSQL instead of MongoDB?

The invariants cross tenant relationships, typed values, credentials, grants, audit and revisions. Foreign keys and one transaction fit those constraints. A document store could represent snapshots naturally, but we would still have to coordinate related documents and enforce parent integrity. I chose based on those invariants and made no comparative performance claim. [Schema](../migrations/001_relational.sql) · [Security migration](../migrations/002_security.sql)

### Why normalized live state with JSONB history?

Sparse overrides are unique by tenant and key. Relational reads can fetch one ancestry path. A complete revision is simple to retrieve, compare and validate without replaying operations from older code. Storage and serialization grow with the full snapshot. The [history experiment](../scripts/history-measure.ts) evaluated checkpoints, which trade lower storage for reconstruction and replay complexity. [Queries](../src/persistence/queries.ts) · [State writes](../src/persistence/state.ts)

### How are cycles prevented?

New children require an existing parent. Full snapshots go through tree validation. In SQL a generated parent depth and composite foreign key require each step toward the root to decrease depth by one. Following a cycle could never return to the same depth. A separate root constraint prevents a second root. [Migration 001](../migrations/001_relational.sql) · [Constraint tests](../tests/constraints.test.ts)

### Why lock one global head row?

A parent override or definition can change many descendants and several grants at once. A single `FOR UPDATE` gives writers a common order, including access changes. The write transaction reads committed state after acquiring the lock. Multi-query reads use a repeatable snapshot. Disjoint writers also queue, so throughput depends on time under that lock. [PostgreSQL adapter](../src/persistence/postgres.ts) · [Transaction helper](../src/persistence/transaction.ts)

### How are lost updates prevented?

A client submits its observed `expectedVersion`. Under lock a stale applicable version gives 409. The console uses the reviewed route, which also verifies the token and rejects a changed impact. Rebase compares base, latest and proposed states. Identical or compatible operations can be handled automatically. Conflicts require a choice. The compatibility batch route can skip preview for ordinary operations but still checks the version. [Conflict classification](../src/core/conflicts.ts) · [Review rules](../src/application/review.ts) · [Race tests](../tests/postgres.test.ts)

### How do scoped versions limit leakage?

A grant starts at local v1 pointing at the current global revision. New mappings are appended only when that grant's projection changes. History hides global metadata and parent identifiers outside the visible forest. SDK snapshots have a separate opaque version based on the grant, ordinal and ordered content. These rules hide unrelated revision gaps. They do not eliminate timing side channels or hide shared catalog definitions. [Access evolution](../src/application/access.ts) · [Scoped reads](../src/application/config-service.ts) · [Security tests](../tests/security-postgres.test.ts)

### Why server-side sessions instead of JWTs?

A shared credential digest lets both instances observe revocation and changed grants at authorization time. A self-contained long-lived token would need a revocation mechanism or tolerate delayed invalidation. The cost here is a database dependency. Browsers use HttpOnly cookies and CSRF checks. Machine clients use an expiring exact-tenant bearer. [Identity](../src/application/identity.ts) · [HTTP checks](../src/server/app.ts) · [Credential persistence](../src/persistence/security.ts)

### Why SSE instead of WebSockets? Why polling instead of Redis or Kafka?

Only the server needs to push a change hint. Reviewed writes remain HTTP requests. Local publication wakes the stream immediately. While clients are connected, a two-second database poll discovers remote commits and rechecks authorization. Disconnects can lose intermediate hints. Polling adds read load and latency but allows recovery from the authoritative head without operating another service. [Stream lifecycle](../src/server/stream.ts) · [Browser refresh](../web/src/use-workspace.ts) · [SSE tests](../tests/sse.test.ts)

### What does an ETag save?

The client sends its previous tag with `If-None-Match`. The server authenticates, resolves and serializes the representation before deciding whether to send 304. This saves body bytes. Authorization, computation, headers and the round trip remain. In one local run with 500 settings, 20 full responses transferred 615,960 body bytes. Twenty unchanged responses transferred zero body bytes. [Endpoint](../src/server/app.ts) · [Measurement](../scripts/sdk-measure.ts) · [Evidence](evidence/phase7-sdk.txt)

### What happens during failure?

- **Database unavailable.** Readiness can fail while liveness succeeds. A blocked writer emits no early hint. If the response disappears after commit, inspect history and the audit record before retrying. There is no general idempotency key. [Fault exercise](../scripts/ops/faults.ts) · [Runbook](OPERATIONS-RUNBOOK.md)
- **SDK disconnected.** Failed refreshes block reads by default. Automatic modes back off. Opt-in offline tolerance has an age bound and cannot outlast credential expiry. A captured getter pins data while still checking readability. A 401 or 403 terminates the client and blocks old getters. Already copied primitive values cannot be withdrawn. [Client](../src/client/sdk/client.ts) · [Transport](../src/client/sdk/transport.ts) · [Cache tests](../tests/sdk-cache.test.ts)
- **Rollback or database restore.** Configuration rollback validates an earlier snapshot against current tenant identity and types. Affected grants can be revoked and no historical login is restored. A database dump contains old access records. Isolate it, verify the archive, quarantine restored access and reconcile changes before reopening. [Restore checks](../src/application/review.ts) · [Grant evolution](../src/application/access.ts) · [Quarantine](../src/persistence/recovery.ts)

### How would you scale it?

Measure lock waits, grant projection time, snapshot size, per-stream authorization cost and connection-pool pressure under a representative sustained workload. Consider independent workspace heads only with clear boundaries for shared defaults and cross-workspace changes. Evaluate notification-assisted refresh with periodic reconciliation if latency justifies it. Prioritize shared abuse controls, independently recorded revocations and tested backup cutover before external traffic. These are proposals. [Workload](../scripts/ops/load.ts) · [Measured limits](PERFORMANCE-REPORT.md) · [Roadmap](ROADMAP.md)

## Resume bullets

Use the ones that match your own contribution. The [release report](PHASE-07-REPORT.md) gives environment details and separates baseline measurements from final regression checks.

- Built a TypeScript configuration service and React console with typed tenant inheritance, impact previews, optimistic concurrency checks and audited PostgreSQL rollback. [Implementation](../src/application/config-service.ts)
- Validated the service and SDK with 185 automated tests across 22 files on Windows and Linux using PostgreSQL, plus a browser scenario covering conflicts, authorization and credential revocation. [Verification](PHASE-07-REPORT.md#regression-results)
- Exercised 144 competing publication pairs in 12 short local synthetic runs at 15, 105 and 405 tenants. Each pair produced one commit and one expected version conflict. [Recorded runs](evidence/phase7-load.json)
- Packaged a Node SDK with version-pinned reads, SSE and conditional requests. Observed zero response-body bytes for 20 unchanged reads of a 500-setting synthetic fixture. [Transfer experiment](evidence/phase7-sdk.txt)
- Rehearsed isolated PostgreSQL dump and restore, matched 14 table digests and tested quarantine of credentials revoked after backup. [Recovery exercise](../scripts/ops/recovery.ts)

Do not convert these into production traffic, availability, customer, latency or recovery guarantees. The two-process tests ran on one host.
