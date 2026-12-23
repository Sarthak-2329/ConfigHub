# ConfigHub database design

One PostgreSQL schema holds one workspace. Every supported change produces a new revision of the whole workspace. The invariant to defend is simple. **At commit, reading the live tables in API order must reproduce the snapshot at the active version.** PostgreSQL makes the writes visible together. The store constructs both representations from the same validated candidate. Verification checks the result independently.

## Entity relationships

```mermaid
erDiagram
    config_tenant |o--o{ config_tenant : "parent of"
    config_tenant ||--o{ config_override : owns
    config_definition ||--o{ config_override : constrains
    config_tenant ||--o| config_head : "root of"
    config_history ||--o| config_head : "active revision"
    config_history |o--o| config_history : precedes
    config_tenant {
        text id PK
        text name
        text parent_id FK
        int depth
        int parent_depth FK
        int ordinal UK
    }
    config_definition {
        text key PK
        text kind
        text description
        jsonb default_value
        numeric minimum
        numeric maximum
        int ordinal UK
    }
    config_override {
        text tenant_id PK, FK
        text key PK, FK
        jsonb value
        bigint ordinal UK
    }
    config_head {
        boolean singleton PK
        bigint version FK
        text root_id FK
        int root_depth FK
    }
    config_history {
        bigint version PK
        bigint parent_version FK
        text author
        text reason
        timestamptz created_at
        jsonb snapshot
    }
    config_migration {
        int version PK
        text name
        text checksum
        bigint imported_through
        timestamptz applied_at
    }
```

The diagram groups each pair of foreign-key columns on the tenant and head into a single reference to `(id, depth)`. The migration ledger has its own sequence. Schema version 2 can manage configuration version 53. The optional retained Phase 1 source, `config_revision(version bigint PRIMARY KEY, revision jsonb NOT NULL)`, has no role in normal requests.

## What the database enforces

Read the [SQL migration](../migrations/001_relational.sql) alongside these rules. Columns are required except where described below. Tenant IDs and setting keys use the case-sensitive `config_identifier` domain with C collation. They contain 1–96 ASCII letters, digits, underscores, dots or hyphens and start with a letter or digit.

| Table | Rules and purpose |
| --- | --- |
| `config_tenant` | One row per ID. A name is nonblank after ordinary space trimming and at most 100 characters. Only depth zero has a null parent. The generated `parent_depth` is `depth - 1`. A composite self-reference requires the specified parent at exactly that depth. |
| `config_definition` | One row per key. A description has at most 500 characters. The kind is boolean, string or number. Only numbers may have optional inclusive minimum and maximum bounds. If both exist, the lower must be at most the upper. A check validates the default. A trigger forbids in-place updates that could invalidate existing overrides. |
| `config_override` | The pair `(tenant_id, key)` identifies one explicit assignment. Both references must exist. A trigger reads the definition `FOR SHARE` and validates the scalar on insertion and when the key or value changes. Deleting the row restores inheritance. |
| `config_history` | Each version is between 1 and 9,007,199,254,740,991, the largest safe JavaScript integer. Only v1 has a null parent. Every other version must reference exactly its predecessor. Author and reason must have content, the reason is limited to 300 characters and the timestamp must be finite. The snapshot must carry the same version and three arrays. Triggers reject update, delete and truncate. |
| `config_head` | The boolean primary key can only be true. The seeded row references an existing revision and the root at generated depth zero. Triggers reject deletion, truncation and any update that fails to advance exactly one version. |
| `config_migration` | The runner creates this ledger under the initialization lock. Each row records a numbered SQL filename, its SHA-256 checksum, the last imported configuration version if applicable and an application timestamp. |

### Why the graph is a tree

Take any non-root at depth `d`. Following a foreign key decreases depth by exactly one. Depth is a nonnegative integer, so no sequence of references can return to its starting node. This argument holds even if an entire cycle is proposed in a single SQL statement. The chain must reach a depth-zero row. A partial unique index allows at most one such row. Once initialized, the protected singleton head requires at least one via a deferred foreign key. Deferral permits temporary absence of the root inside a restore, with the constraint checked at commit.

Depth is derived data. Its cost is an extra column, a composite unique index and future maintenance work if reparenting ever becomes a supported operation. The benefit is a local constraint instead of a recursive cycle check on each write. The adapter calculates depths iteratively even for child-first input. There is no fixed number of hierarchy levels in the resolver or recursive SQL.

### Normalization and validation boundary

