# Change management design

## The invariants

For any publish, there is one currently authorized actor, one checked base and one immutable successor. A rejected operation leaves no live changes, audit entry, new revision or stream notification. A preview is an observation. The transaction that actually acquires the head lock decides whether the review still applies.

The application stores a hierarchy, a shared definition catalog and explicit assignments. Inheritance and authorization are separate. Parents determine where a setting comes from. A principal's current grant and binding identities determine what they can see or change. Only administrators may change the catalog or hierarchy and restore a complete workspace.

## Draft lifecycle

A [draft](../web/src/draft.ts) belongs to one React session in one tab. It stores the base workspace, a reason and up to 100 ordered operations. The Settings table displays the current committed configuration. The modal shows the draft. An SSE refresh can advance the table without rewriting the base or losing the pending operations. Closing the panel retains the draft. Explicit discard, reload or a session change loses it. The browser warns before unloading with pending edits. There is no persistence of protected values in browser storage.

The editor validates the prefix before the selected operation. That lets a later override target a tenant or definition added earlier in the draft. After an edit or removal the entire draft must validate again. Removing a prerequisite can leave dependent operations visibly invalid. Repair or remove those operations before preview. The reason is required for the commit and can be completed after the preview.

A change uses the existing ordered domain vocabulary.

| Kind | Meaning | Permission |
| --- | --- | --- |
| `set` | Create or replace an explicit scalar, even if it equals the inherited value | Admin or editor for that tenant |
| `unset` | Remove the explicit pair and resume inheritance. A missing override on a valid pair is allowed | Admin or editor for that tenant |
| `tenant` | Add one unique tenant with an existing parent. A direct child of the global root starts a new organization | Admin |
| `definition` | Add a new shared key with type, default, description and optional numeric bounds | Admin |
| `revise` | Replace the complete definition of an existing key without changing its type | Admin with reviewed publication |

## Request contract

