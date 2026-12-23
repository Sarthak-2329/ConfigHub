# Deploying ConfigHub locally

This is a two-instance, loopback-only reference deployment for synthetic data. It demonstrates shared PostgreSQL state, TLS, failover between application processes and a packaged SDK. A single Docker host, proxy and database remain failure points. For quick frontend development use [the in-memory demo](../README.md#run-the-demo).

## Start the stack

Install Docker with Linux containers, the Compose plugin with `--wait`, Node.js 22.12+ and npm. Run from the repository root in a clean shell. The tested Docker tooling was Engine 29.10.2 and Compose 5.8.1. Shell variables take precedence over the environment file. In particular, clear unrelated database and proxy overrides first.

```sh
npm ci
npm run deploy:env -- --demo
npm run deploy:up
docker compose -p confighub-local --env-file .env.deploy -f compose.deploy.yaml ps -a
```

The generator creates `.env.deploy` once with separate random database, application, proxy, metrics and initial login secrets. It refuses to overwrite an existing file. Protect it with user-only filesystem permissions and exclude it from synchronization and logs. [The template](../deploy/env.example) lists the variables. Omit `--demo` to initialize only the administrator. On an empty database demo mode adds staging, development and production branches with eight settings. Admin-only mode retains the original five-tenant seed. Existing history is preserved. Generated credentials avoid a shared fixed password across installations.

The [multi-stage image](../Dockerfile) builds TypeScript, the SDK and Vite assets on Node 24 Debian. The runtime uses Node 24 Alpine with a separate Alpine production dependency install. It applies selected Alpine security updates and omits npm, Corepack and Yarn. The package index can change between uncached builds. Record and scan each final image ID. The final image runs compiled code as UID 1000. It includes the SQL migrations and initialization program. The two app services use a read-only filesystem, dropped capabilities and no host ports. The [deployment Compose file](../compose.deploy.yaml) pins the Node base through the Dockerfile and the service images by digest. Check [Node release support](https://nodejs.org/en/about/previous-releases) and [PostgreSQL support](https://www.postgresql.org/support/versioning/) and refresh digests with tested patches. Pinning does not update them automatically.

### Initialization order

1. PostgreSQL 16 starts on the internal network with a named data volume. Caddy is the only service that publishes a port, bound to `127.0.0.1`. The separate [development Compose file](../docker-compose.yml) still offers a loopback database for local tooling.
2. The one-shot `migrate` container waits for PostgreSQL. [Initialization](../deploy/init.mjs) applies the advisory-locked migration ledger, verifies the head and configures a restricted application role. It provisions accounts only if the identity table is empty. An exited migration job with status 0 is expected.
3. Each instance verifies the database and migration checksums before listening. In proxy mode application instances never run migrations. The startup verification includes the live versus archived head. `/readyz` is a cheaper ongoing check.
4. Caddy waits for both healthy instances on first startup. It then selects ready upstreams independently. A failed service can delay initial startup. Use `docker compose ... logs migrate` if initialization fails.

For an upgrade, take and test a backup, stop existing writers, then run `npm run deploy:down` and `npm run deploy:up` with the **same environment file, project and volumes**. The down script retains volumes. To rerun only the initialization job with writers stopped, use `docker compose -p confighub-local --env-file .env.deploy -f compose.deploy.yaml run --rm migrate`. It also sets the runtime role password from the environment. Avoid mixed application versions. Never edit a shipped migration. Changing initialization credentials in a file does not reset passwords on existing database volumes.

## HTTPS trust

The console is at [https://localhost:8443](https://localhost:8443). Use the configured host and port exactly. [Caddy's internal CA](https://caddyserver.com/docs/automatic-https) issues the local certificate. Its keys live in the private `pki` volume. Copy **only the public root certificate** from the stack you just created.

```sh
docker compose -p confighub-local --env-file .env.deploy -f compose.deploy.yaml cp proxy:/data/caddy/pki/authorities/local/root.crt ./confighub-local.crt
```

Check provenance and the certificate fingerprint before trusting it. For a manual demonstration, use an isolated browser profile that supports a profile-specific CA store. Import the local root for website verification in that profile only and remove it after the exercise. A trusted local CA can issue certificates beyond this host. Keep the private key isolated. The automated test sets `NODE_EXTRA_CA_CERTS` in a child process and changes no system trust. Keep TLS verification enabled. For an immediate UI exercise without CA setup use `npm run demo` in a separate shell.

### Deployment variables

| Variable | How it is used |
| --- | --- |
| `POSTGRES_PASSWORD` | Database initialization and privileged migration job. Never passed to API instances. |
| `RUNTIME_PASSWORD` | Login for the dedicated `confighub_app` role. The Compose file builds its internal `DATABASE_URL`. |
| `INITIAL_PASSWORD` | First login for newly seeded synthetic accounts. The database retains a salted password hash. |
| `SEED_DEMO` | Defaults to false. The generated demo file opts into the four synthetic users on first initialization. |
| `PROXY_SECRET` | Private proxy-to-app header proof. Rotate proxy and app configuration together. |
| `METRICS_TOKEN` | Dedicated scrape secret, independent of human and SDK credentials. An unset token disables local scraping. |
| `HTTPS_PORT` | Host loopback port, default 8443. Use a free high port. Compose sets `PUBLIC_ORIGIN` from it. |
| `INSTANCE_ID` | Per-service log and metric identifier supplied by Compose. |
| `PG_POOL_MAX` | Connections per instance, 1–100, default 10. Reserve space for tools and administrative recovery. |
| `LOG_LEVEL` | `debug`, `info`, `warn`, `error` or `silent`. Normal startup uses info. |
| `HOST`, `PORT` | Local Node defaults to loopback port 4000. Container binding on all interfaces requires production mode, an explicit HTTPS origin and a proxy secret. |
| `MIGRATE_ON_START` | Set to false to require prior migrations for a direct PostgreSQL listener. Proxy mode always verifies only. |

Generated secrets use 32 random bytes, encoded with the URL-safe alphabet. Manual equivalents must be independent, 32–128 URL-safe characters each. Compose environment variables are visible to a Docker operator. Use a managed secret store and restricted service identities for an external deployment. Avoid printing resolved Compose configuration. Use `config -q` to validate it.

## Short demonstration

1. In a new demo stack, use `admin` with the `INITIAL_PASSWORD` in your private file. The other synthetic logins are `editor` and `viewer` for Northstar and `horizon` for Horizon, with the same generated demo password. This differs from the fixed database-free demo login.
2. Inspect Northstar and Horizon. The Northstar cutoff is 45. Development (`blr`) has a local 30. Staging (`ns-stage`) and Production (`mum`) inherit 45.
3. In **Access**, issue a short-lived SDK credential for Northstar Production (`mum`). Keep it in a separate terminal process. Run `npm run sdk:pack-test`, then start the booking app using the commands below. Initially a request 50 minutes ahead is accepted.
4. Open the admin console in two tabs. In A save a Northstar cutoff of 55 to a draft and preview it. In B publish 50 with a reason. A shows the conflict. Keep the proposed 55, rebase and preview. Continue editing and set `booking.enabled` to false. Review two changes, including Development's protected cutoff, and publish together. The consumer rejects the booking.
5. In History compare v1 and v3, inspect the inherited values and preview restoring v1. Give a reason and explicitly confirm. v4 restores the baseline and the connected consumer should accept again. Use the actual version numbers if the stack already contains edits.
6. In another profile sign in as `editor`. Confirm that Horizon and platform administration are absent. The smoke test also makes direct cross-organization requests and checks for 403.
7. Inspect [metrics and logs](OPERATIONS-RUNBOOK.md#inspect-a-running-stack). Restart one instance with the following command. A connected stream may remain on the other instance. The separate fault test forces disconnection and checks reconnect. Make another edit and watch the consumer update.

```sh
docker compose -p confighub-local --env-file .env.deploy -f compose.deploy.yaml restart app-a
```

PowerShell 7 consumer setup follows. Use the terminal directory containing the exported root.

```powershell
$env:NODE_EXTRA_CA_CERTS = (Resolve-Path ./confighub-local.crt).Path
$env:CONFIGHUB_URL = 'https://localhost:8443'
$env:CONFIGHUB_API_KEY = Read-Host 'Disposable Northstar Production key' -MaskInput
try { npm --prefix examples/booking start } finally {
  Remove-Item Env:CONFIGHUB_API_KEY
  Remove-Item Env:NODE_EXTRA_CA_CERTS
  Remove-Item Env:CONFIGHUB_URL
}
```

In Bash use a subshell.

```bash
(
  export NODE_EXTRA_CA_CERTS="$PWD/confighub-local.crt"
  export CONFIGHUB_URL=https://localhost:8443
  read -rs -p 'Disposable Northstar Production key ' CONFIGHUB_API_KEY
  export CONFIGHUB_API_KEY
  npm --prefix examples/booking start
)
```

Stop the consumer, revoke the key in **Access**, sign out and use `npm run deploy:down`. The database and CA volumes persist. Do not use `down -v` on data you need.

## Automated demonstration

`npm run deploy:smoke` builds the SDK and image, generates an independent project and secrets, checks verified TLS, authentication, request limits, isolation, cross-instance preview and publish, SDK updates, revocation, restart and archive persistence. It destroys only its newly created test project and volumes. `npm run deploy:faults` also pauses an upstream and stops the test database. It belongs outside the PR suite. Image layers may remain in the local Docker cache.

## Reverse proxy and external deployment boundary

[Caddy configuration](../deploy/Caddyfile) provides round-robin forwarding, active readiness probes every second with a two-second timeout, passive failure handling, a 256 KiB request limit, 10-second header and 30-second body timeouts, and a 25-second upstream response-header timeout. [Caddy streams event responses immediately](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy). The app flushes SSE headers and sends a heartbeat every 15 seconds. The proxy avoids a whole-response deadline on streams. Automatic retries of application writes are not enabled.

Caddy overwrites the private proof, client address and protocol headers. Express leaves general [proxy trust](https://expressjs.com/en/guide/behind-proxies.html) disabled. Only the explicit deployment mode accepts the proxy proof, exact host and HTTPS protocol. The API checks Origin, CSRF and Fetch Metadata. Cookie protections remain enabled. Health and metrics paths are blocked at the proxy except for the limited `/api/health` response.

For an approved external deployment, provision controlled DNS, replace the local CA with managed certificates or ACME, enforce the actual public origin, verify renewal and expiry alarms, and plan HSTS only after confirming domain-wide TLS policy. Use private, authenticated transport between hosts, apply network policies for PostgreSQL and monitoring, add shared login abuse controls, centralize redacted logs and rehearse restoration. This repository does not expose or deploy such an environment.
