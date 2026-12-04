import { useState } from 'react';
import CopyButton from './CopyButton.jsx';

// Shows the 8 backup codes ONCE. The person cannot continue until they tick "I have saved these".
export default function BackupCodes({ codes, onDone, doneLabel = 'Continue' }) {
  const [saved, setSaved] = useState(false);
  const text = codes.join('\n');

  function download() {
    const url = URL.createObjectURL(new Blob([`Nadhi's Couture backup codes (each works once)\n\n${text}\n`], { type: 'text/plain' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'nadhis-couture-backup-codes.txt';
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div>
      <div className="alert warn" role="status">
        These are your backup codes. If you lose your phone, each one lets you in once. They are shown only now, so save
        them somewhere safe (not on the same phone).
      </div>
      <ul className="backup-codes" aria-label="Backup codes">
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
      <div className="backup-actions">
        <CopyButton text={text} label="Copy all" />
        <button type="button" className="btn secondary small" onClick={download}>Download</button>
      </div>
      <label className="check-row">
        <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
        <span>I have saved these codes</span>
      </label>
      <button type="button" className="btn full" disabled={!saved} onClick={onDone}>{doneLabel}</button>
    </div>
  );
}
