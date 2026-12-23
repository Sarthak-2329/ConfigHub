import { Fragment, useMemo, useState } from 'react';
import {
  ArrowDownRight,
  Box,
  Building2,
  ChevronDown,
  ChevronRight,
  CircleDot,
  CornerDownRight,
  Globe2,
  Pencil,
  Search,
  SlidersHorizontal,
  X,
  ArrowRight,
  Check,
} from 'lucide-react';
import type { Tenant, Snapshot, Value, Change, Effective } from '../../src/core/model';
import { matchesSearch, rows, sourceType } from './hierarchy';

export function ValueText({ value }: { value: Value }) {
  return (
    <code
      className={
        'value ' + typeof value + ' ' + (value === true ? 'on' : value === false ? 'off' : '')
      }
    >
      {typeof value === 'string' ? JSON.stringify(value) : String(value)}
    </code>
  );
}

export function TenantTree({
  tenants,
  selected,
  choose,
}: {
  tenants: readonly Tenant[];
  selected: string;
  choose: (id: string) => void;
}) {
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState('');
  const items = useMemo(() => {
    const children = new Map<string | null, Tenant[]>(),
      parents = new Map(tenants.map((t) => [t.id, t.parentId]));
    const matches = new Set<string>();
    for (const t of tenants) {
      if (!children.has(t.parentId)) children.set(t.parentId, []);
      children.get(t.parentId)!.push(t);
      if ((t.name + ' ' + t.id).toLowerCase().includes(query.trim().toLowerCase()))
        for (let id: string | null = t.id; id && !matches.has(id); id = parents.get(id) ?? null)
          matches.add(id);
    }
    const queue = (children.get(null) ?? []).map((t) => ({ t, level: 0 })).reverse();
    const result = [];
    while (queue.length) {
      const { t, level } = queue.pop()!;
      if (!matches.has(t.id)) continue;
      const sub = children.get(t.id) ?? [];
      const open = !!query || !closed.has(t.id);
      result.push({ t, level, open, branch: sub.length > 0 });
      if (open)
        for (let i = sub.length - 1; i >= 0; i--) queue.push({ t: sub[i], level: level + 1 });
    }
    return result;
  }, [tenants, closed, query]);
  return (
    <div className="tree">
      <div className="search-box">
        <Search />
        <input
          type="search"
          aria-label="Find tenant"
          placeholder="Find tenant"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      {items.map(({ t, level, open, branch }) => {
        const Icon = branch ? (level === 0 && t.id === 'global' ? Globe2 : Building2) : Box;
        return (
          <div
            className={'tree-row ' + (selected === t.id ? 'selected' : '')}
            style={{ paddingLeft: Math.min(level, 4) * 14 + 3 }}
            key={t.id}
          >
            {branch ? (
              <button
                className="twist"
                disabled={!!query}
                aria-label={(open ? 'Collapse ' : 'Expand ') + t.name}
                aria-expanded={open}
                onClick={() => {
                  const next = new Set(closed);
                  if (open) next.add(t.id);
                  else next.delete(t.id);
                  setClosed(next);
                }}
              >
                {open ? <ChevronDown /> : <ChevronRight />}
              </button>
            ) : (
              <CornerDownRight className="elbow" />
            )}
            <button
              className="tenant"
              title={t.name + ' (' + t.id + ')'}
              aria-current={selected === t.id ? 'true' : undefined}
              onClick={() => choose(t.id)}
            >
              <Icon />
              <span>{t.name}</span>
              {selected === t.id && <i />}
            </button>
          </div>
        );
      })}
      {query && !items.length && (
        <div className="no-tenant">
          No matching tenant. <button onClick={() => setQuery('')}>Clear</button>
        </div>
      )}
    </div>
  );
}

