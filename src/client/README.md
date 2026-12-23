# @confighub/sdk

Private ESM library for **Node 22.12+**, protocol 1. No runtime dependencies. Use it in a server process holding one credential for one tenant.

## Try the packaged client

From the ConfigHub repository root run `npm ci` then `npm run sdk:demo`. The check builds declarations, packs `src/client/confighub-sdk-0.4.0.tgz`, installs it offline into `examples/booking`, compares the installed output and type-checks the independent consumer. The walkthrough exercises acceptance, a parent update, an outage, recovery and revocation against a temporary server.

In your own project run `npm install /path/to/confighub-sdk-0.4.0.tgz`. Start ConfigHub, sign in as an administrator and issue a short-lived credential for Northstar Production (`mum`) under **Access**. Pass it to the consumer in `CONFIGHUB_API_KEY`. Keep it out of logs, URLs, source and browser bundles.

## Read one consistent decision

Save as `booking.mjs` and run `node booking.mjs` against the local demo.

```js
import { ConfigHubClient } from '@confighub/sdk';

const apiKey = process.env.CONFIGHUB_API_KEY;
if (!apiKey) throw new Error('Set CONFIGHUB_API_KEY');
const options = { baseUrl: 'http://127.0.0.1:4000', tenantId: 'mum', apiKey };
const client = new ConfigHubClient(options);
try {
  await client.initialize();
  const view = client.view();
  const enabled = view.get('booking.enabled', 'boolean');
  const cutoff = view.get('booking.cutoffMinutes', 'number');
  console.log({ version: view.version, accept: enabled && 50 >= cutoff });
} finally {
  await client.close();
}
```

Each view pins one immutable representation. A second `client.view()` can have a different opaque version. Getters still check freshness, expiry, authorization failures and shutdown. Capture a new view for each decision. `view.get('maintenance.message', 'string', '')` supplies a fallback for a missing key on a readable view. A type mismatch throws.

## Follow changes and handle failures

Keep the import and `options` setup above. Replace the code from `const client` onward with the following for a long-running process. Publish a change to the parent while it runs. Press Ctrl+C to exit.

```js
import { ConfigHubError } from '@confighub/sdk';

let stop;
const done = new Promise(resolve => { stop = resolve; });
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
const client = new ConfigHubClient({
  ...options,
  onError(error) {
    console.warn(error.code);
    if (error.code === 'unauthorized') stop();
  }
});
const unsubscribe = client.onUpdate(view => console.log('Loaded version', view.version));
try {
  try {
    await client.initialize();
  } catch (error) {
    if (!(error instanceof ConfigHubError) || !error.retryable) throw error;
    console.warn('Waiting for a successful refresh');
  }
  await done;
} finally {
  unsubscribe();
  await client.close();
}
```

- The default combines authenticated SSE and conditional polling every 15 seconds. The subscription sees newly installed representations, including the first. A 304 renews validation without firing a duplicate update. Use `sync: 'poll'` for polling alone or `sync: 'manual'` and `await client.refresh()` to control requests yourself.
- In automatic modes transient failures back off and retry. Check `client.status()` for state, stream health and last error. By default a failed network refresh blocks reads. Catch `ConfigHubError` around business decisions and decline or defer work when unavailable. A broken SSE socket alone can recover through polling.
- On 401 or 403 the client enters `unauthorized`, clears access to old getters and stops syncing. Local expiry can block reads even before a server reply. Issue a replacement credential, construct and initialize a new client and retire the old one. For planned rotation switch consumers first, then revoke the old credential. Never retry a rejected key indefinitely.

## Optional storage

Use this constructor in place of the first example's constructor. The default is memory only.

```js
import { FileCache } from '@confighub/sdk';

const client = new ConfigHubClient({
  ...options,
  cache: new FileCache('.confighub-cache'),
  offline: { maxAgeMs: 60000 }
});
```

Protect the plaintext directory with OS permissions. Remove `offline` to retain fail-closed behavior with file caching. The shown opt-in permits reads for up to 60 seconds **since validation**, subject to the server's 120-second maximum and credential expiry. A disconnected consumer cannot discover a new revocation until it reconnects. See `docs/SDK-DESIGN.md` in the repository for cache validation and recovery details.
