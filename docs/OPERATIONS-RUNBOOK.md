# ConfigHub operations runbook

Use the [deployment guide](DEPLOYMENT-GUIDE.md) for initial setup and the [Phase 6 report](PHASE-06-REPORT.md) for the observed outcomes. These commands assume the local reference stack, its private environment file and the repository root. Use a private terminal. Treat database access, dumps, CA keys, Docker access and configuration files as sensitive.

## Inspect a running stack

```sh
docker compose -p confighub-local --env-file .env.deploy -f compose.deploy.yaml ps -a
docker compose -p confighub-local --env-file .env.deploy -f compose.deploy.yaml logs --tail 50 app-a app-b
docker compose -p confighub-local --env-file .env.deploy -f compose.deploy.yaml exec -T app-a node -e "fetch('http://127.0.0.1:4000/readyz').then(r=>console.log(r.status))"
docker compose -p confighub-local --env-file .env.deploy -f compose.deploy.yaml exec -T app-a node -e "fetch('http://127.0.0.1:4000/metrics',{headers:{Authorization:'Bearer '+process.env.METRICS_TOKEN}}).then(r=>r.text()).then(console.log)"
```

Repeat the internal checks for `app-b`. The scrape credential stays inside the container. To test the public application path after copying the local public CA, use `curl --cacert ./confighub-local.crt -i https://localhost:8443/api/health` (`curl.exe` on Windows). A successful request includes `X-Request-Id` and `X-ConfigHub-Instance`. Old counters reset on process restart.

| Signal | Interpretation and first response |
| --- | --- |
| `/livez` 200 | The Node event loop can respond. Check readiness before sending traffic. |
| `/readyz` 503 or timeout | Check the migration job, pool saturation, connectivity, DB health and draining status. The probe reads the expected ledger, head/history join and required relations. Full state verification happens at startup. |
| Edge 5xx with no instance header | Check Caddy and both direct probes. A database outage can remove both upstreams. Preserve the error time and inspect logs before attempting recovery. |
| `access_denied` | Check session expiry, CSRF, origin, scope, SDK grant and the login attempt budget. Do not paste credentials into an incident report. |
| `publication` conflict | Load current authorized state, compare, rebase and preview again. Repeated 409s indicate competing editors. |
| `transaction_failure`, `connection_failure`, `idle_connection_failure` or `request_failure` | Correlate by instance, time and request ID when available. Inspect DB availability, server error code and locks. Check history before resubmitting. |
| SSE disconnects or stale SDK | Check last successful snapshot, age budget, stream lease, reconnect, socket pressure and pool waiters. On 401/403 revoke or replace the key as appropriate and recreate the client. Keep fail-closed behavior for sensitive decisions. |

### Logs and metrics

The app emits JSON to stdout. `LOG_LEVEL` controls verbosity. Each request receives an application-generated UUID propagated through asynchronous calls. HTTP records use route templates and bounded methods. Status 499 is an internal observation of a closed response. Closing an SSE socket can produce it. Read `sse_open`, `sse_close` and publication outcomes separately. Diagnostic logs omit raw routes, request bodies, settings, tokens and error text. A failed output sink does not control publication. Access administrators can inspect the durable actor, reason and revision in `config_audit`. Failed attempts have no committed success record. Protect and rotate collected logs outside the application.

For longer experiments, scrape each private instance at `/metrics` with a separate Prometheus target, a bearer credential from a restricted file and a 15-second interval. Scope access to the monitoring network and encrypt transport across hosts. The reference stack ships without a separate monitoring service. Caddy denies public scraping. Missing or incorrect scrape credentials give 404. Example PromQL for a private collector follows.

```promql
sum by (instance_id, status) (rate(confighub_http_requests_total[5m]))
sum(rate(confighub_http_requests_total{status=~"5.."}[5m])) / sum(rate(confighub_http_requests_total[5m]))
histogram_quantile(0.95, sum by (le, route) (rate(confighub_http_duration_seconds_bucket[5m])))
sum by (outcome) (rate(confighub_publications_total[5m]))
histogram_quantile(0.95, sum by (le, phase) (rate(confighub_operation_duration_seconds_bucket[5m])))
max_over_time(confighub_pool_connections{state="waiting"}[5m])
sum by (instance_id, event) (rate(confighub_sse_events_total[5m]))
sum by (status) (rate(confighub_sdk_snapshots_total[5m]))
```

