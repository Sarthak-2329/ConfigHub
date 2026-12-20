# ConfigHub architecture

ConfigHub is one HTTP application with a React console and a source-level TypeScript client. One workspace holds a tree of tenants and a single sequence of revisions. Tenant IDs describe inheritance. They do not establish who can read or edit data.

## Module boundaries

| Location | Responsibility | Depends on |
| --- | --- | --- |
| `src/core/model.ts` | Types, validation, change application, immutable results, resolver and seed data | Language and runtime primitives |
| `src/application/config-service.ts` | Validate publication envelopes, select a base or rollback target, create revisions and coordinate commits | Domain and store interface |
| `src/application/store.ts` | Store contract, version conflict and append invariants | Domain |
| `src/persistence/` | In-memory and PostgreSQL implementations of the store | Store contract, domain and PostgreSQL driver |
| `src/server/app.ts` | REST routes, transport validation, error mapping and post-commit notifications | Service, store contract, Express and stream |
| `src/server/stream.ts` | Connected responses, latest-version checks, heartbeats and disconnects | Store contract and HTTP response type |
| `src/dev.ts` | Add the Vite development listener to the API process | Vite and server entry point |
| `src/server/index.ts`, `options.ts` | Select storage, bind loopback, serve built assets and shut down | Concrete adapters and HTTP app |
| `src/client/config-client.ts` | Fetch a complete snapshot and publish a validated resolver to local readers | Domain and Fetch |
| `web/src/` | Console, version-pinned workspace reads, edit forms and simulations | React, shared domain and HTTP |

The HTTP app accepts an injected store. The tests can use the same handlers with a fresh memory store without starting the normal entry point. The browser and SDK share resolution code with the API. Neither imports Express nor PostgreSQL.

## Read path

A snapshot contains a version, tenants, setting definitions and explicit overrides. A definition holds a key, type, description, default and optional numeric bounds. An override identifies a tenant and key and stores one scalar. The resolver validates one root, unique IDs and keys, reachable parents, acyclic paths, and unique valid override pairs. It builds maps of parent IDs, owned frozen definitions and scalar overrides.

For `resolve("mum", "booking.cutoffMinutes")` in the seed, check Mumbai first, then Northstar. Stop at Northstar's 45. The result records `source: "northstar"` and `inherited: true`. Bangalore finds its own 30 and reports `inherited: false`. A missing override all the way to the root selects the definition default of 60 with `source: null`. Only absence triggers fallback. A value of `false`, `0` or `""` terminates the search.

With T tenants, D definitions and R overrides, index construction takes expected O(T + D + R) time and space. Each visited parent path is marked verified. A single indexed lookup takes expected O(h) time for height h. Listing all effective settings takes O(D × h) after indexing. The effective-settings endpoint constructs an index for each request. Latency under load remains unmeasured.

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
  Service->>Store: current()
  Store-->>Service: revision N
  Service->>Service: validate and apply batch to private copy
  Service->>Store: commit(candidate N+1, expected N)
  alt still at N
    Store-->>Service: committed
    Service-->>API: revision N+1
    API->>SSE: publish N+1
    API-->>UI: 201 with revision
  else another writer won
    Store-->>Service: conflict
    Service-->>API: conflict
    API-->>UI: 409 with message
  end
```

1. Express limits JSON size and parses route versions. The service checks the request fields, expected version and reason. The early head comparison rejects stale work cheaply.
2. The engine clones the base collections and processes 1–100 operations in order. A new child can reference an earlier creation. A second assignment to a pair replaces its previous value. Removing a missing local override is a valid no-op for an existing tenant and setting. An accepted batch still advances the revision once.
3. A failed operation discards the working copy. The original snapshot and revision list remain intact. Successful output freezes every row, collection and snapshot. All row fields are scalar.
4. A rollback takes the contents of an earlier revision and gives them a new version. Restoring v1 at v3 creates v4 with parent v3. v2 and v3 remain readable. Restoration also removes any tenants or definitions introduced after the selected revision.
5. Both stores check that the parent equals the expected head and the revision and snapshot versions equal head + 1. A version must fit in a positive JavaScript safe integer. The store's final comparison determines the winner.
6. Only after the store resolves successfully does the HTTP controller notify streams and return 201. A lost HTTP response can leave the caller uncertain whether a write committed. Read the head and history before retrying.

## Storage boundary

**Memory.** The head comparison and array append run synchronously without an intervening await. The store copies writes and returns detached reads. Restarting creates a new history starting at v1.

**PostgreSQL.** The schema is `config_revision(version BIGINT PRIMARY KEY, revision JSONB NOT NULL)`. Initialization and commits use a transaction-scoped advisory lock with key `82641001`. A commit reads the head after acquiring the lock, checks the expected version, inserts one row and commits. Failures roll back. This relies on cooperating writers and the normal PostgreSQL read-committed isolation level. Direct database modifications bypass the application rules.

The history query removes the snapshot from each result in SQL. Health checks and SSE polling select only the version. Individual revision and snapshot requests still transfer complete state. History is unpaginated and storage grows with every revision.

## Delivery and consistency

- **SSE.** Each connection gets a current-head hint. The event ID is the decimal revision and the data is JSON such as `{"latestVersion":4}`. A single shared two-second poll runs while there are subscribers. It catches changes missed by local notification. A 15-second comment keeps idle connections active. Per-response version checks suppress duplicate or out-of-order hints. Disconnects release subscriptions and the last disconnect stops both timers. A slow socket is closed so EventSource can reconnect. Shutdown ends open streams before closing the server.
- **Reconnect.** EventSource retries transient disconnects. A new connection asks for the current head regardless of `Last-Event-ID`. Intermediate events can be skipped. Consumers fetch authoritative state, and the console also refreshes every ten seconds.
- **Console.** Refreshes run serially with a queued follow-up when another hint arrives. The console fetches history and then the exact head revision to keep both views consistent. It ignores older versions within the same history. The initial timestamp helps detect a demo restart. Editors capture the original workspace and tenant. A stale form disables Publish. A race after that check still meets the store's version comparison. Closing revision details aborts the pending read.
- **SDK.** One in-flight sync is shared. A candidate resolver must validate the full snapshot and include the configured tenant before a newer version replaces the current resolver. A captured view closes over one resolver. Polling starts immediately and skips overlapping ticks. A failed refresh preserves the last valid view. Requests use a five-second abort signal. Closing cancels polling and pending sync, even if a late response arrives. The last view remains readable and polling can restart. After resetting a demo history, recreate an SDK client whose version is ahead of the restarted server.

For examples of the contract and environment, see the [README](../README.md). For the choices behind it, see [Decisions](DECISIONS.md).
