import type { Attachment, Ledger, Page, Transaction, User } from '@balancio/shared';

const base = import.meta.env.VITE_API_URL || 'http://localhost:4000';
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
let statusListener: (status: string) => void = () => {};
let unauthorizedListener: () => void = () => {};
let wakeInFlight: Promise<void> | null = null;
export function setApiStatusListener(listener: (status: string) => void) {
  statusListener = listener;
  return () => { statusListener = () => {}; };
}
export function setApiUnauthorizedListener(listener: () => void) {
  unauthorizedListener = listener;
  return () => { unauthorizedListener = () => {}; };
}
export async function wakeServer(onStatus?: (s: string) => void) {
  if (!wakeInFlight) wakeInFlight = (async () => {
    try {
      for (let attempt = 0; attempt < 8; attempt++) {
        statusListener('Waking the server…'); onStatus?.('Waking the server…');
        try {
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 5000);
          const response = await fetch(`${base}/health`, { signal: controller.signal }).finally(() => clearTimeout(timeout));
          if (response.ok) return;
        } catch { /* sleeping host */ }
        await sleep(Math.min(1000 * 2 ** attempt, 8000));
      }
      throw new Error('Server unavailable. Please try again shortly.');
    } finally { statusListener(''); onStatus?.(''); }
  })().finally(() => { wakeInFlight = null; });
  return wakeInFlight;
}
class ApiError extends Error { constructor(message: string, public status: number) { super(message); } }
async function send<T>(path: string, token?: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`${base}${path}`, {
    ...options,
    credentials: 'include',
    headers: { ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token && token !== 'cookie' ? { Authorization: `Bearer ${token}` } : {}), ...options.headers }
  });
  if (response.status === 204) return undefined as T;
  const data = await response.json();
  if (!response.ok) {
    if (response.status === 401 && (path.startsWith('/ledgers') || path === '/auth/logout')) unauthorizedListener();
    throw new ApiError(data.error || 'Request failed', response.status);
  }
  return data as T;
}
async function request<T>(path: string, token?: string, options: RequestInit = {}): Promise<T> {
  const method = options.method || 'GET';
  if (method !== 'GET') await wakeServer();
  try { return await send<T>(path, token, options); }
  catch (error) {
    if (method === 'GET' && (!(error instanceof ApiError) || [502, 503, 504].includes(error.status))) {
      await wakeServer();
      return send<T>(path, token, options);
    }
    throw error;
  }
}
const json = (value: unknown) => ({ body: JSON.stringify(value), method: 'POST' });
export const api = {
  auth: (mode: 'login' | 'register', email: string, password: string) => request<{ user: User }>(`/auth/${mode}`, undefined, { ...json({ email, password }), headers: { 'X-Balancio-Client': 'web' } }),
  me: () => request<User>('/auth/me'),
  logout: () => request<void>('/auth/logout', undefined, { method: 'POST' }),
  requestReset: (email: string) => request<{ message: string }>('/auth/request-reset', undefined, json({ email })),
  resetPassword: (token: string, password: string) => request<{ message: string }>('/auth/reset-password', undefined, json({ token, password })),
  ledgers: (token: string) => request<Ledger[]>('/ledgers', token),
  createLedger: (token: string, name: string) => request<Ledger>('/ledgers', token, json({ name, currency: 'INR' })),
  renameLedger: (token: string, id: string, name: string) => request<Ledger>(`/ledgers/${id}`, token, { method: 'PATCH', body: JSON.stringify({ name }) }),
  deleteLedger: (token: string, id: string) => request<void>(`/ledgers/${id}`, token, { method: 'DELETE' }),
  transactions: (token: string, id: string, cursor?: string) => request<Page<Transaction>>(`/ledgers/${id}/transactions${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`, token),
  createTransaction: (token: string, id: string, value: { amountMinor: number; occurredOn: string; remark: string }) => request<Transaction>(`/ledgers/${id}/transactions`, token, json(value)),
  updateTransaction: (token: string, id: string, txId: string, value: { amountMinor: number; occurredOn: string; remark: string }) => request<Transaction>(`/ledgers/${id}/transactions/${txId}`, token, { method: 'PATCH', body: JSON.stringify(value) }),
  deleteTransaction: (token: string, id: string, txId: string) => request<void>(`/ledgers/${id}/transactions/${txId}`, token, { method: 'DELETE' }),
  attachments: (token: string, id: string, txId: string) => request<Attachment[]>(`/ledgers/${id}/transactions/${txId}/attachments`, token),
  async uploadAttachment(token: string, id: string, txId: string, file: File) {
    await wakeServer();
    const form = new FormData(); form.append('file', file);
    const response = await fetch(`${base}/ledgers/${id}/transactions/${txId}/attachments`, { method: 'POST', credentials: 'include', headers: token !== 'cookie' ? { Authorization: `Bearer ${token}` } : {}, body: form });
    const data = await response.json();
    if (!response.ok) { if (response.status === 401) unauthorizedListener(); throw new Error(data.error || 'Upload failed'); }
    return data as Attachment;
  },
  attachmentUrl: (token: string, id: string, txId: string, attachmentId: string) => request<{ url: string; expiresIn: number }>(`/ledgers/${id}/transactions/${txId}/attachments/${attachmentId}/url`, token),
  deleteAttachment: (token: string, id: string, txId: string, attachmentId: string) => request<void>(`/ledgers/${id}/transactions/${txId}/attachments/${attachmentId}`, token, { method: 'DELETE' }),
  viewers: (token: string, id: string) => request<{ userId: string; email: string }[]>(`/ledgers/${id}/viewers`, token),
  addViewer: (token: string, id: string, email: string) => request<void>(`/ledgers/${id}/viewers`, token, json({ email })),
  removeViewer: (token: string, id: string, userId: string) => request<void>(`/ledgers/${id}/viewers/${userId}`, token, { method: 'DELETE' })
};
