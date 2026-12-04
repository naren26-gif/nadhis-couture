import { useEffect, useState } from 'react';
import { api } from '../api.js';
import BackupCodes from '../components/BackupCodes.jsx';
import { formatDate } from '../dates.js';

const MIN_PASSWORD_LENGTH = 10; // the server checks this too

export default function Security() {
  const [status, setStatus] = useState(null);
  const [loadError, setLoadError] = useState('');

  function load() {
    api('/auth/security').then(setStatus).catch((err) => setLoadError(err.message));
  }
  useEffect(load, []);

  return (
    <>
      <div className="page-head"><h1>Security</h1></div>
      {loadError && <div className="alert error" role="alert">{loadError}</div>}
      <div className="security-grid">
        <TwoStepCard status={status} onChanged={load} />
        <PasswordCard />
      </div>
    </>
  );
}

function TwoStepCard({ status, onChanged }) {
  const [asking, setAsking] = useState(false); // showing the password box
  const [password, setPassword] = useState('');
  const [codes, setCodes] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function regenerate(e) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const data = await api('/auth/backup-codes', { method: 'POST', body: { password } });
      setCodes(data.backupCodes);
      setPassword('');
      setAsking(false);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function codesSaved() {
    setCodes(null);
    onChanged();
  }

  const left = status?.backupCodesLeft;
  return (
    <section className="card">
      <h2>Two-step login</h2>
      {!status && <p className="loading">Loading...</p>}
      {status && (
        <p>
          <span className="badge good">On</span>{' '}
          {status.twoStepSince ? <span className="muted">since {formatDate(status.twoStepSince)}</span> : null}
        </p>
      )}
      {status && !codes && (
        <>
          <p>
            Backup codes left: <strong>{left}</strong> of 8
          </p>
          {left <= 2 && (
            <div className="alert warn" role="status">
              {left === 0 ? 'You have no backup codes left.' : 'You are running low on backup codes.'} Make a new set so you
              can still get in if you lose your phone.
            </div>
          )}
        </>
      )}

      {codes ? (
        <BackupCodes codes={codes} onDone={codesSaved} doneLabel="Done" />
      ) : asking ? (
        <form onSubmit={regenerate}>
          <p className="muted">Making new codes stops the old ones from working. Please type your password to continue.</p>
          {error && <div className="alert error" role="alert">{error}</div>}
          <div className="field">
            <label htmlFor="codes-password">Your password</label>
            <input id="codes-password" type="password" autoComplete="current-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} required />
          </div>
          <div className="backup-actions">
            <button className="btn" type="submit" disabled={busy}>{busy ? 'Working...' : 'Make new backup codes'}</button>
            <button className="btn secondary" type="button" onClick={() => { setAsking(false); setError(''); setPassword(''); }}>Cancel</button>
          </div>
        </form>
      ) : (
        status && <button className="btn secondary" type="button" onClick={() => setAsking(true)}>Make new backup codes</button>
      )}
    </section>
  );
}

function PasswordCard() {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setError('');
    setDone(false);
    if (next.length < MIN_PASSWORD_LENGTH) return setError(`Your new password must be at least ${MIN_PASSWORD_LENGTH} characters long.`);
    if (next !== again) return setError('The two new passwords are not the same.');
    setBusy(true);
    try {
      await api('/auth/password', { method: 'POST', body: { currentPassword: current, newPassword: next } });
      setCurrent('');
      setNext('');
      setAgain('');
      setDone(true);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card" onSubmit={submit}>
      <h2>Change password</h2>
      {done && (
        <div className="alert ok" role="status">Your password was changed. You were logged out of your other phones and computers.</div>
      )}
      {error && <div className="alert error" role="alert">{error}</div>}
      <div className="field">
        <label htmlFor="pw-current">Current password</label>
        <input id="pw-current" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
      </div>
      <div className="field">
        <label htmlFor="pw-new">New password</label>
        <input id="pw-new" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} required />
        <div className="hint">At least {MIN_PASSWORD_LENGTH} characters. A few ordinary words together make a good password.</div>
      </div>
      <div className="field">
        <label htmlFor="pw-again">New password again</label>
        <input id="pw-again" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} required />
      </div>
      <button className="btn" type="submit" disabled={busy}>{busy ? 'Saving...' : 'Change password'}</button>
    </form>
  );
}