Each tenant stores its parent once. Each definition stores its type, default and bounds once. The intersection of tenants and definitions contains only explicit assignments. Storing inherited assignments would require updating descendants whenever an ancestor changes. Array position is separate from identity. The three live tables have unique nonnegative ordinals to preserve response order across imports and restores.

JSONB holds individual typed scalars in live tables. It distinguishes `false`, `0` and `""` without three nullable value columns or parsing strings. SQL rejects objects, arrays, nulls and scalar types that disagree with the definition. `config_value_valid` checks the type before casting a number, compares decimal values with optional `numeric` bounds and rejects values beyond the finite JavaScript range. Strings are limited to 4,000 characters. Whole JSONB snapshots are confined to history and the legacy source. JSONB arrays passed as bind parameters are a transport for bulk statements.

The [domain](../src/core/model.ts) validates the whole graph, scalar values and all references before publication and during import. The API also checks request fields, ordered batch limits, text encoding, UTF-16 lengths, whitespace, reason and expected version. SQL character counts and space trimming have different semantics. SQL checks the shape of archived data, while the application validates its contents. Arbitrary SQL can still change a tenant name without appending a revision. Restrict direct access and use `db:verify` to detect divergence. These triggers do not make the database tamper-proof against its owner.

## Security tables added by migration 002

```mermaid
erDiagram
  config_identity ||--o{ config_credential : authenticates
  config_identity ||--o{ config_grant : receives
  config_identity ||--o{ config_audit : performs
  config_organization |o--o{ config_binding : owns
  config_grant ||--o{ config_scope : covers
  config_binding ||--o{ config_scope : identifies
  config_grant ||--o{ config_scope_revision : numbers
  config_history ||--o{ config_scope_revision : maps
  config_history ||--o{ config_binding : introduces
  config_history |o--o| config_audit : records
```

| Table | Keys and persistence rules |
| --- | --- |
| `config_identity` | UUID principal, display name and disabled flag. A unique normalized login and scrypt hash exist together for human users. Both are null for SDK identities. |
| `config_credential` | Session or SDK kind, principal FK, unique token digest, label, creation, expiry and revocation. Expiry must follow creation. Partial user index for active credentials. |
| `config_organization` | UUID and independent display name. The platform root has no organization. |
| `config_binding` | Tenant ID, optional organization FK, birth revision and retirement flag. Partial unique indexes enforce one live binding per tenant ID and at most one active platform binding. The tenant ID has no FK to the disposable live tree because bindings survive deletion. |
| `config_grant`, `config_scope` | A constrained role and one active assignment per identity. The join table uniquely pairs each grant and binding. Grants are retired on replacement. A scoped human grant may cover multiple roots. SDK issuance binds one exact tenant. |
| `config_scope_revision` | Append-only mapping keyed by grant and local ordinal. Each global revision can appear once per grant. No additional historical JSONB copies. |
| `config_audit` | Identity event number, principal FK, role, display, action, resource, time and optional revision FK with reason. A unique revision associates at most one event per publication. After provisioning, a deferred history trigger requires a matching publication or rollback event at commit. Mutation triggers block audit updates, deletions and truncation. |

The [SQL](../migrations/002_security.sql) enforces keys, row constraints and append protections. The service decides valid role/scope combinations, live ownership across generations and which projections changed. The independent verifier checks the live binding graph and active grant mappings in addition to the old history checks. These are application-level permissions. A database owner remains trusted.

## Publication and concurrency

The [service](../src/application/config-service.ts) checks the request envelope before opening a transaction. It supplies a function that builds the next revision. The [PostgreSQL adapter](../src/persistence/postgres.ts) owns one checked-out connection through the following sequence.

1. Begin at `READ COMMITTED`. Lock the singleton with `SELECT version FROM config_head WHERE singleton FOR UPDATE`.
2. Read security state and the live base after taking the lock. Recheck the credential, grant and local or global `expectedVersion`. A stale editor receives HTTP 409. Read the live base in a **separate statement**. A locking statement can wait for a newer row while other parts of that same statement still see an earlier snapshot. The next statement takes a fresh snapshot after the wait.
3. Run the callback on that base. Apply 1–100 operations in order to a private copy, or read the earlier restore target on this connection. Revalidate the candidate graph and the parent, snapshot and successor version numbers.
4. [Write live rows](../src/persistence/state.ts) with parameterized bulk statements. Append newly created tenants and definitions. Delete removed assignments. Preserve unchanged assignments that already occur in the required order and upsert the remaining suffix above the maximum ordinal. Gaps are intentional.
5. Insert one history row. Persist ownership changes, affected grant mappings and a corresponding audit record. Advance the head with a predicate on the previous version, check that exactly one row changed and commit. Deferred constraints must also succeed. On error the transaction helper attempts a rollback and discards the connection if rollback fails.
6. Only after the commit resolves does the HTTP controller publish the SSE version hint and return 201. Other processes poll the committed head while subscribers exist. A crash after commit may lose a hint or response. Check the head and history before retrying an uncertain write.

