// @ts-check
import { ConfigHubClient, ConfigHubError } from '@confighub/sdk';

const client = new ConfigHubClient({
  baseUrl: process.env.CONFIGHUB_URL ?? 'http://127.0.0.1:4000',
  apiKey: process.env.CONFIGHUB_API_KEY ?? '',
  tenantId: process.env.CONFIGHUB_TENANT ?? 'mum',
  pollMs: 1000,
  onError: (error) => console.error('ConfigHub', error.code),
});
let previous = '';
function evaluate() {
  const { state, stream } = client.status();
  // Each booking reads both settings from one immutable view. Reject if either read fails.
  let decision = 'blocked';
  try {
    const view = client.view();
    const enabled = view.get('booking.enabled', 'boolean');
    const cutoff = view.get('booking.cutoffMinutes', 'number');
    decision = enabled && 50 >= cutoff ? 'accept' : 'reject';
  } catch (error) {
    if (!(error instanceof ConfigHubError)) throw error;
  }
  // Report the decision without exposing the tenant's settings in service logs.
  const event = { state, stream, decision };
  const line = JSON.stringify(event);
  if (line !== previous) {
    previous = line;
    console.log('Booking 50 minutes ahead', line);
    process.send?.(event);
  }
}
const unsubscribe = client.onUpdate(evaluate);
const timer = setInterval(evaluate, 100);
async function stop() {
  clearInterval(timer);
  unsubscribe();
  await client.close();
  if (process.connected) process.disconnect();
}
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
process.once('message', stop);
process.once('disconnect', stop);
try {
  await client.initialize();
} catch (error) {
  if (!(error instanceof ConfigHubError) || !error.retryable) {
    await stop();
    process.exitCode = 1;
  }
}
evaluate();
