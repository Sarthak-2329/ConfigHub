# ConfigHub project overview

A booking service has one global cutoff, a different policy for Northstar, and a special case for Bangalore. If an operator changes Northstar, which locations change? Can an editor preview the effect without learning anything about Horizon? What happens when two editors publish together or a booking process loses its connection?

ConfigHub answers those questions with typed inheritance, reviewed changes, versioned history and a separately packaged Node.js SDK. It is a locally validated engineering project using synthetic data. Keep secrets in a separate secret manager.

## Run it

Use Node 22.12+ and npm from the repository root.

```sh
npm ci
npm run demo
```

Open [the development console](http://127.0.0.1:5173), sign in as `admin` with `ConfigHub-demo!` and try the [two-tab review](../README.md#review-a-concurrent-edit-and-restore-it). The database-free server resets on restart. Run `npm run sdk:demo` for a standalone booking consumer exercise.

For durable history, two processes and HTTPS, use Docker with Linux containers. Run `npm run deploy:env -- --demo` once and `npm run deploy:up`. Follow the [certificate and demo instructions](DEPLOYMENT-GUIDE.md). The generated private `INITIAL_PASSWORD` is the first login password. Use `npm run deploy:down` to stop while retaining the volumes.

## System architecture

```mermaid
flowchart LR
  UI[React console] -->|Session and CSRF| H[Express routes]
  Consumer[Booking service] --> SDK[Node SDK]
  SDK -->|Scoped bearer| H
  H --> A[Identity and configuration services]
  H --> S[Version stream]
  S -->|Recheck subscriber| A
  A --> P[Grant and ownership policy]
  A --> D[Resolver, validation, diff and conflicts]
  A --> I[Transactional store interface]
  I --> DB[(PostgreSQL)]
  I --> M[In-memory demo]
  H -.-> O[JSON logs and private metrics]
  I -.-> O
```

- **TypeScript and Node.js** let the HTTP service handle streaming connections and database I/O while sharing domain types with the console. Synchronous tree and impact work still occupies the event loop.
- **Express and a layered application** keep authentication transport and status codes in controllers. Services authorize operations and own the workflow. Pure domain functions validate and resolve. The store owns locking, isolation and persistence. Both adapters exercise the same service contracts.
- **React and Vite** support an interactive tree, live settings, independent tab-local drafts and side-by-side comparisons. A draft keeps its original base while the live display refreshes. Reloading a tab can discard unsaved work.
- **PostgreSQL** combines foreign keys, recursive queries, transaction isolation and row locks with JSONB history. A single database can commit configuration, effective access changes and audit evidence together.
- **SSE and conditional HTTP** fit one-way update hints and payload retrieval. The server never needs to accept operations over a persistent socket. A slow or disconnected reader can miss intermediate versions.
- **Vitest, Supertest and independent process tests** exercise the domain, authenticated HTTP contracts and real database races. Docker Compose, Caddy, GitHub Actions and Prometheus-compatible instrumentation cover deployment and diagnostics.

## Data and inheritance

| Data | Purpose |
| --- | --- |
| `config_tenant`, `config_definition`, `config_override` | One rooted tree, a global catalog with types and optional bounds, and sparse tenant/key assignments |
| `config_head`, `config_history`, `config_migration` | Current global version, full immutable JSONB snapshots with parent and metadata, and checksummed SQL migrations |
| `config_identity`, `config_credential` | User and machine identities, password hashes, session and SDK token digests, expiry and revocation |
| `config_organization`, `config_binding` | Organization ownership and immutable identifiers for each lifetime of a tenant |
| `config_grant`, `config_scope`, `config_scope_revision` | Roles, allowed roots and a private sequence of visible revisions per assignment |
| `config_audit` | Persistent actor evidence for successful configuration and identity actions |

A resolver validates a single acyclic root, reachable parents, IDs, keys, assignments and scalar types. It indexes the snapshot, then checks the requested tenant and each ancestor in turn. The first present assignment wins, including `false`, `0` and `""`. If no assignment exists it returns the definition default. An unset operation removes only the local assignment. For T tenants, D definitions and R overrides the index costs expected O(T + D + R) time and space. Each indexed key lookup visits at most the lineage, O(h) for tree height h.

For `booking.cutoffMinutes` the catalog default is 60. Northstar sets 45, Bangalore overrides it with 30 and Mumbai inherits 45. Increasing Northstar to 55 changes Mumbai. Bangalore stays at 30 until its override is removed. The review distinguishes an explicit edit from its effective impact on descendants.

## Who can see a change

Humans sign in with a password checked against a salted scrypt hash. A server-side session uses an HttpOnly, SameSite Strict cookie, Secure under HTTPS deployment. Mutations require CSRF protection. Machine clients use a separate expiring bearer credential bound to one tenant. Online checks query shared authorization state across both instances.

Administrators see the full workspace. Editors can change permitted values. Viewers can inspect their assigned forest. The service resolves inherited values with the full hierarchy, then hides inaccessible ancestry and history metadata. A scoped version advances when that grant's visible projection changes. Access follows a binding UUID. Reusing a tenant's text ID cannot revive access to its former lifetime.

## Review, concurrency and recovery

```mermaid
sequenceDiagram
  participant E as Editor
  participant A as App A
  participant DB as PostgreSQL
  participant B as App B
  participant SDK as Booking SDK
  E->>A: Preview ordered batch against visible version
  A->>DB: Read base and grant in one snapshot
  A-->>E: Structural and effective diff, warnings, token
  E->>B: Publish same batch, token, version and reason
  B->>DB: Lock head, reload current state and grant
  alt Review stale or access changed
    B->>DB: Roll back
    B-->>E: Conflict or denial
  else Review and authorization still valid
    B->>DB: Commit projection, history, scope mappings, audit and head
    B-->>E: 201 with authorized result
    A->>DB: Poll committed head and recheck subscriber
    A-->>SDK: SSE version hint
    SDK->>A: Conditional authenticated snapshot GET
    A-->>SDK: 200 with representation or 304
  end
```

The console stages up to 100 ordered changes. Preview computes a candidate and a session-bound review token. The service recomputes authorization, candidate, impact and token under the workspace lock. A competing change can invalidate a review. The user compares base, latest and proposed values, chooses what to keep and previews again. A rejected batch leaves no partial configuration. An accepted batch appends one global successor. The compatibility API also supports direct batches under version control.

A reviewed restore copies a historical configuration into a new revision after current identity and ownership checks. Restoring v1 from v3 creates v4. Incompatible active identities block the restore. Removed bindings can retire grants. The security database never rewinds during an application restore.

Full snapshots make historical reads and restores independent of a replay engine. In the [Phase 5 experiment](PHASE-05-REPORT.md#history-experiment), the 105-tenant single-edit fixture occupied 320 KiB for full snapshots versus 136 KiB for checkpoints. Median reconstruction was 0.397 versus 1.388 ms respectively. Storage grows with every revision. Introducing replay would require compatibility and recovery tests across historical rules.

## SDK synchronization

The private ESM package exposes a validated, immutable view for a business operation. Two reads from the same captured view cannot straddle a successful refresh. One scheduler combines conditional GETs, stream hints, periodic polling and jittered retries. A matching ETag saves the response body after authorization. A network failure blocks new reads by default. Bounded stale reads and disk caching require explicit opt-in. Confirmed 401 or 403 responses invalidate even captured getters. Previously copied scalars cannot be withdrawn.

## Deployment

```mermaid
flowchart TB
  Browser[Administrative browser] -->|HTTPS and SSE| Edge
  External[External SDK process] -->|HTTPS and SSE| Edge
  subgraph Host[Local Docker host]
    Edge[Caddy on loopback port 8443]
    Edge -->|Round robin and readiness| A[App A and built React assets]
    Edge -->|Round robin and readiness| B[App B and built React assets]
    Init[One-shot migration and initialization] --> PG
    A --> PG[(PostgreSQL 16)]
    B --> PG
    PG --> Vol[(Named data volume)]
    Edge --> Cert[(Private CA volume)]
    Monitor[Private scraper, optional] -.-> A
    Monitor -.-> B
  end
```

Each app owns its HTTP sockets and connection pool. Either can verify a session or review token. Local commits prompt immediate subscriber checks. Other processes share one head query per polling cycle and separately verify each subscriber. Two-second polling recovered cross-process state in the [local workload](PERFORMANCE-REPORT.md). Hints may coalesce. This keeps PostgreSQL authoritative without a second messaging service. [Decision 18](DECISIONS.md#18-coordinate-through-committed-postgresql-state) compares alternatives.

## What the evidence supports

The [Phase 6 report](PHASE-06-REPORT.md) separates local browser, HTTPS, database and build checks. The [runbook](OPERATIONS-RUNBOOK.md) covers metric queries, interrupted writes and safe restoration. The critical failure example was restoring a dump taken before a key was revoked. The restored copy accepted the key until access was reset. Keep restored databases offline until independent security changes are reconciled.

### Potential resume bullets

- Built a typed hierarchical configuration platform and Node SDK with scoped access, atomic drafts and reviewed rollback, validated by 177 tests across 21 files including PostgreSQL integration.
- Exercised 288 paired publication races across local one- and two-process runs. Every pair produced one commit and one expected version conflict.
- Profiled grant projection on a synthetic 405-tenant workspace and reused per-snapshot resolver indexes, reducing mean grant processing from 30.98–33.53 ms to 23.94–24.61 ms in two single-process runs.
- Tested a two-instance HTTPS deployment with database outages, process termination and revocation. Four SDK clients reconnected and converged in 880 ms in one isolated local process restart drill.
- Rehearsed PostgreSQL disaster recovery with 14 table digest comparisons and demonstrated a credential reset that blocked access revoked after backup.

### Limits to defend in an interview

One head row serializes all publications. Whole-workspace comparison and grant mapping still cost CPU, memory and lock time. At 405 tenants the two short single-process runs handled 67.00 and 69.08 HTTP attempts/s, including expected conflicts. Two processes handled 115.17 and 96.25 attempts/s under the same mix. These direct loopback measurements exclude TLS and offer no write-throughput guarantee.

The host, proxy and database remain single points of failure. Rate limits are per process. A client can observe revocation only when connected. No hosted CI result, external traffic test, automatic backup schedule, availability objective or independent security certification is claimed. [Roadmap](ROADMAP.md) separates the completed local scope from further engineering work.
