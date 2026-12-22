import { Session, type Profile } from './Session';
import { Administration } from './Administration';
import type { Projection } from '../../src/application/access';
import React, { useEffect, useState, useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import { Resolver, type Snapshot, type Value, type Revision } from '../../src/core/model';
import { Editor } from './Editor';
import { useWorkspace } from './use-workspace';
import { api, type Draft } from './workspace';
import './style.css';
type View = 'Settings' | 'History' | 'Live clients' | 'Access';
function rows(snapshot: Snapshot, id: string) {
  if ('effective' in snapshot)
    return (snapshot as Projection).effective.find((t) => t.tenantId === id)?.settings ?? [];
  return snapshot.tenants.some((t) => t.id === id) ? new Resolver(snapshot).all(id) : [];
}
function ValueText({ value }: { value: Value }) {
  return (
    <span className={typeof value === 'boolean' ? (value ? 'bool on' : 'bool off') : 'value'}>
      {value === '' ? '""' : String(value)}
    </span>
  );
}

function RevisionDetails({ version, close }: { version: number; close: () => void }) {
  const [details, setDetails] = useState<Revision | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]);
    void api<Revision>('/revisions/' + version, undefined, signal)
      .then((data) => {
        if (!controller.signal.aborted) setDetails(data);
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(err.message);
      });
    return () => controller.abort();
  }, [version]);
  return (
    <div className="overlay" onClick={close}>
      <div className="modal" role="dialog" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>Snapshot v{version}</h2>
          <button className="icon" onClick={close}>
            ×
          </button>
        </div>
        <pre>{error || (details ? JSON.stringify(details.snapshot, null, 2) : 'Loading…')}</pre>
      </div>
    </div>
  );
}

