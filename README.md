# ConfigHub

**Change a setting once, see who inherits it, and review the impact before publishing.** ConfigHub is a multi-tenant configuration service with a React console and a separately packaged Node.js SDK.

A booking platform needs a global cutoff, different rules for each organization and exceptions for individual environments. An operator should be able to raise Northstar's cutoff without changing its Development override or revealing Horizon's history.

![Production inherits a 45-minute cutoff from Northstar while the catalog default is 60](docs/screenshots/hierarchy.png)

## Run the demo

Use Node 24 and npm from the repository root. No database or environment file is needed.

```sh
npm ci
npm run demo
```

Open [the console](http://127.0.0.1:5173/) with `admin` and `ConfigHub-demo!`. This **development-only** workspace uses synthetic data and resets on restart. Try `editor`, `viewer` or `horizon` with the same demo password to compare scopes.

1. In **Production**, click the source of `booking.cutoffMinutes` to trace the value.
2. Select **Northstar**, change the cutoff from 45 to 55, save to the draft and choose **Validate and preview**.
3. See which environments inherit the change, enter a reason and publish. Open **History** to compare or preview a restore.

| Cutoff in minutes | Before | After | Why |
| --- | ---: | ---: | --- |
| Northstar Development | 30 | 30 | Local override |
| Northstar Staging and Production | 45 | 55 | Closest override is Northstar |
| Horizon Production | 60 | 60 | Catalog default |

[Try a two-tab conflict](docs/DEVELOPMENT.md#review-a-concurrent-edit-and-restore-it) · [Set up PostgreSQL](docs/DEVELOPMENT.md#environment-and-postgresql) · [Run two instances over HTTPS](docs/DEPLOYMENT-GUIDE.md)

## From draft to revision

Batch up to 100 ordered changes. Reconcile competing edits against the latest authorized view. Publish a single revision with its audit record. Restoring a prior snapshot creates another revision and checks current access.

<details>
<summary>See the editor, conflict review, impact, history and access controls</summary>

| Prepare an override | Resolve a competing edit |
| --- | --- |
| ![Editing Northstar's cutoff](docs/screenshots/editing.png) | ![Base, latest and proposed values](docs/screenshots/conflict.png) |
| **Review two changes across four tenants** | **Compare revisions and inspect a restore** |
| ![Impact and protected overrides](docs/screenshots/impact.png) | ![History after a restore to v4](docs/screenshots/history.png) |
| **Manage scoped access** | **Read a scoped view on mobile** |
| ![Access management after issuing a key](docs/screenshots/access.png) | <img src="docs/screenshots/mobile.png" width="205" alt="Read-only dark theme with a visible inheritance path"> |

All captures come from the [running demo regression](scripts/browser-check.mjs).

</details>

## Architecture

```mermaid
flowchart LR
  UI[React console] -->|Session + CSRF| API[Express API]
  App[Booking service] --> SDK[Node SDK]
  SDK -->|Bearer + conditional GET| API
  API --> Service[Authorization and review]
  Service --> Domain[Typed resolver and diff]
  Service --> Store[(PostgreSQL or memory)]
  Store -->|Committed version| API
  API -. Scoped SSE hint .-> SDK
  API -. Scoped SSE hint .-> UI
```

TypeScript across the service, console and SDK. PostgreSQL keeps normalized live state and JSONB history. Docker Compose adds Caddy and two application instances on loopback. [Architecture and trade-offs](docs/PROJECT-OVERVIEW.md)

## Node SDK

Run `npm run sdk:demo` to install the local tarball in a separate booking app and exercise a live change, outage, recovery and revocation. With an [initialized client](src/client/README.md), read one pinned view per decision.

```ts
const view = client.view();
const accept = view.get('booking.enabled', 'boolean')
  && minutesUntilDeparture >= view.get('booking.cutoffMinutes', 'number');
```

## Engineering evidence

- [185 tests across 22 files](docs/PHASE-07-REPORT.md) passed locally on Windows and Linux with PostgreSQL. Browser coverage includes two-tab conflicts and SDK revocation.
- [12 short synthetic runs](docs/evidence/phase7-load.json) included 144 publication races. Each produced one commit and one expected conflict. [Workload and limits](docs/PERFORMANCE-REPORT.md)
- A [local recovery drill](docs/OPERATIONS-RUNBOOK.md) compared 14 table digests and demonstrated why a restored backup must stay isolated until access is reconciled.

## Documentation

[Developer guide](docs/DEVELOPMENT.md) · [API](docs/API-REFERENCE.md) · [SDK](src/client/README.md) · [Database](docs/DATABASE-DESIGN.md) · [Security](docs/SECURITY-DESIGN.md) · [Design decisions](docs/DECISIONS.md) · [Interview guide](docs/INTERVIEW-GUIDE.md) · [Changelog](CHANGELOG.md) · [Roadmap and phase reports](docs/ROADMAP.md)

## Limits

Local reference deployment for non-sensitive settings. One workspace lock serializes writers. History stores full snapshots. The database and proxy are single points of failure. Throttling is per process and disconnected SDKs cannot immediately observe revocation. Review the [open image findings and release checklist](docs/PHASE-07-REPORT.md#release-checklist) before considering external deployment. The owner has yet to select a project license.
