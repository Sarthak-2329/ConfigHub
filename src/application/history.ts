import { check, fields, versionNumber } from '../core/model.js';
import { allow, type Grant, type Proof } from './access.js';
import type { HistoryPage } from './store.js';
import { seal } from './review.js';

function number(input: unknown) {
  check(typeof input === 'string' && /^[1-9][0-9]{0,15}$/.test(input), 'Invalid page parameter');
  const n = Number(input);
  versionNumber(n);
  return n;
}
export async function page(read: HistoryPage, grant: Grant, proof: Proof, query: unknown) {
  fields(query, ['limit', 'through', 'cursor', 'action']);
  const limit = query.limit === undefined ? 20 : number(query.limit);
  check(limit <= 50, 'Page limit is 1–50');
  const { action, cursor } = query;
  const admin = grant.role === 'PLATFORM_ADMIN';
  if (action !== undefined) allow(admin);
  check(
    action === undefined || action === 'publish' || action === 'rollback',
    'Invalid history action',
  );
  const through = query.through === undefined ? Number.MAX_SAFE_INTEGER : number(query.through);
  const token = (n: number) =>
    n + '.' + seal(proof, 'history-v1', [grant.id, through, action, limit, n]);
  let upper = through;
  if (cursor !== undefined) {
    check(typeof cursor === 'string' && cursor.length < 70, 'Invalid cursor');
    upper = number(cursor.split('.')[0]);
    check(token(upper) === cursor && upper <= through, 'Cursor does not match this view');
  }
  const rows = await read({
    grantId: admin ? undefined : grant.id,
    through: upper,
    action,
    limit: limit + 1,
  });
  const extra = rows[limit];
  return { items: rows.slice(0, limit), nextCursor: extra ? token(extra.version) : null };
}
