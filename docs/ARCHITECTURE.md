# ConfigHub architecture

ConfigHub is one HTTP application with a React console and a separately packaged Node.js client. One workspace holds a tree of tenants and a single sequence of revisions. Tenant IDs describe inheritance. They do not establish who can read or edit data.

## Trust boundaries

```mermaid
flowchart LR
  Browser[React console] -->|HttpOnly cookie and CSRF| HTTP[Express]
  Machine[Service SDK] -->|Bearer credential| HTTP
  HTTP --> Identity[Identity service]
  HTTP --> Config[Config service]
  HTTP --> Stream[Version stream]
  Stream --> Config
  Identity --> Policy[Application authorization]
  Config --> Policy
  Config --> Rules[Shared resolver]
  Config --> Store[Store transaction]
  Identity --> Store
  Store --> PG[(PostgreSQL)]
  Store --> Memory[Local memory]
```

The browser and SDK are outside the trusted application. Express resolves the presented credential and establishes a principal. Application services verify it against the state used by each operation. The persistence adapters and database are trusted infrastructure. See [security design](SECURITY-DESIGN.md).

## Module boundaries

| Location | Responsibility | Depends on |
| --- | --- | --- |
| `src/core/model.ts` | Types, validation, change application, immutable results, resolver and seed data | Language and runtime primitives |
| `src/core/comparison.ts`, `conflicts.ts` | Stable resource indexing, effective and structural diffs, conflict classification | Domain model and projected values |
| `src/application/review.ts`, `history.ts` | Authorize candidates, check ownership, bind reviews and cursors to the caller | Domain, security policy, store contract and Node crypto |
| `src/application/config-service.ts` | Validate publication envelopes, build a revision against the store-provided base or rollback source | Domain and store interface |
| `src/application/access.ts`, `identity.ts` | Credential checks, scope evaluation, binding lifetimes, projection changes and administrator operations | Domain, Node crypto and store contract |
| `src/persistence/security.ts` | Map relational identity, grant, credential and audit state into the active transaction | PostgreSQL and security types |
| `src/application/store.ts` | Store contract, version conflict and append invariants | Domain |
| `src/persistence/memory.ts` | Isolated local state and append checks | Store contract and domain |
| `src/persistence/postgres.ts`, `transaction.ts` | Transaction ownership and locking | Store contract and PostgreSQL driver |
| `src/persistence/queries.ts`, `state.ts` | Single-statement projections, current-state changes and archive inserts | PostgreSQL and domain types |
| `migrations/`, `src/persistence/migrations.ts`, `cli.ts` | Versioned SQL, legacy import, migration checks and verification commands | PostgreSQL, domain and state projection |
| `src/server/app.ts` | REST routes, transport validation, error mapping and post-commit notifications | Service, store contract, Express and stream |
| `src/server/stream.ts` | Connected responses, latest-version checks, heartbeats and disconnects | Store contract and HTTP response type |
| `src/dev.ts` | Add the Vite development listener to the API process | Vite and server entry point |
| `src/server/index.ts`, `options.ts` | Select storage, enforce listener and proxy constraints, verify startup, serve assets and drain | Concrete adapters and HTTP app |
| `src/operations.ts` | Request context, structured operational logs, bounded metrics and pending work | Node, Prometheus client and HTTP/DB types |
| `src/persistence/recovery.ts` | Offline history verification and isolated access reset | PostgreSQL, domain and identity helpers |
| `deploy/`, `compose.deploy.yaml` | Synthetic initialization, TLS, health routing and isolated smoke tests | Docker, Caddy, compiled app and SDK |
| `scripts/ops/` | Mixed load, process fault and backup rehearsals | Compiled server, isolated PostgreSQL and SDK |
| `src/client/sdk/protocol.ts` | Shared v1 contract, canonical serialization, validators and credential fingerprint | Node crypto and typed errors |
| `src/client/sdk/client.ts`, `transport.ts`, `cache.ts` | Pinned reads, request scheduling, conditional HTTP, SSE, local cache and time limits | Protocol, Node standard library and Fetch |
| `src/client/config-client.ts` | Legacy numeric API for existing source callers | Domain and Fetch |
| `examples/booking/` | Independent decision-making application | Locally packed SDK |
| `web/src/` | Console, pinned workspace reads, tab-local drafts, review and history views, simulations | React, shared domain and HTTP |

The HTTP app accepts an injected store. The tests can use the same handlers with a fresh memory store without starting the normal entry point. The console can use the domain model. The SDK consumes the server's resolved values. Its distributed package has no dependency on the server, React, the database driver or the repository's domain tree. The server imports the v1 protocol module directly.

## Read path

