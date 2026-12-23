# Phase 3 report · Identity, authorization and audit

## Baseline and scope

The starting point was commit `caa2d6f`. The Phase 2 database already serialized writes and reconstructed coherent configuration snapshots. It had no user identities, globally readable history and a fixed revision author. Any caller could edit any tenant. The public version and stream revealed other branches' activity, and the SDK downloaded a whole workspace.

This phase keeps one Node/Express application, the shared TypeScript resolver, React console, PostgreSQL and memory adapters, immutable historical snapshots, head-row lock and SSE. It adds authentication and authorization at both the HTTP and service boundaries. There are no new package dependencies. Run the [local walkthrough](DEVELOPMENT.md#demo-walkthrough) with fictional configuration values.

## Request architecture

```mermaid
flowchart LR
  B[React console] -->|Session cookie| E[Express]
  K[SDK] -->|Bearer| E
  E --> I[Identity service]
  E --> C[Config service]
  E --> S[Authenticated SSE]
  S --> C
  C --> A[Grant checks and projection]
  C --> R[Resolver]
  A --> T[Store transaction]
  I --> T
  T --> H[(Head and live state)]
  T --> V[(History and scoped versions)]
  T --> U[(Identities and audit)]
```

The three database symbols represent tables in the same schema. The memory adapter uses a promise queue and installs staged changes only on success. Express resolves the principal from a cookie or bearer credential. The application repeats the check with the grant and data relevant to each operation. This prevents an HTTP check made before a lock wait from becoming a stale authorization decision.

### Authentication lifecycle

```mermaid
sequenceDiagram
  participant UI as Browser
  participant API as ConfigHub
  participant DB as PostgreSQL
  UI->>API: Login with username and password
  API->>DB: Fetch verifier
  API->>API: Derive scrypt hash and compare
  API->>DB: Recheck account, insert session digest and login audit
  DB-->>API: Commit
  API-->>UI: HttpOnly session cookie
  UI->>API: GET /api/me
  API-->>UI: Display identity, role, scope, expiry and CSRF token
  UI->>API: POST /api/changes with cookie and CSRF header
  API->>DB: Lock head and check credential, grant and version
  API->>DB: Commit state, history, audit and visible versions
  API-->>UI: Authorized revision and refreshed SSE hint
  UI->>API: Logout
  API->>DB: Revoke session and record event
  API-->>UI: Clear cookie
```

Human passwords use salted scrypt. The browser receives an eight-hour random session cookie with HttpOnly and SameSite=Strict. Production mode requires HTTPS and sets Secure. The CSRF value lives in page memory. Login requires a custom header and has a per-process limit of ten requests per peer per minute. The opaque session lets any backend consult PostgreSQL for current authorization. A self-contained JWT could avoid a lookup for some requests, but current grants and prompt revocation would still require state or accepting a stale window.

Administrators provision users, replace or remove grants, rename or disable other users, create organizations through root-level tenants and rename organizations. Machine issuance creates a separate identity and displays a random bearer credential once. Both credential types persist only token digests with expiry and revocation state. Full administrative payloads, security assumptions and the [authentication sequence](SECURITY-DESIGN.md#browser-authentication) are documented separately.

### Permission matrix

| Operation | Platform admin | Tenant editor | Tenant viewer | SDK client |
| --- | --- | --- | --- | --- |
| Profile and logout | Self | Self | Self | Denied |
| Tenant tree, definitions and current snapshot | Full | Projected | Projected | Denied |
| Explicit overrides | All | In scope | In scope | Denied |
| Effective settings | All | In scope | In scope | Exact tenant values |
| Set or unset | All | In scope | Denied | Denied |
| Definitions and tenant structure | Manage | Denied | Denied | Denied |
| History and revision details | Global | Sanitized | Sanitized | Denied |
| Rollback | Workspace | Denied | Denied | Denied |
| SSE | Global | Scoped | Scoped | Effective changes |
| Directory, provisioning, grants, machine credentials, audit | Manage | Denied | Denied | Denied |

Only health and password login are public. An authenticated human lacking a grant can access their profile and sign out. The [endpoint-by-endpoint policy](SECURITY-DESIGN.md#access-matrix) includes HEAD, authentication routes and administrative operations.

## Worked example

An editor has a grant for Northstar. Production inherits 45 and Development overrides it with 30. Another organization publishes a private change. The global head advances, but the Northstar projection compares equal and retains local v1.

The editor changes Northstar to 51 with `expectedVersion` 1. The transaction locks the global head, reloads the credential and grant, compares local v1, verifies every change target and applies the batch to the latest base. The editor cannot mix a Horizon override into this batch. Any denied operation rejects the entire request.

Publication updates the relational tables, archives the global successor, inserts an audit row and records mappings for grants whose views changed. It advances the head and commits. Northstar sees local v2 and Production resolves 51. Development retains 30. Horizon receives no new hint. A machine credential restricted to Development also has no change to report for that key. A failed commit emits no success hint.

This is the distinction between **inheritance** and **authorization**. The resolver may walk beyond the visible subtree to calculate a value. The service removes hidden parent links and source IDs before returning it. Definitions are a global shared catalog. Store private organization values in branch overrides only.

## Persistence and historical safety

[Migration 002](../migrations/002_security.sql) adds eight tables. `config_identity` and `config_credential` hold principals, password verifiers, sessions and machine credentials. `config_organization` and `config_binding` describe ownership. `config_grant` and `config_scope` connect one active role to immutable tenant placements. `config_scope_revision` links each visible ordinal to an immutable workspace revision. `config_audit` captures verified actions. See the [relational diagram and constraints](DATABASE-DESIGN.md#security-tables-added-by-migration-002).

Migration uses the existing transaction, checksum ledger and initialization lock. It creates ownership at the current head without editing any previous revision or inferring permissions. Pre-migration history stays admin-only. Scoped history begins with a sanitized projection at grant time. No default production identity is created.

Text tenant IDs are reusable. A grant is tied to a placement UUID. Removing that placement, changing its parent or restoring a state earlier than its birth retires the binding. A grant covering a retired node is revoked in full, even if its other roots are unchanged. Rollback never restores old credentials. The cost is administrative reassignment after destructive restores. The benefit is that recycling IDs cannot silently transfer earlier authority.

An audit event captures stable UUID, role, display name at action time, operation, resource, timestamp, reason and revision where applicable. The server rejects supplied actor fields. A deferred constraint checks the matching event on new historical inserts after provisioning. Database triggers reject audit rewrites. These controls support attribution within the trusted application and database boundary. A database owner can alter that boundary.

## What to explain in an interview

| Concept | Applied reasoning |
| --- | --- |
| Optimistic concurrency and locking | Administrators compare global versions. Scoped clients compare local ordinals. All publishers and security mutations serialize on the same head. The winner of a revocation race determines the applicable permissions. |
| MVCC and isolation | A read-only repeatable-read transaction keeps a protected read and its grant coherent. A read-committed writer loads the authorized base after acquiring its lock. |
| Atomicity | The audit row, live edits, history and grant mappings share the same transaction. A trigger failure after partial execution rolls back the entire unit. |
| HTTP security | Automatic cookie submission motivates CSRF protection. A bearer credential travels in an explicit header and cannot substitute for a browser session. TLS remains necessary outside local HTTP development. |
| Server-sent events | An HTTP stream carries invalidation hints. Reconnect authenticates again. A two-second poll and five-second server-side revalidation deadline bound stale connections when the event loop is responsive. Heartbeats and slow-socket cleanup remain in place. |
| Cache consistency | One SDK view pins a validated resolver. A 401 or 403 invalidates the current resolver and all getters captured from that client. A disconnected process cannot learn of revocation until it communicates again. |
| Single workspace | One lock provides a straightforward ordering proof across processes. Evaluating active grants, building projections and retaining full snapshots consume time and storage. No load or isolation-by-timing guarantee follows. |

## Verification record

All Phase 3 runs below used Windows. PostgreSQL tests used disposable 15.4 clusters with isolated schemas. The test fixture starts independent pools. No existing user database was changed. To reproduce, follow the [database test setup](DEVELOPMENT.md#integration-tests-and-query-plans) and set `TEST_DATABASE_URL` in the test process. CLI commands use a separate `DATABASE_URL`.

| Check | Actual result |
| --- | --- |
| Phase 2 baseline, Node 26.3.0 | `npm test` passed 107 of 107 tests in 11 files. `npm run typecheck` and `npm run build` passed. |
| Phase 3, Node 26.3.0 with PostgreSQL | `npm test` passed 124 of 124 tests in 13 files, zero skipped. |
| Phase 3, Node 22.24.0 with PostgreSQL | Ran `node node_modules/vitest/vitest.mjs run` using the cached Node 22 runtime. All 124 passed. Compiled migration and verification returned head 1. |
| Phase 3 without a database, Node 26.3.0 | `npm test` passed 102, skipped 22 database cases. |
| Strict TypeScript and build | `npm run typecheck` and `npm run build` passed. The server compiled and Vite transformed 34 modules. |
| Fresh database and CLI | `npm run db:migrate` and `node dist/persistence/cli.js migrate` returned head 1. `npm run admin:bootstrap` created a local administrator. `npm run db:verify` returned head 1. |
| Compiled loopback server | Served HTML and health. An anonymous snapshot returned 401. Login succeeded, a change produced 201 with the authenticated display name, the audit actor matched the profile, and logout made the session unusable. `node dist/persistence/cli.js verify` returned head 2. |
| Browser with `npm run demo` | The first attempt exposed a Vite host rewrite that caused a legitimate Origin check to fail. Preserving the original host fixed it. The editor published 51, Production inherited it at scoped v2, the viewer had no Edit or Restore controls and Horizon still showed 60 at v1. The administrator's Access page showed the editor, reason and affected key. Signed out after the walkthrough. |

### Regression evidence

- **Ten security tests** cover passwords and opaque sessions, invalid login, disabled accounts, expiration, protected routes, rate limiting, CSRF, different organizations, privilege escalation, spoofed authors, all-or-nothing edits, filtered history, machine-only credentials and SDK invalidation.
- **Five PostgreSQL security tests** cover upgrade from a real schema-001 fixture including failed DDL and retry, revocation while a publisher waits, cross-organization ID reuse, immutable attribution after rename and disable, a failed audit insert, persisted identity and machine revocation. The race uses a held row lock and `pg_blocking_pids` to establish ordering before releasing the waiters.
- **Two additional stream tests** cover expiry on a revalidation tick and a stalled store read reaching the five-second deadline under controlled timers. Loopback browser-session and SDK stream tests asserted closure within five seconds after revocation. The original backpressure, reconnect, failed publication and multi-pool tests still run with authenticated fixtures.
- Existing migration, resolver, HTTP validation, rollback, store, frontend workspace and SDK polling tests were retained. Error handling now logs a safe error code instead of dumping the exception. A test-specific SQLSTATE identifies the injected post-write failure.

The runs used installed dependencies. There was no hosted CI or Linux run for this phase, external security assessment, capacity test, TLS deployment, disaster recovery exercise or migration of a real installation.

## File inventory

| Area | Files |
| --- | --- |
| New policy and persistence | `src/application/access.ts`, `src/application/identity.ts`, `src/persistence/security.ts`, `migrations/002_security.sql` |
| Updated application and adapters | `src/application/config-service.ts`, `src/application/store.ts`, `src/persistence/cli.ts`, `src/persistence/memory.ts`, `src/persistence/migrations.ts`, `src/persistence/postgres.ts` |
| HTTP, streams and SDK | `src/server/app.ts`, `src/server/index.ts`, `src/server/options.ts`, `src/server/stream.ts`, `src/client/config-client.ts` |
| New console modules | `web/src/Session.tsx`, `web/src/Administration.tsx` |
| Updated console and proxy | `web/src/main.tsx`, `web/src/style.css`, `web/src/use-workspace.ts`, `web/src/workspace.ts`, `vite.config.ts` |
| New tests and helpers | `tests/security.test.ts`, `tests/security-postgres.test.ts`, `tests/session.ts` |
| Updated tests and fixtures | `tests/api.test.ts`, `tests/database.ts`, `tests/http.test.ts`, `tests/migrations.test.ts`, `tests/postgres.test.ts`, `tests/sse.test.ts`, `tests/store.test.ts`, `tests/stream-client.ts` |
| Commands and CI | `.env.example`, `package.json`, `.github/workflows/ci.yml` |
| New documentation | `docs/PHASE-03-REPORT.md`, `docs/SECURITY-DESIGN.md` |
| Updated documentation | `README.md`, `docs/ARCHITECTURE.md`, `docs/DATABASE-DESIGN.md`, `docs/DECISIONS.md`, `docs/ROADMAP.md`, `docs/PHASE-02-REPORT.md` (updated link) |

## Boundaries and next steps

This remains a local developer preview. The catalog, platform administrator, writer lock and database are shared. A grant has one role across its selected roots. A user who needs different roles in different roots would require a more expressive policy. Direct SQL access and compromised admin accounts remain privileged. Human scoped reads currently construct the visible result from a full server-side workspace. Security mutations load active state and version mappings. The login limiter is process-local. There is no password reset, failed-login audit archive, automatic expiry cleanup, key rotation workflow or independent tamper-proof audit store.

Keep configuration and reasons non-sensitive. A client may retain old data during network failure or copy it before revocation. Do not claim confidentiality for secrets or immediate remote erasure. [Phase 4](ROADMAP.md#before-phase-4) should establish freshness and offline policies, recovery after identity rotation, SDK packaging and retry behavior. Measure the cost of projection comparisons and authorization queries before adding caches or new infrastructure.
