# ConfigHub security design

## Access matrix

All paths below start with `/api`. Only the listed operations are allowed. Human requests use a browser session. SDK access requires its own bearer credential. Implicit HEAD follows GET checks, including on streams. Public health returns status and a demo flag. It omits configuration versions. The session endpoint requires a human login, including for users waiting for a grant.

| Operation | Anonymous | PLATFORM_ADMIN | TENANT_EDITOR | TENANT_VIEWER | SDK_CLIENT |
| --- | --- | --- | --- | --- | --- |
| GET /health | Status | Status | Status | Status | Status |
| POST /login | Password | Password | Password | Password | No machine login |
| GET /me | Deny | Self | Self | Self | Deny |
| POST /logout | Deny | Self | Self | Self | Deny |
| GET /tenants | Deny | All | Granted tree | Granted tree | Deny |
| GET /definitions | Deny | All | Shared | Shared | Deny |
| GET /snapshot | Deny | Full | Projection | Projection | Deny |
| GET /tenants/:id/overrides | Deny | All | In scope | In scope | Deny |
| GET /tenants/:id/effective | Deny | All | In scope | In scope | Exact tenant |
| GET /sdk/v1/tenants/:id/snapshot | Deny | Deny | Deny | Deny | Exact tenant, including 304 |
| GET /history and /revisions/compare | Deny | Global with metadata on history | Projection only | Projection only | Deny |
| GET /revisions | Deny | Global metadata | Local versions | Local versions | Deny |
| GET /revisions/:version | Deny | Full | Sanitized local | Sanitized local | Deny |
| POST /changes/preview, /changes/rebase and /changes/publish | Deny | All | In-scope set or unset only | Deny | Deny |
| POST /changes with set or unset | Deny | All | In scope | Deny | Deny |
| POST /changes with tenant or definition | Deny | All | Deny | Deny | Deny |
| POST /rollback/:version/preview | Deny | Workspace | Deny | Deny | Deny |
| POST /rollback/:version | Deny | Workspace | Deny | Deny | Deny |
| GET or HEAD /stream | Deny | Head | Projection | Projection | Effective only |
| GET /admin | Deny | Directory and credential metadata | Deny | Deny | Deny |
| GET /admin/audit | Deny | Events | Deny | Deny | Deny |
| POST /admin/users | Deny | Provision | Deny | Deny | Deny |
| POST /admin/account | Deny | Rename, disable or enable | Deny | Deny | Deny |
| POST /admin/grants | Deny | Assign, replace or remove | Deny | Deny | Deny |
| POST /admin/organizations | Deny | Rename organization | Deny | Deny | Deny |
| POST /admin/credentials | Deny | Issue once | Deny | Deny | Deny |
| POST /admin/revoke | Deny | Revoke machine access | Deny | Deny | Deny |

Creating a tenant directly under the platform root creates an organization. Other children inherit organizational ownership. The global catalog of definitions, descriptions and defaults is shared with granted humans. Keep private organization data in branch overrides. Machine clients receive only keys and effective scalar values.


## Trust model

The API is the authority. Treat IDs, role names, array contents, versions and application state supplied by a browser or SDK as untrusted. Reject mixed bearer and cookie credentials. Express resolves a digest and a principal before entering protected routes. The application service independently authenticates and checks the active role against the operation. Its database reader uses a repeatable-read transaction so a grant and its view come from the same snapshot. A request already authorized against a committed state may finish while a revocation commits. A later authenticated operation must see the revocation.

The database, application process and platform administrators are trusted. All live and historical data still occupies one schema. No PostgreSQL row-level policy separates organizations. A person with direct SQL access, an administrator or a compromised application can cross those boundaries. The UI only removes irrelevant controls. An unauthorized direct request still fails.

## Browser authentication

