# ConfigHub API reference

All paths are relative to the same server. Use loopback for development and HTTPS through the configured proxy. Responses are JSON except the stream, empty responses and transport failures.

See the [complete access matrix](SECURITY-DESIGN.md#access-matrix). Only health and login are public API operations. Direct operational endpoints `/readyz`, `/livez` and token-protected `/metrics` are blocked at the deployment proxy. For browser login POST JSON containing `login` and `password` to `/api/login` with `X-ConfigHub: 1`. Send the returned HttpOnly cookie on subsequent requests. Read `csrf` from `/api/me` and supply `X-CSRF-Token` on every authenticated POST, including `/api/logout` with `{}`. Browser clients must use the same origin. Machine credentials use `Authorization: Bearer <token>` without a cookie.

An eight-hour session carries no grant in its cookie. `GET /api/me` returns `id, login, display, disabled, role, tenants, expires, csrf`. A role can be null. Login and logout return `{ "ok": true }`. A request mixing the cookie and bearer credentials is rejected. Login names are normalized to lowercase.

## Configuration and history

A browser grant is required for reads. Viewers read, editors can also set and unset within the visible forest, and platform admins have workspace access. Machine clients can only use the exact tenant's SDK snapshot, legacy effective endpoint and stream.

| Method | Path | Successful result |
| --- | --- | --- |
| GET | `/api/health` | Status and demo flag, no version |
| GET | `/api/snapshot` | Full admin snapshot or scoped forest with resolved settings |
| GET | `/api/tenants` | Current version and ordered tenants |
| GET | `/api/definitions` | Current version and ordered setting definitions |
| GET | `/api/tenants/:id/overrides` | Current version and explicit assignments at this tenant only |
| GET | `/api/tenants/:id/effective` | Version and settings with source and inheritance flags |
| GET | `/api/history` | Keyset page with `items` and `nextCursor`. Supports `limit` (1–50), `through`, `cursor` and administrator-only `action=publish` or `action=rollback` |
| GET | `/api/revisions` | Compatibility array of the newest 20 visible revisions. Supplying page parameters returns the paginated shape |
| GET | `/api/revisions/compare?from=1&to=2` | Scoped structural and effective diff. Omit `to` for the current view |
| GET | `/api/revisions/:version` | One authorized view of a revision |
| POST | `/api/changes/preview` | Validate the ordered batch and return its authorized impact and review token |
| POST | `/api/changes/rebase` | Classify conflicts against the latest permitted state without writing |
| POST | `/api/changes/publish` | Require the token, revalidate under lock and return 201 on commit |
| POST | `/api/changes` | Existing direct batch endpoint. A supplied token is checked. Definition revisions always require one |
| POST | `/api/rollback/:version/preview` | Review an earlier version against the current head and ownership |
| POST | `/api/rollback/:version` | Require preview token, reason and `confirmed: true`. Create a successor and return 201 |
| GET | `/api/sdk/v1/tenants/:id/snapshot` | SDK credential only. 200 with typed effective settings and ETag or 304 after authorization |
| GET | `/api/stream` | SSE hints for the caller’s view |

Each list response contains `version` and one array named `tenants`, `definitions` or `overrides`. A tenant with no local overrides returns an empty array. An admin lookup for an unknown tenant returns 404. Scoped tenant reads outside the grant return 403. A single response reflects one committed version. For related reads across endpoints, check the versions or use one `/api/snapshot` response.

Administrators see the global numeric version. Scoped users and legacy machine clients see grant-local numbers. The v1 SDK reads an opaque string. A write must use the version observed by that caller. Only administrators can create tenants, add or revise definitions, or roll back. Authentication failures return 401, access failures 403 and login throttling 429.

## Reviewed publication

Send JSON with `Content-Type: application/json`. As a platform administrator on a fresh demo, send the following body to `POST /api/changes/preview`. The [contract regression](../tests/release.test.ts) sends this example through Express.

```json
{
  "expectedVersion": 1,
  "changes": [
    { "kind": "set", "tenantId": "northstar", "key": "booking.cutoffMinutes", "value": 55 },
    { "kind": "unset", "tenantId": "blr", "key": "booking.cutoffMinutes" }
  ]
}
```

The response contains `expectedVersion, changes, valid, diff, warnings, previewToken`. Inspect `diff.tenants`, `definitions`, `overrides`, `effective` (before and after with sources), `protected` and `affected`. POST the same body plus `"reason":"Align cutoffs"` and the returned `previewToken` to `/api/changes/publish`. Expect 201, version 2, parent 1 and a snapshot. Development now inherits 55. A rejected batch changes nothing.

On a stale base send the original preview body to `/api/changes/rebase`. Read `latestVersion` and each item's `index, status, reason, canKeep` and comparison data when present. Resolve conflicts explicitly. Preview again at the latest visible version. The compatibility route `POST /api/changes` accepts a reason plus the original preview body for ordinary changes.

To undo the example batch, POST `{"expectedVersion":2}` to `/api/rollback/1/preview`. Review the response and send `{"expectedVersion":2,"reason":"Restore original cutoffs","confirmed":true,"previewToken":"<returned token>"}` to `/api/rollback/1`. The result has `version: 3` and `parentVersion: 2`. An active tenant identity or type conflict rejects the restore.

## Validation and errors

- A publication may contain 1–100 ordered changes and a nonblank reason of up to 300 characters. The JSON body limit is 256 KiB. Unknown fields are rejected.
- The other change kinds are `{"kind":"tenant","tenant":{"id":"pune","name":"Pune","parentId":"northstar"}}` and `{"kind":"definition","definition":{"key":"limit","type":"number","description":"Quota","defaultValue":5,"min":0,"max":10}}`.
- Use `kind: "revise"` with a complete same-key, same-type definition for a reviewed catalog update. Constraints are checked against the default and every explicit assignment.
- IDs and keys are case-sensitive, 1–96 ASCII characters, beginning with a letter or digit. Remaining characters may also include `_`, `.` and `-`. Tenant names are nonblank and at most 100 characters. Descriptions are required strings of at most 500 characters.
- Types are `boolean`, `string` and `number`. Strings can be empty and have a 4,000-character limit. Numbers must be finite and meet optional inclusive bounds. Text limits count UTF-16 code units. NUL and lone surrogates are rejected.
- Publication and history versions are positive safe integers. URL versions use decimal digits without leading zeros. The request must name the version originally reviewed.
- Application errors normally have the form `{"message":"…"}`. Expect 400 for invalid input, 404 for missing resources, 409 for duplicate identifiers or version conflicts, 413 for oversized bodies, 415 for unsupported media or encoding, and 500 for unexpected failures. A 429 includes `Retry-After: 60`. During drain expect 503. On an ambiguous write outcome, check history before resubmitting.

## Read consistency

An admin snapshot has `version, tenants, definitions, overrides`. A scoped forest adds `effective: [{tenantId, settings}]`. Each resolved setting has `key, value, definition, inherited, source`. Sources outside the grant become null. Shared definitions remain visible. Scoped revision details replace the reason with "Scoped configuration" and blank author and timestamp. Scoped numbering starts at assignment and advances on visible changes. Never mix numbers across grants.

For newest-first pages start at `GET /api/history?through=2&limit=1`. If `nextCursor` is non-null, repeat the same arguments with `cursor=<nextCursor>`. Stop when it becomes null. Keep the same session, grant, page size (default 20), inclusive upper bound and filter. Each item has a version. Admins also see revision metadata and available audit fields. Compare returns `{from,to,diff}`. A rollback preview additionally identifies `restoreFrom` and warns of grant revocation. Restoring configuration never restores credentials.

## Machine delivery

The v1 snapshot returns `protocol, tenantId, identity, version, generatedAt, authorizedUntil, freshForMs, maxAgeMs, settings` with sorted `{key,type,value}` entries. Reuse the quoted `ETag` from that same credential and tenant in `If-None-Match`. Authorization and expiry are checked before 304. Both 200 and 304 include `ConfigHub-Validated-At`, `ETag` and `Vary: Authorization`. Never treat a 304 as an empty configuration. Legacy machine reads return `version, tenantId, settings` with key/value pairs.

`GET /api/stream` is `text/event-stream`. Each message has a numeric `id` and `data: {"latestVersion":2}` for the current grant, including for SDK callers. Treat the initial hint, later changes and reconnects as prompts to refetch. Hints may coalesce and there is no event replay. A local commit wakes the stream. Active servers also poll every two seconds, send comment heartbeats every 15 seconds and drop slow or unauthorized connections. The SDK's opaque snapshot version is distinct from the hint.

## Access management

Platform admins read `GET /api/admin` for users, bindings, organizations and credential metadata, or `GET /api/admin/audit` for events. Use the returned binding IDs for assignments, distinct from tenant names and IDs. Each operation below is a JSON POST under `/api/admin/` with a 200 response.

| Action | Body fields | Result |
| --- | --- | --- |
| `users` | `login, display, password` (12–256 character password) | Public user fields, no grant |
| `account` | `id, display, disabled` | `{ok:true}`. Disabling removes access |
| `grants` | `id, role, roots` (unique binding IDs) | `{ok:true}`. Admin uses empty roots. Null role with empty roots removes access |
| `organizations` | `id, name` | `{ok:true}` |
| `credentials` | `binding, label, days` (integer 1–365) | `{id, token, expires}` shown once |
| `revoke` | SDK credential `id` | `{ok:true}` |

A platform admin cannot edit their own account or assignment here. Grant replacement revokes existing sessions. See [authorization rules](SECURITY-DESIGN.md) and [review semantics](CHANGE-MANAGEMENT-DESIGN.md).
