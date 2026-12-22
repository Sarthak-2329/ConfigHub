import { fork } from 'node:child_process';
import { once } from 'node:events';
import { exampleHost } from './sdk-host.js';

const host = await exampleHost();
const child = fork('examples/booking/index.mjs', [], {
  execArgv: [],
  env: {
    CONFIGHUB_URL: host.baseUrl,
    CONFIGHUB_TENANT: host.tenantId,
    CONFIGHUB_API_KEY: host.apiKey,
    SystemRoot: process.env.SystemRoot,
  },
});
type Decision = { decision: string; state: string; stream: string };
let last: Decision | undefined;
child.on('message', (message: Decision) => {
  last = message;
});
function waitFor(state: string, decision: string) {
  const matches = () =>
    last?.state === state &&
    last.decision === decision &&
    (state !== 'fresh' || last.stream === 'connected');
  if (matches()) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const fail = () => {
      finish();
      reject(new Error('Missing demo transition to ' + state + ' / ' + decision));
    };
    const receive = () => {
      if (matches()) {
        finish();
        resolve();
      }
    };
    const timer = setTimeout(fail, 10000);
    function finish() {
      clearTimeout(timer);
      child.off('message', receive);
      child.off('exit', fail);
    }
    child.on('message', receive);
    child.once('exit', fail);
  });
}
try {
  await waitFor('fresh', 'accept');
  console.log('Increasing the inherited cutoff to 55 minutes');
  await host.change(55);
  await waitFor('fresh', 'reject');
  console.log('Stopping the HTTP server');
  await host.stop();
  await waitFor('unavailable', 'blocked');
  console.log('Restarting on the same port');
  await host.restart();
  await waitFor('fresh', 'reject');
  console.log('Revoking the SDK credential');
  await host.revoke();
  await waitFor('unauthorized', 'blocked');
  console.log('Verified all five booking decisions in one consumer process.');
} finally {
  if (child.connected) {
    const exit = once(child, 'exit');
    child.send('stop');
    const timer = setTimeout(() => child.kill(), 3000);
    try {
      await exit;
    } finally {
      clearTimeout(timer);
    }
  }
  await host.stop();
}
