# Phase 7 · ConfigHub release review

**Verdict** — The local portfolio demo and release candidate are ready for owner review. Keep the service on loopback. Database and proxy image findings, independent access recovery and deployment-specific security controls remain open. No remote branch, tag, package, image or public endpoint was created.

[Run the demo](DEVELOPMENT.md) · [API](API-REFERENCE.md) · [SDK](../src/client/README.md) · [Interview guide](INTERVIEW-GUIDE.md) · [Release checklist](#release-checklist)

## Independent baseline

Started from `ce2363d`, private app 0.1.0 and SDK 0.4.0. Reviewed the six historical reports, design documents, schema and migration ledger, both persistence adapters, service and HTTP boundaries, frontend, SDK, tests, build files, deployment, workflow, drills and stored measurements. Earlier results remain labeled by phase. The following checks were rerun on the starting code.

- Windows 10.0.26300, Node 26.3.0, npm 11.16, disposable PostgreSQL 15.4. `npm ci` installed 171 packages. Both npm audits reported zero known vulnerabilities. The production build including strict TypeScript, migration twice, archive verification and **177 tests in 21 files** passed with no skips.
- The packed booking example verified five decisions. The two-process drill observed 941 ms from releasing a blocked writer to a remote hint and 1,284 ms for four clients to converge after restart. The 41,214-byte recovery fixture matched 14 table digests. The isolated HTTPS smoke and fault run passed, including startup, restart and cleanup.
- Reran `db:explain`, `history:measure`, `sdk:measure` and `ops:load`. All nine history variants reconstructed their fixtures. In the 105-tenant, 100-revision, one-edit case, full history used 327,680 allocated bytes and ten-revision checkpoints used 139,264. Median reconstruction was 0.612 and 1.999 ms respectively. This is an experiment. The application still writes full history.
- The [12 baseline runs](evidence/phase7-load.json) covered 15, 105 and 405 tenants on one and two processes with two repeats. The mixed loopback workload made 2,880 timed attempts, including 2,736 successes (including conditional 304s), 144 expected conflicts and zero unexpected errors. The [harness](../scripts/ops/load.ts) asserts one 201 and one 409 per pair. The [SDK transfer log](evidence/phase7-sdk.txt) shows 615,960 body bytes for 20 full reads of 500 settings and zero for 20 unchanged reads.
- These short, synthetic runs shared one workstation with other activity. They are a baseline under the [Phase 6 methodology](PERFORMANCE-REPORT.md). There is no before/after speedup claim, sustained production load measurement or network latency objective.

## Audit and prioritization

Severity reflects impact on the local project or a possible future deployment. Scanner ratings are reported separately. The initial browser review used the running app at about 1265 × 712. Reproduction included changing tenants inside an open editor.

| Priority | Finding | Resolution or decision |
| --- | --- | --- |
| High | An override edited for Development could carry 30 into Production, whose current value was 45. The value itself passed validation. | Recompute the value for the selected tenant, key and earlier draft operations. Reset the input when the target changes. Preserve the proposed value when editing a saved operation. A masked fallback stays unknown until server preview. |
| High | Distinct client addresses could submit expensive password work concurrently. Per-address counters alone did not bound memory. | Limit simultaneous scrypt derivations to two per process, release slots in a finally block and return 429 with a retry delay. Shared throttling remains open. |
| High | The previous runtime shipped unused package managers and numerous scanner matches. Companion images also have significant findings. | Reduce runtime packages, apply available patches, exercise the actual runtime and scan it. Keep companion findings visible pending triage. |
| High operational risk | Restoring an old database can make a previously revoked credential valid again. | Revalidated the existing isolated restore, archive verification and access quarantine procedure. Require reconciliation against an independent change record before any real cutover. |
| Medium | An old browser response could affect a new session. A non-JSON proxy error obscured the HTTP status. Admin refreshes could race. | Compare the initiating CSRF token, preserve failure status and ignore superseded directory reads. Exercise a delayed 401 across session change. |
| Medium | Misconfigured ports, URLs and migration flags had confusing errors. URL parser details could include supplied input. | Validate configuration centrally, avoid echoing connection input, give listener, database and bootstrap guidance and stop development startup after initialization failure. |
| Medium | The browser flow had no executable release scenario. Visual hierarchy, independent scrolling and repeated data made source tracing and review harder. | Add a compiled browser scenario and real screenshots. Native dialogs restore opener focus. A failing Escape check during implementation caught a focus regression before final verification. |
| Low | The main README mixed setup, API and design detail. The two demo paths offered limited environment context. | Split guides, test a documented JSON request, update the demo and separate historical results from current evidence. |

Preserved domain resolution, service contracts, transaction boundaries, SDK protocol and schema. Kept the original small seed for direct installations, benchmark comparability and existing fixtures. No evidence justified a new messaging layer, identity redesign or history format.

## What changed

- **Console.** Search the tenant tree or filter settings by key, description, type and source. A value path shows explicit values and the closest visible winner. Scoped users see shared values without hidden parent names. The role, revision, filters and connection state reflect loaded data. The existing Live clients panel labels its simulation. The independent booking example exercises the actual SDK.
- **Review.** Draft forms show current values and bounds. The review lists effective and structural changes, named tenants, protected overrides and reasons. A stale base requires resolution and a fresh preview. History compares versions and requires acknowledgment before restore. The access view supports retries, credential expiry and explicit confirmation of sensitive changes.
- **Presentation.** Locally bundled Inter, icons, dark theme, compact navigation, skip link, focus indicators, loading and empty states, labeled controls and responsive settings cards. Seven [screenshots](screenshots/) come from a synthetic run. The credential capture occurs after the one-time key is dismissed.
- **Demo.** Nine tenants, eight definitions and twelve overrides. Northstar and Horizon each have Development, Staging and Production. Flags, booking limits, timeouts, retries and maintenance settings demonstrate inheritance and falsy values. Only a fresh memory or opted-in new Docker workspace receives this snapshot. Tests guard against reseeding an existing workspace.
- **Setup.** Node 24 is the suggested runtime. The minimum stays 22.12. Compatible npm versions check `devEngines`. The browser test uses an installed channel. Detailed setup moved to [Development](DEVELOPMENT.md). The [API reference](API-REFERENCE.md) covers authentication, scopes, conditional HTTP, ordered changes, paging, SSE and errors. A separate hand-maintained OpenAPI schema was deferred because role-dependent projections, review conditions and event semantics would duplicate the runtime contracts. The request example is exercised through Supertest.
- **Release.** Proposed root version 0.7.0 with updated lockfile, private SDK 0.4.0 with unchanged exports and protocol. The [changelog](../CHANGELOG.md) summarizes all phases and leaves licensing with the owner. No migration file changed. Browser dependency notices ship with the compiled assets.

## Security review

| Boundary | Current behavior and residual risk |
| --- | --- |
| Login and password work | Each instance allows ten attempts per peer per fixed minute. Two instances can admit twenty across their windows. Counters reset on restart. The new two-job cap covers provisioning and login. With N=131072, r=8, p=1, the working memory estimate is about 128 MiB per derivation, excluding overhead. This is a limit on active calls, not a measured memory ceiling. Legitimate bursts can be rejected. Plan shared edge and account-aware limits with measured memory budgets. [Implementation](../src/application/access.ts) · [Node scrypt options](https://nodejs.org/api/crypto.html#cryptoscryptpassword-salt-keylen-options-callback) |
| Credentials and authorization | Random 32-byte tokens are stored as digests. Server-side sessions expire after eight hours. Grants and account status are rechecked under the writer lock. Replacement and disable invalidate access. SDK issuance returns the secret once. Rotate by issuing, switching and revoking. A disconnected client can miss revocation until it reconnects. Never store secrets in settings or the plaintext file cache. [Identity](../src/application/identity.ts) · [Authorization tests](../tests/security-postgres.test.ts) |
| Proxy and diagnostics | Caddy overwrites the trusted client address and proxy proof. The app checks proof, host and scheme. Public routing stays on loopback. Private probes and metrics must remain off the public path. Request logs use route labels. Checked missing, malformed and unreachable database failures with a synthetic marker and found no marker in stdout or stderr. Protect environment files, CA keys, host access and database logs independently. [Ingress](../deploy/Caddyfile) · [Operations](../src/operations.ts) |
| Backup recovery | An old dump includes old grants and token digests. Verify the complete archive offline. Quarantine revokes old credentials, retires grants, disables prior users and provisions a recovery administrator. Review post-backup changes separately before reopening. There is no automatic independent revocation ledger. [Procedure](OPERATIONS-RUNBOOK.md) · [Implementation](../src/persistence/recovery.ts) |

### Image review

Both `npm audit` and `npm audit --omit=dev` reported zero known vulnerabilities on the final install. Trivy 0.77.0 scanned local Docker image archives using its downloaded database with network disabled during analysis. The [scan summary](evidence/phase7-scans.json) records the database timestamp, scanner digest, image IDs, targets and high/critical advisory IDs. Counts represent package matches across targets. The same advisory can appear multiple times.

| Image | Critical | High | Medium | Low | Unknown |
| --- | ---: | ---: | ---: | ---: | ---: |
| Baseline Node 24 Debian runtime | 1 | 34 | 108 | 89 | 10 |
| Reduced Alpine runtime before package patches | 0 | 13 | 17 | 13 | 0 |
| Final app and migration runtime | 0 | 0 | 0 | 0 | 0 |
| Pinned Caddy proxy | 0 | 22 | 26 | 13 | 1 |
| Pinned PostgreSQL 16 | 1 | 32 | 38 | 7 | 1 |

The original app scan had 213 OS and 29 Node package matches, including a critical zlib1g match (CVE-2023-45853). The [Dockerfile](../Dockerfile) retains a Debian build stage and installs production dependencies on the same Alpine base used at runtime. It removes package managers from the runnable filesystem and updates BusyBox, SSL libraries and zlib. The base digest is pinned. Repository patches can change on an uncached build. Alpine uses musl, so retest any future native dependency against this runtime. [Node image variants](https://github.com/nodejs/docker-node#nodealpine)

The PostgreSQL critical match was CVE-2025-68121 in the Go standard library linked into `usr/local/bin/gosu`. It was not attributed to the SQL engine. Trivy also warned of missing Alpine 3.25 lifecycle information. Caddy had matches in both OS packages and its Go executable. Review affected code paths and upstream fixed images, update digests and repeat deployment and scans before external use. The scan did not establish reachability, inspect every embedded component or test application authorization. A clean app result is no security guarantee.

## Regression results

| Check | Observed result |
| --- | --- |
| Clean dependency install | `npm ci` installed 174 packages on Windows. npm flagged pending install-script decisions for two esbuild versions. Builds succeeded without broad script approval. |
| Windows, Node 26.3.0, PostgreSQL 15.4 | **185/185 passed** across 22 Vitest files, zero skips. One full run took 11.39 seconds. Strict TypeScript, SDK declarations, server compile and Vite build passed. |
| Linux Docker, Node 24.24.0, PostgreSQL 16 | **185/185 passed** across 22 files, zero skips in 10.60 seconds. Image build, migration, compiled archive check and packaged SDK exercise passed on an internal Docker network. |
| Database and compatibility | Ran source and compiled migration on the same disposable database, full archive verification, bootstrap and subsequent verification. The suite also covers legacy import, ledger drift, SQL failure and access migration. |
| Developer launch and SDK | `npm run demo` served the console and proxied authenticated calls. Ran the typed read, subscription and cache snippets against the installed package, using a programmatic stop for the subscription. `npm run sdk:demo` verified the offline installation, declarations and all five booking decisions. No registry publication. |
| Browser | Headless Edge (Chromium 160.0.4443.35) against the compiled demo. Admin, Northstar editor, viewer and Horizon passed, including source filtering, 30 → 45 tenant switch, Escape focus, conflict resolution, atomic two-change publication, comparison, confirmed v4 restore, SDK 45 → 57 with pinned 45, revocation and hidden organization. Checked desktop, 390px viewer and 360px access/edit layouts. |
| `npm run deploy:faults` | New loopback HTTPS stack, two Node instances, Caddy and PostgreSQL 16. Passed secure sessions, header and size checks, review across instances, SDK SSE and revocation, logout, restart, paused app, database outage and restored v2 history. Verified two archive entries. Removed the temporary stack and volumes. |
| `npm run ops:faults` | Two processes produced 201 and 409. With a blocked writer, readiness failed, liveness stayed up and no early hint escaped. Remote notification followed unlock in 939 ms. Four clients converged after restart in 1,278 ms. Interrupted response reconciliation, revocation during downtime and graceful drain passed. |
| `npm run ops:recovery` | Dumped and restored a 41,218-byte fixture. Matched all 14 table digests. Verified four revisions and denied old access after quarantine. In that run the dump took 236 ms, verification 932 ms and elapsed time through login was 2,206 ms. These are local drill observations only. |
| CI and artifacts | Actionlint 1.7.9 accepted the workflow. Linux Node 24 now runs the browser test. Hosted Actions, its installed browser and the complete Node 22 matrix remain unverified. Vite emitted two ignored Lucide `use client` directive warnings. No build failure. |

The first full post-change run passed 184 of 185. A previous storage-selection test used the literal `configured` as a database URL. The stricter parser rejected it. The test now asserts valid URL pass-through and explicitly checks rejection of the invalid placeholder. The forced memory and production guards remain. All existing cases were retained.

## File inventory

Paths are relative to the repository root. Brace groups list related files.

| Area | Added or modified |
| --- | --- |
| Release and CI | `.nvmrc`, `package.json`, `package-lock.json`, `Dockerfile`, `.dockerignore`, `.github/workflows/ci.yml`, `deploy/{init,check,smoke}.mjs` |
| Application | `src/dev.ts`, `src/application/{access,demo}.ts`, `src/persistence/{cli,connection,migrations,postgres}.ts`, `src/server/{app,index,options}.ts` |
| Console | `web/index.html`, `web/public/{mark.svg,THIRD-PARTY-NOTICES.txt}`, `web/src/{main,Session,Settings,Administration,Editor,DiffView,History}.tsx`, `web/src/{workspace,hierarchy}.ts`, `web/src/style.css` |
| Verification | `scripts/browser-check.mjs`, `tests/{release,security,workspace}.test.ts`, `docs/evidence/phase7-{load.json,scans.json,sdk.txt}`, `docs/screenshots/{hierarchy,editing,conflict,impact,history,access,mobile}.png` |
| Documentation | `README.md`, `CHANGELOG.md`, `src/client/README.md`, `docs/{API-REFERENCE,DEVELOPMENT,INTERVIEW-GUIDE,PHASE-07-REPORT,ROADMAP,ARCHITECTURE,PROJECT-OVERVIEW,DEPLOYMENT-GUIDE,SECURITY-DESIGN}.md`. Setup links refreshed in `DATABASE-DESIGN`, `PERFORMANCE-REPORT` and reports 02, 03, 05 and 06. |

## Release checklist

- [x] Verify a locked install, strict build, both npm audits, real PostgreSQL tests, migrations, private SDK packing and offline install.
- [x] Exercise desktop and mobile-width browser scenarios, local HTTPS failure recovery, database restore, image scanning and workflow linting.
- [x] Review environment templates and ignore rules for private environment files, credentials, database dumps, generated output and SDK tarballs.
- [x] Prepare the changelog, synthetic screenshots, API and SDK examples, interview claims and measured evidence.
- [ ] Owner reviews the diff, proposed version, notices and project license options. Recheck captures and tracked files for sensitive content before sharing.
- [ ] With owner approval, run hosted CI from a clean checkout, including Node 22 and 24. Confirm the browser channel and review dependency install scripts. Consider other engines, screen readers and physical mobile testing.
- [ ] Triage database and proxy matches, refresh pins when fixes are available and rescan the final artifacts before distribution. Rehearse the exact backup and rollback plan for the selected target.
- [ ] Decide explicitly whether to tag or distribute a release. The local root and SDK packages remain private.

The [roadmap](ROADMAP.md) separates optional production work from the local release. One locked workspace head, full-snapshot growth, polling, finite SDK freshness, single-host dependencies and the lack of shared throttling remain deliberate limits. No hosted CI, public TLS, independent availability, scheduled backup, sustained load or production recovery objective was validated.
