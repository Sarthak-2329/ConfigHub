import { useCallback, useEffect, useRef, useState } from 'react';
import { loadWorkspace, type Workspace } from './workspace';

export function useWorkspace() {
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [connected, setConnected] = useState(false);
  const [loadError, setLoadError] = useState('');
  const refresh = useRef<() => void>(() => {});
  const reload = useCallback(() => refresh.current(), []);
  useEffect(() => {
    const lifetime = new AbortController();
    let current: Workspace | null = null;
    let loading = false;
    let queued = false;
    // Serialize refreshes, remembering hints that arrive while a GET is pending.
    async function run() {
      if (loading) {
        queued = true;
        return;
      }
      loading = true;
      do {
        queued = false;
        try {
          const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(10000)]);
          current = await loadWorkspace(current, signal);
          signal.throwIfAborted();
          setWorkspace(current);
          setLoadError('');
        } catch (error) {
          if (!lifetime.signal.aborted) setLoadError((error as Error).message);
        }
      } while (queued && !lifetime.signal.aborted);
      loading = false;
    }
    refresh.current = () => void run();
    reload();
    const stream = new EventSource('/api/stream');
    stream.onopen = () => setConnected(true);
    stream.onmessage = reload;
    stream.onerror = () => {
      setConnected(false);
      reload();
    };
    const poll = setInterval(reload, 10000);
    return () => {
      refresh.current = () => {};
      lifetime.abort();
      stream.close();
      clearInterval(poll);
    };
  }, [reload]);
  return { workspace, connected, loadError, reload };
}
