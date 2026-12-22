# ConfigHub SDK design

A booking service asks two questions. Is booking enabled, and how far ahead must the customer book? A parent can change both values while a request runs. The service captures one view before the first read. Both answers come from the same authorized configuration, or a getter fails explicitly. A different request can see a newer view.

The consistency guarantee is **one complete committed projection per view**, with eventual convergence to current state on successful checks. A read can lag the server. A view can expire mid-operation. A consumer that needs every transition must use an authorized history mechanism. The SDK may skip intermediate commits.

## Public API

The [package](../src/client/package.json) exports an ESM entry point with declarations. It requires Node 22.12+ and has no runtime dependencies. Run `npm run sdk:pack-test` from the repository and install the resulting `src/client/confighub-sdk-0.4.0.tgz` by local path. See the [example consumer](../examples/booking/index.mjs).

```ts
import { ConfigHubClient, ConfigHubError, type ConfigView } from '@confighub/sdk';

const apiKey = process.env.CONFIGHUB_API_KEY;
if (!apiKey) throw new Error('Missing credential');
const client = new ConfigHubClient({
  baseUrl: 'http://127.0.0.1:4000',
  tenantId: 'mum',
  apiKey,
  onError: error => console.error(error.code, error.status)
});

function mayBook(view: ConfigView, minutes: number): boolean {
  return view.get('booking.enabled', 'boolean') &&
    minutes >= view.get('booking.cutoffMinutes', 'number');
}

const unsubscribe = client.onUpdate(view => console.log('Updated', view.version));
try {
  await client.initialize();
  console.log(mayBook(client.view(), 50));
  console.log(client.status().state);
} catch (error) {
  if (!(error instanceof ConfigHubError)) throw error;
  console.error('Booking blocked', error.code);
} finally {
  unsubscribe();
  await client.close();
}
```

In a service, initialize once and close at shutdown. Use one client per origin, tenant and credential. A new client binds a new identity. Credentials belong in the service environment. The SDK accepts HTTPS origins or loopback HTTP for development, rejects URL user information, paths beyond the root, queries and fragments, and disables redirects. ConfigHub's current server still restricts hosts to loopback.

| Operation | Behavior |
| --- | --- |
| `initialize()` | Await the first refresh. Resolves on a validated response or an explicitly permitted offline start. A retryable cold failure rejects and automatic modes continue trying until closed. |
| `refresh()` | All concurrent callers share one promise. Resolves to true on first install or a changed representation, false on an unchanged current one. A failed online check with an active entry rejects even when bounded offline reads remain permitted. |
| `view()` | Returns a frozen object containing tenant ID, opaque version and getters. The backing map is private. Capture a new view for each logical operation. |
| `get(key)` | Returns a string, boolean or number. Unknown or invalid keys throw `missing-key`. |
| `get(key, 'number', 4)` | Returns a number. Other supported types are `'boolean'` and `'string'`. Only an absent, well-formed key in a readable snapshot receives the optional fallback. An existing wrong type throws `wrong-type`. False, zero and empty text survive. |
| `onUpdate(listener)` | Returns an unsubscribe function. Fires after the initial install and each changed representation. A 304 revalidation of the active entry and recovery to the same validator are silent. Listener errors go to `onError` and do not undo a publication. |
| `status()` | Returns state, stream state, age and version when present, last snapshot and stream error codes, cache error flag and scheduled retry delay when applicable. Checks age at call time. Stream connectivity alone says nothing about read permission. |
| `close()` | Terminal and repeatable. Cancels requests, the stream and scheduler, clears listeners and in-memory access, and waits for outstanding work. Normal shutdown retains the optional persistent cache. |

## Versioned representation

`GET /api/sdk/v1/tenants/:id/snapshot` accepts only a Phase 3 SDK bearer for the exact active tenant binding. A browser session, including an administrator session, cannot use this endpoint. The initial middleware authenticates the proof. The service rechecks that proof, role and binding in the same serialized memory operation or PostgreSQL repeatable-read transaction as the projection and timestamp lookup.

`machine` invokes the existing domain `Resolver`. The API emits the result of inheritance, including explicit falsy values. The consumer has no ancestor graph, override algorithm or access to hidden source IDs, authors, global revisions or other organizations.

