import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { balanceTone, formatMoney, type Ledger, type Transaction } from '@balancio/shared';
import { api, setApiStatusListener, setApiUnauthorizedListener, wakeServer } from './api';
import { AttachmentPanel } from './AttachmentPanel';
import './style.css';
import './dark.css';

const today = () => {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};

function App() {
  const [token, setToken] = useState('');
  const [email, setEmail] = useState('');
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [password, setPassword] = useState('');
  const [resetToken, setResetToken] = useState(new URLSearchParams(location.hash.slice(1)).get('reset') || '');
  const [resetMode, setResetMode] = useState(false);
  const [resetConfirm, setResetConfirm] = useState('');
  const [authMessage, setAuthMessage] = useState('');
  useEffect(() => {
    const onHashChange = () => setResetToken(new URLSearchParams(location.hash.slice(1)).get('reset') || '');
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);
  const [ledgers, setLedgers] = useState<Ledger[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [items, setItems] = useState<Transaction[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [editId, setEditId] = useState('');
  const [amount, setAmount] = useState('');
  const [direction, setDirection] = useState<'positive' | 'negative'>('positive');
  const [occurredOn, setOccurredOn] = useState(today());
  const [remark, setRemark] = useState('');
  const [ledgerEditor, setLedgerEditor] = useState<'create' | 'rename' | null>(null);
  const [ledgerDraft, setLedgerDraft] = useState('');
  const [viewers, setViewers] = useState<{ userId: string; email: string }[]>([]);
  const [shareEmail, setShareEmail] = useState('');
  const selected = ledgers.find(v => v.id === selectedId);
  useEffect(() => {
    const removeStatus = setApiStatusListener(setStatus);
    const removeUnauthorized = setApiUnauthorizedListener(() => {
      setToken(''); setLedgers([]); setSelectedId(''); setItems([]); setViewers([]); setLedgerEditor(null);
      setError('Your session ended. Please sign in again.');
    });
    return () => { removeStatus(); removeUnauthorized(); };
  }, []);
  const run = async (task: () => Promise<void>) => { setError(''); setBusy(true); try { await task(); } catch (e) { setError(e instanceof Error ? e.message : 'Something went wrong'); } finally { setBusy(false); } };
  const refreshLedgers = async (authToken = token) => {
    const all = await api.ledgers(authToken); setLedgers(all); setSelectedId(old => all.some(v => v.id === old) ? old : all[0]?.id || '');
  };
  const refreshTransactions = async (id = selectedId) => {
    const page = await api.transactions(token, id); setItems(page.items); setCursor(page.nextCursor);
  };
  useEffect(() => { localStorage.removeItem('balancio_token'); localStorage.removeItem('balancio_email'); run(async () => {
    await wakeServer(setStatus);
    if (resetToken) return;
    try { const user = await api.me(); setEmail(user.email); setToken('cookie'); await refreshLedgers('cookie'); }
    catch { /* no active session */ }
  }); }, []);
  useEffect(() => { if (selectedId && token) run(async () => { await refreshTransactions(selectedId); if (selected?.role === 'owner') setViewers(await api.viewers(token, selectedId)); }); else { setItems([]); setViewers([]); } }, [selectedId, token]);
  const signOut = () => run(async () => {
    try { await api.logout(); }
    finally { setToken(''); setLedgers([]); setSelectedId(''); setItems([]); setViewers([]); setLedgerEditor(null); setPassword(''); }
  });
  const submitAuth = (e: React.FormEvent) => { e.preventDefault(); run(async () => { const result = await api.auth(mode, email, password); setToken('cookie'); setEmail(result.user.email); setPassword(''); await refreshLedgers('cookie'); }); };
  const requestReset = (e: React.FormEvent) => { e.preventDefault(); run(async () => { const result = await api.requestReset(email); setAuthMessage(result.message); }); };
  const submitReset = (e: React.FormEvent) => { e.preventDefault(); run(async () => {
    if (password !== resetConfirm) throw new Error('Passwords do not match');
    const result = await api.resetPassword(resetToken, password);
    setAuthMessage(result.message); setResetToken(''); setResetConfirm(''); setPassword(''); setResetMode(false); setMode('login'); setToken(''); setLedgers([]); setSelectedId(''); history.replaceState(null, '', location.pathname + location.search);
  }); };
  const openLedgerEditor = (mode: 'create' | 'rename') => { setLedgerDraft(mode === 'rename' ? selected?.name || '' : ''); setLedgerEditor(mode); };
  const saveLedger = (e: React.FormEvent) => { e.preventDefault(); const name = ledgerDraft.trim(); if (!name) return; run(async () => {
    if (ledgerEditor === 'rename') {
      if (!selected) throw new Error('Choose a ledger to rename');
      await api.renameLedger(token, selected.id, name);
      await refreshLedgers();
    } else {
      const created = await api.createLedger(token, name);
      await refreshLedgers(); setSelectedId(created.id);
    }
    setLedgerEditor(null); setLedgerDraft('');
  }); };
  const deleteLedger = () => { if (!selected || !confirm(`Delete ${selected.name} and all its transactions?`)) return; run(async () => { await api.deleteLedger(token, selected.id); await refreshLedgers(); }); };
  const resetForm = () => { setEditId(''); setAmount(''); setDirection('positive'); setRemark(''); setOccurredOn(today()); };
  const submitTransaction = (e: React.FormEvent) => { e.preventDefault(); if (!selected) return; run(async () => {
    const decimal = Number(amount);
    const minor = Math.round(decimal * 100) * (direction === 'positive' ? 1 : -1);
    if (!Number.isSafeInteger(minor) || minor === 0 || decimal <= 0 || Math.abs(decimal * 100 - Math.round(decimal * 100)) > 0.000001) throw new Error('Enter a positive amount with at most two decimals');
    const value = { amountMinor: minor, occurredOn, remark };
    if (editId) await api.updateTransaction(token, selected.id, editId, value); else await api.createTransaction(token, selected.id, value);
    resetForm(); await Promise.all([refreshLedgers(), refreshTransactions()]);
  }); };
  const editTransaction = (tx: Transaction) => { setEditId(tx.id); setDirection(BigInt(tx.amountMinor) > 0n ? 'positive' : 'negative'); setAmount((Number(BigInt(tx.amountMinor) < 0n ? -BigInt(tx.amountMinor) : BigInt(tx.amountMinor)) / 100).toFixed(2)); setOccurredOn(tx.occurredOn); setRemark(tx.remark); window.scrollTo({ top: 0, behavior: 'smooth' }); };
  const deleteTransaction = (tx: Transaction) => { if (!selected || !confirm('Delete this transaction?')) return; run(async () => { await api.deleteTransaction(token, selected.id, tx.id); await Promise.all([refreshLedgers(), refreshTransactions()]); }); };

  return <div className="app"><header className="topbar"><div className="brand"><span className="logo">B</span><span>balancio</span></div>{token && <div className="account"><span>{email}</span><button className="text-button" onClick={signOut}>Sign out</button></div>}</header>
    {!token || resetToken ? <main className="auth-wrap"><div className="intro"><p className="eyebrow">YOUR PERSONAL LEDGER</p><h1>Know where you stand.</h1><p>Track what you have, what you owe, and every detail in between.</p><div className="sample"><span>Balance at a glance</span><strong className="positive">+₹12,450.00</strong><small>Clear records. Clear mind.</small></div></div>
      {resetToken ? <form className="card auth-card" onSubmit={submitReset}><h2>Choose a new password</h2><p>This link expires 30 minutes after it was sent.</p><label>New password<input type="password" value={password} onChange={e => setPassword(e.target.value)} required minLength={8} autoComplete="new-password"/></label><label>Confirm password<input type="password" value={resetConfirm} onChange={e => setResetConfirm(e.target.value)} required minLength={8} autoComplete="new-password"/></label><button className="primary" disabled={busy}>Reset password</button></form>
      : resetMode ? <form className="card auth-card" onSubmit={requestReset}><h2>Reset your password</h2><p>We’ll email a link if this address has an account.</p><label>Email<input type="email" value={email} onChange={e => setEmail(e.target.value)} required autoComplete="email"/></label><button className="primary" disabled={busy}>Send reset link</button><button type="button" className="text-button" onClick={() => { setResetMode(false); setAuthMessage(''); }}>Back to sign in</button>{authMessage && <p role="status">{authMessage}</p>}</form>
      : <form className="card auth-card" onSubmit={submitAuth}><h2>{mode === 'login' ? 'Welcome back' : 'Create your account'}</h2><p>Keep your ledgers in one place.</p><label>Email<input type="email" value={email} onChange={e => setEmail(e.target.value)} required autoComplete="email"/></label><label>Password<input type="password" value={password} onChange={e => setPassword(e.target.value)} required minLength={8} autoComplete={mode === 'login' ? 'current-password' : 'new-password'}/></label><button className="primary" disabled={busy}>{mode === 'login' ? 'Sign in' : 'Create account'}</button><button type="button" className="text-button" onClick={() => setMode(mode === 'login' ? 'register' : 'login')}>{mode === 'login' ? 'New here? Create an account' : 'Already have an account? Sign in'}</button>{mode === 'login' && <button type="button" className="text-button" onClick={() => { setResetMode(true); setAuthMessage(''); }}>Forgot password?</button>}{authMessage && <p role="status">{authMessage}</p>}</form>}
    </main> :
    <main className="dashboard"><aside className="sidebar"><div className="sidebar-title"><span>YOUR LEDGERS</span><button title="Create ledger" onClick={() => openLedgerEditor('create')}>＋</button></div>{ledgers.map(ledger => <button key={ledger.id} className={`ledger-link ${selectedId === ledger.id ? 'active' : ''}`} onClick={() => setSelectedId(ledger.id)}><span className="ledger-icon">▤</span><span className="ledger-name">{ledger.name}<small>{ledger.role === 'viewer' ? 'Read only' : 'Personal ledger'}</small></span><strong className={balanceTone(ledger.balanceMinor)}>{formatMoney(ledger.balanceMinor, ledger.currency)}</strong></button>)}{!ledgers.length && <p className="sidebar-empty">Create a ledger to get started.</p>}<button className="new-ledger" onClick={() => openLedgerEditor('create')}>＋ New ledger</button></aside>
    <section className="content">{selected ? <><div className="content-heading"><div><p className="eyebrow">LEDGER OVERVIEW</p><h1>{selected.name}</h1><p className="subtle">{selected.role === 'viewer' ? 'Shared with you · read only' : 'Your transactions, all in one place'}</p></div>{selected.role === 'owner' && <div className="actions"><button onClick={() => openLedgerEditor('rename')}>Rename</button><button onClick={deleteLedger}>Delete</button></div>}</div><div className="balance-card"><div><span>Current balance</span><strong className={balanceTone(selected.balanceMinor)}>{formatMoney(selected.balanceMinor, selected.currency)}</strong><small>{balanceTone(selected.balanceMinor) === 'positive' ? 'Money you have' : 'Money you owe or zero balance'}</small></div><div className="balance-mark">↗</div></div>
      {selected.role === 'owner' && <form className="card transaction-form" onSubmit={submitTransaction}><div className="section-heading"><h2>{editId ? 'Edit transaction' : 'Add transaction'}</h2>{editId && <button type="button" className="text-button" onClick={resetForm}>Cancel edit</button>}</div><div className="form-grid"><label>Amount<input type="number" min="0.01" step="0.01" value={amount} onChange={e => setAmount(e.target.value)} placeholder="0.00" required/></label><label>Direction<select value={direction} onChange={e => setDirection(e.target.value as 'positive' | 'negative')}><option value="positive">Money I have (+)</option><option value="negative">Money I owe (−)</option></select></label><label>Date<input type="date" value={occurredOn} onChange={e => setOccurredOn(e.target.value)} required/></label><label>Remark<input value={remark} onChange={e => setRemark(e.target.value)} placeholder="What is this for?" maxLength={2000}/></label></div><button className="primary" disabled={busy}>{editId ? 'Save changes' : 'Add transaction'}</button></form>}
      <div className="card transactions"><div className="section-heading"><h2>Transactions</h2><span>{items.length}{cursor ? '+' : ''} shown</span></div>{items.length ? <div className="tx-list">{items.map(tx => <div className="tx-row" key={tx.id}><div className="tx-date"><strong>{new Date(`${tx.occurredOn}T12:00:00`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })}</strong><small>{tx.occurredOn.slice(0, 4)}</small></div><div className="tx-note">{tx.remark || 'No remark'}<small>{BigInt(tx.amountMinor) > 0n ? 'Money I have' : 'Money I owe'}</small></div><strong className={balanceTone(tx.amountMinor)}>{formatMoney(tx.amountMinor, selected.currency)}</strong>{selected.role === 'owner' && <div className="tx-actions"><button onClick={() => editTransaction(tx)}>Edit</button><button onClick={() => deleteTransaction(tx)}>Delete</button></div>}<AttachmentPanel token={token} ledgerId={selected.id} transactionId={tx.id} canWrite={selected.role === 'owner'}/></div>)}</div> : <p className="empty">No transactions yet. Add one above to begin.</p>}{cursor && <button className="load-more" disabled={busy} onClick={() => run(async () => { const page = await api.transactions(token, selected.id, cursor); setItems(old => [...old, ...page.items]); setCursor(page.nextCursor); })}>Load more</button>}</div>
      {selected.role === 'owner' && <div className="card sharing"><div className="section-heading"><h2>Read-only sharing</h2></div><p>Share this ledger with someone who already has a Balancio account.</p><form onSubmit={e => { e.preventDefault(); run(async () => { await api.addViewer(token, selected.id, shareEmail); setShareEmail(''); setViewers(await api.viewers(token, selected.id)); }); }}><input type="email" placeholder="Registered email address" value={shareEmail} onChange={e => setShareEmail(e.target.value)} required/><button disabled={busy}>Share</button></form>{viewers.map(viewer => <div className="viewer" key={viewer.userId}><span>{viewer.email}</span><button onClick={() => run(async () => { await api.removeViewer(token, selected.id, viewer.userId); setViewers(await api.viewers(token, selected.id)); })}>Remove</button></div>)}</div>}
    </> : <div className="welcome"><div className="welcome-icon">▤</div><h1>Start with a ledger</h1><p>Keep a clear record of money you have and money you owe.</p><button className="primary" onClick={() => openLedgerEditor('create')}>Create your first ledger</button></div>}</section></main>}
    {ledgerEditor && <div className="dialog-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) setLedgerEditor(null); }}><div className="ledger-dialog" role="dialog" aria-modal="true" aria-labelledby="ledger-dialog-title" onKeyDown={event => { if (event.key === 'Escape') setLedgerEditor(null); }}><form onSubmit={saveLedger}><div className="dialog-heading"><div><p className="eyebrow">YOUR LEDGERS</p><h2 id="ledger-dialog-title">{ledgerEditor === 'create' ? 'New ledger' : 'Rename ledger'}</h2></div><button type="button" className="dialog-close" aria-label="Close" onClick={() => setLedgerEditor(null)}>×</button></div><label>Ledger name<input autoFocus value={ledgerDraft} onChange={event => setLedgerDraft(event.target.value)} maxLength={100} placeholder="e.g. Personal" required/></label><div className="dialog-actions"><button type="button" className="text-button" onClick={() => setLedgerEditor(null)}>Cancel</button><button className="primary" disabled={busy}>{ledgerEditor === 'create' ? 'Create ledger' : 'Save name'}</button></div></form></div></div>}
    {status && <div className="toast">{status}</div>}{error && <div className="toast error" role="alert">{error}<button onClick={() => setError('')}>×</button></div>}</div>;
}

createRoot(document.getElementById('root')!).render(<App />);
