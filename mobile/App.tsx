import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Linking, Pressable, SafeAreaView, ScrollView, StatusBar, StyleSheet, Text, TextInput, View, type KeyboardTypeOptions } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { balanceTone, formatMoney, type AuthResponse, type Ledger, type Page, type Transaction } from '@balancio/shared';
import { AttachmentPanel } from './AttachmentPanel';
import { ApiError, authApi, request, setApiListeners, wakeServer } from './src/api';
import { colors } from './src/theme';

const SESSION_KEY = 'balancio_session';
const today = () => { const date = new Date(); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`; };
const resetTokenFrom = (value: string) => value.match(/(?:^|[?#&])(?:reset|token)=([A-Za-z0-9_-]{40,100})/)?.[1] || (/^[A-Za-z0-9_-]{40,100}$/.test(value.trim()) ? value.trim() : '');
const validDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;

type AuthMode = 'login' | 'register' | 'recover' | 'reset';
function Button({ title, onPress, secondary = false, disabled = false }: { title: string; onPress: () => void; secondary?: boolean; disabled?: boolean }) {
  return <Pressable disabled={disabled} style={[s.button, secondary && s.secondary, disabled && s.disabled]} onPress={onPress}><Text style={[s.buttonText, secondary && s.secondaryText]}>{title}</Text></Pressable>;
}
function Field({ label, value, onChangeText, placeholder, secureTextEntry, keyboardType, maxLength }: { label: string; value: string; onChangeText: (v: string) => void; placeholder?: string; secureTextEntry?: boolean; keyboardType?: KeyboardTypeOptions; maxLength?: number }) {
  return <View style={s.field}><Text style={s.label}>{label}</Text><TextInput style={s.input} value={value} onChangeText={onChangeText} placeholder={placeholder} placeholderTextColor={colors.muted} secureTextEntry={secureTextEntry} keyboardType={keyboardType} maxLength={maxLength} autoCapitalize="none" autoCorrect={false}/></View>;
}

export default function App() {
  const scroll = useRef<ScrollView>(null);
  const resetOpening = useRef(false);
  const [token, setToken] = useState('');
  const [restoring, setRestoring] = useState(true);
  const [hasSavedSession, setHasSavedSession] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [authMode, setAuthMode] = useState<AuthMode>('login');
  const [recoveryMessage, setRecoveryMessage] = useState('');
  const [resetLink, setResetLink] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [ledgers, setLedgers] = useState<Ledger[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [items, setItems] = useState<Transaction[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [newLedgerName, setNewLedgerName] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameName, setRenameName] = useState('');
  const [amount, setAmount] = useState('');
  const [negative, setNegative] = useState(false);
  const [date, setDate] = useState(today());
  const [remark, setRemark] = useState('');
  const [editId, setEditId] = useState('');
  const [shareEmail, setShareEmail] = useState('');
  const [viewers, setViewers] = useState<{ userId: string; email: string }[]>([]);
  const selected = ledgers.find(ledger => ledger.id === selectedId);

  const clearSession = async () => {
    setToken(''); setHasSavedSession(false); setLedgers([]); setSelectedId(''); setItems([]); setCursor(null); setViewers([]);
    setNewLedgerName(''); setCreateOpen(false); setRenameOpen(false); setRenameName('');
    setAmount(''); setNegative(false); setDate(today()); setRemark(''); setEditId(''); setShareEmail('');
    setPassword(''); setConfirmPassword('');
    await SecureStore.deleteItemAsync(SESSION_KEY);
  };
  const task = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try { await fn(); }
    catch (error) { Alert.alert('Balancio', error instanceof ApiError && error.status === 401 ? 'Your session expired. Please sign in again.' : error instanceof Error ? error.message : 'Something went wrong'); }
    finally { setBusy(false); }
  };
  const loadLedgers = async (session = token) => {
    const rows = await request<Ledger[]>('/ledgers', session);
    setLedgers(rows);
    setSelectedId(old => rows.some(ledger => ledger.id === old) ? old : rows[0]?.id || '');
    return rows;
  };
  const loadTransactions = async (ledgerId = selectedId, session = token) => {
    const page = await request<Page<Transaction>>(`/ledgers/${ledgerId}/transactions`, session);
    setItems(page.items); setCursor(page.nextCursor);
  };
  const loadViewers = async (ledgerId: string, session = token) => setViewers(await request(`/ledgers/${ledgerId}/viewers`, session));

  useEffect(() => setApiListeners(setStatus, () => { void clearSession(); }), []);
  useEffect(() => {
    let active = true;
    const handleUrl = (url: string) => {
      if (!resetTokenFrom(url)) return false;
      resetOpening.current = true;
      setResetLink(url); setAuthMode('reset'); void clearSession();
      return true;
    };
    const subscription = Linking.addEventListener('url', event => handleUrl(event.url));
    void task(async () => {
      const initialUrl = await Linking.getInitialURL();
      if (initialUrl && handleUrl(initialUrl)) return;
      const saved = await SecureStore.getItemAsync(SESSION_KEY);
      if (saved) setHasSavedSession(true);
      await wakeServer();
      if (resetOpening.current) return;
      if (saved) {
        try {
          const user = await authApi.me(saved);
          if (active && !resetOpening.current) { setEmail(user.email); setToken(saved); setHasSavedSession(false); }
        } catch (error) {
          if (error instanceof ApiError && error.status === 401) await clearSession(); else throw error;
        }
      }
    }).finally(() => { if (active) setRestoring(false); });
    return () => { active = false; subscription.remove(); };
  }, []);
  useEffect(() => { if (token) void task(() => loadLedgers(token)); }, [token]);
  useEffect(() => {
    let active = true;
    if (token && selectedId) {
      setItems([]); setCursor(null); setViewers([]);
      void task(async () => {
        const page = await request<Page<Transaction>>(`/ledgers/${selectedId}/transactions`, token);
        if (!active) return;
        setItems(page.items); setCursor(page.nextCursor);
        const ledger = ledgers.find(item => item.id === selectedId);
        if (ledger?.role === 'owner') {
          const members = await request<{ userId: string; email: string }[]>(`/ledgers/${selectedId}/viewers`, token);
          if (active) setViewers(members);
        }
      });
    }
    else { setItems([]); setCursor(null); setViewers([]); }
    return () => { active = false; };
  }, [token, selectedId]);

  const retrySavedSession = () => void task(async () => {
    const saved = await SecureStore.getItemAsync(SESSION_KEY);
    if (!saved) { setHasSavedSession(false); return; }
    await wakeServer();
    const user = await authApi.me(saved);
    setEmail(user.email); setToken(saved); setHasSavedSession(false);
  });
  const signIn = () => void task(async () => {
    const result: AuthResponse = authMode === 'register' ? await authApi.register(email.trim(), password) : await authApi.signIn(email.trim(), password);
    await SecureStore.setItemAsync(SESSION_KEY, result.token);
    setEmail(result.user.email); setToken(result.token); setHasSavedSession(false); setPassword(''); setRecoveryMessage('');
  });
  const signOut = () => void task(async () => {
    try { await authApi.logout(token); }
    finally { await clearSession(); setPassword(''); setAuthMode('login'); }
  });
  const requestRecovery = () => void task(async () => { const result = await authApi.requestReset(email.trim()); setRecoveryMessage(result.message); });
  const resetPassword = () => void task(async () => {
    const resetToken = resetTokenFrom(resetLink);
    if (!resetToken) throw new Error('Paste the full reset link from your email.');
    if (password.length < 8) throw new Error('Password must be at least 8 characters.');
    if (password !== confirmPassword) throw new Error('Passwords do not match.');
    const result = await authApi.resetPassword(resetToken, password);
    setRecoveryMessage(result.message); setPassword(''); setConfirmPassword(''); setResetLink(''); setAuthMode('login');
  });
  const createLedger = () => void task(async () => {
    if (!newLedgerName.trim()) throw new Error('Enter a ledger name.');
    const ledger = await request<Ledger>('/ledgers', token, 'POST', { name: newLedgerName.trim(), currency: 'INR' });
    setNewLedgerName(''); setCreateOpen(false); await loadLedgers(); setSelectedId(ledger.id);
  });
  const renameLedger = () => void task(async () => {
    if (!selected || !renameName.trim()) throw new Error('Enter the new ledger name.');
    await request(`/ledgers/${selected.id}`, token, 'PATCH', { name: renameName.trim() });
    setRenameOpen(false); await loadLedgers();
  });
  const deleteLedger = () => { if (!selected) return; Alert.alert('Delete ledger?', 'All transactions and attachments in this ledger will be deleted.', [
    { text: 'Cancel' }, { text: 'Delete', style: 'destructive', onPress: () => void task(async () => { await request(`/ledgers/${selected.id}`, token, 'DELETE'); await loadLedgers(); }) }
  ]); };
  const resetTransactionForm = () => { setEditId(''); setAmount(''); setRemark(''); setNegative(false); setDate(today()); };
  const saveTransaction = () => void task(async () => {
    if (!selected) return;
    const decimal = Number(amount);
    const minor = Math.round(decimal * 100) * (negative ? -1 : 1);
    if (!Number.isSafeInteger(minor) || minor === 0 || decimal <= 0 || Math.abs(decimal * 100 - Math.round(decimal * 100)) > 0.000001) throw new Error('Enter a positive amount with up to two decimals.');
    if (!validDate(date)) throw new Error('Enter a valid date as YYYY-MM-DD.');
    const value = { amountMinor: minor, occurredOn: date, remark };
    await request(`/ledgers/${selected.id}/transactions${editId ? `/${editId}` : ''}`, token, editId ? 'PATCH' : 'POST', value);
    resetTransactionForm(); await Promise.all([loadLedgers(), loadTransactions()]);
  });
  const editTransaction = (tx: Transaction) => {
    setEditId(tx.id); setNegative(BigInt(tx.amountMinor) < 0n);
    setAmount((Number(BigInt(tx.amountMinor) < 0n ? -BigInt(tx.amountMinor) : BigInt(tx.amountMinor)) / 100).toFixed(2));
    setDate(tx.occurredOn); setRemark(tx.remark); scroll.current?.scrollTo({ y: 0, animated: true });
  };
  const deleteTransaction = (tx: Transaction) => { if (!selected) return; Alert.alert('Delete transaction?', tx.remark || tx.occurredOn, [
    { text: 'Cancel' }, { text: 'Delete', style: 'destructive', onPress: () => void task(async () => { await request(`/ledgers/${selected.id}/transactions/${tx.id}`, token, 'DELETE'); await Promise.all([loadLedgers(), loadTransactions()]); }) }
  ]); };
  const addViewer = () => void task(async () => {
    if (!selected || !shareEmail.trim()) throw new Error('Enter a registered email address.');
    await request(`/ledgers/${selected.id}/viewers`, token, 'POST', { email: shareEmail.trim() });
    setShareEmail(''); await loadViewers(selected.id);
  });
  const removeViewer = (userId: string) => { if (!selected) return; void task(async () => { await request(`/ledgers/${selected.id}/viewers/${userId}`, token, 'DELETE'); await loadViewers(selected.id); }); };

  return <SafeAreaView style={s.screen}><StatusBar barStyle="light-content" backgroundColor={colors.background}/><View style={s.header}><View style={s.brandWrap}><View style={s.logo}><Text style={s.logoText}>B</Text></View><Text style={s.brand}>balancio</Text></View>{token ? <Pressable onPress={signOut}><Text style={[s.link, s.headerAction]}>Sign out</Text></Pressable> : null}</View>
    <ScrollView ref={scroll} contentContainerStyle={s.body} keyboardShouldPersistTaps="handled">
      {status ? <Text style={s.status}>{status}</Text> : null}
      {restoring ? <View style={s.card}><ActivityIndicator color={colors.teal}/><Text style={[s.muted, { textAlign: 'center', marginTop: 12 }]}>Opening Balancio…</Text></View> : !token ? <View style={s.card}>
        <Text style={s.title}>{authMode === 'register' ? 'Create your account' : authMode === 'recover' ? 'Recover your account' : authMode === 'reset' ? 'Set a new password' : 'Welcome back'}</Text>
        {authMode === 'login' || authMode === 'register' ? <>
          <Text style={s.muted}>Your money, clearly recorded.</Text>
          <Field label="Email" value={email} onChangeText={setEmail} keyboardType="email-address"/>
          <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry/>
          <Button title={authMode === 'register' ? 'Create account' : 'Sign in'} onPress={signIn} disabled={busy}/>
          {authMode === 'login' && hasSavedSession && <Button title="Retry saved session" secondary onPress={retrySavedSession} disabled={busy}/>}
          <Pressable onPress={() => { setAuthMode(authMode === 'register' ? 'login' : 'register'); setRecoveryMessage(''); }}><Text style={s.link}>{authMode === 'register' ? 'Already have an account? Sign in' : 'New here? Create an account'}</Text></Pressable>
          {authMode === 'login' && <Pressable onPress={() => { setAuthMode('recover'); setRecoveryMessage(''); }}><Text style={s.link}>Forgot password?</Text></Pressable>}
        </> : authMode === 'recover' ? <>
          <Text style={s.muted}>We’ll send a link if the email has an account.</Text>
          <Field label="Email" value={email} onChangeText={setEmail} keyboardType="email-address"/>
          <Button title="Send reset link" onPress={requestRecovery} disabled={busy}/>
          <Pressable onPress={() => setAuthMode('reset')}><Text style={s.link}>I have a reset link</Text></Pressable>
          <Pressable onPress={() => setAuthMode('login')}><Text style={s.link}>Back to sign in</Text></Pressable>
        </> : <>
          <Text style={s.muted}>Paste the complete reset link from your email.</Text>
          <Field label="Reset link" value={resetLink} onChangeText={setResetLink} placeholder="Paste link here"/>
          <Field label="New password" value={password} onChangeText={setPassword} secureTextEntry/>
          <Field label="Confirm password" value={confirmPassword} onChangeText={setConfirmPassword} secureTextEntry/>
          <Button title="Reset password" onPress={resetPassword} disabled={busy}/>
          <Pressable onPress={() => setAuthMode('login')}><Text style={s.link}>Back to sign in</Text></Pressable>
        </>}
        {recoveryMessage ? <Text style={s.message}>{recoveryMessage}</Text> : null}
      </View> : <>
        <View style={s.titleRow}><Text style={s.eyebrow}>YOUR LEDGERS</Text><Pressable onPress={() => void task(async () => { const rows = await loadLedgers(); if (rows.some(ledger => ledger.id === selectedId)) await loadTransactions(selectedId); })}><Text style={s.link}>Refresh</Text></Pressable></View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.ledgerStrip}>{ledgers.map(ledger => <Pressable key={ledger.id} onPress={() => { setItems([]); setCursor(null); setSelectedId(ledger.id); setRenameOpen(false); resetTransactionForm(); }} style={[s.ledgerTab, selectedId === ledger.id && s.activeTab]}><Text style={s.tabName}>{ledger.name}</Text><Text style={[s.tabAmount, { color: balanceTone(ledger.balanceMinor) === 'positive' ? colors.green : colors.red }]}>{formatMoney(ledger.balanceMinor, ledger.currency)}</Text></Pressable>)}</ScrollView>
        {ledgers.length > 0 && !createOpen && <Pressable style={s.newLedgerTrigger} onPress={() => setCreateOpen(true)}><Text style={s.newLedgerText}>＋ New ledger</Text></Pressable>}
        {(createOpen || !ledgers.length) && <View style={s.card}><Text style={s.cardTitle}>New ledger</Text><Field label="Name" value={newLedgerName} onChangeText={setNewLedgerName} placeholder="e.g. Personal" maxLength={100}/><Button title="Create ledger" onPress={createLedger} disabled={busy}/>{ledgers.length > 0 && <Pressable onPress={() => setCreateOpen(false)}><Text style={s.link}>Cancel</Text></Pressable>}</View>}
        {selected ? <>
          <View style={s.balanceCard}><Text style={s.muted}>{selected.name} · {selected.role === 'viewer' ? 'Read only' : 'Your ledger'}</Text><Text style={[s.balance, { color: balanceTone(selected.balanceMinor) === 'positive' ? colors.green : colors.red }]}>{formatMoney(selected.balanceMinor, selected.currency)}</Text><Text style={s.muted}>{balanceTone(selected.balanceMinor) === 'positive' ? 'Money you have' : 'Money you owe or zero balance'}</Text></View>
          {selected.role === 'owner' && <>
            <View style={s.row}><Button title="Rename" secondary onPress={() => { setRenameName(selected.name); setRenameOpen(!renameOpen); }}/><Button title="Delete ledger" secondary onPress={deleteLedger}/></View>
            {renameOpen && <View style={s.card}><Text style={s.cardTitle}>Rename ledger</Text><Field label="New name" value={renameName} onChangeText={setRenameName}/><Button title="Save name" onPress={renameLedger} disabled={busy}/><Pressable onPress={() => setRenameOpen(false)}><Text style={s.link}>Cancel</Text></Pressable></View>}
            <View style={s.card}><Text style={s.cardTitle}>{editId ? 'Edit transaction' : 'Add transaction'}</Text><Field label="Amount" value={amount} onChangeText={setAmount} keyboardType="decimal-pad" placeholder="0.00"/><View style={s.row}><Button title="Money I have (+)" secondary={negative} onPress={() => setNegative(false)}/><Button title="Money I owe (−)" secondary={!negative} onPress={() => setNegative(true)}/></View><Field label="Date (YYYY-MM-DD)" value={date} onChangeText={setDate} keyboardType="numbers-and-punctuation"/><Field label="Remark" value={remark} onChangeText={setRemark} maxLength={2000}/><Button title={editId ? 'Save changes' : 'Add transaction'} onPress={saveTransaction} disabled={busy}/>{editId ? <Pressable onPress={resetTransactionForm}><Text style={s.link}>Cancel edit</Text></Pressable> : null}</View>
          </>}
          <View style={s.card}><Text style={s.cardTitle}>Transactions</Text>{items.map(tx => <View key={tx.id} style={s.tx}><View style={s.txMain}><View style={{ flex: 1 }}><Text style={s.txRemark}>{tx.remark || 'No remark'}</Text><Text style={s.muted}>{tx.occurredOn}</Text></View><Text style={[s.txAmount, { color: balanceTone(tx.amountMinor) === 'positive' ? colors.green : colors.red }]}>{formatMoney(tx.amountMinor, selected.currency)}</Text></View>{selected.role === 'owner' && <View style={s.txActions}><Pressable onPress={() => editTransaction(tx)}><Text style={s.link}>Edit</Text></Pressable><Pressable onPress={() => deleteTransaction(tx)}><Text style={s.link}>Delete</Text></Pressable></View>}<AttachmentPanel token={token} ledgerId={selected.id} transactionId={tx.id} canWrite={selected.role === 'owner'}/></View>)}{!items.length ? <Text style={s.muted}>No transactions yet.</Text> : null}{cursor ? <Button title="Load more" secondary disabled={busy} onPress={() => void task(async () => { const page = await request<Page<Transaction>>(`/ledgers/${selected.id}/transactions?cursor=${encodeURIComponent(cursor)}`, token); setItems(old => [...old, ...page.items]); setCursor(page.nextCursor); })}/> : null}</View>
          {selected.role === 'owner' && <View style={s.card}><Text style={s.cardTitle}>Read-only sharing</Text><Text style={s.muted}>Share with a registered email address.</Text><Field label="Email" value={shareEmail} onChangeText={setShareEmail} keyboardType="email-address"/><Button title="Share ledger" onPress={addViewer} disabled={busy}/>{viewers.map(viewer => <View key={viewer.userId} style={s.viewer}><Text style={s.viewerEmail}>{viewer.email}</Text><Pressable onPress={() => removeViewer(viewer.userId)}><Text style={s.link}>Remove</Text></Pressable></View>)}</View>}
        </> : null}
      </>}
      {busy ? <ActivityIndicator color={colors.teal} style={{ marginTop: 15 }}/> : null}
    </ScrollView>
  </SafeAreaView>;
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  header: { backgroundColor: colors.surface, paddingHorizontal: 18, paddingVertical: 15, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderBottomWidth: 1, borderColor: colors.border },
  brandWrap: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  logo: { width: 31, height: 31, borderRadius: 8, backgroundColor: colors.tealFill, alignItems: 'center', justifyContent: 'center' },
  logoText: { color: '#f5fffd', fontSize: 20, fontWeight: '800' },
  brand: { fontSize: 23, fontWeight: '800', color: colors.ink },
  headerAction: { marginTop: 0 },
  body: { padding: 18, paddingBottom: 50 },
  status: { color: colors.teal, backgroundColor: colors.surfaceAlt, borderRadius: 9, padding: 10, marginBottom: 12 },
  card: { backgroundColor: colors.surface, borderRadius: 16, padding: 20, marginBottom: 18, borderWidth: 1, borderColor: colors.border },
  title: { fontSize: 28, fontWeight: '700', color: colors.ink, marginBottom: 8 },
  cardTitle: { fontSize: 19, fontWeight: '700', color: colors.ink, marginBottom: 15 },
  muted: { color: colors.muted, fontSize: 13, lineHeight: 19 },
  message: { color: colors.teal, fontSize: 13, marginTop: 14, lineHeight: 19 },
  field: { marginTop: 15 },
  label: { color: '#bfd1d6', fontSize: 13, fontWeight: '700', marginBottom: 7 },
  input: { borderWidth: 1, borderColor: colors.border, borderRadius: 9, padding: 12, color: colors.ink, backgroundColor: colors.input },
  button: { backgroundColor: colors.tealFill, borderRadius: 9, paddingHorizontal: 16, paddingVertical: 12, alignItems: 'center', marginTop: 15, flexShrink: 1 },
  buttonText: { color: '#f5fffd', fontWeight: '700', fontSize: 13, textAlign: 'center' },
  disabled: { opacity: 0.5 },
  secondary: { backgroundColor: colors.surfaceAlt, borderWidth: 1, borderColor: '#3a6268' },
  secondaryText: { color: colors.teal },
  link: { color: colors.teal, fontWeight: '700', marginTop: 12 },
  eyebrow: { color: colors.teal, letterSpacing: 2, fontWeight: '700', fontSize: 11, marginBottom: 10 },
  titleRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  ledgerStrip: { marginBottom: 16 },
  newLedgerTrigger: { borderWidth: 1, borderStyle: 'dashed', borderColor: '#3a6268', borderRadius: 10, padding: 12, alignItems: 'center', marginBottom: 18, backgroundColor: colors.surface },
  newLedgerText: { color: colors.teal, fontWeight: '700' },
  ledgerTab: { padding: 15, backgroundColor: colors.surface, borderRadius: 12, borderWidth: 1, borderColor: colors.border, minWidth: 145, marginRight: 9 },
  activeTab: { borderColor: colors.tealFill, backgroundColor: '#1d383b' },
  tabName: { fontWeight: '700', color: colors.ink },
  tabAmount: { fontWeight: '700', marginTop: 6 },
  balanceCard: { backgroundColor: colors.surfaceAlt, borderRadius: 16, padding: 24, marginBottom: 18, borderWidth: 1, borderColor: '#34545a' },
  balance: { fontSize: 32, fontWeight: '700', marginVertical: 10 },
  row: { flexDirection: 'row', gap: 10, marginBottom: 15 },
  tx: { borderTopWidth: 1, borderColor: colors.border, paddingVertical: 15 },
  txMain: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  txRemark: { color: colors.ink, fontWeight: '700', marginBottom: 4 },
  txAmount: { fontWeight: '700' },
  txActions: { flexDirection: 'row', gap: 20, justifyContent: 'flex-end' },
  viewer: { flexDirection: 'row', alignItems: 'center', paddingTop: 12, borderTopWidth: 1, borderColor: colors.border, marginTop: 12 },
  viewerEmail: { flex: 1, color: colors.ink }
});
