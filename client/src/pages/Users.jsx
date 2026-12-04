import { useCallback, useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import Modal from '../components/Modal.jsx';
import { formatDateTime } from '../dates.js';

const MIN_PASSWORD_LENGTH = 10; // the server checks this too

// One line of the activity list, in plain English.
function describeActivity(a) {
  switch (a.action) {
    case 'user_created': return `${a.actorName} added ${a.targetName} as ${a.detail?.role === 'owner' ? 'an owner' : 'staff'}`;
    case 'user_activated': return `${a.actorName} activated ${a.targetName}`;
    case 'user_deactivated': return `${a.actorName} deactivated ${a.targetName}`;
    case 'two_step_reset': return `${a.actorName} reset two-step login for ${a.targetName}`;
    case 'two_step_enabled': return `${a.targetName} turned on two-step login`;
    case 'backup_codes_regenerated': return `${a.targetName} made new backup codes`;
    case 'password_changed': return `${a.targetName} changed their password`;
    default: return `${a.actorName}: ${a.action}`;
  }
}

export default function Users() {
  const { user: me } = useAuth();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [flash, setFlash] = useState('');
  const [adding, setAdding] = useState(false);
  const [confirm, setConfirm] = useState(null); // { kind: 'deactivate' | 'reset', person }
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await api('/users'));
      setError('');
    } catch (err) {
      setError(err.message);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (!flash) return undefined;
    const timer = setTimeout(() => setFlash(''), 7000);
    return () => clearTimeout(timer);
  }, [flash]);

  // owners only (the server refuses anyone else too)
  if (me.role !== 'owner') return <Navigate to="/" replace />;

  async function act(path, body, doneMessage) {
    setBusy(true);
    setError('');
    try {
      await api(path, { method: 'POST', body: body ?? {} });
      setFlash(doneMessage);
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }

  const setActive = (person, active) =>
    act(`/users/${person.id}/active`, { active }, `${person.name} is now ${active ? 'active again' : 'deactivated and logged out'}.`);
  const resetTwoStep = (person) =>
    act(`/users/${person.id}/reset-two-step`, {}, `Two-step login was reset for ${person.name}. They will set it up again when they next log in.`);

  const badges = (p) => (
    <div className="badge-row">
      <span className={`badge ${p.role === 'owner' ? 'warn' : 'muted-badge'}`} style={{ marginLeft: 0 }}>{p.role === 'owner' ? 'Owner' : 'Staff'}</span>
      <span className={`badge ${p.isActive ? 'good' : 'bad'}`}>{p.isActive ? 'Active' : 'Deactivated'}</span>
      <span className={`badge ${p.twoStepOn ? 'good' : 'warn'}`}>{p.twoStepOn ? 'Two-step on' : 'Two-step not set up'}</span>
    </div>
  );

  const actions = (p) =>
    p.id === me.id ? (
      <span className="muted">This is you</span>
    ) : (
      <div className="row-actions">
        {p.isActive ? (
          <button className="btn secondary small" disabled={busy} onClick={() => setConfirm({ kind: 'deactivate', person: p })}>Deactivate</button>
        ) : (
          <button className="btn secondary small" disabled={busy} onClick={() => setActive(p, true)}>Activate</button>
        )}
        {p.twoStepOn && (
          <button className="btn secondary small" disabled={busy} onClick={() => setConfirm({ kind: 'reset', person: p })}>Reset two-step</button>
        )}
      </div>
    );

  const lastLogin = (p) => (p.lastLoginAt ? formatDateTime(p.lastLoginAt) : <span className="muted">Never</span>);

  return (
    <>
      <div className="page-head">
        <h1>Users</h1>
        <button className="btn" onClick={() => setAdding(true)}>+ Add user</button>
      </div>

      {flash && <div className="alert ok" role="status">{flash}</div>}
      {error && <div className="alert error" role="alert">{error}</div>}
      {!data && !error && <div className="loading">Loading...</div>}

      {data && (
        <>
          <div className="only-wide card table-card">
            <table>
              <thead>
                <tr><th>Name</th><th>Email</th><th>Status</th><th>Last login</th><th /></tr>
              </thead>
              <tbody>
                {data.users.map((p) => (
                  <tr key={p.id} className={p.isActive ? '' : 'inactive'}>
                    <td><strong>{p.name}</strong></td>
                    <td>{p.email}</td>
                    <td>{badges(p)}</td>
                    <td>{lastLogin(p)}</td>
                    <td>{actions(p)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="only-narrow cards">
            {data.users.map((p) => (
              <div className={`card variant-card${p.isActive ? '' : ' inactive'}`} key={p.id}>
                <div className="variant-card-head"><strong>{p.name}</strong></div>
                <div className="muted">{p.email}</div>
                <div className="top-gap-sm">{badges(p)}</div>
                <div className="muted top-gap-sm">Last login: {lastLogin(p)}</div>
                <div className="top-gap-sm">{actions(p)}</div>
              </div>
            ))}
          </div>

          <section className="card top-gap">
            <h2>Recent activity</h2>
            {data.activity.length === 0 && <p className="muted">Nothing yet.</p>}
            <ul className="activity">
              {data.activity.map((a) => (
                <li key={a.id}>
                  <span>{describeActivity(a)}</span>
                  <span className="muted">{formatDateTime(a.at)}</span>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}

      {adding && (
        <AddUser
          onClose={() => setAdding(false)}
          onAdded={(name) => {
            setAdding(false);
            setFlash(`${name} was added. Give them the temporary password privately; they will set up two-step login the first time they log in.`);
            load();
          }}
        />
      )}

      {confirm?.kind === 'deactivate' && (
        <Modal title={`Deactivate ${confirm.person.name}?`} onClose={() => setConfirm(null)}>
          <p>They will be logged out straight away and will not be able to log in until you activate them again. Nothing they did is deleted.</p>
          <div className="actions">
            <button className="btn secondary" onClick={() => setConfirm(null)}>Cancel</button>
            <button className="btn" disabled={busy} onClick={() => setActive(confirm.person, false)}>{busy ? 'Working...' : 'Deactivate'}</button>
          </div>
        </Modal>
      )}

      {confirm?.kind === 'reset' && (
        <Modal title={`Reset two-step login for ${confirm.person.name}?`} onClose={() => setConfirm(null)}>
          <p>
            Use this when they have lost their phone and their backup codes. They will be logged out, their old codes will stop
            working, and they will set up two-step login again the next time they log in with their password.
          </p>
          <div className="actions">
            <button className="btn secondary" onClick={() => setConfirm(null)}>Cancel</button>
            <button className="btn" disabled={busy} onClick={() => resetTwoStep(confirm.person)}>{busy ? 'Working...' : 'Reset two-step login'}</button>
          </div>
        </Modal>
      )}
    </>
  );
}

function AddUser({ onClose, onAdded }) {
  const [form, setForm] = useState({ name: '', email: '', role: 'staff', password: '' });
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (field) => (e) => setForm((f) => ({ ...f, [field]: e.target.value }));

  async function submit(e) {
    e.preventDefault();
    setError('');
    if (form.password.length < MIN_PASSWORD_LENGTH) return setError(`The password must be at least ${MIN_PASSWORD_LENGTH} characters long.`);
    setBusy(true);
    try {
      await api('/users', { method: 'POST', body: form });
      onAdded(form.name.trim());
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <Modal title="Add a user" onClose={onClose}>
      <form onSubmit={submit}>
        {error && <div className="alert error" role="alert">{error}</div>}
        <div className="field">
          <label htmlFor="u-name">Name</label>
          <input id="u-name" type="text" autoComplete="off" autoFocus value={form.name} onChange={set('name')} required />
        </div>
        <div className="field">
          <label htmlFor="u-email">Email (their login)</label>
          <input id="u-email" type="email" autoComplete="off" value={form.email} onChange={set('email')} required />
        </div>
        <div className="field">
          <label htmlFor="u-role">Role</label>
          <select id="u-role" value={form.role} onChange={set('role')}>
            <option value="staff">Staff</option>
            <option value="owner">Owner (can manage users)</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="u-password">Temporary password</label>
          <input id="u-password" type={showPassword ? 'text' : 'password'} autoComplete="new-password" value={form.password} onChange={set('password')} required />
          <div className="hint">At least {MIN_PASSWORD_LENGTH} characters. Give it to them privately. They can change it on the Security page.</div>
          <label className="check-row">
            <input type="checkbox" checked={showPassword} onChange={(e) => setShowPassword(e.target.checked)} />
            <span>Show the password</span>
          </label>
        </div>
        <div className="actions">
          <button type="button" className="btn secondary" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn" disabled={busy}>{busy ? 'Adding...' : 'Add user'}</button>
        </div>
      </form>
    </Modal>
  );
}
