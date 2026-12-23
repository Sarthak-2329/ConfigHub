import { useEffect, useState, useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Activity,
  History as HistoryIcon,
  Users,
  SlidersHorizontal,
  LogOut,
  Plus,
  X,
  ChevronRight,
  GitCommitHorizontal,
  Sun,
  Moon,
  FilePenLine,
} from 'lucide-react';
import type { Snapshot, Change } from '../../src/core/model';
import { Session, type Profile } from './Session';
import { Administration } from './Administration';
import { Editor, type Form } from './Editor';
import { useWorkspace } from './use-workspace';
import { History } from './History';
import { isStale, type Batch } from './draft';
import { TenantTree, Settings, ValueText } from './Settings';
import { rows, hierarchy } from './hierarchy';
import '@fontsource-variable/inter';
import './style.css';

const icons = {
  Settings: SlidersHorizontal,
  History: HistoryIcon,
  'Live clients': Activity,
  Access: Users,
};
type View = keyof typeof icons;
function App({ profile, logout }: { profile: Profile; logout: () => void }) {
  const admin = profile.role === 'PLATFORM_ADMIN';
  const edit = admin || profile.role === 'TENANT_EDITOR';
  const tabs: View[] = ['Settings', 'History', 'Live clients'];
  if (admin) tabs.push('Access');
  const { workspace, connected, loadError, reload } = useWorkspace();
  const snapshot = workspace?.snapshot;
  const [batch, setBatch] = useState<Batch | null>(null);
  const [dialog, setDialog] = useState<{ initial: Form | null } | null>(null);
  const dirty = !!batch?.changes.length;
  useEffect(() => {
    if (!dirty && !dialog) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, dialog]);
  const [tenant, setTenant] = useState('mum');
  const [view, setView] = useState<View>('Settings');
  const [notice, setNotice] = useState('');
  const [online, setOnline] = useState(true);
  const [demoSnapshot, setDemoSnapshot] = useState<Snapshot | null>(null);
  useEffect(() => {
    if (snapshot && online) setDemoSnapshot(snapshot);
  }, [snapshot, online]);
  const tenants = snapshot?.tenants ?? [];
  useEffect(() => {
    if (snapshot && !snapshot.tenants.some((t) => t.id === tenant))
      setTenant(snapshot.tenants[0]?.id ?? '');
  }, [snapshot, tenant]);
  const selected = tenants.find((t) => t.id === tenant);

  function open(change?: Change) {
    if (!workspace) return;
    const current = batch ?? { base: workspace, changes: [], reason: '' };
    setNotice('');
    setBatch(current);
    setDialog({ initial: change ? { index: current.changes.length, change } : null });
  }
  function done(message: string) {
    setNotice(message);
    reload();
  }
  const stale = dirty && (!workspace || isStale(batch, workspace));
  const blocked = stale || (batch?.changes.length ?? 0) >= 100;

  const path = useMemo(() => hierarchy(snapshot?.tenants ?? [], tenant), [tenant, snapshot]);
  const [dark, setDark] = useState(() => document.documentElement.dataset.theme === 'dark');
  const lastClient = Math.min(2, tenants.length - 1);
  function choose(id: string) {
    setTenant(id);
    setView('Settings');
    setNotice('');
  }
  const createTenant = admin ? (
    <button
      className="icon"
      title="Add tenant"
      aria-label="Add tenant"
      disabled={!workspace || blocked}
      onClick={() => open({ kind: 'tenant', tenant: { id: '', name: '', parentId: tenant } })}
    >
      <Plus />
    </button>
  ) : null;
  return (
    <div className="shell">
      <a className="skip" href="#content">
        Skip to content
      </a>
      <aside>
        <div className="brand">
          <img src="/mark.svg" alt="" />
          ConfigHub
        </div>
        <nav aria-label="Workspace">
          {tabs.map((tab) => {
            const Icon = icons[tab];
            return (
              <button
                key={tab}
                aria-current={view === tab ? 'page' : undefined}
                onClick={() => {
                  setView(tab);
                  setNotice('');
                }}
              >
                <Icon />
                {tab}
              </button>
            );
          })}
        </nav>
        <div className="section-header">
          <span>Tenant hierarchy</span>
          {createTenant}
        </div>
        <TenantTree tenants={tenants} selected={tenant} choose={choose} />
        <div className="account">
          <span className="avatar">{profile.display.slice(0, 1).toUpperCase()}</span>
          <div>
            <b>{profile.display}</b>
            <small>{profile.role?.toLowerCase().replaceAll('_', ' ')}</small>
          </div>
          <button
            className="icon"
            aria-label="Sign out"
            title="Sign out"
            onClick={() => {
              if (!dirty || window.confirm('Discard the unsaved draft and sign out?')) logout();
            }}
          >
            <LogOut />
          </button>
        </div>
      </aside>
      <main id="content" tabIndex={-1}>
        <div className="topbar">
          <div className="crumbs">
            {view === 'Settings' ? (
              path.map((t, i) => (
                <span key={t.id}>
                  {i > 0 && <ChevronRight />}
                  <button onClick={() => choose(t.id)}>{t.name}</button>
                </span>
              ))
            ) : (
              <b>{view}</b>
            )}
          </div>
          <span className={'connection ' + (connected && !loadError ? 'ok' : '')} role="status">
            <i />
            {loadError ? 'Refresh failed' : connected ? 'Live updates' : 'Connecting'}
          </span>
          <button
            className="revision"
            title={admin ? 'Workspace version' : 'Scoped version'}
            disabled={!snapshot}
            onClick={() => setView('History')}
          >
            <GitCommitHorizontal />v{snapshot?.version ?? '–'}
          </button>
          <button
            className="icon"
            aria-label={dark ? 'Use light theme' : 'Use dark theme'}
            onClick={() => {
              const theme = dark ? 'light' : 'dark';
              document.documentElement.dataset.theme = theme;
              setDark(!dark);
              try {
                localStorage.setItem('confighub-theme', theme);
              } catch {
                /* Theme still works for this tab. */
              }
            }}
          >
            {dark ? <Sun /> : <Moon />}
          </button>
        </div>
        <div className="content">
          <div className="mobile-tree">
            <select
              aria-label="Active tenant"
              value={tenant}
              onChange={(e) => choose(e.target.value)}
            >
              {tenants.map((t) => (
                <option value={t.id} key={t.id}>
                  {hierarchy(tenants, t.id)
                    .map((p) => p.name)
                    .join(' / ')}{' '}
                  ({t.id})
                </option>
              ))}
            </select>
            {createTenant}
          </div>
          <header>
            <div>
              <h1>
                {view === 'Settings'
                  ? (selected?.name ?? 'Configuration')
                  : view === 'History'
                    ? 'Version history'
                    : view === 'Access'
                      ? 'Access management'
                      : 'Live clients'}
                {view === 'Settings' && selected && <code>{tenant}</code>}
              </h1>
              <p>
                {view === 'Settings'
                  ? edit
                    ? 'Effective settings for this tenant. Select a source to trace its value.'
                    : 'Read-only settings. Select a source to trace its value.'
                  : view === 'History'
                    ? admin
                      ? 'Compare revisions or restore an earlier configuration.'
                      : 'Only revisions visible to your assignment appear here.'
                    : view === 'Access'
                      ? 'Manage people, tenant permissions and machine credentials.'
                      : 'Compare a live view with a cached configuration.'}
              </p>
            </div>
            {view === 'Settings' && admin && (
              <button
                className="primary"
                disabled={!workspace || blocked}
                onClick={() =>
                  open({
                    kind: 'definition',
                    definition: { key: '', description: '', type: 'string', defaultValue: '' },
                  })
                }
              >
                <Plus />
                New setting
              </button>
            )}
          </header>
          {dirty && (
            <div className={'draft-banner ' + (stale ? 'stale' : '')} role="status">
              <FilePenLine />
              <div>
                <b>
                  {batch.changes.length} unsaved {batch.changes.length === 1 ? 'change' : 'changes'}
                </b>
                <small>
                  {stale
                    ? 'Live settings changed. Review conflicts against v' + snapshot?.version + '.'
                    : 'Draft based on v' +
                      batch.base.snapshot.version +
                      ' · Live settings shown below'}
                </small>
              </div>
              <button className="primary" onClick={() => open()}>
                {stale ? 'Review conflicts' : 'Review draft'}
              </button>
            </div>
          )}
          {loadError && (
            <div className="alert bad" role="alert">
              {loadError} {snapshot && 'Showing last loaded settings.'}
              <button className="secondary" onClick={reload}>
                Retry
              </button>
            </div>
          )}
          {notice && (
            <div className="alert success" role="status">
              {notice}
              <button
                className="icon"
                aria-label="Dismiss notification"
                onClick={() => setNotice('')}
              >
                <X />
              </button>
            </div>
          )}
          {!snapshot ? (
            !loadError && (
              <div className="panel empty" role="status">
                Loading configuration…
              </div>
            )
          ) : (
            <>
              {view === 'Access' && admin && (
                <Administration self={profile.id} version={snapshot.version} />
              )}
              {view === 'Settings' && selected && (
                <Settings
                  snapshot={snapshot}
                  tenant={selected}
                  path={path}
                  admin={admin}
                  edit={edit}
                  blocked={blocked}
                  changes={batch?.changes}
                  open={open}
                />
              )}
              {view === 'History' && (
                <History
                  version={snapshot.version}
                  admin={admin}
                  reload={reload}
                  done={() => done('Configuration restored as a new revision.')}
                />
              )}
              {view === 'Live clients' && (
                <section className="panel">
                  <div className="panel-head">
                    <div>
                      <h2>Simulated consumers</h2>
                      <p>
                        Compare a current view with a cached snapshot. Publish a change in Settings
                        to observe propagation.
                      </p>
                    </div>
                  </div>
                  <div className="client-grid">
                    {tenants
                      .filter((t) => t.parentId !== null || tenants.length <= 3)
                      .map((t) => t.id)
                      .slice(0, 3)

                      .map((id, i) => {
                        const snap = i === lastClient ? demoSnapshot : snapshot;
                        const t = snapshot.tenants.find((x) => x.id === id)!;
                        const resolved = snap ? rows(snap, id) : [];
                        return (
                          <article className="client" key={id}>
                            <div className="client-heading">
                              <b>{t.name}</b>
                              <span
                                className={'tag ' + (i === lastClient && !online ? '' : 'local')}
                              >
                                {i === lastClient && !online ? 'Offline' : 'Online'}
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
                            {i === lastClient && (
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
        </div>
      </main>
      {dialog && batch && workspace && (
        <Editor
          batch={batch}
          workspace={workspace}
          initial={dialog.initial}
          update={(next) => setBatch(next.changes.length ? next : null)}
          close={() => {
            setDialog(null);
            if (!dirty) setBatch(null);
          }}
          reload={reload}
          published={() => {
            setBatch(null);
            setDialog(null);
            done('Draft published. Review the revision in History.');
          }}
        />
      )}
    </div>
  );
}
createRoot(document.getElementById('root')!).render(
  <Session>
    {(profile, logout) => <App key={profile.id} profile={profile} logout={logout} />}
  </Session>,
);
