import { createServer } from 'vite';
import './server/index.js';

// Run both listeners in one process so watch restarts and shutdown cover both.
const vite = await createServer();
await vite.listen();
vite.printUrls();
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => void vite.close());
}
