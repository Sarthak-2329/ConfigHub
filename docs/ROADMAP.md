# ConfigHub roadmap

All six original phases and the portfolio release review are implemented and exercised locally. The [project overview](PROJECT-OVERVIEW.md) explains the resulting system. Historical reports record capabilities at the end of each phase. The [Phase 7 report](PHASE-07-REPORT.md) records the latest local validation and the items requiring owner review.

## Phase 1 · Foundation

Implemented in this workspace. See the [audit report](PHASE-01-REPORT.md) for the test evidence, compatibility changes and gaps. Keep the preview local and use synthetic data.

## Phase 2 · Relational persistence

Implemented before identity and access control. The service now has explicit transaction boundaries, versioned migrations, relational current state, immutable history, and a single locked workspace head. This establishes which reads and writes future permission checks must cover. Existing tenant relationships still describe inheritance only.

See [database design](DATABASE-DESIGN.md) and the [Phase 2 report](PHASE-02-REPORT.md). Keep the original database backup and legacy table through operational verification.

## Phase 3 · Identity and tenant isolation

Implemented in this workspace. See [security design](SECURITY-DESIGN.md) for the access matrix and [the report](PHASE-03-REPORT.md) for verification. Session cookies, scoped bearer credentials, authorization inside the write transaction, historical projections, scoped stream hints and actor audit records now cover the preview. Continue using synthetic data on loopback.

## Before Phase 4

The original prerequisites were revocable exact-tenant credentials, policy checks in coherent store reads and scoped stream hints. Phase 3 supplied these. Phase 4 used them for outage handling, view expiry and credential replacement.

## Phase 4 · Client reliability

Implemented locally. The [SDK design](SDK-DESIGN.md) covers v1 conditional snapshots, immutable reads, retries, SSE recovery, file storage and fail-closed defaults. The [verification report](PHASE-04-REPORT.md) records the package demo, fault tests, PostgreSQL checks and local transfer experiments. Keep the numeric endpoint available while migrating source clients.

## Phase 5 · Editing and history

Implemented locally. [Change management design](CHANGE-MANAGEMENT-DESIGN.md) describes ordered drafts, explicit conflict resolution, role-filtered impact, definition evolution and reviewed restore. The [Phase 5 report](PHASE-05-REPORT.md) includes the browser walkthrough, PostgreSQL plans and isolated history experiments. Full snapshots remain authoritative. No archive retention or compaction policy is active.

## Before Phase 6

The original checklist called for synthetic workload distributions, measured lock contention, recovery of historical and security state, explicit TLS and readiness boundaries, and CI coverage on both platforms. The local exercises below address those areas. A hosted workflow run remains outstanding.

## Phase 6 · Operational validation

Implemented and exercised on a single workstation. The [deployment guide](DEPLOYMENT-GUIDE.md) covers two application processes, a loopback TLS proxy, migration job and private persistent PostgreSQL. The [runbook](OPERATIONS-RUNBOOK.md) covers observability, draining, faults, ambiguous publication outcomes and isolated recovery. The [load report](PERFORMANCE-REPORT.md) includes repeat measurements, query plans and a bounded resolver optimization. The existing poll and full snapshots remain.

The [verification report](PHASE-06-REPORT.md) records passing local builds, tests, browser checks, deployment, fault injection and a real dump/restore drill. Hosted GitHub Actions has not run as part of this work.

## Phase 7 · Portfolio release candidate

The console now traces inheritance, guides draft review and exposes current scope on desktop and mobile. A richer synthetic workspace, [browser regression](../scripts/browser-check.mjs), [API examples](API-REFERENCE.md), [interview guide](INTERVIEW-GUIDE.md) and [changelog](../CHANGELOG.md) accompany the release candidate. App and SDK versions remain independent. No hosted release has been made.

## Optional production work

- Run the hosted matrix on an approved branch. Automate repeat image scans, address the database and proxy findings, update digests and review the release procedure before distributing artifacts.
- Establish deployment-specific service objectives. Repeat longer open-loop tests on independent machines, including WAN stalls, recovery load, steady-state database growth and measured lock waits.
- Before public access, review end-to-end TLS, independent credential rotation, shared throttling, administrative recovery, network policy, protected monitoring and security review.
- Schedule encrypted backups, retain an independent security change record and rehearse full cutover against agreed recovery objectives. Consider redundancy for the host, database and proxy according to actual availability requirements.
- Revisit notification latency, history retention or writer partitioning only with measured requirements and tested preservation of inheritance, access and recovery semantics.
