import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import CopyButton from '../components/CopyButton.jsx';
import Modal from '../components/Modal.jsx';

const keyOf = (d) => `${d.product_id}|${d.fabric}`;

export default function InstagramCodes() {
  const { user } = useAuth();
  const isOwner = user.role === 'owner';

  const [data, setData] = useState(null); // { designs, suggested_code }
  const [error, setError] = useState('');
  const [flash, setFlash] = useState('');
  const [onlyMissing, setOnlyMissing] = useState(false);
  const [drafts, setDrafts] = useState({}); // key -> text being typed
  const [editing, setEditing] = useState(null); // key of a design whose existing code is being changed
  const [confirm, setConfirm] = useState(null); // { design, code } waiting for "Yes, change it"
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await api('/design-codes'));
      setError('');
    } catch (err) {
      setError(err.message);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!flash) return undefined;
    const timer = setTimeout(() => setFlash(''), 6000);
    return () => clearTimeout(timer);
  }, [flash]);

  const draftOf = (d) => drafts[keyOf(d)] ?? '';
  const setDraft = (d, value) => setDrafts((all) => ({ ...all, [keyOf(d)]: value }));

  async function save(design, code, confirmChange = false) {
    setBusy(true);
    setError('');
    try {
      const res = await api('/design-codes', {
        method: 'PUT',
        body: { product_id: design.product_id, fabric: design.fabric, code, ...(confirmChange ? { confirm_change: true } : {}) },
      });
      setFlash(`${design.product_name} (${design.fabric}) now has the code ${res.design.design_code}.`);
      setDrafts((all) => { const next = { ...all }; delete next[keyOf(design)]; return next; });
      setEditing(null);
      setConfirm(null);
      await load();
    } catch (err) {
      setError(err.message);
      setConfirm(null);
    } finally {
      setBusy(false);
    }
  }

  const submit = (design) => (event) => {
    event.preventDefault();
    const code = draftOf(design).trim();
    if (!code) { setError('Please enter a code, for example NC-104.'); return; }
    if (design.design_code) setConfirm({ design, code }); // changing an existing code: warn first
    else save(design, code);
  };

  const designs = (data?.designs || []).filter((d) => !onlyMissing || !d.design_code);
  const missing = (data?.designs || []).filter((d) => !d.design_code).length;

  return (
    <>
      <div className="page-head">
        <h1>Instagram codes</h1>
      </div>

      <div className="card">
        <p>
          Each design (a product in one fabric) gets a short code. Write the code in the Instagram caption, for example
          <strong> "Cotton straight kurti NC-104"</strong>. When someone comments or messages about that post, the bot finds the
          design by its code and shares the price and what is in stock.
        </p>
        <p className="muted">
          Once a code is in a caption, please don't change it: posts that already use the old code would stop getting replies.
        </p>
      </div>

      {flash && <div className="alert ok" role="status">{flash}</div>}
      {error && <div className="alert error" role="alert">{error}</div>}
      {!data && !error && <div className="loading">Loading...</div>}

      {data && (
        <>
          <div className="card filters">
            <label className="check">
              <input type="checkbox" checked={onlyMissing} onChange={(e) => setOnlyMissing(e.target.checked)} />
              Only designs without a code ({missing})
            </label>
          </div>

          {designs.length === 0 && <div className="card empty"><p>{onlyMissing ? 'Every design has a code.' : 'No designs yet. Add products first.'}</p></div>}

          <div className="cards">
            {designs.map((d) => {
              const key = keyOf(d);
              const changing = editing === key;
              return (
                <div className="card variant-card" key={key}>
                  <div className="variant-card-head">
                    <strong>{d.product_name}</strong>
                    <span className="muted">{d.fabric}</span>
                    {!d.design_code && <span className="badge warn">No code yet</span>}
                  </div>
                  <div className="muted">
                    {d.variants} {d.variants === 1 ? 'variant' : 'variants'} &middot; {d.in_stock} in stock
                    {d.hidden_variants > 0 && <> &middot; {d.hidden_variants} hidden</>}
                  </div>

                  {d.design_code && !changing && (
                    <div className="row-actions" style={{ justifyContent: 'flex-start', alignItems: 'center', marginTop: 10 }}>
                      <strong style={{ fontSize: '1.15rem' }}>{d.design_code}</strong>
                      <CopyButton text={d.design_code} label="Copy code" />
                      {isOwner && (
                        <button type="button" className="btn secondary small" onClick={() => { setEditing(key); setDraft(d, d.design_code); }}>
                          Change code
                        </button>
                      )}
                    </div>
                  )}

                  {(!d.design_code || changing) && (
                    <form onSubmit={submit(d)} className="row-actions" style={{ justifyContent: 'flex-start', alignItems: 'flex-end', marginTop: 10, flexWrap: 'wrap' }}>
                      <div className="field" style={{ margin: 0 }}>
                        <label htmlFor={`code-${key}`}>{changing ? 'New code' : 'Code'}</label>
                        <input
                          id={`code-${key}`}
                          value={draftOf(d)}
                          placeholder={data.suggested_code}
                          autoCapitalize="characters"
                          autoComplete="off"
                          onChange={(e) => setDraft(d, e.target.value)}
                        />
                      </div>
                      {!changing && (
                        <button type="button" className="btn secondary small" onClick={() => setDraft(d, data.suggested_code)}>
                          Use {data.suggested_code}
                        </button>
                      )}
                      <button type="submit" className="btn small" disabled={busy}>Save</button>
                      {changing && <button type="button" className="btn secondary small" onClick={() => setEditing(null)}>Cancel</button>}
                    </form>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}

      {confirm && (
        <Modal title={`Change ${confirm.design.design_code}?`} onClose={() => setConfirm(null)}>
          <p>
            You are changing the code of {confirm.design.product_name} ({confirm.design.fabric}) from{' '}
            <strong>{confirm.design.design_code}</strong> to <strong>{confirm.code.toUpperCase()}</strong>.
          </p>
          <div className="alert warn">
            Instagram posts that already use {confirm.design.design_code} will stop getting replies. The change is recorded.
          </div>
          <div className="actions">
            <button className="btn secondary" onClick={() => setConfirm(null)}>Cancel</button>
            <button className="btn" disabled={busy} onClick={() => save(confirm.design, confirm.code, true)}>
              {busy ? 'Changing...' : 'Yes, change it'}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