function Trace({
  row,
  snapshot,
  path,
  admin,
}: {
  row: Effective;
  snapshot: Snapshot;
  path: Tenant[];
  admin: boolean;
}) {
  const origin = path.find((t) => t.id === row.source);
  return (
    <div className="trace">
      <strong>Value path</strong>
      <div className="chain">
        {admin && (
          <>
            <span>
              Default <ValueText value={row.definition.defaultValue} />
            </span>
            <ArrowRight />
          </>
        )}
        {path.map((t, i) => {
          const local = snapshot.overrides.find((o) => o.tenantId === t.id && o.key === row.key);
          return (
            <Fragment key={t.id}>
              {i > 0 && <ArrowRight />}
              <span className={origin === t ? 'winner' : ''}>
                {t.name}{' '}
                {local ? (
                  <ValueText value={local.value} />
                ) : i === path.length - 1 ? (
                  <ValueText value={row.value} />
                ) : (
                  <small>inherits</small>
                )}
                {origin === t && <Check />}
              </span>
            </Fragment>
          );
        })}
      </div>
      <p>
        {!row.inherited
          ? 'This tenant has its own override. Remove it to inherit again.'
          : origin
            ? 'The closest override is on ' +
              origin.name +
              '. Changes there flow down until a closer override takes priority.'
            : admin
              ? 'No tenant in this path overrides the default.'
              : 'The shared value comes from outside this visible path or the catalog default.'}
      </p>
    </div>
  );
}
type Props = {
  snapshot: Snapshot;
  tenant: Tenant;
  path: Tenant[];
  admin: boolean;
  edit: boolean;
  blocked: boolean;
  changes?: Change[];
  open: (change: Change) => void;
};
export function Settings({ snapshot, tenant, path, admin, edit, blocked, changes, open }: Props) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('All settings');
  const [expanded, setExpanded] = useState('');
  const settings = useMemo(() => rows(snapshot, tenant.id), [tenant, snapshot]);
  const filters = ['All settings', 'Overrides', 'Inherited', admin ? 'Defaults' : 'Shared'];
  const subset = settings.filter((row) => matchesSearch(row, query));
  const filtered = subset.filter(
    (row) => filter === filters[0] || sourceType(row, admin) === filter,
  );
  return (
    <section className="panel settings">
      <div className="settings-bar">
        <div className="filters" role="group" aria-label="Filter by value source">
          {filters.map((name, i) => (
            <button key={name} aria-pressed={name === filter} onClick={() => setFilter(name)}>
              {name}
              <span>
                {i === 0
                  ? subset.length
                  : subset.filter((row) => sourceType(row, admin) === name).length}
              </span>
            </button>
          ))}
        </div>
        <div className="search-box">
          <Search />
          <input
            aria-label="Search settings"
            placeholder="Search settings"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button className="icon" aria-label="Clear search" onClick={() => setQuery('')}>
              <X />
            </button>
          )}
        </div>
      </div>
      <table className="settings-table">
        <thead>
          <tr>
            <th>Setting</th>
            <th>Type</th>
            <th>Effective value</th>
            <th>Source</th>
            {edit && <th className="right">Actions</th>}
          </tr>
        </thead>
        <tbody>
          {filtered.map((row) => {
            const source = sourceType(row, admin),
              local = source === 'Overrides',
              inherited = source === 'Inherited',
              key = row.key;
            const Icon = local ? CircleDot : inherited ? ArrowDownRight : Globe2;
            const active = key === expanded;
            const pending = changes?.some(
              (c) => 'tenantId' in c && c.key === key && c.tenantId === tenant.id,
            );
            return (
              <Fragment key={key}>
                <tr className={active ? 'show-trace' : ''}>
                  <td>
                    <code className="key">{key}</code>
                    {pending && <span className="pending">Draft</span>}
                    <small>{row.definition.description || 'No description'}</small>
                  </td>
                  <td>
                    <code className="type">{row.definition.type}</code>
                  </td>
                  <td>
                    <ValueText value={row.value} />
                  </td>
                  <td>
                    <button
                      className={'source ' + (local ? 'own' : inherited ? 'parent' : '')}
                      aria-label={'Trace ' + key}
                      aria-expanded={active}
                      onClick={() => setExpanded(active ? '' : key)}
                    >
                      <Icon />
                      <span>
                        {local
                          ? 'Local override'
                          : inherited
                            ? path.find((t) => t.id === row.source)?.name
                            : admin
                              ? 'Default'
                              : 'Shared value'}
                      </span>
                      <ChevronDown />
                    </button>
                  </td>
                  {edit && (
                    <td>
                      <div className="row-tools">
                        {admin && (
                          <button
                            className="icon"
                            title="Edit definition"
                            aria-label={'Edit definition ' + key}
                            disabled={blocked}
                            onClick={() => open({ kind: 'revise', definition: row.definition })}
                          >
                            <SlidersHorizontal />
                          </button>
                        )}
                        <button
                          className="secondary edit"
                          disabled={blocked}
                          aria-label={'Edit ' + key}
                          onClick={() =>
                            open({ kind: 'set', tenantId: tenant.id, key, value: row.value })
                          }
                        >
                          <Pencil />
                          Edit
                        </button>
                      </div>
                    </td>
                  )}
                </tr>
                {active && (
                  <tr className="trace-row">
                    <td colSpan={edit ? 5 : 4}>
                      <Trace row={row} path={path} snapshot={snapshot} admin={admin} />
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
      {!filtered.length && (
        <div className="empty" role="status">
          No settings match these filters.{' '}
          <button
            className="secondary"
            onClick={() => {
              setQuery('');
              setFilter(filters[0]);
            }}
          >
            Reset filters
          </button>
        </div>
      )}
      <div className="table-footer" role="status">
        Showing {filtered.length} of {settings.length} settings <span>·</span>{' '}
        {admin ? 'Workspace' : 'Scoped'} version {snapshot.version}
      </div>
    </section>
  );
}
