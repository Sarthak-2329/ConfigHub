# ConfigHub architecture

ConfigHub is one HTTP application with a React console and a source-level TypeScript client. One workspace holds a tree of tenants and a single sequence of revisions. Tenant IDs describe inheritance. They do not establish who can read or edit data.

## Module boundaries

| Location | Responsibility | Depends on |
| --- | --- | --- |
| `src/core/model.ts` | Types, validation, change application, immutable results, resolver and seed data | Language and runtime primitives |
| `src/application/config-service.ts` | Validate publication envelopes, build a revision against the store-provided base or rollback source | Domain and store interface |
| `src/application/store.ts` | Store contract, version conflict and append invariants | Domain |
| `src/persistence/memory.ts` | Isolated local state and append checks | Store contract and domain |
| `src/persistence/postgres.ts`, `transaction.ts` | Transaction ownership and locking | Store contract and PostgreSQL driver |
| `src/persistence/queries.ts`, `state.ts` | Single-statement projections, current-state changes and archive inserts | PostgreSQL and domain types |
| `migrations/`, `src/persistence/migrations.ts`, `cli.ts` | Versioned SQL, legacy import, migration checks and verification commands | PostgreSQL, domain and state projection |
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

With T tenants, D definitions and R overrides, index construction takes expected O(T + D + R) time and space. Each visited parent path is marked verified. A single indexed lookup takes expected O(h) time for height h. Listing all effective settings takes O(D × h) after indexing. The effective-settings endpoint constructs an index for each request. PostgreSQL sends only the requested tenant, its ancestors, their explicit assignments and all definitions. The memory store supplies the full local tree. Both paths reuse the same resolver. Latency under load remains unmeasured.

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
  Service->>Store: commit(buildRevision, N)
  Store->>Store: BEGIN and lock workspace head
  alt head differs from N
    Store->>Store: ROLLBACK
    Store-->>Service: conflict
    Service-->>API: conflict
    API-->>UI: 409 with message
  else head equals N
    Store->>Service: buildRevision(base, transaction history reader)
    Service->>Service: apply batch or copy rollback target
    Service-->>Store: candidate N+1
    Store->>Store: update live rows, append history, advance head
    Store->>Store: COMMIT
    Store-->>Service: committed revision N+1
    Service-->>API: revision N+1
    API->>SSE: publish N+1
    API-->>UI: 201 with revision
  end
```

1. Express parses route versions and limits request size. The service checks the envelope, expected version and reason. It passes the store a function that can build a revision using only the supplied base and history reader.
2. PostgreSQL starts a read-committed transaction and locks the head. It checks the submitted version, then reads current state in a new statement. The callback runs on this locked base. Its rollback lookup uses the same database connection.
3. The domain applies up to 100 ordered operations to a copy. Earlier creations can be referenced later in the batch. The last assignment to a pair wins. Removing an absent override is valid for a known tenant and setting. Successful results freeze all rows and arrays. A failure discards the copy.
4. A restore copies an earlier version. Restoring v1 at v3 creates v4 with parent v3. The store revalidates the entire candidate, including its graph and version. A restore can remove tenants, definitions and overrides added after the target.
5. The PostgreSQL adapter writes the relational differences or replaces the live tree when the structure changes during rollback. It inserts one history row, updates the head and commits. Errors, including deferred constraint failures, reject publication.
6. Only a resolved commit allows the controller to notify local streams and return 201. A client that loses the response should read the head and history before retrying. Other backend processes discover the committed version through their shared polls.

## Storage boundary

**Memory.** The demo builds a candidate against a detached snapshot. Because the callback can yield, the store compares the version again immediately before appending with no intervening await. The store copies writes and returns detached reads. Restart creates a new history at v1.

**PostgreSQL.** Current data lives in `config_tenant`, `config_definition` and `config_override`. Each public read uses one statement, so every subquery observes the same committed state. The current snapshot query combines ordered aggregates with `config_head` and scalar metadata. Section queries return only the requested arrays and a version. A recursive query follows parent links for effective reads. History listing selects only audit columns from `config_history`. A revision lookup fetches its immutable snapshot by version.

Startup applies numbered migrations and checks the active head before listening. An existing Phase 1 database is imported and verified in one transaction. See [Database design](DATABASE-DESIGN.md) for the schema, isolation proof, indexing and recovery procedure.

## Delivery and consistency

- **SSE.** Each connection gets a current-head hint. The event ID is the decimal revision and the data is JSON such as `{"latestVersion":4}`. A single shared two-second poll runs while there are subscribers. It catches changes missed by local notification. A 15-second comment keeps idle connections active. Per-response version checks suppress duplicate or out-of-order hints. Disconnects release subscriptions and the last disconnect stops both timers. A slow socket is closed so EventSource can reconnect. Shutdown ends open streams before closing the server.
- **Reconnect.** EventSource retries transient disconnects. A new connection asks for the current head regardless of `Last-Event-ID`. Intermediate events can be skipped. Consumers fetch authoritative state, and the console also refreshes every ten seconds.
- **Console.** Refreshes run serially with a queued follow-up when another hint arrives. The console fetches history and then the exact head revision to keep both views consistent. It ignores older versions within the same history. The initial timestamp helps detect a demo restart. Editors capture the original workspace and tenant. A stale form disables Publish. A race after that check still meets the store's version comparison. Closing revision details aborts the pending read.
- **SDK.** One in-flight sync is shared. A candidate resolver must validate the full snapshot and include the configured tenant before a newer version replaces the current resolver. A captured view closes over one resolver. Polling starts immediately and skips overlapping ticks. A failed refresh preserves the last valid view. Requests use a five-second abort signal. Closing cancels polling and pending sync, even if a late response arrives. The last view remains readable and polling can restart. After resetting a demo history, recreate an SDK client whose version is ahead of the restarted server.

For examples of the contract and environment, see the [README](../README.md). For the choices behind it, see [Decisions](DECISIONS.md).