A snapshot contains a version, tenants, setting definitions and explicit overrides. A definition holds a key, type, description, default and optional numeric bounds. An override identifies a tenant and key and stores one scalar. The resolver validates one root, unique IDs and keys, reachable parents, acyclic paths, and unique valid override pairs. It builds maps of parent IDs, owned frozen definitions and scalar overrides.

For `resolve("mum", "booking.cutoffMinutes")` in the original PostgreSQL seed, check Mumbai first, then Northstar. The [demo initializer](../src/application/demo.ts) labels Mumbai as Production and Bangalore as Development and adds Staging plus three environments for Horizon. It runs for memory and fresh HTTPS demo workspaces. The migration path keeps previously committed seeds intact. Stop at Northstar's 45. The result records `source: "northstar"` and `inherited: true`. Bangalore finds its own 30 and reports `inherited: false`. A missing override all the way to the root selects the definition default of 60 with `source: null`. Only absence triggers fallback. A value of `false`, `0` or `""` terminates the search.

With T tenants, D definitions and R overrides, index construction takes expected O(T + D + R) time and space. Each visited parent path is marked verified. A single indexed lookup takes expected O(h) time for height h. Listing all effective settings takes O(D × h) after indexing. The effective-settings endpoint constructs an index for each request. The administrator and machine effective endpoints use the PostgreSQL lineage query. Scoped human projections are computed inside the service from a coherent workspace. The memory store supplies the full local tree. Both paths reuse the same resolver. The [mixed workload report](PERFORMANCE-REPORT.md) records latency and PostgreSQL plans. During grant evolution the service lazily builds at most one index for each of the before and after snapshots and computes each authorized projection separately.

## Review boundary

The Settings table always shows live data. The [draft](../web/src/draft.ts) keeps an ordered batch and its original workspace while SSE refreshes the live view. Adding an operation changes only React state. Preview, comparison and three-way conflict analysis are authenticated read transactions. No draft table or review queue exists. The server projects both sides before diffing. For scoped forests the effective rows come from the resolver on the complete tree. A local subtree cannot reconstruct a hidden ancestor's contribution.

The console submits a review token with the original operations. The service validates them again and recomputes the impact inside the locked commit. This also protects a proposed override removal if the previously masked parent changed. A stale review requires another preview. Only a committed successor reaches the stream. See [change management](CHANGE-MANAGEMENT-DESIGN.md) for the three sequence diagrams.

## Write path

```mermaid
sequenceDiagram
  participant UI as Editor
  participant API as Express
  participant Service as ConfigService
  participant Store as Revision store
  participant SSE as VersionStream
  UI->>API: POST changes with expectedVersion N
  API->>Service: publish(body)
  Service->>Store: commit(buildRevision)
  Store->>Store: BEGIN and lock workspace head
  Store->>Service: locked base, current grants and history reader
  Service->>Service: reauthenticate and authorize
  alt visible version differs from N
    Store->>Store: ROLLBACK
    Store-->>Service: conflict
    Service-->>API: conflict
    API-->>UI: 409 with message
  else authorized and visible version equals N
    Service->>Service: apply batch or copy rollback target
    Service-->>Store: global successor, audit and scope updates
    Store->>Store: persist live rows, history, scopes, audit and head
    Store->>Store: COMMIT
    Store-->>Service: committed revision
    Service-->>API: authorized result
    API->>SSE: recheck visible versions
    API-->>UI: 201 with revision
  end
```

1. Express parses route versions and limits request size. The service checks the envelope, expected version and reason. It passes the store a function that can build a revision using only the supplied base, security state and history reader.
2. PostgreSQL starts a read-committed transaction and locks the head. It reads current security state and the live base after the wait. The service checks the global version for administrators or the grant-local version for editors. It checks every target before applying the first operation. The callback runs on this locked base. Its rollback lookup uses the same database connection.
3. The domain applies up to 100 ordered operations to a copy. Earlier creations can be referenced later in the batch. The last assignment to a pair wins. Removing an absent override is valid for a known tenant and setting. Successful results freeze all rows and arrays. A failure discards the copy.
4. A restore requires a valid preview, confirmation, reason and compatible current ownership before copying the earlier configuration. Restoring v1 at v3 creates v4 with parent v3. The store revalidates the entire candidate, including its graph and version. A restore can remove tenants, definitions and overrides added after the target.
5. The PostgreSQL adapter writes the relational differences or replaces the live tree when a definition is revised or a rollback changes the structure. It inserts history, updates ownership and scoped mappings, appends the verified actor event, advances the head and commits. Errors, including deferred constraint failures, reject publication.
6. Only a resolved commit allows the controller to notify local streams and return 201. A client that loses the response should read the head and history before retrying. Other backend processes discover the committed version through their shared polls.

## Storage boundary