HTTP totals include probes and interrupted requests. Filter by route when investigating user traffic. `confighub_http_active` includes streams, which have their own `confighub_sse_active` gauge and are excluded from the HTTP latency histogram. A notification counts an accepted socket write. It gives no acknowledgement of client processing. Check `process_resident_memory_bytes`, cumulative `confighub_process_cpu_seconds` and `confighub_event_loop_utilization` (fraction active since the preceding scrape) alongside latency. Alert on persistent loss of ready capacity, sustained 5xx, pool queues and repeated disconnects. Choose thresholds after measuring the intended workload.

### Diagnose a blocked writer

The operation histogram separates `publication_transaction`, `head_query`, `load_security`, `load_base`, `preview`, `review_token`, `impact`, `grant_evolution` and `write_projection`. Several phases nest. The head timer includes query execution, scheduling, driver and network time. Confirm actual contention independently with an authorized PostgreSQL monitoring session.

```sql
SELECT pid, application_name, state, wait_event_type, wait_event,
       now() - xact_start AS transaction_age, pg_blocking_pids(pid) AS blockers
FROM pg_stat_activity
WHERE datname = current_database() AND application_name LIKE 'confighub-%';
```

A lock wait sample confirms contention at that instant. Transaction age includes work before the wait. Identify the blocking operation and let it finish or involve its owner. Avoid indiscriminate session termination. The app pool defaults to ten connections per process, with a three-second acquisition timeout and a 15-second server-side statement timeout. Reserve capacity for maintenance. Increasing the pool cannot remove the shared writer lock.

## Handle interruption or shutdown

1. Restart one app at a time, after checking its peer. Use `docker compose -p confighub-local --env-file .env.deploy -f compose.deploy.yaml restart app-a`. Confirm both probes and both instance IDs before restarting the peer.
2. SIGTERM or SIGINT marks the process unready, returns 503 for new application work and ends event streams and their timers. Proxy mode allows 2.5 seconds for health checks before closing the listener. Health changes have a detection window. Clients may need to reconnect.
3. Existing requests drain and tracked publication promises settle before pool closure. Look for `shutdown_complete`. A 30-second application deadline forces exit. Compose allows 35 seconds. A crash or deadline can interrupt a response. PostgreSQL rolls back an open transaction when its connection is lost. A commit already accepted remains durable under the database's durability policy.
4. For database loss, keep traffic fenced until health returns. Check storage, credentials, pool capacity and the migration ledger before reopening. After an unexplained state change, stop writers and run the archive checks below. Avoid reinitializing a missing volume as though it were empty by design.

**Lost publication response.** Stop automatic retries. Save the original base, operations, reason, approximate time and request ID privately. Fetch the latest permitted snapshot and page history around the submission. Compare the candidate, revision differences and actor audit record if authorized. Consult an administrator if scoped history masks the evidence. A reason or a matching value alone cannot identify a write. If confirmed committed, use that revision. If confirmed absent, review the latest base, rebase and publish once. Keep ambiguous cases pending for reconciliation. There is no durable idempotency key. A repeat can create an unintended successor.

## Back up and restore

**Planning targets.** A proposed recovery point objective (RPO) is at most 24 hours of lost configuration changes, requiring successful verified backups at least daily. A proposed recovery time objective (RTO) is 60 minutes from declared outage through safe resumption, including access review. These are unvalidated planning targets. There is no scheduled backup service or point-in-time recovery in this repository. Reopening with unverified permissions is unacceptable even if the time target is missed. Keep independent records of revocations and ownership changes.

### Create a consistent backup

