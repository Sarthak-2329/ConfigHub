# @confighub/sdk

A private, ESM-only Node.js client for ConfigHub protocol 1. Requires Node 22.12 or later. No runtime dependencies.

From the ConfigHub repository root run `npm ci` once, then `npm run sdk:pack-test`. That builds the declarations, creates `src/client/confighub-sdk-0.4.0.tgz`, installs it offline into the separate booking example and checks the consumer's types. In another Node project, install the generated archive with `npm install /path/to/confighub-sdk-0.4.0.tgz`.

Issue a credential for one tenant in **Access**. Pass it through the consumer environment only. Keep it out of source, logs, URLs and browsers.

```js
import { ConfigHubClient } from '@confighub/sdk';

const client = new ConfigHubClient({
  baseUrl: 'http://127.0.0.1:4000',
  tenantId: 'mum',
  apiKey: process.env.CONFIGHUB_API_KEY,
  onError: error => console.error(error.code)
});

try {
  await client.initialize();
  const view = client.view();
  const enabled = view.get('booking.enabled', 'boolean');
  const cutoff = view.get('booking.cutoffMinutes', 'number');
  console.log({ enabled, cutoff });
} finally {
  await client.close();
}
```

Keep one client open per scope for a long-running service. Capture one view per operation. Subscribe with `const unsubscribe = client.onUpdate(view => { ... })`. Use `client.status()` to check freshness and `await client.refresh()` to request a conditional GET. Set `sync` to `'poll'` or `'manual'` to disable the default authenticated SSE connection. Async initialization can reject while automatic retries continue.

A third getter argument supplies a fallback for a missing key on a readable view. Type mismatches and access failures throw `ConfigHubError`. Treat `unauthorized` as terminal, close the client and issue a replacement credential.

Storage defaults to memory. `cache: new FileCache(directory)` opts into local plaintext storage. Protect the directory with OS permissions. Only set `offline: { maxAgeMs: 60000 }` if the service can tolerate undetected revocation within that window. The server limits total age to two minutes and credential expiry always applies. See the repository's `docs/SDK-DESIGN.md` for the full consistency model and `npm run sdk:demo` for the outage and revocation walkthrough.