```mermaid
sequenceDiagram
  participant B as Browser
  participant H as Express
  participant I as Identity service
  participant D as Store
  B->>H: POST login with JSON and X-ConfigHub
  H->>H: Verify origin and throttle by peer address
  H->>I: Validated request
  I->>D: Read stored verifier
  I->>I: Derive scrypt key outside the head lock
  alt Invalid credentials
    I-->>B: 401
  else Password matches
    I->>D: Lock head, recheck enabled user, save credential digest and audit
    D-->>I: Commit
    I-->>H: Opaque token and expiry
    H-->>B: Set HttpOnly cookie
    B->>H: GET me with cookie
    H-->>B: Profile, scope roots, expiry and CSRF token
    B->>H: POST authenticated operation with CSRF header
    H->>I: Resolve credential and check policy
    B->>H: POST logout
    H->>D: Revoke current session and audit
    H-->>B: Clear cookie
  end
```

- **Passwords.** Human logins are unique and normalized to lower case. Provisioning accepts 12–256 UTF-16 code units and creates a 16-byte random salt. Node's asynchronous scrypt uses N = 131072, r = 8, p = 1 and a 64-byte output. The hash comparison uses `timingSafeEqual`. Unknown logins also incur derivation work. Password validation happens outside the writer lock, then the account and password verifier are checked again before issuing a session. The parameters follow [OWASP password storage guidance](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html).
- **Session.** The server generates 32 random bytes per login and persists a SHA-256 digest. The raw value goes into an HttpOnly, SameSite=Strict cookie, with path `/` and no Domain. The absolute lifetime is eight hours. Production mode adds Secure and the `__Host-` prefix. Local HTTP development uses a separate cookie name. Keep the host isolated from untrusted local services because cookies are not scoped by port. See [OWASP session guidance](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html).
- **Request forgery.** Browser login requires a custom header, a permitted host and matching Origin when present. Direct mode permits only loopback. Proxy mode checks a configured HTTPS host and an internal proxy credential. The API rejects cross-site Fetch Metadata, allows no cross-origin reads and checks an additional CSRF header on cookie-authenticated mutations. Its value is a domain-separated digest of the random cookie value, returned by `GET /me` and held in page memory. A form from another origin cannot set the header or read the profile. A different cookie after a second tab signs in invalidates stale page headers. XSS can still issue same-origin requests. See [OWASP CSRF guidance](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html).
- **Throttling.** Each backend admits ten login attempts per peer address per fixed one-minute window. Direct mode uses the socket address and ignores forwarded headers. In deployment mode only the authenticated Caddy hop supplies the overwritten `X-ConfigHub-IP`. The bounded table holds up to 4,096 addresses. Counters reset on restart and remain independent per process. Two healthy backends can allow twenty attempts per address across their windows. NAT and local proxies can group multiple users. Each process also admits at most two simultaneous password derivations across login and provisioning, returning 429 with `Retry-After: 60` on overload. At the chosen parameters the two working sets alone can consume roughly 256 MiB. This protects memory at the cost of rejecting legitimate bursts. Shared limits, account-aware abuse handling and deployment-specific resource budgets remain open.
- **Revocation.** Logout revokes one session. Disabling an account or replacing its grant revokes all its credentials. Re-enabling requires a new grant. A signed-in user with no grant may view their own profile and log out. Administrative changes to the acting administrator's own account or grant are blocked. Provision a second trusted administrator before operational use. There is no password recovery workflow.

### Why server-side sessions

A short opaque handle leaves identity and permissions in a shared store. All processes can verify revocation and current scope on a subsequent request. The trade-off is database work and dependence on store availability. A self-contained JWT could be validated locally, which is attractive for distributed readers. Embedded roles can remain valid until expiry unless the system adds token introspection, a revocation list or a permission-version check. Signing-key rotation, refresh token handling and claim validation add operational responsibilities. ConfigHub already needs online checks for scoped reads and long-lived streams, so an opaque handle fits this phase.

## Ownership, historical projections and versions

The platform owns the single global root. Every direct child starts an organization. Other descendants inherit their parent's organization. A viewer or editor receives one active role with one or more explicit, non-platform binding UUIDs. A scope includes those roots and descendants within the same organization. An administrator can deliberately assign roots in multiple organizations. There is no implied grant to parents or siblings.

