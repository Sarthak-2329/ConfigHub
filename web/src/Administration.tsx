import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { api } from './workspace';
import type { Audit, Binding, Role } from '../../src/application/access';

type User = {
  id: string;
  display: string;
  login: string;
  role: Role | null;
  roots: string[];
  disabled: boolean;
};
type Directory = {
  users: User[];
  bindings: Binding[];
  organizations: { id: string; name: string }[];
  credentials: {
    id: string;
    label: string;
    created: string;
    expires: string;
    tenant: string | null;
    revoked: boolean;
  }[];
};
export function Administration({ self, version }: { self: string; version: number }) {
  const [data, setData] = useState<Directory>();
  const [events, setEvents] = useState<Audit[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [issued, setIssued] = useState('');
  const [selected, select] = useState('');
  const latest = useRef(0);
  const load = useCallback(async () => {
    const id = ++latest.current;
    try {
      const [directory, audit] = await Promise.all([
        api<Directory>('/admin'),
        api<Audit[]>('/admin/audit'),
      ]);
      if (id !== latest.current) return;
      setError('');
      setData(directory);
      setEvents(audit);
    } catch (err) {
      if (id === latest.current) setError((err as Error).message);
    }
  }, []);
  useEffect(() => {
    void load();
    return () => {
      latest.current++;
    };
  }, [version, load]);
  async function submit(action: string, body: unknown, form?: HTMLFormElement) {
    if (busy) return;
    if (
      (action === 'grants' ||
        (action === 'account' &&
          !!body &&
          typeof body === 'object' &&
          'disabled' in body &&
          body.disabled)) &&
      !window.confirm(
        'This signs the user out and replaces or removes their current permissions. Continue?',
      )
    )
      return;
    setBusy(true);
    setError('');
    setNotice('');
    setIssued('');
    try {
      const result = await api<{ token?: string; id?: string }>('/admin/' + action, body);
      if (result.token) setIssued(result.token);
      if (action === 'users' && result.id) select(result.id);
      form?.reset();
      setNotice('Changes saved.');
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function send(action: string, body: (d: FormData) => unknown, reset = false) {
    return (e: FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      void submit(action, body(new FormData(e.currentTarget)), reset ? e.currentTarget : undefined);
    };
  }
  const user = data?.users.find((u) => u.id === selected);
  const scopes = data?.bindings.map((b) => (
    <option key={b.id} value={b.id}>
      {data.organizations.find((o) => o.id === b.orgId)?.name} / {b.tenantId}
    </option>
  ));
  return (
    <div className="admin">
      {!data && !error && (
        <div className="panel empty" role="status">
          Loading people and credentials…
        </div>
      )}
      {error && (
        <div role="alert" className="alert bad">
          {error}
          <button className="secondary" onClick={() => void load()}>
            Retry
          </button>
        </div>
      )}
      {notice && (
        <div role="status" className="alert success">
          {notice}
        </div>
      )}
      {issued && (
        <section className="panel">
          <h2>Copy this credential now</h2>
          <p>Shown once. Store it outside your source code.</p>
          <code>{issued}</code>
          <button className="secondary" onClick={() => setIssued('')}>
            Dismiss
          </button>
        </section>
      )}
      {data && (
        <>
          <section className="panel">
            <div className="admin-title">
              <h2>People and permissions</h2>
              <button className="secondary" disabled={busy} onClick={() => void load()}>
                Refresh access
              </button>
            </div>
            <p>
              Choose a user to review their role. New users have no grants until you assign one.
            </p>
            <form
              onSubmit={send(
                'users',
                (d) => ({
                  login: d.get('login'),
                  display: d.get('display'),
                  password: d.get('password'),
                }),
                true,
              )}
            >
              <label>
                Username
                <input name="login" required autoComplete="off" />
              </label>
              <label>
                Display name
                <input name="display" required />
              </label>
              <label>
                Initial password
                <input
                  type="password"
                  name="password"
                  minLength={12}
                  autoComplete="new-password"
                  required
                />
              </label>
              <button className="primary" disabled={busy}>
                Create user
              </button>
            </form>
            <label>
              Manage account
              <select value={selected} onChange={(e) => select(e.target.value)}>
                <option value="">Choose a user</option>
                {data.users.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.login} · {u.disabled ? 'Disabled' : (u.role ?? 'No access')}
                    {u.id === self ? ' (you)' : ''}
                  </option>
                ))}
              </select>
            </label>
            {user && user.id !== self && (
              <div key={JSON.stringify(user)}>
                <form
                  onSubmit={send('account', (d) => ({
                    id: user.id,
                    display: d.get('display'),
                    disabled: d.get('status') === 'disabled',
                  }))}
                >
                  <label>
                    Display name
                    <input defaultValue={user.display} name="display" required />
                  </label>
                  <label>
                    Account status
                    <select name="status" defaultValue={user.disabled ? 'disabled' : 'active'}>
                      <option value="active">Enabled</option>
                      <option value="disabled">Disabled · remove grants</option>
                    </select>
                  </label>
                  <button className="secondary" disabled={busy}>
                    Save account
                  </button>
                </form>
                {!user.disabled && (
                  <form
                    onSubmit={send('grants', (d) => ({
                      id: user.id,
                      role: d.get('role') || null,
                      roots: String(d.get('role')).startsWith('TENANT') ? d.getAll('roots') : [],
                    }))}
                  >
                    <label>
                      Role
                      <select name="role" defaultValue={user.role ?? ''}>
                        <option value="">No access</option>
                        <option>TENANT_VIEWER</option>
                        <option>TENANT_EDITOR</option>
                        <option>PLATFORM_ADMIN</option>
                      </select>
                    </label>
                    <label>
                      Assigned subtrees
                      <select name="roots" multiple defaultValue={user.roots}>
                        {scopes}
                      </select>
                    </label>
                    <button className="primary" disabled={busy}>
                      Replace grant
                    </button>
                  </form>
                )}
                <p>
                  Replacing a grant signs this user out and starts a new scoped history. Platform
                  admins have full access.
                </p>
              </div>
            )}
          </section>
          <section className="panel">
            <h2>SDK credentials</h2>
            <p>
              Each credential reads one tenant. Issue a replacement before revoking an active key.
            </p>
            <form
              onSubmit={send(
                'credentials',
                (d) => ({
                  label: d.get('label'),
                  binding: d.get('binding'),
                  days: Number(d.get('days')),
                }),
                true,
              )}
            >
              <label>
                Credential label
                <input name="label" required />
              </label>
              <label>
                Exact tenant
                <select name="binding" required defaultValue="">
                  <option value="" disabled>
                    Choose tenant
                  </option>
                  {scopes}
                </select>
              </label>
              <label>
                Lifetime in days
                <input name="days" type="number" min={1} max={365} defaultValue="30" required />
              </label>
              <button className="primary" disabled={busy}>
                Issue credential
              </button>
            </form>
            {!data.credentials.length && (
              <div className="no-items">No SDK credentials issued yet.</div>
            )}
            {data.credentials.map((c) => (
              <div className="credential" key={c.id}>
                <b>{c.label}</b> {c.tenant ?? 'No active grant'} · Created{' '}
                {new Date(c.created).toLocaleDateString()} · Expires{' '}
                {new Date(c.expires).toLocaleDateString()}{' '}
                {!c.revoked && Date.parse(c.expires) <= Date.now() && (
                  <strong className="revoked">Expired</strong>
                )}
                {c.revoked ? (
                  <strong className="revoked">Revoked</strong>
                ) : (
                  <button
                    className="secondary"
                    disabled={busy}
                    onClick={() => {
                      if (
                        window.confirm(
                          'Revoke “' + c.label + '”? New requests with this key will be denied.',
                        )
                      )
                        void submit('revoke', { id: c.id });
                    }}
                  >
                    Revoke
                  </button>
                )}
              </div>
            ))}
          </section>
          <section className="panel">
            <h2>Organizations</h2>
            <p>
              To create an organization, add a tenant under the global root. Renaming an
              organization leaves its tenant names unchanged.
            </p>
            {data.organizations.map((o) => (
              <form
                key={o.id + o.name}
                onSubmit={send('organizations', (d) => ({ id: o.id, name: d.get('name') }))}
              >
                <label>
                  Organization name
                  <input name="name" defaultValue={o.name} required />
                </label>
                <button className="secondary" disabled={busy}>
                  Rename
                </button>
              </form>
            ))}
          </section>
          <section className="panel">
            <h2>Recent audit events</h2>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Actor</th>
                    <th>Event</th>
                    <th>Resource</th>
                    <th>Time</th>
                  </tr>
                </thead>
                <tbody>
                  {events.map((e, i) => (
                    <tr key={i}>
                      <td>
                        {e.display}
                        <small>{e.type}</small>
                      </td>
                      <td>
                        {e.action}
                        <small>{e.reason}</small>
                      </td>
                      <td>{e.resource}</td>
                      <td>{new Date(e.timestamp).toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
