import { expect } from 'vitest';

export async function subscribe(base: string, last?: string) {
  const response = await fetch(base + '/api/stream', {
    signal: AbortSignal.timeout(12000),
    headers: last ? { 'Last-Event-ID': last } : undefined,
  });
  expect(response.headers.get('content-type')).toContain('text/event-stream');
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  return {
    async expectVersion(version: number) {
      while (!buffer.includes('\n\n')) {
        const { value, done } = await reader.read();
        if (done) throw new Error('Stream ended early');
        buffer += value;
      }
      const end = buffer.indexOf('\n\n');
      expect(buffer.slice(0, end)).toBe(`id: ${version}\ndata: {"latestVersion":${version}}`);
      buffer = buffer.slice(end + 2);
    },
    cancel: () => reader.cancel(),
  };
}