function App({ profile, logout }: { profile: Profile; logout: () => void }) {
  const admin = profile.role === 'PLATFORM_ADMIN';
  const edit = admin || profile.role === 'TENANT_EDITOR';
  const tabs: View[] = ['Settings', 'History', 'Live clients'];
  if (admin) tabs.push('Access');
  const { workspace, connected, loadError, reload } = useWorkspace();
  const snapshot = workspace?.snapshot;
  const history = workspace?.history ?? [];
  const [details, setDetails] = useState<number | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [tenant, setTenant] = useState('blr');
  const [view, setView] = useState<View>('Settings');
  const [search, setSearch] = useState('');
  const [notice, setNotice] = useState('');
  const [online, setOnline] = useState(true);
  const [demoSnapshot, setDemoSnapshot] = useState<Snapshot | null>(null);
  useEffect(() => {
    if (snapshot && online) setDemoSnapshot(snapshot);
  }, [snapshot, online]);
  const tenants = snapshot?.tenants ?? [];
  useEffect(() => {
    if (snapshot && !snapshot.tenants.some((t) => t.id === tenant))
      setTenant(snapshot.tenants[0].id);
  }, [snapshot, tenant]);
  const selected = tenants.find((t) => t.id === tenant);
  const effective = useMemo(
    () => (snapshot && selected ? rows(snapshot, tenant) : []),
    [snapshot, selected, tenant],
  );
  const filtered = effective.filter((e) => e.key.toLowerCase().includes(search.toLowerCase()));
  const pathNames: string[] = [];
  let current = selected;
  while (current) {
    pathNames.unshift(current.name);
    current = tenants.find((t) => t.id === current?.parentId);
  }
  function open(operation: Draft['operation']) {
    if (workspace) {
      setNotice('');
      setDraft({ base: workspace, tenant, operation });
    }
  }
  function tree(parent: string | null, depth = 0): React.ReactNode {
    return tenants
      .filter((t) => t.parentId === parent)
      .map((t) => (
        <React.Fragment key={t.id}>
          <button
            className={'tenant ' + (tenant === t.id ? 'active' : '')}
            style={{ paddingLeft: 12 + depth * 18 }}
            onClick={() => {
              setTenant(t.id);
              setView('Settings');
            }}
          >
            <span className={'tree-icon ' + (depth === 0 ? 'root' : '')}>
              {depth === 0 ? '◉' : '◇'}
            </span>
            <span>{t.name}</span>
            {tenant === t.id && <span className="selected-dot" />}
          </button>
          {tree(t.id, depth + 1)}
        </React.Fragment>
      ));
  }
  return (
    <div className="shell">
      <aside inert={!!draft || !!details}>
        <div className="brand">
          <div className="logo">
            <span>◈</span>
          </div>
          <div>
            <b>ConfigHub</b>
            <small>Configuration management</small>
          </div>
        </div>
        <div className="section-label">WORKSPACE</div>
        {tabs.map((tab, i) => (
          <button
            key={tab}
            onClick={() => {
              setView(tab);
              setNotice('');
            }}
            className={'nav ' + (view === tab ? 'nav-active' : '')}
          >
            <span className="nav-icon">{['⊞', '◴', '◉', '⚿'][i]}</span>
            {tab}
          </button>
        ))}
        <div className="section-header">
          <div className="section-label">TENANTS</div>
          {admin && (
            <button
              className="icon"
              title="Add tenant"
              disabled={!workspace}
              onClick={() => open({ type: 'tenant' })}
            >
              +
            </button>
          )}
        </div>
        <div className="tree">{tree(null)}</div>
        <div className="account">
          <b>{profile.display}</b>
          <small>{profile.role?.replaceAll('_', ' ')}</small>
          <button className="nav" onClick={logout}>
            Sign out
          </button>
        </div>
        <div className="aside-footer">
          <span className={'status-dot ' + (connected ? 'green' : 'amber')} />
          <div>
            <b>{connected ? 'Live connection' : 'Reconnecting'}</b>
            <small>Authenticated session</small>
          </div>
        </div>
      </aside>
      <main inert={!!draft || !!details}>
        <header>
          <div>
            <div className="breadcrumb">
              Workspace <span>/</span> {view === 'Settings' ? pathNames.join(' / ') : view}
            </div>
            <h1>
              {view === 'Settings'
                ? 'Configuration'
                : view === 'History'
                  ? 'Version history'
                  : view === 'Access'
                    ? 'Access management'
                    : 'Live propagation'}
            </h1>
            <p>
              {view === 'Settings'
                ? edit
                  ? 'Manage settings and tenant-specific overrides.'
                  : 'Read-only access to your assigned tenants.'
                : view === 'History'
                  ? admin
                    ? 'Review configuration changes and restore earlier states.'
                    : 'Review your scoped configuration history.'
                  : view === 'Access'
                    ? 'Manage people, tenant permissions and machine credentials.'
                    : 'Observe inheritance and compare online and offline snapshots.'}
            </p>
          </div>
          <div className="top-actions">
            <span className="version">
              VERSION <strong>{snapshot?.version ?? '—'}</strong>
            </span>
            {view === 'Settings' && admin && (
              <button
                className="primary"
                disabled={!workspace}
                onClick={() => open({ type: 'definition' })}
              >
                + New setting
              </button>
            )}
          </div>
        </header>
        {loadError && (
          <div className="alert bad" role="alert">
            {loadError}
            <button onClick={reload}>Retry</button>
          </div>
        )}
        {notice && (
          <div className="alert success">
            {notice}
            <button onClick={() => setNotice('')}>×</button>
          </div>
        )}
        {!snapshot ? (
          <div className="panel empty">Connecting to configuration server…</div>
        ) : (
          <>
            {view === 'Access' && admin && (
              <Administration self={profile.id} version={snapshot.version} />
            )}
            {view !== 'Access' && (
              <div className="stats">
                <div className="stat">
                  <span>Tenants</span>
                  <strong>{tenants.length}</strong>
                  <small>Across hierarchy</small>
                </div>
                <div className="stat">
                  <span>Setting definitions</span>
                  <strong>{snapshot.definitions.length}</strong>
                  <small>Typed and validated</small>
                </div>
                <div className="stat">
                  <span>Explicit overrides</span>
                  <strong>{snapshot.overrides.length}</strong>
                  <small>In this view</small>
                </div>
                <div className="stat">
                  <span>Current revision</span>
                  <strong>v{snapshot.version}</strong>
                  <small>{admin ? 'Workspace version' : 'Scoped version'}</small>
                </div>
              </div>
            )}
            {view === 'Settings' && (
              <section className="panel">
                <div className="panel-head">
                  <div>
                    <h2>{selected?.name}</h2>
                    <p>{pathNames.join(' → ')}</p>
                  </div>
                  <input
                    className="search"
                    aria-label="Search settings"
                    placeholder="Search settings…"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </div>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Setting</th>
                        <th>Effective value</th>
                        <th>Source</th>
                        <th>Type</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {filtered.map((row) => (
                        <tr key={row.key}>
                          <td>
                            <b className="key">{row.key}</b>
                            <small>{row.definition.description}</small>
                          </td>
                          <td>
                            <ValueText value={row.value} />
                          </td>
                          <td>
                            <span className={'tag ' + (!row.inherited ? 'local' : '')}>
                              {row.source === null
                                ? admin
                                  ? 'Default'
                                  : 'Shared value'
                                : tenants.find((t) => t.id === row.source)?.name}
                            </span>
                            <small>{row.inherited ? 'Inherited' : 'Local override'}</small>
                          </td>
                          <td>
                            <span className="type">{row.definition.type}</span>
                          </td>
                          <td>
                            {edit && (
                              <button
                                className="secondary"
                                onClick={() => {
                                  open({ type: 'edit', setting: row });
                                }}
                              >
                                Edit
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {!filtered.length && <div className="empty">No matching settings.</div>}
              </section>
            )}
            {view === 'History' && (
              <section className="panel">
                <div className="panel-head">
                  <div>
                    <h2>Revisions</h2>
                    <p>
                      {admin
                        ? 'Rollback always creates a higher version.'
                        : 'Only changes to this view appear here.'}
                    </p>
                  </div>
                </div>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Version</th>
                        <th>Description</th>
                        <th>Created</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {history.map((r) => (
                        <tr key={r.version}>
                          <td>
                            <b>v{r.version}</b>
                            {r.version === snapshot.version && <small>Current</small>}
                          </td>
                          <td>
                            {r.reason ?? 'Scoped configuration'}
                            <small>{r.author}</small>
                          </td>
                          <td>{r.timestamp ? new Date(r.timestamp).toLocaleString() : '—'}</td>
                          <td className="history-actions">
                            <button className="secondary" onClick={() => setDetails(r.version)}>
                              View
                            </button>
                            {admin && r.version < snapshot.version && (
                              <button
                                className="secondary"
                                onClick={() => {
                                  open({ type: 'rollback', target: r.version });
                                }}
                              >
                                Restore
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}
            {view === 'Live clients' && (
              <section className="panel">
                <div className="panel-head">
                  <div>
                    <h2>Client simulation</h2>
                    <p>
                      Compare a current view with a cached snapshot. Publish a change in Settings to
                      observe propagation.
                    </p>
                  </div>
                </div>
                <div className="client-grid">
                  {tenants
                    .filter((t) => t.parentId !== null || tenants.length <= 3)
                    .map((t) => t.id)
                    .slice(0, 3)
                    .filter((t) => snapshot.tenants.some((x) => x.id === t))
                    .map((id, i) => {
                      const snap = i === 2 ? demoSnapshot : snapshot;
                      const t = snapshot.tenants.find((x) => x.id === id)!;
                      const resolved = snap ? rows(snap, id) : [];
                      return (
                        <article className="client" key={id}>
                          <div className="client-heading">
                            <b>{t.name}</b>
                            <span className={'tag ' + (i === 2 && !online ? '' : 'local')}>
                              {i === 2 && !online ? 'Offline' : 'Online'}
                            </span>
                          </div>
                          <strong>v{snap?.version ?? '—'}</strong>
                          <div className="client-values">
                            {resolved.map((r) => (
                              <div key={r.key}>
                                <small>{r.key}</small>
                                <ValueText value={r.value} />
                              </div>
                            ))}
                          </div>
                          {i === 2 && (
                            <button className="secondary" onClick={() => setOnline(!online)}>
                              {online ? 'Simulate disconnect' : 'Reconnect'}
                            </button>
                          )}
                        </article>
                      );
                    })}
                </div>
                <p className="footnote">
                  These are simulated clients in this browser, not metrics from deployed services.
                </p>
              </section>
            )}
          </>
        )}
        <footer>
          ConfigHub <span>•</span> Local developer preview <span>•</span> Synthetic data only
        </footer>
      </main>

      {draft && workspace && (
        <Editor
          draft={draft}
          workspace={workspace}
          close={() => setDraft(null)}
          reload={reload}
          published={setNotice}
        />
      )}
      {details && (
        <RevisionDetails key={details} version={details} close={() => setDetails(null)} />
      )}
    </div>
  );
}
createRoot(document.getElementById('root')!).render(
  <Session>
    {(profile, logout) => <App key={profile.id} profile={profile} logout={logout} />}
  </Session>,
);