**Memory.** A promise queue serializes authorization-sensitive work. A failed callback discards staged security changes. Publishing installs cloned configuration and staged security state together without an intervening await. Restart resets users, tokens and configuration.

**PostgreSQL.** Current data lives in `config_tenant`, `config_definition` and `config_override`. Each configuration projection uses a single SQL statement. The service wraps protected reads and their authorization in a read-only repeatable-read transaction. The current snapshot query combines ordered aggregates with `config_head` and scalar metadata. Section queries return only the requested arrays and a version. A recursive query follows parent links for effective reads. History listing selects only audit columns from `config_history`. A revision lookup fetches its immutable snapshot by version.

Direct startup can apply numbered migrations. The deployment runs migrations once in a privileged job. Both API instances verify the ledger and active head before listening. Phase 1 rows are imported by migration 001. Migration 002 creates ownership bindings for the current tree and initially grants no access. See [Database design](DATABASE-DESIGN.md) for the schema, isolation proof, indexing and recovery procedure.

## Delivery and consistency

- **SSE.** Each connection gets its current authorized version. The event ID is the decimal version visible to the caller and the data is JSON such as `{"latestVersion":4}`. A two-second timer shares one head lookup and revalidates each subscriber separately. Each socket has a five-second revalidation deadline. It catches changes missed by local notification. A 15-second comment keeps idle connections active. Per-response version checks suppress duplicate or out-of-order hints. Disconnects release subscriptions and the last disconnect stops both timers. A slow socket is closed so EventSource can reconnect. Shutdown ends open streams before closing the server.
- **Reconnect.** EventSource retries transient disconnects. A new connection authenticates and asks for its visible version regardless of `Last-Event-ID`. Intermediate events can be skipped. Consumers fetch authoritative state, and the console also refreshes every ten seconds.
- **Console.** Refreshes run serially with a queued follow-up when another hint arrives. The console fetches bounded recent history and then the exact head revision to keep both views consistent. It ignores older versions within the same history. The initial timestamp helps detect resets in admin history. Scope changes revoke sessions. Requests carry a session-bound header to detect a switch in another tab. Editors pin the original workspace for all operations. A stale draft disables publication until explicit rebase and re-review. A race after that check still meets the store's version comparison. Closing revision details aborts the pending read.
- **SDK.** One scheduler handles periodic revalidation, stream reconnects and retry deadlines. Hints trigger authenticated conditional GETs. At most one snapshot fetch is active at a time. Each operation can pin a frozen view until its own age limit, credential expiry, a confirmed denial or shutdown.

## Deployment and operations

The [deployment diagram](PROJECT-OVERVIEW.md#deployment) shows the two identical API processes and private database. Caddy serves one loopback HTTPS origin, overwrites the upstream proof and client address and checks `/readyz` before routing. The app checks the origin, host, HTTPS protocol and shared proof. Requests can move between processes because sessions, grants, scope versions and the inputs to review verification live in PostgreSQL. A stream stays with the accepting process until reconnect. [Decision 18](DECISIONS.md#18-coordinate-through-committed-postgresql-state) explains why the two-second poll remains.

`Operations` assigns request IDs using async context. It emits JSON diagnostics and tracks HTTP duration, subscriber activity, publication outcomes, pool usage and operation phases. Only the application-generated request identifier appears in correlation logs. It never becomes a metric label. The persistent audit row is part of the transaction. Diagnostic output can fail independently.

Liveness observes the listener. Readiness depends on a compatible ledger, the head and related schema, available connections and the draining flag. Shutdown rejects new application work, closes streams and waits for the HTTP listener and pending publications before releasing the pool. A hard deadline can leave a caller unsure of the outcome. The [runbook](OPERATIONS-RUNBOOK.md) covers reconciliation, backup checks and credential reset after restoration.

## SDK projection and client lifecycle

`ConfigService.sdkSnapshot` rechecks the machine grant and exact binding inside the store read, calls `machine` to resolve the permitted path and looks up the timestamp of the last grant-local change. The read is serialized in memory or uses one repeatable-read PostgreSQL transaction. No schema migration is required. A stable projection includes a content-bound opaque version and server freshness limits. Express hashes its canonical JSON. A matching validator saves the response body while retaining the authorization and resolution cost.

The package validates protocol, scope, credential fingerprint, time bounds, ordered scalar rows and ETag before publishing a new view. A matching 304 renews validation time for future views. A 401 or 403 closes synchronization and invalidates old getters. Optional disk storage uses authenticated records and atomic replacement. Offline reads require an explicit age budget. See [SDK design](SDK-DESIGN.md) for the state and sequence diagrams and [the Phase 4 report](PHASE-04-REPORT.md) for measured trade-offs.

For examples of the contract and environment, see the [README](../README.md). For the choices behind it, see [Decisions](DECISIONS.md).