**Two administrators at global v7.** A gets the lock and builds v8. B waits on the same database row even if it uses a different server and connection pool. If A commits, B checks v8, rejects its expected v7 and makes no changes. If A aborts, B can still publish against v7. Version uniqueness and the predecessor foreign key provide additional checks. Writers must all follow this protocol. Scoped editors compare a grant-local version. A completely unrelated change can delay an editor but leaves that comparison unchanged. Account, grant and credential mutations acquire this same head lock.

Locking the head ties ordinary coordination to a real workspace row. A transaction advisory lock worked in Phase 1 but depended on every writer knowing the same numeric key. Initialization still uses that key because the row may not exist. The row lock gives a total order to cooperating writes at read committed. Serializable isolation would add retry cases. Costs include work proportional to workspace size under the lock and a single writer at a time.

## Reads and isolation

Every configuration query in [queries.ts](../src/persistence/queries.ts) runs as one statement. Under PostgreSQL multiversion concurrency control, its subqueries see the same committed snapshot. A reader during a restore can see the whole previous version. A reader starting after commit sees the new one. Separate HTTP requests can straddle a commit. Compare their versions or use one full snapshot.

| Read | Access path |
| --- | --- |
| Health and SSE | Read one `config_head` row. HTTP health omits the version. Streams additionally recheck each grant and credential. |
| Current snapshot | Combine head metadata with three independent ordered aggregates over the live tables. This avoids multiplying rows by joining collections. The archived JSONB column is omitted. |
| Tenants or definitions | Read one ordered collection and the head version. |
| Local overrides | Check tenant existence and filter by tenant ID. A known tenant can have zero assignments. |
| Effective settings | A recursive common table expression follows one parent at a time. A lateral lookup with `LIMIT 1` makes that bound explicit. Fetch matching assignments using the path ID array and include all definitions. The shared TypeScript resolver selects the nearest assignment or the default. |
| History list | Select audit columns in descending version order. No JSONB subtraction or transfer of archived snapshots. |
| One historical revision | Look up the version by primary key, including its stored snapshot. |

Several ordinary read-committed statements inside one transaction could each see different versions. A read-only repeatable-read transaction gives a consistent multi-statement view at the cost of extra exchanges and holding the connection. Verification and authorization-sensitive service reads use that approach. The console reads metadata then fetches the exact immutable revision it selected. An SDK fetch reads the effective values for its exact assigned tenant.

## History and rollback

| Strategy | Cost of publication | Cost of retrieval and recovery |
| --- | --- | --- |
| Full snapshot, chosen here | One complete archive per revision in addition to live changes | One version lookup. No replay dependency. |
| Append-only change log | Usually smaller writes | Reapply changes in order, preserving the behavior of old operations and validating replay. |
| Periodic checkpoints plus changes | Smaller ordinary writes and occasional large checkpoints | Bound replay distance, maintain both formats and test recovery across checkpoint boundaries. |

At v3, restoring v1 produces v4 with parent v3 and the contents of v1. The original v1, v2 and v3 remain accessible. If tenants or definitions no longer extend the previous lists, the adapter deletes the live overrides, definitions and tenants in that order and rebuilds them inside the same transaction. Phase 5 checks the target against current binding births, parents, the global root and active setting types before changing live rows. A conflicting active identity fails the restore. A retired ID that is absent from the current state receives a new binding if restored. It uses transactional `DELETE` and preserves the archive. A failed restore leaves the old head and live state intact.

History storage grows with the sum of snapshot sizes. Even a small edit still requires assembling and validating a complete workspace. The [roadmap](ROADMAP.md) defers compaction until workload sizes, retention requirements and reconstruction tests justify a more complex format.

### Phase 5 review and definition evolution

A preview reads the base, ownership and grant information from one repeatable-read transaction. A reviewed write repeats the calculation inside the existing head lock. It compares the reviewed scope, operations, warnings and resulting changes with the preview token. No additional lock or durable draft is needed.

