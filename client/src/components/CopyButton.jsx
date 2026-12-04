import { useState } from 'react';

// Copies text to the clipboard. Phones opened over plain http (for example while testing on your home network) block the
// modern clipboard, so we fall back to the older way, and if even that fails we say so instead of pretending.
export default function CopyButton({ text, label = 'Copy', className = 'btn secondary small' }) {
  const [state, setState] = useState('idle'); // idle | copied | failed

  async function copy() {
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      try {
        const box = document.createElement('textarea');
        box.value = text;
        box.setAttribute('readonly', '');
        box.style.position = 'fixed';
        box.style.opacity = '0';
        document.body.appendChild(box);
        box.select();
        ok = document.execCommand('copy');
        document.body.removeChild(box);
      } catch {
        ok = false;
      }
    }
    setState(ok ? 'copied' : 'failed');
    setTimeout(() => setState('idle'), 2500);
  }

  return (
    <button type="button" className={className} onClick={copy}>
      {state === 'copied' ? 'Copied' : state === 'failed' ? 'Could not copy: select it by hand' : label}
    </button>
  );
}
