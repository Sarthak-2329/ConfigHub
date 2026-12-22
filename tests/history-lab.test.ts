import { expect, it } from 'vitest';
import { encode, reconstruct, simulate } from '../scripts/history-lab';

it('reconstructs each historical state from full, event and hybrid representations', () => {
  const entries = simulate(12, 25, 3);
  for (const step of [1, 10, 25]) {
    const rows = encode(entries, step);
    for (const { snapshot } of entries)
      expect(reconstruct(rows, snapshot.version, step)).toEqual(snapshot);
  }
});
it('rejects gaps, reordered events and corruption, then recovers from an independent checkpoint', () => {
  const entries = simulate(12, 25, 3);
  const rows = encode(entries, 10);
  const valid = rows[3];
  rows[3] = '';
  expect(() => reconstruct(rows, 7, 10)).toThrow('Missing');
  rows[3] = rows[4];
  expect(() => reconstruct(rows, 7, 10)).toThrow('order');
  const row = JSON.parse(valid);
  row.changes[0].value = 177;
  rows[3] = JSON.stringify(row);
  expect(() => reconstruct(rows, 7, 10)).toThrow('Corrupt');
  expect(reconstruct(rows, 12, 10)).toEqual(entries[11].snapshot);
});