All paths below start with `/api`. Use a current human session. Send the session-bound CSRF header on POST requests. Machine credentials retain only the [Phase 3 and 4 read paths](SECURITY-DESIGN.md#access-matrix).

| Request | Input and result |
| --- | --- |
| `POST /changes/preview` | `expectedVersion` and ordered `changes`. Success returns `valid`, the reviewed version and operations, `diff`, `warnings` and `previewToken`. |
| `POST /changes/publish` | Same batch, review token and a nonblank `reason` of up to 300 characters. Returns the committed revision with 201. |
| `POST /changes/rebase` | Original version and operations. Returns `latestVersion` and classifications with a zero-based index, base, latest, proposed, reason and whether retaining that operation is supported. The client decides what to carry forward. |
| `GET /history` | Newest-first page with `items` and `nextCursor`. Filters and page bounds are described below. |
| `GET /revisions/:version` | One visible snapshot. Its effective rows are projected on the server for scoped users. |
| `GET /revisions/compare?from=1&to=3` | Compare two visible versions. Omitting `to` compares against the current state in the same transaction. |
| `POST /rollback/:version/preview` | Supply `expectedVersion`. Review impact, grant retirement warnings, `restoreFrom` and token. |
| `POST /rollback/:version` | Supply `expectedVersion`, `previewToken`, `confirmed: true` and `reason`. Returns a successor with 201. |

For compatibility `POST /changes` continues to accept existing direct operations with an expected version and a reason. It checks any supplied token and always requires one for `revise`. The console uses the mandatory reviewed endpoint. There is no compatibility exception for restore. Services that need compulsory review of every write must migrate direct callers and retire the compatibility endpoint.

An invalid shape, bound, confirmation or missing token returns 400. Missing credentials and revoked sessions return 401. Disallowed roles and tenant scope violations return 403. Missing visible versions or resources return 404. Conflicting identities, duplicate resources, changed impact and stale expected versions return 409. The JSON error contains a message. A client must fetch a fresh review after a conflict. If the response to a publication is lost, inspect the head and history before retrying.

## Preview and publication

```mermaid
sequenceDiagram
  participant UI as React draft
  participant API as Express
  participant S as ConfigService
  participant DB as PostgreSQL
  participant SSE as Version stream
  UI->>API: Preview base and ordered operations
  API->>S: Authenticated session and CSRF
  S->>DB: Read-only repeatable-read transaction
  DB-->>S: Security state and coherent base
  S->>S: Authorize, apply on a copy, project both sides, compare
  S-->>UI: Impact, warnings and review token
  UI->>API: Publish same batch, reason and token
  API->>S: Reauthenticate
  S->>DB: Begin and lock config_head FOR UPDATE
  DB-->>S: Current grant and live base after waiting
  S->>S: Reapply policy and validation, recompute review
  alt Stale, forbidden or invalid
    S->>DB: Roll back
    S-->>UI: Error without publication
  else Valid reviewed successor
    S->>DB: Save live state, history, grant mappings, audit and head
    DB-->>S: Commit succeeds
    API->>SSE: Recheck visible versions
    API-->>UI: 201 committed revision
  end
```

[prepare](../src/application/review.ts) is shared by preview and commit. A read-only preview gets a private candidate. The write callback runs inside the store's transaction. PostgreSQL uses separate read-committed statements after acquiring the head lock so a waiter sees the prior writer's commit. The memory adapter serializes the corresponding operations in a promise queue. Authorization changes also take that lock or queue.

The opaque token authenticates a canonical serialization of the grant identity, original authorized projection, ordered operations, visible version, diff, restore target, warnings and relevant retiring grant IDs. HMAC-SHA-256 uses the current session digest with a review-specific prefix. Object keys are sorted to tolerate PostgreSQL JSONB property order. Arrays preserve operation order. No preview record is written. The token grants no permissions and supplies no independent evidence of human approval. The submitted reason is audited on commit. It is intentionally outside the impact token.

**Why check more than the version?** Suppose an editor can see only Development. Its local override is 30 and the hidden parent's current value is 45. Removing the override previews 45. The parent moves to 60. The visible committed value is still 30, so this grant's version can remain unchanged. Recomputing the removal now yields 60. The old token fails and the editor must review the new impact. A change in an unrelated organization that affects neither projection leaves this review intact.

## Diff and impact

The [comparison module](../src/core/comparison.ts) accepts a complete snapshot or a scoped forest with precomputed effective rows. The application first calls `project` for both states when the caller is scoped. The shared resolver has already resolved the full path before hidden source identifiers are suppressed. Computing differences or counts before projection could reveal a hidden branch. A default and a hidden source can both appear as a shared value to a scoped caller.

1. Index tenants by ID, definitions by key and overrides by the tenant/key pair. Identifiers exclude the slash used to separate pair components. Walk sorted unions of identifiers, independent of array positions.
2. Compare row contents, including parent links and constraints. Null denotes a missing row. False, zero and the empty string are valid scalars. Structural changes describe the explicit data.
3. Resolve old and new effective values and their sources with `Resolver` or indexed projected rows. For complete trees with unchanged topology, only changed definition and override keys can propagate. For topology changes or scoped forests, consider the whole key union. A hidden ancestor can change an effective row without a visible override edit.
4. Include a tenant in `affected` for its direct tenant or override edit, or for a changed effective row. An added key has no old row. Removing an override can leave a valid new inherited row. A changed source is significant even at equal values.
5. For an unchanged effective row, locate its winning override in the tenant's path. A changed ancestor above that winner is shielded. Report the descendant, edited ancestor, key and protecting source. A single tenant can be affected on one key and protected on another.

For a Northstar cutoff of 45 changed to 55, Production moves from 45 to 55. Development stays at its own 30. A child below Development also stays at 30. If Development's override is removed in the same batch, both inherit 55. The comparison always describes the final batch result.

**Cost.** Let T be visible tenants, D definitions, R overrides, H maximum depth, K candidate keys and Z output rows. Index construction on complete snapshots costs O(T + D + R) expected time and space. Sorting the structural unions costs O(T log T + D log D + R log R). Traversing paths and comparing candidate rows costs O(T × (K + 1) × H + Z) in the worst case. Scoped projection separately resolves all permitted values against the full tree and indexes O(T × D) effective rows. No subtree cache is maintained. A child index could help sparse edits in very wide trees. Multiple overlapping edits, moved resources and hidden ancestors require equivalence tests before narrowing traversal further.

## Concurrent editing

```mermaid
sequenceDiagram
  participant A as Editor A
  participant S as ConfigHub
  participant B as Editor B
  A->>S: Preview 55 against v1 containing 45
  B->>S: Review and commit 50 against v1
  S-->>B: v2
  S-->>A: Visible version advanced
  A->>S: Classify original v1 draft
  S-->>A: Base 45, latest 50, proposed 55
  A->>A: Explicitly choose proposed or drop operation
  A->>S: Preview resolved batch on v2
  S-->>A: Revised impact and token
  A->>S: Confirm publication with reason
  S-->>A: v3 or another conflict
```

[Three-way analysis](../src/core/conflicts.ts) reads the authorized base by its local ordinal, applies the original operations to that base, then compares both with the latest committed projection. The role is checked again. A missing or replaced grant denies access before any comparison details are returned.

- **Compatible** means the relevant state is unchanged. Carry the operation forward only on explicit rebase. Independent changes elsewhere are preserved.
- **Identical** means the latest state already contains the proposed final result. Drop redundant operations on that resource, including intermediate writes that would otherwise reappear after dropping only the final write.
- **Conflict** covers changed explicit assignments, inherited values or sources, a changed fallback exposed by removal, changed constraints, conflicting creations, removed or replaced resources and incompatible concurrent overrides. Compare explicit presence separately from effective value. A local 45 differs from inheriting 45.

The user may keep a proposal where supported, accept the latest state or cancel the operation. The latter two both omit that row. Unsafe identity or type substitutions disable keeping the proposal. Dropping a creation can invalidate a dependent edit. The editor retains the resulting draft for repair when validation fails. Rebase itself has no write path. The client checks that the classification still matches its latest version, obtains a new preview and requires a separate publish action. A later writer can still win the lock.

## Configuration evolution

A definition describes application data. A PostgreSQL migration changes database structures and their invariants. Changing a cutoff default is a configuration revision. Adding a constraint trigger would be a numbered database migration. These have different review and recovery paths.

| Change | Policy |
| --- | --- |
| Add a key | Validate identifier, uniqueness, type, default and optional numeric bounds. |
| Revise default or description | Same key and type only. Supply the full replacement definition. Historical snapshots retain their own definitions. |
| Change constraints | Validate the new default and every existing override for that key at that operation. Correct incompatible assignments earlier in the batch where both old and new rules permit it. |
| Change type | Reject direct conversion. Add a new key and migrate consumers deliberately. |
| Remove definition | Reject direct removal. A reviewed full restore can remove keys introduced later. Review affected consumers before restoring. |

The existing database forbids an in-place definition update. A changed definition uses the transactional projection rebuild path. This is a deliberate write cost. The [database design](DATABASE-DESIGN.md) describes its constraints. An SDK sees a new representation only when its effective projection changes. A consumer expecting a removed key must handle the missing-key case.

## History pagination and comparison

`GET /history?limit=8&through=42` returns up to eight entries at or below visible version 42. Default page size is 20 and the maximum is 50. Administrators may add `action=publish` or `action=rollback`. Keep all filters and the limit unchanged and append the returned `cursor` for the next page. A null cursor marks the end.

The adapter orders by descending visible version and reads one additional row. The next upper bound is the first unread visible version, inclusive. Its signature binds it to the session, grant, original upper bound, action and page size. The cursor contains no hidden ordinal. Only ascending appends are allowed. If a writer adds v43 after the first read, v43 belongs to a fresh traversal. Every original older row is still reached exactly once while following the cursor chain. Returning to the newest page starts a fresh traversal unless an explicit upper bound is pinned.

Administrator rows join the audit record by revision for the principal UUID and action. New publication metadata includes the verified display at commit, timestamp and reason. Rows without audit evidence retain their original metadata and are labelled accordingly. Scoped history exposes only grant-local ordinals. A free-text reason can name tenants outside the caller's scope. Filtering by action or exposing global timestamps could also disclose activity. The console can still compare any two visible revisions and inspect historical effective values.

The administrator query uses the history primary key. The scoped query scans the grant/local-version primary key directly. Middleware and page requests skip materializing the mapping array in PostgreSQL. The [measured plans](DATABASE-DESIGN.md#phase-5-history-pages) show the cost of selective action filters. The compatibility route `GET /revisions` returns the first 20 entries as an array. Clients needing more should follow `/history` cursors.

## Historical restoration

```mermaid
sequenceDiagram
  participant A as Administrator
  participant S as Review service
  participant DB as Store
  participant C as Clients
  A->>S: Preview v1 against current v3
  S->>DB: Read active security, head and archived v1
  S->>S: Validate tree, identities, types and retirement impact
  S-->>A: Diff, warnings and restore token
  A->>S: v3, target v1, token, reason, explicit confirmation
  S->>DB: Lock head and reread target and active permissions
  alt Incompatible ownership or stale review
    S-->>A: Reject, leave head at current revision
  else Compatible
    S->>DB: Append v4 with parent v3 and v1 configuration
    DB->>DB: Apply current binding policy, retire affected grants and audit
    DB-->>S: Committed
    S-->>C: Recheck scoped versions and access
    S-->>A: New revision v4
  end
```

Restoring a revision selects its configuration only. The service rejects a replaced root, an active ID with a different parent, a newer incarnation of the same ID and a conflicting active definition type. Imported snapshots older than migration 002 have no placement UUIDs. For those snapshots only, the service accepts unchanged parent paths for placements born with the current root and rotates the bindings. PostgreSQL derives the migration boundary from the earliest root birth, including retired bindings. Rotating all placements cannot make newer, identity-aware history eligible for the legacy exception. After a legacy restore this can prevent a direct return to a later archive with overlapping retired identities. A missing tenant restored into the tree receives a fresh placement. An authorization tied to the earlier placement cannot return with it.

Deleting a branch through restore can revoke a whole grant covering the removed placement. The review includes the number of retiring grants for the administrator and binds their specific IDs into the token. A new affected assignment between review and publication forces another review. The transaction uses current identity and credential state. It can revoke access and never reinstates a historical user, permission, password or token.

## Storage alternatives

| Property | Full snapshots | Incremental operations | Checkpoints plus operations |
| --- | --- | --- | --- |
| Write volume | Entire state per commit | Usually proportional to edit size | Periodic full writes plus smaller events |
| Access to revision n | One indexed lookup and decoding | Replay from initial snapshot | Locate nearest checkpoint and apply a bounded suffix |
| Historical rollback | Validate a complete archived state | Reconstruct and validate before restoring | Verify checkpoint and suffix before restoring |
| Schema evolution | Each revision carries its own definitions | Replay needs compatible historical operation semantics | Compatibility required between checkpoints |
| Recovery exposure | A damaged snapshot directly affects that state | A gap invalidates dependent states | A later independent checkpoint can restore readability |
| Operational cost | Archive grows with total state size | Ordering, replay validation and event repairs | Two record forms, checkpoint schedule and recovery validation |

The [experiment](PHASE-05-REPORT.md#history-experiment) uses isolated synthetic histories, canonical checksums and a replay equivalence check. Tests inject gaps, reordering and corruption. Rebuilding a later checkpoint proves only that the later independent record can be read. It cannot repair the missing evidence. Production retains full immutable snapshots without rewriting, deleting or compacting old rows.