A same-type definition revision validates its new default and every override for that key. PostgreSQL's definition update guard stays in force. The existing non-prefix write path rebuilds the live projection in the transaction if a previous definition changed. This incurs extra writes, including tenants and unaffected overrides. It preserves insert-time checks, immutable historical definitions and the existing DDL. No numbered schema migration was added.

The history prototype uses a separate temporary table with a version primary key and a JSONB payload, read back and rolled back after each workload. [Measured results](PHASE-05-REPORT.md#history-experiment) show the difference between JSON byte counts and PostgreSQL relation allocation. There is no production read, write or retention path using the prototype.

## Indexes and observed plans

### Phase 5 history pages

Run `npm run db:explain` with a disposable `TEST_DATABASE_URL`. The experiment applies both migrations inside a rollback-only fixture. The history part contains 1,000 versions and 1,000 synthetic action records with a restore every tenth version. It includes one 1,000-entry scope map. The recorded PostgreSQL 15.4 plans used a boundary of 700 and requested 21 rows for a 20-row page and one lookahead.

| Query | Observed plan |
| --- | --- |
| Admin history | Backward index scan on `config_history_pkey` returned 21 rows. A nested loop joined the audit revision index 21 times. |
| Grant history | Backward index-only scan on `config_scope_revision_pkey` constrained both grant ID and local version. It returned 21 rows with 21 heap fetches. |
| Admin restore filter | Merge join over backward scans. The history scan returned 201 rows. The audit scan returned 51 rows and filtered 450 before the 21-row limit. |

The unfiltered plans support the current keys. Selective action filtering can examine many more rows. Measure real selectivity before adding an action and revision index with its own write cost. The page queries select metadata only. Request authentication and page reads skip loading full grant mappings. Other protected reads and writes can still load the grant's version list.

### Earlier projection measurements

All indexes here are B-trees. Each additional index costs disk space and maintenance on relevant inserts, updates and deletes. The plan fixture and results are recorded in the [Phase 2 report](PHASE-02-REPORT.md#query-plan-observations).

| Index or constraint | Purpose and overlap |
| --- | --- |
| Tenant primary key `id` | Enforces ID uniqueness and serves lookups ascending the hierarchy. |
| Tenant unique `(id, depth)` | Overlaps the primary key for ID searches. PostgreSQL requires a corresponding unique target for both composite foreign keys. Keeping both also prevents a duplicate ID at a different depth. |
| `config_one_root` and `config_children(parent_id)` | The first contains just the root. The second supports child searches and checking references when removing parents. Walking upward uses the ID indexes. |
| Definition primary key `key` | Enforces unique keys and supports the validation trigger and foreign-key lookups. Scanning a small definition table may still be cheaper. |
| Override primary key `(tenant_id, key)` | Enforces pair uniqueness and supports a single pair, one tenant or a set of ancestor IDs. A separate index on tenant ID would duplicate the leading column. |
| `config_override_definition(key)` | Supports finding assignments for a definition and checking references on removal. The primary key starts with the other column. |
| Unique ordinal on each live table | Preserves deterministic API order and supports maximum-ordinal lookup. Adds a second write when an assignment moves. A complete read may still use a scan and sort. |
| History primary key `version` | Version lookup, predecessor checks and backward scans for newest first. No separate descending index. There is no child search by parent version or search inside snapshot JSON, so no additional parent or GIN index. |
| Head and ledger primary keys | Enforce the singleton and unique migration numbers. Small scans are expected. Neither needs extra indexes on references to protected rows. |

## Migration and recovery

**Stop all old instances and take a verified backup before starting new code against existing data.** Direct startup applies pending migrations by default. The [deployment job](DEPLOYMENT-GUIDE.md#initialization-order) performs them separately, then each app verifies the result. Use a dedicated, trusted UTF-8 database or schema with permission to create schema objects, read the source and install its write guard. Keep the API and database on loopback in this local preview.

### Preflight and execution

1. Confirm the target database, schema and role. Check `SELECT current_database(), current_schema(), current_user` and `SHOW search_path`. The runner rejects visible ConfigHub relations from fallback schemas. For an upgrade, record `SELECT count(*), min(version), max(version) FROM config_revision`. Compare representative old API responses with the copy you plan to migrate.
2. Back up the database with the PostgreSQL backup tools for your installation. Restore that backup into a separate database and rehearse there. Allow disk space for the retained legacy table, new history, indexes, live projection and transaction log. A large import holds locks for the whole transaction.
3. Install with `npm ci`. Set `DATABASE_URL` in the process or the root `.env`. From the repository root run `npm run db:migrate`. For a compiled distribution include `migrations/` alongside `dist/` and use `node dist/persistence/cli.js migrate`. A missing URL is an error for the CLI.
4. Run `npm run db:verify` or `node dist/persistence/cli.js verify` independently. On a new database expect `version` 1 and `importedThrough` null. Immediately after upgrade both versions should equal the original maximum. Check the count in `config_history`, compare the live snapshot and inspect older revisions through the API before reopening writes. Keep the backup and legacy table.
5. Subsequent starts validate the ledger and check that the head equals the greatest archived version. They skip applied migrations. Run the read-only verifier again after a restart or an uncertain outcome. New writes advance `version` while `importedThrough` stays fixed.

### How an upgrade works

The [migration runner](../src/persistence/migrations.ts) begins a read-committed transaction and acquires `pg_advisory_xact_lock(82641001)` before creating the ledger. Concurrent starters wait, then see committed work. The same key coordinates with the previous adapter during cutover. For each applied entry the runner checks the ordered version, filename and SHA-256 of the SQL with CRLF converted to LF. Add a new numbered file and ordered registry entry for subsequent changes. Keep shipped migrations unchanged. The checksum covers the SQL file only.

- **Fresh schema.** Migration 001 creates the live and history tables, writes the seed as v1 and creates the head.
- **Phase 1 source present.** A `SHARE ROW EXCLUSIVE` table lock blocks concurrent source writes. The importer reads ascending keyset pages of 50, checks contiguous versions starting at 1, embedded versions, predecessors, metadata, canonical UTC millisecond timestamps and domain validity, then inserts each page into history. An empty source is an error. Only the latest snapshot populates live state. The original rows remain in place with a trigger blocking subsequent writes, deletes and truncation.
- **Verification.** Check the maximum version against the head, reconstruct the current revision and compare it to the archive. Revalidate the graph. For upgrades a full join compares every retained legacy JSONB document to its reconstructed equivalent through the import boundary. This catches missing rows, array reordering and numeric precision loss during JavaScript conversion. Only then record the ledger entry and commit. The migration command also performs a separate read-only verification after commit.

### Upgrading a Phase 2 installation

Migration 002 runs under the same initialization lock. It creates a platform binding for the root and one new organization per current direct child, plus bindings for descendants. It preserves all earlier revisions without attributing them to verified users. No account, password, session or grant is created. Run the [local bootstrap](DEVELOPMENT.md#first-postgresql-administrator) once after verification. Review the existing tree and shared catalog before delegating any access. Old global archives remain admin-only. Each new assignment starts with a projection of its current baseline.

Keep all older servers stopped throughout cutover. A running Phase 2 process has no authorization checks. Neither the migration lock nor the new deferred audit check can protect a read through that process. Application rollback restores configuration only. It never restores users, grants or credentials. Restoring a database backup can resurrect old credential state, so isolate a restored database and revoke or rotate affected credentials before reuse.

### Failure handling

- If a migration fails **before commit**, PostgreSQL rolls back its DDL, write guard, imported rows and ledger changes together. Preserve the source. Identify a missing version, invalid graph, incompatible metadata or precision change on a copy. Restore missing records from trusted evidence, then rehearse and retry. Never delete a damaged legacy table to force initialization.
- If the connection drops during commit or the separate verification fails, keep writers stopped. Inspect `config_migration`, `config_head` and the source. Run `db:verify` with the matching deployment before deciding whether a migration is still pending. For unknown or changed checksums recover the matching files and investigate the discrepancy. Editing the ledger can conceal drift.
- If a committed upgrade must be reversed, restore the pre-upgrade backup to a **different** database and validate it with the previous application. Preserve the upgraded database and reconcile any later writes before switching back. The legacy table stops at the import boundary. There is no automatic downgrade or mixed-version write support.
- For an ordinary user mistake use the versioned rollback endpoint. Restoring a database backup addresses a different problem and can discard newer revisions. Neither a migration checksum nor successful verification substitutes for tested backups.

The [operations runbook](OPERATIONS-RUNBOOK.md#back-up-and-restore) covers consistent dumps, isolated restoration, paged verification of every archived snapshot and mandatory access reconciliation. The [Phase 6 exercise](PHASE-06-REPORT.md#backup-and-recovery) demonstrates why previously valid credentials must be invalidated on a restored copy.