| Value | Meaning and compatibility |
| --- | --- |
| `@confighub/sdk@0.4.0` | Package release. Distribution and API changes use package versioning. |
| `protocol: 1` | Closed wire schema. The route and payload agree. Unsupported versions raise `protocol`. Introduce a new endpoint and decoder for incompatible schema changes, with an overlap period for upgrades. |
| `tenantId` and `identity` | Exact tenant and SHA-256 of the domain prefix `confighub.sdk.v1:` plus the credential digest. The SDK independently derives the expected fingerprint. It grants no authority. |
| `version` | Opaque digest of grant ID, grant-local ordinal and typed, ordered values. Content protects against a reused ordinal after a restore. Clients never increment, order or write with it. |
| `settings` | Array of exact `{ key, type, value }` rows in strictly increasing ASCII key order. Keys follow domain naming rules. Values are finite numbers, booleans or valid strings of at most 4,000 UTF-16 code units. Numeric definition bounds remain server-enforced. |
| `generatedAt` | Later of credential creation and the committed timestamp of the last mapped change. Stable across reads and unrelated commits. |
| `authorizedUntil` | Absolute credential expiry in UTC. Server-side revocation can occur earlier. |
| `freshForMs` and `maxAgeMs` | Server fresh lifetime of 30,000 ms and absolute age limit of 120,000 ms. The client also enforces the v1 maximum. |
| `ETag` | Quoted SHA-256 of the canonical UTF-8 JSON body, including identity, scope and validity. Field order is explicit in [protocol.ts](../src/client/sdk/protocol.ts). |
| `ConfigHub-Validated-At` | UTC server check time on 200 and 304. This header can change without altering the body. |

A scoped change that is masked by an override leaves the descendant's effective projection intact. A visible inherited change advances the grant's mapping. Even an unrelated workspace write still requires a transactional check when a consumer next asks. Using a global counter in the validator would reveal unrelated activity.

