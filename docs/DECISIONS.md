# Design decisions

## 1. Resolve overrides at read time

**Question.** What happens when a parent setting changes for thousands of descendants?

Store only explicit overrides and walk toward the root. Children without local overrides pick up their nearest ancestor automatically. Storing a materialized value per descendant could speed reads, but would require invalidating or rebuilding derived state on every affected branch. The current cost depends on tree height. Benchmark realistic depth and read volume before adding a cache.

## 2. Use one optimistic version for the workspace

Consider two editors starting at v7. Both can validate against v7. If the server checks only when reading, both can attempt to publish v8. ConfigHub checks again at the store boundary. The winner appends v8 and the loser gets a conflict. An editor must reopen the draft to base it on v8.

A per-tenant version would reduce conflicts between independent branches. A child also depends on parent changes and shared definitions, so deciding whether an edit is still valid would require tracking more dependencies. The global version keeps this rule easy to explain at the cost of unrelated conflicts. The PostgreSQL lock is held for the compare-and-append step, outside batch preparation.

## 3. Publish whole snapshots

A single revision stores both audit metadata and the resulting state. An invalid batch never writes a prefix. A reader can reconstruct v42 with one row and no event replay. A rollback is another append, so a consumer that accepts only higher versions will still observe the restoration.

The cost is copying and storing unchanged data. Each batch scans collections for lookups and replacements, and history grows without retention. An event log with periodic checkpoints could reduce duplication but would add replay, compatibility and recovery work. Measure revision size and query cost before choosing that design.

## 4. Treat SSE as an invalidation signal

The browser needs to learn that a new revision exists. A small one-way event and a normal HTTP read meet that need. A WebSocket would add bidirectional connection management. Durable event replay would require retaining events and defining delivery semantics.

A hint can be lost between a commit and notification. Reconnecting or polling the store recovers the current head. This is appropriate for a latest-state console. A consumer that must process every transition should not use the stream as an audit feed. The shared poll reduces database queries per connected browser, while sending each event still costs work per subscriber.

## 5. Capture a stable SDK view

A service might read `booking.enabled` and `booking.cutoffMinutes` during one booking. Reading a mutable global cache twice could combine settings from different revisions. Capturing one view pins both reads to a single resolver. The next operation can take a fresh view without blocking on the network.

A stale view may remain usable indefinitely during an outage. This preview has no freshness deadline, revoked-access policy or disk cache. If a rollback removes the configured tenant, refresh fails and the SDK keeps the last good view. Phase 2 must define how authorization changes invalidate cached data.

## 6. Keep a single application and a shared domain

The server, console and SDK use the same TypeScript resolver. Separate implementations would make it easy for fallback rules or bounds to diverge. The store interface also makes it possible to test the same append contract against memory and PostgreSQL.

This choice currently ships all tenant data to each client. Hiding unrelated branches in React would leave them visible over HTTP. Phase 2 must define server-side data boundaries and a scoped representation before this can serve mutually untrusted tenants.

## 7. Keep the demo explicit

`npm run demo` forces ephemeral storage, regardless of local database configuration. Binding to loopback and rejecting an in-memory production launch reduce accidental exposure. Both storage modes are still unauthenticated, and the fixed author label is only a placeholder. A build artifact proves compilation and packaging. It does not establish deployment readiness.
