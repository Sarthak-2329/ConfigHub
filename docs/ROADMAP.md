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

## Phase 5 · Editing and history

Implemented locally. [Change management design](CHANGE-MANAGEMENT-DESIGN.md) describes ordered drafts, explicit conflict resolution, role-filtered impact, definition evolution and reviewed restore. The [Phase 5 report](PHASE-05-REPORT.md) includes the browser walkthrough, PostgreSQL plans and isolated history experiments. Full snapshots remain authoritative. No archive retention or compaction policy is active.

## Before Phase 6

- Choose workload distributions for depth, branch width, definitions, assignments, authorized grants, edit batch size and stream count. Record the PostgreSQL version, hardware and cold or warm cache conditions.
- Rehearse backup recovery with retired identities, revocations and audit records. Set recovery objectives and define which checks must pass before reopening traffic.
- Measure lock wait time, token recomputation, fallback checks, filtered history and catalog rebuilds under contention. Include slow subscribers, interrupted requests and failed storage.
- Run hosted Linux and Windows CI. Establish supported deployment boundaries, TLS termination, credential rotation and user-facing failure behavior before exposing the service beyond loopback.

## Phase 6 · Operational validation

Measure realistic hierarchy sizes, change frequencies and stream counts. Test PostgreSQL failure and recovery, backup restoration, slow clients and multiple application instances before choosing a coordination mechanism. Establish operational metrics, deployment boundaries, TLS, readiness checks and runbooks.

**Exit criteria.** Reproducible experiments report the workload, environment, latency distribution, error rates and recovery behavior. Publish only claims supported by the recorded runs.
