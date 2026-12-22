import { useEffect, useState, type ReactNode } from 'react';
import { api, setSession } from './workspace';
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
    void api<{ demo: boolean }>('/health')
      .then((x) => setDemo(x.demo))
      .catch(() => setError('Server unavailable'));
    void load()
      .catch(() => {})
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
      <div className="login-wrap">
        <div className="brand">
          <span className="logo">◈</span>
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
                  (err as Error).message.includes('Too many')
                    ? 'Too many attempts. Wait one minute.'
                    : 'Sign-in failed. Check your credentials.',
                );
              } finally {
                setBusy(false);
              }
            }}
          >
            <h1>Sign in</h1>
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
              Sign in
            </button>
          </form>
        )}
        {demo && (
          <div className="demo-note">
            <b>Local demo · In memory</b>
            <p>
              Use admin, editor, viewer or horizon with the shared password{' '}
              <code>ConfigHub-demo!</code>
            </p>
            <small>Restarting resets all changes.</small>
          </div>
        )}
      </div>
    </div>
  );
}
