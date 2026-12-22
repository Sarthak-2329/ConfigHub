# ConfigHub roadmap

## Phase 1 · Foundation

Implemented in this workspace. See the [audit report](PHASE-01-REPORT.md) for the test evidence, compatibility changes and gaps. Keep the preview local and use synthetic data.

## Phase 2 · Relational persistence

Implemented before identity and access control. The service now has explicit transaction boundaries, versioned migrations, relational current state, immutable history, and a single locked workspace head. This establishes which reads and writes future permission checks must cover. Existing tenant relationships still describe inheritance only.

See [database design](DATABASE-DESIGN.md) and the [Phase 2 report](PHASE-02-REPORT.md). Keep the original database backup and legacy table through operational verification.

## Phase 3 · Identity and tenant isolation

Implemented in this workspace. See [security design](SECURITY-DESIGN.md) for the access matrix and [the report](PHASE-03-REPORT.md) for verification. Session cookies, scoped bearer credentials, authorization inside the write transaction, historical projections, scoped stream hints and actor audit records now cover the preview. Continue using synthetic data on loopback.

## Before Phase 4

Phase 3 supplied revocable exact-tenant credentials, policy checks in coherent store reads and scoped stream hints. The client now defines bounded outage behavior and handles version resets and credential replacement. Operational measurements of grant projection costs and a representative backup rehearsal remain open.

## Phase 4 · Client reliability

Implemented locally. The [SDK design](SDK-DESIGN.md) covers v1 conditional snapshots, immutable reads, retries, SSE recovery, file storage and fail-closed defaults. The [verification report](PHASE-04-REPORT.md) records the package demo, fault tests, PostgreSQL checks and local transfer experiments. Keep the numeric endpoint available while migrating source clients.

## Before Phase 5

Define diff visibility for each role, conflict review and removal semantics before designing the editor. Add fixtures for inherited effects and structural rollback across organizations. Specify how schema changes affect typed consumers, then test the old and new SDK contracts against those cases. Run hosted Linux and Windows CI and rehearse restore with revoked credentials before expanding access.

## Phase 5 · Editing and history

Add revision diffs, conflict review and a multi-change editor. Define policies for hierarchy changes and schema evolution. Introduce pagination. Compare full snapshots with periodic checkpoints and incremental changes using measured data volumes. Verify reconstruction and rollback before adopting retention rules or compacting history.

**Exit criteria.** Users can review the affected branches before publication. Rejected changes leave no partial state. Restore behavior is specified across schema changes and retention boundaries.

## Phase 6 · Operational validation

Measure realistic hierarchy sizes, change frequencies and stream counts. Test PostgreSQL failure and recovery, backup restoration, slow clients and multiple application instances before choosing a coordination mechanism. Establish operational metrics, deployment boundaries, TLS, readiness checks and runbooks.

**Exit criteria.** Reproducible experiments report the workload, environment, latency distribution, error rates and recovery behavior. Publish only claims supported by the recorded runs.