The GET uses [If-None-Match comparison](https://www.rfc-editor.org/rfc/rfc9110.html#section-13.1.2), including weak tags, lists and the wildcard. A permitted match returns 304 without a body. The SDK only sends its own saved tag and only accepts a 304 with the matching tag and a previously validated body. Requests always pass authentication first. `Cache-Control: private, no-store` and `Vary: Authorization` keep responses out of shared [HTTP caches](https://www.rfc-editor.org/rfc/rfc9111.html#section-5.2.2.5). The opt-in application cache has its own explicit data policy.

## Synchronization sequence

```mermaid
sequenceDiagram
  participant App as Booking service
  participant SDK as SDK client
  participant Cache as Local cache
  participant API as Express
  participant Store as Store and resolver
  App->>SDK: initialize()
  SDK->>Cache: Read once and validate binding, age and integrity
  SDK->>API: Bearer GET, If-None-Match if available
  API->>Store: Authorize exact grant and resolve one coherent view
  Store-->>API: Scoped values and generation time
  alt New representation
    API-->>SDK: 200, canonical JSON, ETag, check time
    SDK->>SDK: Validate all rows and build private map
    SDK-->>App: Install and notify
  else Matching representation
    API-->>SDK: 304, ETag, check time
    SDK->>SDK: Renew active validation or install checked cache
  else Unauthorized
    API-->>SDK: 401 or 403
    SDK->>SDK: Block reads and cancel work
    SDK->>Cache: Delete after outstanding writes
  end
  opt Successful synchronization
    SDK->>Cache: Save complete validated entry
    SDK->>API: Open bearer SSE in default mode
    API-->>SDK: Initial scoped hint or later change
    SDK->>API: Coalesced conditional GET
  end
```

The [transport](../src/client/sdk/transport.ts) downloads the entire body with a deadline, checks the response status, length when applicable, JSON, scope, protocol, row ordering, types, timestamps and recomputed tag. The [client](../src/client/sdk/client.ts) prepares a private map and installs it with its validation metadata synchronously, without an intervening await or observer. Listeners see the committed candidate. A failed candidate cannot mutate the previous entry. Read eligibility is checked separately, so retention never guarantees access.

A pinned getter closes over its own lookup and validation time. Even a later 304 only renews future views. Callers cannot mutate the stored representation. A denial or close applies to every getter from the client, including those captured earlier. Values already copied by application code cannot be recalled.

## Freshness and offline reads

```mermaid
stateDiagram-v2
  [*] --> Uninitialized
  Uninitialized --> Fresh: authenticated response
  Uninitialized --> Offline: transient failure and allowed cache
  Uninitialized --> Unavailable: no usable response
  Fresh --> Stale: fresh period ends within offline policy
  Fresh --> Offline: failed check within offline policy
  Fresh --> Unavailable: no budget or expired
  Stale --> Offline: transient failure within budget
  Stale --> Fresh: successful revalidation
  Offline --> Fresh: successful revalidation
  Stale --> Unavailable: age or credential limit
  Offline --> Unavailable: age or credential limit
  Unavailable --> Fresh: successful revalidation
  Fresh --> Unauthorized: 401 or 403
  Offline --> Unauthorized: 401 or 403
  Unavailable --> Unauthorized: 401 or 403
  Stale --> Unauthorized: 401 or 403
  Uninitialized --> Unauthorized: 401 or 403
  Unauthorized --> Closed: close
  Fresh --> Closed: close
  Closed --> [*]
```

`close()` is available from every state. The diagram shows representative shutdown paths. States are computed during status and reads, so crossing an age limit needs no timer.

| State | Reads | Reason |
| --- | --- | --- |
| `uninitialized` | Denied | No completed check yet |
| `fresh` | Allowed | Authenticated response still within fresh lifetime |
| `stale` | Allowed by opt-in only | Fresh period elapsed without a failed network check and a longer age budget remains |
| `offline` | Allowed by opt-in only | A transient snapshot check failed, with a validated entry still inside the age budget |
| `unavailable` | Denied | No usable entry, failed network check without permission, or a limit reached |
| `unauthorized` | Denied, terminal | Confirmed 401 or 403 on snapshots or streams |
| `closed` | Denied, terminal | Application shut down the client |

The default has no offline budget. A failed network check blocks reads immediately even when the last successful check was recent. A stream failure alone starts recovery and leaves the last GET's validity rules in force. Invalid JSON, wrong scope or a protocol error stops automatic synchronization without replacing the active entry. A previously authenticated entry still follows its own expiry. Check the reported error independently of freshness.

To allow up to one minute **total age** after a transient failure, add the following client options. The two options are independent. File caching alone only allows conditional revalidation on restart. An offline budget with ordinary in-process memory cannot survive a process restart.

```ts
import { FileCache } from '@confighub/sdk';

const policy = {
  cache: new FileCache('/private/service/config-cache'),
  offline: { maxAgeMs: 60_000 }
};
```

1. Record the local start of the successful HTTP request and server validation time. Loading a file, opening a stream and failing an HTTP request never renew either time.
2. Count elapsed time from the request start. In a running process the effective clock advances by monotonic elapsed time or the later wall clock. A backward clock step cannot restore an expired view. A forward jump may deny access early.
3. Require elapsed time strictly below both the configured offline limit for offline or stale reads and the server maximum. Require the later of local time and server validation time plus elapsed time to precede absolute credential expiry. An offline budget shorter than the fresh lifetime constrains offline use.
4. Reject a future local validation time, inconsistent generation and expiry times, and server clock readings outside the request interval by more than five seconds. Disk restoration checks the saved times before use. Across restarts a trustworthy host clock is still required.

A disconnected service cannot discover a new revocation until communication resumes. Even online, a read authorized just before a concurrent revocation may complete. Opting into offline reads accepts an additional bounded risk. Use the default for sensitive decisions and keep protected secrets out of ConfigHub.

## Cache lifecycle

[MemoryCache and FileCache](../src/client/sdk/cache.ts) implement `SnapshotCache` with asynchronous `read(key)`, `write(key, entry)` and `delete(key)` functions. Reads return a string or null. A fresh memory cache is the default. The SDK reads a cache once before its first GET. An older disk entry can never replace a running view.

- A hashed key separates normalized origin including port, credential fingerprint and exact tenant. The serialized record contains the typed v1 body, ETag, local validation timestamp and server check time. The SDK authenticates the payload and namespace using HMAC-SHA-256 with the in-memory credential. Raw credentials never enter the file or its name.
- The SDK verifies the record, rechecks protocol, identity, tenant, validity window and ETag, then attempts online validation. A corrupt, incompatible, expired or wrongly scoped record is discarded and deletion attempted. Only a recoverable failure can allow offline installation.
- The writer creates a uniquely named file exclusively in the destination directory, writes and syncs the contents, closes it and renames it over the target. A failed replacement preserves the previous complete target. Directory creation requests mode 0700 and file creation requests 0600 on supporting systems. A crash can leave a temporary file. Directory durability across power loss depends on the filesystem.
- A 401 or 403 clears active access immediately. The client cancels in-flight work and serializes deletion behind any unfinished write. Cache failures set `cacheError` and report a sanitized error. Disk errors cannot undo a validated online update. Failed deletion requires operator cleanup.
- The file is plaintext. A local reader can copy values. A writer can delete or replay an authentic file within its age window. Compromise of the process or credential defeats local integrity. Keep the directory private and outside synced folders, restrict Windows ACLs, and use one writer per namespace. There is no coordination across clients, processes or backup copies.

## Retry, polling and stream recovery

| Option | Default | Purpose |
| --- | --- | --- |
| `sync` | `'sse'` | SSE with fallback polling. `'poll'` uses periodic checks only. `'manual'` schedules no background retries or connections. |
| `pollMs` | 15,000 | Interval after a successful check. Choose an interval shorter than the fresh period to minimize unavailable gaps. |
| `timeoutMs` | 5,000 | Deadline for a full GET including download, or the initial SSE handshake |
| `streamIdleMs` | 35,000 | Cancel and reconnect if no stream bytes arrive. The server writes heartbeats every 15 seconds. |
| `fetcher`, `random`, `now`, `monotonic` | Node Fetch, Math.random, Date.now, performance.now | Test hooks. Provide millisecond clocks and a random fraction in [0, 1). A custom wall clock also drives elapsed time unless a separate monotonic clock is supplied. |

The client uses one scheduling timer for polling, snapshot retries and SSE reconnection. Active network operations have separate cancellation deadlines. While a GET is pending, callers share it and hints request at most one trailing check. While a failed GET is backing off, hints cannot bypass that deadline. A deliberate manual refresh is allowed. No SDK call logs credentials, headers, URLs, raw response bodies or transport exceptions. `ConfigHubError` exposes `code`, `retryable`, optional HTTP `status` and optional `retryAfterMs`.

Transport disconnects, interrupted reads, timeouts, HTTP 408, 429 and 5xx are retryable. For consecutive failure index `n` starting at zero, the ceiling is `min(30000, 500 × 2^n)` milliseconds. Wait a random time between half that ceiling and the ceiling. The first retry is roughly 250–500 ms. A larger [Retry-After](https://www.rfc-editor.org/rfc/rfc9110.html#section-10.2.3) in seconds or HTTP date form takes precedence up to 60 seconds. A successful GET resets snapshot backoff. A stream that stayed healthy for at least the idle interval resets its disconnect counter on the next disconnect. This avoids tight reconnect loops on repeated short connections.

Permanent request, invalid payload and unsupported protocol errors halt automatic work. A complete body that fails JSON parsing is invalid. A broken transport or mismatched declared uncompressed length is retryable. Inspect `status()` and `onError`, correct the failure and call `refresh()` explicitly. Confirmed denials require a new client and a valid grant.

The existing `/api/stream` carries one-way hints for the authenticated grant. The SDK reads a Fetch stream so it can send a bearer header and cancel the connection. The first data frame on each new connection triggers a conditional GET even if the hint equals one seen on an earlier connection. Further duplicate frames are ignored. The SDK never constructs a configuration from event data. Stream EOF after a hint prompts an immediate permission check. Idle connections get cancelled, and a missed event is recovered by polling. Server-side revalidation and the five-second lease remain as described in [security design](SECURITY-DESIGN.md). A WebSocket would add a bidirectional protocol for a workload that only needs server notifications. SSE still costs a connection and ongoing authorization checks.

## Restores and compatibility

| Situation | Client behavior |
| --- | --- |
| Older backup, restarted scoped ordinal or recreated settings | Check the last tag against the currently authorized representation. A different tag gives the entire replacement, even if its opaque version looks smaller. An identical tag needs no content change. |
| Same ordinal, different data | Content participates in the scoped version and validator. The client compares tags for replacement. It never waits for a higher number. |
| Removed key | A new view reports `missing-key` or the supplied fallback. A still-valid older view retains its data. |
| Changed type | A valid new row replaces the old row. A caller expecting the old type gets `wrong-type`. A type/value mismatch on the wire rejects the entire candidate. |
| Unsupported schema | Reject before publication. Stop automatic work on an incompatible response. Discard incompatible files. Deploy compatible client and server versions. |
| Replaced grant, retired binding or expired credential | Phase 3 denies the original proof. Clear access, issue a fresh credential and build a new client with an independent cache key. |
| Restore includes old credential records | The server is the source of authority. Reconcile revocations and rotate keys before serving a restored database. No client can infer lost revocation history. |

A delta protocol would require a shared base, ordering, deletion semantics, recovery after missed patches and full reconstruction validation across schema or grant changes. Conditional full snapshots provide one recovery path for startup, gaps and resets. See the [measured body costs](PHASE-04-REPORT.md#measurements) before reconsidering deltas.
