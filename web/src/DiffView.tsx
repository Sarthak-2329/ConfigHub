import type { Definition, Tenant, Override } from '../../src/core/model';
import type { Diff, Resolved } from '../../src/core/comparison';

const value = (v: unknown) => JSON.stringify(v);
const effective = (row: Resolved | null, label: (id: string) => string, admin: boolean) =>
  row ? (
    <>
      {value(row.value)}
      <small>From {row.source ? label(row.source) : admin ? 'default' : 'shared value'}</small>
    </>
  ) : (
    '—'
  );
function summary(row: Definition | Tenant | Override | null) {
  if (!row) return '—';
  if ('id' in row) return row.name + ' · parent ' + (row.parentId ?? 'root');
  if ('tenantId' in row) return value(row.value);
  return [
    row.type,
    'default ' + value(row.defaultValue),
    row.min !== undefined ? 'min ' + row.min : '',
    row.max !== undefined ? 'max ' + row.max : '',
    row.description,
  ]
    .filter(Boolean)
    .join(' · ');
}
export function DiffView({
  diff,
  tenants = [],
  admin = false,
}: {
  diff: Diff;
  tenants?: readonly Tenant[];
  admin?: boolean;
}) {
  const names = new Map(tenants.map((t) => [t.id, t.name]));
  const label = (id: string) => (names.has(id) ? names.get(id) + ' (' + id + ')' : id);
  const structural = [...diff.tenants, ...diff.definitions, ...diff.overrides];
  return (
    <section className="impact">
      <div className="impact-summary">
        <b>
          {diff.affected.length} affected tenant{diff.affected.length !== 1 ? 's' : ''}
        </b>
        <span>
          {diff.effective.length} effective change{diff.effective.length !== 1 ? 's' : ''}
        </span>
        <span>
          {structural.length} structural change{structural.length !== 1 ? 's' : ''}
        </span>
      </div>
      {!!diff.affected.length && (
        <p className="impact-list">{diff.affected.map(label).join(' · ')}</p>
      )}
      {!!structural.length && (
        <>
          <h3>Structure and overrides</h3>
          <table>
            <thead>
              <tr>
                <th>Resource</th>
                <th>Before</th>
                <th>After</th>
              </tr>
            </thead>
            <tbody>
              {structural.map(({ before, after }) => {
                const row = after ?? before!;
                const id =
                  'id' in row
                    ? 'Tenant · ' + row.id
                    : 'tenantId' in row
                      ? label(row.tenantId) + ' / ' + row.key
                      : 'Definition · ' + row.key;
                return (
                  <tr key={id}>
                    <td>
                      {id}
                      <small>{!before ? 'Added' : !after ? 'Removed' : 'Modified'}</small>
                    </td>
                    <td>{summary(before)}</td>
                    <td>{summary(after)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </>
      )}
      {!!diff.effective.length && (
        <>
          <h3>Effective settings</h3>
          <table>
            <thead>
              <tr>
                <th>Tenant / setting</th>
                <th>Before</th>
                <th>After</th>
              </tr>
            </thead>
            <tbody>
              {diff.effective.map((row) => (
                <tr key={row.tenantId + '/' + row.key}>
                  <td>
                    {label(row.tenantId)}
                    <small>{row.key}</small>
                  </td>
                  <td>{effective(row.before, label, admin)}</td>
                  <td>{effective(row.after, label, admin)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {!!diff.protected.length && (
        <>
          <h3>Protected by overrides</h3>
          {diff.protected.map((row) => (
            <p key={row.ancestor + '/' + row.tenantId + '/' + row.key}>
              <b>{label(row.tenantId)}</b> keeps {row.key} from {label(row.source)} despite the edit
              at {label(row.ancestor)}.
            </p>
          ))}
        </>
      )}
      {!structural.length && !diff.effective.length && <p>No changes to this view.</p>}
    </section>
  );
}