Use a unique destination on encrypted, access-controlled storage outside the repository. Check free space. Record the UTC time, release, migration checksums, DB major version, source identity and a protected dump checksum. Stop writers for an exact side-by-side inventory, including during migrations. [pg_dump](https://www.postgresql.org/docs/current/app-pgdump.html) takes a consistent single-database snapshot. The following example writes binary data to a file inside the database container to avoid shell redirection issues. Replace `run001` with a fresh identifier and prepare the private destination directory first.

```sh
docker compose -p confighub-local --env-file .env.deploy -f compose.deploy.yaml exec -T postgres pg_dump -U postgres -d confighub -Fc -f /tmp/run001.dump
docker compose -p confighub-local --env-file .env.deploy -f compose.deploy.yaml cp postgres:/tmp/run001.dump ../private-backups/run001.dump
pg_restore --list ../private-backups/run001.dump
```

Check each command's status. Verify the copy and remove the temporary container copy after securing the backup. Keep a separate protected copy, test restoration regularly and track backup age. A list of archive entries alone proves little. Database roles, infrastructure secrets, TLS keys and certificate trust require separate recovery procedures.

### Restore offline and reset access

1. Block ingress and stop writers. Preserve the original volume and records. Use an **isolated, empty local recovery cluster** with a separate owner, the same PostgreSQL major version, UTF-8 and compatible tools. Verify the archive's trusted provenance and checksum. A restore executes SQL. Use protected PostgreSQL password files or a secret manager. Check `PGHOST`, `PGPORT`, `PGUSER`, search path and any service overrides first. Never point these commands at the live database.
2. From a trusted copy of the matching release, run `npm ci` and `npm run build`. Choose a fresh name, such as `confighub_recovery_run001`. Stop on any error. [pg_restore](https://www.postgresql.org/docs/current/app-pgrestore.html) below omits original ownership and ACLs so restored objects remain under the recovery owner. Provision the restricted runtime role separately before cutover.

```sh
createdb --template=template0 --encoding=UTF8 confighub_recovery_run001
pg_restore --exit-on-error --single-transaction --no-owner --no-privileges --dbname=confighub_recovery_run001 ../private-backups/run001.dump
```

3. Set `DATABASE_URL` explicitly in a clean child shell to that **recovery database** with an owner credential. Override any project `.env`. Use a loopback host without query parameters. Run the following checks before migration. A ledger mismatch requires the matching release and an investigation. Never edit checksums to pass verification.

```sh
node dist/persistence/cli.js verify
node dist/persistence/cli.js verify-archive
```

4. Compare head, counts, expected assignments, organization bindings, audit history and protected inventories from backup time. Verification checks the migration ledger, head against live rows, ownership and scope invariants and any retained legacy source. The archive scan checks continuity, predecessor, metadata, snapshot versions, topology and typed values in pages of 50. A valid snapshot can still be the wrong snapshot. Preserve independent evidence.
5. **Assume every restored credential and grant is unsafe.** An old dump can re-enable access revoked later. On the isolated copy only, set `RECOVERY_CONFIRM` to its exact database name, `CONFIGHUB_ADMIN` to a new unused lowercase login and `CONFIGHUB_ADMIN_PASSWORD` to a fresh secret of 16–256 characters. Inject these into the command environment without shell history. The guard requires a `confighub_recovery_` name followed by lowercase letters, digits or underscores, a matching database at execution and an allowed local host. Run once.

```sh
node dist/persistence/cli.js quarantine
node dist/persistence/cli.js verify-archive
```

6. Remove temporary secrets from the shell. The [quarantine action](../src/persistence/recovery.ts) verifies the archive, then atomically revokes old sessions and keys, retires grants, disables identities, invalidates passwords, creates a fresh administrator and appends a recovery audit event. A failed reset leaves the copy fenced. Check the new login and negative probes for previously valid credentials before allowing any users.
7. Reconcile lost writes, retired bindings and ownership against independent records. Recreate approved identities under fresh logins, grant the minimum reviewed scopes and issue new machine keys. Remove old SDK caches, restart consumers with new credentials, rotate database, scrape and proxy secrets and terminate old connections. Apply any necessary forward migrations on the copy with writers stopped and rerun verification. Reapply restricted SQL privileges as in [initialization](../deploy/init.mjs). The demo job targets a fixed database called `confighub`. Do not point it at an unrelated volume.
8. Point both app instances at the approved restored database in an isolated environment. Test readiness, isolation, read, preview, SDK and audit behavior. Record sign-off before switching traffic. Keep the old cluster fenced to avoid split writes. If checks fail, retain the original evidence and start again from a verified copy.

For an ordinary configuration mistake use the reviewed application restore. It appends a revision and keeps security history current.

## Repeat the isolated exercises

After `npm run build` set a local, disposable `TEST_DATABASE_URL` with no query parameters in the shell. The process drills use temporary schemas. The recovery drill requires `CREATEDB` and matching `pg_dump` and `pg_restore` on PATH. Use a dedicated test cluster. Never use an application database for experiments.

```sh
npm run ops:faults
npm run ops:recovery
npm run deploy:faults
```

The [process drill](../scripts/ops/faults.ts) starts and stops its own compiled children. The [recovery drill](../scripts/ops/recovery.ts) creates two unique databases, compares 14 table digests and tests credential resurrection and containment. It deletes only its own databases and temporary dump. The [Compose drill](../deploy/smoke.mjs) uses an independent project, pauses an app and stops its own PostgreSQL container. It needs Docker and no database URL. After a forced interruption, inspect generated resource names and provenance before cleaning up any leftovers.
