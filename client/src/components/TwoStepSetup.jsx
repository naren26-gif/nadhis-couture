import { useEffect, useRef, useState } from 'react';
import { useAuth } from '../auth.jsx';
import BackupCodes from './BackupCodes.jsx';
import CopyButton from './CopyButton.jsx';

// Compulsory set-up shown right after the password for people who have no two-step login yet.
// Three parts: get the QR/key -> type one code to prove it works -> save the backup codes.
export default function TwoStepSetup({ onFail }) {
  const { startSetup, confirmSetup, finishSetup } = useAuth();
  const [info, setInfo] = useState(null); // { secret, uri, qr }
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const started = useRef(false);

  // Ask for the secret once. (The ref stops React's development double-run from making two different secrets.)
  // Problems are shown by the login page (onFail), which also notices if the 5 minutes ran out.
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    startSetup().then(setInfo).catch((err) => { setFailed(true); onFail(err); });
  }, [startSetup, onFail]);

  async function confirm(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const data = await confirmSetup(code);
      setCodes(data.backupCodes);
    } catch (err) {
      setCode('');
      onFail(err);
    } finally {
      setBusy(false);
    }
  }

  if (codes) {
    return (
      <div className="card login-card">
        <h2>Two-step login is on</h2>
        <BackupCodes codes={codes} onDone={finishSetup} doneLabel="Continue to the app" />
      </div>
    );
  }

  return (
    <form className="card login-card" onSubmit={confirm}>
      <h2>Set up two-step login</h2>
      <p className="muted">
        To keep the shop's records safe, you need a code from an authenticator app (for example Google Authenticator,
        Microsoft Authenticator or Authy) each time you log in. It takes about a minute. Please finish within 5 minutes.
      </p>
      {!info && !failed && <p className="loading">Getting your setup code...</p>}
      {info && (
        <>
          <ol className="setup-steps">
            <li>
              Open the authenticator app and choose <strong>Add account</strong> (the + button), then{' '}
              <strong>Scan a QR code</strong>.
              <div className="qr-box">
                <img src={info.qr} alt="QR code to scan with your authenticator app" width="220" height="220" />
              </div>
            </li>
            <li>
              Using this same phone, or cannot scan? Choose <strong>Enter a setup key</strong> and type this key. You can
              also open the link on a phone that has the app.
              <div className="setup-key" aria-label="Setup key">{info.secret.match(/.{1,4}/g).join(' ')}</div>
              <div className="backup-actions">
                <CopyButton text={info.secret} label="Copy key" />
                <a className="btn secondary small" href={info.uri}>Open in app</a>
              </div>
            </li>
            <li>Type the 6-digit code the app now shows:</li>
          </ol>
          <div className="field">
            <label htmlFor="setup-code">6-digit code</label>
            <input
              id="setup-code"
              className="code-input"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={7}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              required
            />
          </div>
          <button className="btn full" type="submit" disabled={busy || code.replace(/\s/g, '').length < 6}>
            {busy ? 'Checking...' : 'Turn on two-step login'}
          </button>
        </>
      )}
    </form>
  );
}
