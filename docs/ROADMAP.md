# ConfigHub roadmap

## Phase 1 · Foundation

Implemented in this workspace. See the [audit report](PHASE-01-REPORT.md) for the test evidence, compatibility changes and gaps. Keep the preview local and use synthetic data.

## Phase 2 · Relational persistence

Implemented before identity and access control. The service now has explicit transaction boundaries, versioned migrations, relational current state, immutable history, and a single locked workspace head. This establishes which reads and writes future permission checks must cover. Existing tenant relationships still describe inheritance only.

See [database design](DATABASE-DESIGN.md) and the [Phase 2 report](PHASE-02-REPORT.md). Keep the original database backup and legacy table through operational verification.

## Before Phase 3

1. Exercise the upgrade on a representative backup. Compare revision counts, the active state and historical reads. Verify recovery procedures and run the hosted Windows and Linux CI jobs when approved.
2. Define the organization and tenant boundary. Decide who owns the global root and settings, whether descendants can see parent metadata, and which changes should require elevated privileges.
3. Write an access matrix for a platform administrator, tenant editor, read-only user and SDK identity. Cover reads, writes, history, rollback, initial snapshots and SSE subscriptions. Include unrelated tenants and revoked accounts.
4. Draw the trust boundaries between the browser, API, SDK and database. Decide how identity is issued, where sessions live, how credentials expire and which audit fields must survive account changes.
5. Define an explicit policy for sensitive configuration, redaction and stale cached data. Prepare synthetic fixtures for two unrelated organizations, inherited values and conflicting permissions.

## Phase 3 · Identity and tenant isolation

Implement authenticated identities, server-side authorization and scoped reads. Replace the fixed author with a verified actor. Decide how inherited values are projected without exposing unrelated branches. Apply permissions to historical state, rollback and long-lived streams as well as ordinary reads and writes.

**Exit criteria.** Automated tests demonstrate that unauthorized clients cannot observe another tenant's values, history or change hints, or change them via batches or rollback. Revocation and session expiry have defined behavior. Audit records identify the acting principal.

## Phase 4 · Client reliability

Define a versioned scoped snapshot contract and package the SDK. Evaluate conditional downloads, deltas, retry backoff with jitter, freshness limits and a durable local cache. Specify recovery from a history reset, missed events, unsupported schemas and access revocation.

**Exit criteria.** Fault tests cover offline startup, partial downloads, reconnects, invalid payloads, revoked access and stable reads through updates.

## Phase 5 · Editing and history

Add revision diffs, conflict review and a multi-change editor. Define policies for hierarchy changes and schema evolution. Introduce pagination. Compare full snapshots with periodic checkpoints and incremental changes using measured data volumes. Verify reconstruction and rollback before adopting retention rules or compacting history.

**Exit criteria.** Users can review the affected branches before publication. Rejected changes leave no partial state. Restore behavior is specified across schema changes and retention boundaries.

## Phase 6 · Operational validation

Measure realistic hierarchy sizes, change frequencies and stream counts. Test PostgreSQL failure and recovery, backup restoration, slow clients and multiple application instances before choosing a coordination mechanism. Establish operational metrics, deployment boundaries, TLS, readiness checks and runbooks.

**Exit criteria.** Reproducible experiments report the workload, environment, latency distribution, error rates and recovery behavior. Publish only claims supported by the recorded runs.