Tenant ID strings are presentation identifiers. Each active placement has a UUID and birth revision. The application uses the previous placement only when the ID, parent and parent placement continue uninterrupted and any rollback target is at least as recent as that birth. A removed, moved or reintroduced tenant receives a fresh identity. A grant whose visible set includes a retired binding is retired in full. Its sessions or SDK key are revoked. An administrator must explicitly authorize the replacement even if the same text ID returns. New children under a continuously authorized subtree inherit that subtree's access.

**Example.** At global v8 a Northstar tenant called `worker` is granted to an editor. Restoring v7 removes `worker` and retires the grant. A Horizon tenant created later with the same ID has a different binding. The original session cannot read it. A preview of v8 now fails with 409 because it would move an active ID between organizations. A separately reviewed restore that removes the replacement can retire the Horizon binding. If the ID is then absent, restoring v8 creates a fresh Northstar binding. The old grant stays revoked.

Migration 002 establishes ownership only at the existing head. Earlier global revisions and their original author strings are available only to administrators. No historical identities are inferred. A new grant starts at local v1 with a sanitized view of the current state, even if the underlying head predates Phase 3. Restoring a revision older than the initial bindings rotates those bindings and revokes affected assignments. Review older values before deciding to restore them.

A scoped snapshot contains only granted tenants, explicit assignments on them, the shared definition catalog and a precomputed `effective` collection per visible tenant. A hidden parent becomes null. An inherited value can come from outside the tree, but its hidden source ID becomes null. The UI treats this as a shared value. There can be several roots, so the client uses the supplied effective settings instead of resolving a partial graph. Source names, assignment IDs and hidden overrides are withheld. Machine access is limited to one tenant's effective values. Protocol v1 adds types, a credential fingerprint, opaque version, generation time and freshness and authorization limits. It omits the hierarchy, source IDs, other grants and global head.

For every non-admin grant, the store maps a consecutive local ordinal to the global revision that introduced a different authorized projection. Comparison includes the visible graph and explicit assignments for humans, and resolved values for machines. On a hidden edit no mapping is appended. Reverting to a previously seen configuration advances the ordinal if it differs from the immediately prior view. A no-op can produce an admin revision without a scoped increment. A scoped history request indexes only this assignment's mapping and projects the archive using current bindings. The response omits the original author, timestamp, reason and global revision. Expired grants are inaccessible.

## Reviewing changes

The [review workflow](CHANGE-MANAGEMENT-DESIGN.md) checks permissions on every request, including preview, comparison, resolution and confirmation. The scoped page includes only local ordinals. Reasons, actor names, UUIDs, timestamps and action filters are reserved for administrators. Free-form reasons can refer to other branches. Cursors are bound to the active session, grant and query. A changed or revoked grant requires a new session. The client drops the local draft on sign-out or session expiry.

A current tenant cannot be replaced with an older incarnation or moved to another parent through restore. An absent tenant can return only with a fresh binding. Retiring a placement still revokes all affected grants. The impact review binds the specific grants that would retire so an intervening grant assignment can invalidate the confirmation even at the same configuration head.

## Walkthrough of an editor request

1. Northstar's editor reads local v3 when the global head is v20. Horizon publishes v21. The editor's visible projection stays at v3.
2. The editor submits `POST /api/changes` with `expectedVersion: 3`, an override for Northstar and a reason. The middleware checks the cookie and CSRF header. The service rejects unknown envelope fields such as `author`.
3. The PostgreSQL adapter locks `config_head`. Under that lock the service checks the credential, active assignment, its latest local version and every operation's kind and tenant. An unknown or ungranted target fails with the same 403. No batch prefix is written.
4. The resolver validates the candidate against the live v21 workspace. The store writes v22, its audit record, binding changes and the affected grant mappings, then advances the head. If the editor's projection changed the response contains local v4. The response does not reveal the intervening Horizon commit.
5. After commit, the stream reevaluates subscribers. The editor sees v4. A client whose effective values stayed unchanged sees no additional hint. If revocation won the lock before step 3, the write would have failed. If the publication won, the later revocation does not undo an already authorized write.

