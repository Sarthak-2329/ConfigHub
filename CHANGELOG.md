# ConfigHub changelog

## 0.7.0 · Proposed release, unpublished

This is the first consolidated release candidate for the seven engineering phases. The earlier phase headings describe milestones in the repository. They do not imply earlier version tags.

| Phase | Main capability |
| --- | --- |
| [1 · Foundation](docs/PHASE-01-REPORT.md) | Established the ConfigHub identity, validated hierarchical scalar settings, atomic batches, immutable revisions and expected versions. |
| [2 · Persistence](docs/PHASE-02-REPORT.md) | Added checksummed PostgreSQL migrations, normalized live state, verified JSONB history, locked publication and legacy import. |
| [3 · Access](docs/PHASE-03-REPORT.md) | Added browser sessions, CSRF checks, tenant grants, exact-tenant SDK keys, scoped history and audit. |
| [4 · SDK](docs/PHASE-04-REPORT.md) | Packaged a typed Node client with pinned views, authenticated SSE, conditional HTTP, bounded retries and optional cache recovery. |
| [5 · Review](docs/PHASE-05-REPORT.md) | Added ordered drafts, impact analysis, conflict resolution, definition revisions, paginated history and confirmed restore. |
| [6 · Operations](docs/PHASE-06-REPORT.md) | Exercised two instances behind loopback HTTPS, metrics, draining, contention, outage handling and isolated database recovery. |
| [7 · Release review](docs/PHASE-07-REPORT.md) | Added environment demos, source tracing, accessible draft review, responsive themes, startup diagnostics, password-work limits, browser regression and a smaller runtime toolset. |

### Compatibility and upgrade

- The private root application moves from 0.1.0 to 0.7.0. The separately packed `@confighub/sdk` stays at 0.4.0, protocol 1. Existing numeric reads and the compatibility batch route remain available.
- This phase adds no SQL migration. Keep the original SQL checksums. Back up and stop writers before following the [upgrade procedure](docs/DEPLOYMENT-GUIDE.md). The expanded demo only seeds memory and new PostgreSQL demo workspaces.
- Use a PostgreSQL URL with a host, decimal API port and explicit `true` or `false` migration flag when set. Overload can produce 429 with a retry delay.
- The runtime now uses Alpine and direct Node commands. Rebuild and retest any native extensions before introducing them. See [scanner results](docs/PHASE-07-REPORT.md#image-review).

### Licensing decision

No project license has been chosen. The owner can keep the project unlicensed or review MIT, Apache-2.0 or GPL-3.0 against their distribution goals before tagging. The [browser dependency notices](web/public/THIRD-PARTY-NOTICES.txt) cover third-party code and fonts only. Refresh them when the dependencies change.
