import { useEffect, useState, type ReactNode } from 'react';
import { LockKeyhole, ArrowRight, Layers3, GitBranch, History } from 'lucide-react';
import { api, setSession, HttpError } from './workspace';
import type { Role } from '../../src/application/access';

export type Profile = {
  id: string;
  display: string;
  role: Role | null;
  csrf: string;
  expires: string;
};
export function Session({
  children,
}: {
  children: (profile: Profile, logout: () => void) => ReactNode;
}) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [demo, setDemo] = useState(false);
  function clear(message: string) {
    setSession('');
    setProfile(null);
    setError(message);
  }
  async function load() {
    const user = await api<Profile>('/me');
    setSession(user.csrf);
    setProfile(user);
    setError('');
  }
  useEffect(() => {
    try {
      if (localStorage.getItem('confighub-theme') === 'dark')
        document.documentElement.dataset.theme = 'dark';
    } catch {
      /* No persistent storage */
    }
    void api<{ demo: boolean }>('/health')
      .then((x) => setDemo(x.demo))
      .catch(() => setError('Server unavailable'));
    void load()
      .catch((err) => {
        if (!(err instanceof HttpError && err.status === 401))
          setError('Cannot reach ConfigHub. Check the server and try again.');
      })
      .finally(() => setBusy(false));
    const expired = () => clear('Session expired or access changed. Sign in again.');
    window.addEventListener('session-expired', expired);
    return () => window.removeEventListener('session-expired', expired);
  }, []);
  useEffect(() => {
    if (!profile) return;
    const timer = setTimeout(
      () => clear('Session expired. Sign in again.'),
      Math.max(0, Date.parse(profile.expires) - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [profile]);
  async function logout() {
    try {
      await api('/logout', {});
      clear('');
    } catch {
      setError('Sign out failed. Check your connection and retry.');
    }
  }
  if (profile?.role)
    return (
      <>
        {error && <div className="alert bad">{error}</div>}
        {children(profile, logout)}
      </>
    );
  return (
    <div className="signin">
      <div className="intro">
        <div className="brand">
          <img src="/mark.svg" alt="" />
          ConfigHub
        </div>
        <div>
          <h1>
            One setting.
            <br />
            <em>Every environment.</em>
          </h1>
          <p>
            Set a default, override it for a tenant and see exactly where each value comes from.
          </p>
          <ul>
            <li>
              <Layers3 />
              Trace inherited settings
            </li>
            <li>
              <GitBranch />
              Preview changes across tenants
            </li>
            <li>
              <History />
              Compare and restore revisions
            </li>
          </ul>
        </div>
      </div>
      <div className="login-wrap">
        <div className="brand">
          <img src="/mark.svg" alt="" />
          <b>ConfigHub</b>
        </div>
        {profile ? (
          <div className="panel login-card">
            <h2>Access denied</h2>
            <p>No tenant assignments. Contact a platform administrator.</p>
            <button className="secondary" onClick={logout}>
              Sign out
            </button>
          </div>
        ) : (
          <form
            className="panel login-card"
            onSubmit={async (e) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              setBusy(true);
              try {
                await api('/login', { login: form.get('login'), password: form.get('password') });
                await load();
              } catch (err) {
                setError(
                  err instanceof HttpError && err.status === 429
                    ? 'Too many attempts. Wait one minute.'
                    : err instanceof HttpError && [400, 401].includes(err.status)
                      ? 'Sign-in failed. Check your credentials.'
                      : 'Cannot sign in. Check your connection and the ConfigHub server.',
                );
              } finally {
                setBusy(false);
              }
            }}
          >
            <LockKeyhole className="lock" />
            <h2>Sign in</h2>
            <p>Open your configuration workspace.</p>
            <label>
              Username
              <input required name="login" autoComplete="username" />
            </label>
            <label>
              Password
              <input required name="password" type="password" autoComplete="current-password" />
            </label>
            {error && (
              <div role="alert" className="alert bad">
                {error}
              </div>
            )}
            <button className="primary" disabled={busy}>
              {busy ? 'Connecting…' : 'Sign in'}
              <ArrowRight />
            </button>
          </form>
        )}
        {demo && (
          <div className="demo-note">
            <b>Development demo · In memory</b>
            <p>
              Choose <b>admin</b>, editor, viewer or horizon. Password <code>ConfigHub-demo!</code>
            </p>
            <small>Restarting resets all changes.</small>
          </div>
        )}
      </div>
    </div>
  );
}
