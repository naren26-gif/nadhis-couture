import { useCallback, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '../auth.jsx';
import Brand from '../components/Brand.jsx';
import TwoStepSetup from '../components/TwoStepSetup.jsx';

export default function Login() {
  const { user, pending, checking, login, verify, recheck, logout } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [useBackup, setUseBackup] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // A step failed. Show why, then ask the server where we are: if the 5 minutes ran out we are sent back to the password.
  const fail = useCallback(
    async (err) => {
      setError(err.message);
      await recheck();
    },
    [recheck],
  );

  if (!checking && user) return <Navigate to="/" replace />;

  async function submitPassword(e) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await login(email, password);
      setPassword('');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function submitCode(e) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await verify(code);
    } catch (err) {
      setCode('');
      await fail(err);
    } finally {
      setBusy(false);
    }
  }

  async function startOver() {
    setError('');
    setCode('');
    setUseBackup(false);
    await logout();
  }

  return (
    <div className="login-wrap">
      <div className="login-col">
        <div className="login-brand">
          <Brand className="logo-large" />
        </div>

        {pending === 'setup' && (
          <>
            {error && <div className="alert error" role="alert">{error}</div>}
            <TwoStepSetup onFail={fail} />
            <p className="center-link"><button type="button" className="linklike" onClick={startOver}>Cancel and log out</button></p>
          </>
        )}

        {pending === 'verify' && (
          <form className="card login-card" onSubmit={submitCode}>
            <h2>Enter your code</h2>
            <p className="muted">
              {useBackup
                ? 'Type one of your backup codes. Each one works only once.'
                : 'Open your authenticator app and type the 6-digit code for Nadhi’s Couture.'}
            </p>
            {error && <div className="alert error" role="alert">{error}</div>}
            <div className="field">
              <label htmlFor="code">{useBackup ? 'Backup code' : '6-digit code'}</label>
              <input
                id="code"
                className="code-input"
                type="text"
                inputMode={useBackup ? 'text' : 'numeric'}
                autoComplete="one-time-code"
                autoCapitalize="characters"
                autoFocus
                maxLength={useBackup ? 14 : 7}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                required
              />
            </div>
            <button className="btn full" type="submit" disabled={busy || code.trim() === ''}>{busy ? 'Checking...' : 'Log in'}</button>
            <p className="center-link">
              <button type="button" className="linklike" onClick={() => { setUseBackup((b) => !b); setCode(''); setError(''); }}>
                {useBackup ? 'Use my authenticator app instead' : 'Use a backup code instead'}
              </button>
            </p>
            <p className="center-link"><button type="button" className="linklike" onClick={startOver}>Start over</button></p>
          </form>
        )}

        {!pending && (
          <form className="card login-card" onSubmit={submitPassword}>
            <h2>Welcome back</h2>
            <p className="muted">Please log in to continue.</p>
            {error && <div className="alert error" role="alert">{error}</div>}
            <div className="field">
              <label htmlFor="email">Email</label>
              <input id="email" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
            </div>
            <div className="field">
              <label htmlFor="password">Password</label>
              <input id="password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
            </div>
            <button className="btn full" type="submit" disabled={busy}>{busy ? 'Logging in...' : 'Log in'}</button>
          </form>
        )}
      </div>
    </div>
  );
}