The lock also coordinates security changes. It is simple across independent connection pools, but expensive for large workspaces. A write evaluates each active grant and stores a mapping per changed grant. Whole-workspace validation, active security state and full snapshot history remain costs. Shared lock contention, response timing and shared definitions can convey information. The model hides unrelated content and explicit version changes. It provides no timing side-channel guarantee.

## Machine credentials and SSE

An administrator issues one machine principal, exact tenant binding and labeled credential with a 1–365 day lifetime. The issuance response includes a random 256-bit bearer value once. Only the digest is stored. List and audit responses exclude raw credentials. Rotation requires issuing a new credential, updating the service and revoking the previous one. A presented browser token cannot be used as a bearer credential.

Each GET or HEAD stream request authenticates and checks its grant. Stream payloads contain a version hint only. A reconnect starts from the authorized current version. One shared two-second timer loads the head and rechecks subscriber credentials and grants. Each connection has a five-second deadline measured from the start of its latest successful check. Failure closes the connection. A stalled check cannot renew the deadline. The bound assumes a responsive Node event loop and applies to server-side closure. Network delivery and client observation can take longer. Heartbeats run every 15 seconds. Backpressured sockets are destroyed and disconnects release timers.

The SDK fetches a credential-scoped effective view, validates it, then replaces its resolver atomically. Older captured views remain stable across successful refreshes. An HTTP 401 or 403 stops polling, clears the resolver and invalidates existing getters. A normal stream EOF triggers another request to check authorization. A disconnected or stopped client cannot know that a credential has been revoked. Already returned primitive values and copies remain outside the server's control. Applications needing bounded freshness must define an offline policy before deployment.

## Administration and audit

The Access page calls `GET /admin` for identity summaries, active organizations, bindings and SDK credential metadata. Administration bodies have closed field sets.

| POST suffix under `/api/admin/` | JSON fields |
| --- | --- |
| `users` | `login`, `display`, `password`. New accounts have no grants. |
| `account` | `id`, `display`, `disabled` |
| `grants` | `id`, `role`, `roots` containing binding UUIDs. Use null and an empty array to revoke, or PLATFORM_ADMIN and an empty array for a workspace grant. |
| `organizations` | `id`, `name`. This changes the organization label only. |
| `credentials` | `label`, `binding`, `days` |
| `revoke` | `id` of the machine credential |

`GET /admin/audit` returns the latest 200 events. A successful publication stores the principal UUID, role, display at action time, affected operation targets, revision, timestamp and reason. Historical display strings remain unchanged after a rename. Login, logout, bootstrap, account changes, grant replacement, assignment retirement, organization rename and credential actions also produce events. A failed transaction produces no success event. Denied requests and failed logins do not currently have durable audit records. Never enter passwords, tokens or sensitive payloads in configuration, labels or audit reasons. Audit immutability here depends on database permissions and triggers, with no independent tamper-evident archive.

## Deployment trust and recovery

The [reference deployment](DEPLOYMENT-GUIDE.md) binds only Caddy to host loopback. The edge enforces size and time limits and blocks private probes and scrapes. Both apps check a fixed HTTPS host, protocol and proxy proof without enabling general Express proxy trust. Never expose app or database ports. Internal connections are private Docker traffic. A compromised host or network requires rotation and incident response. A deployment spanning hosts would need authenticated, encrypted internal transport.

The app role cannot create databases or roles. The migration job owns schema setup. Application-level authorization still protects organization boundaries because the shared database role can read all tenant rows. Credentials in a container environment remain visible to its operator. Limit Docker access and keep the local CA, generated secrets, dumps and SDK cache files private.

Operational JSON logs and metrics use normalized routes and fixed outcome labels. Restrict scrape tokens independently. After restoring an old backup, keep all ingress closed and [quarantine the copy](OPERATIONS-RUNBOOK.md#restore-offline-and-reset-access). A backup can contain credentials and grants that were revoked after the backup point. A configuration-only restore has different semantics and preserves current security checks.
