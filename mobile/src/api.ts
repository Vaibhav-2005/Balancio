import type { AuthResponse, User } from '@balancio/shared';

export const apiBase = process.env.EXPO_PUBLIC_API_URL || 'http://localhost:4000';
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
let statusListener: (status: string) => void = () => {};
let unauthorizedListener: () => void = () => {};
let wakeInFlight: Promise<void> | null = null;

export class ApiError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

export function setApiListeners(onStatus: (status: string) => void, onUnauthorized: () => void) {
  statusListener = onStatus;
  unauthorizedListener = onUnauthorized;
  return () => { statusListener = () => {}; unauthorizedListener = () => {}; };
}

export function wakeServer(): Promise<void> {
  if (!wakeInFlight) wakeInFlight = (async () => {
    for (let attempt = 0; attempt < 8; attempt++) {
      statusListener('Waking the server…');
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 5000);
        const response = await fetch(`${apiBase}/health`, { signal: controller.signal }).finally(() => clearTimeout(timeout));
        if (response.ok) { statusListener(''); return; }
      } catch { /* The API host may be asleep. */ }
      await delay(Math.min(1000 * 2 ** attempt, 8000));
    }
    statusListener('');
    throw new Error('Server unavailable. Check the API address and try again.');
  })().finally(() => { wakeInFlight = null; });
  return wakeInFlight;
}

async function send<T>(path: string, token: string, method: string, body?: unknown): Promise<T> {
  const multipart = body instanceof FormData;
  const response = await fetch(`${apiBase}${path}`, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(!multipart && body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body === undefined ? undefined : multipart ? body : JSON.stringify(body)
  });
  if (response.status === 204) return undefined as T;
  const value = await response.json();
  if (!response.ok) {
    if (response.status === 401 && token) unauthorizedListener();
    throw new ApiError(value.error || 'Request failed', response.status);
  }
  return value as T;
}

export async function request<T>(path: string, token = '', method = 'GET', body?: unknown): Promise<T> {
  // Preflight mutations so a sleeping API wakes before a non-idempotent write.
  if (method !== 'GET') await wakeServer();
  try { return await send<T>(path, token, method, body); }
  catch (error) {
    if (method === 'GET' && (!(error instanceof ApiError) || [502, 503, 504].includes(error.status))) {
      await wakeServer();
      return send<T>(path, token, method, body);
    }
    throw error;
  }
}

export const authApi = {
  signIn: (email: string, password: string) => request<AuthResponse>('/auth/login', '', 'POST', { email, password }),
  register: (email: string, password: string) => request<AuthResponse>('/auth/register', '', 'POST', { email, password }),
  me: (token: string) => request<User>('/auth/me', token),
  logout: (token: string) => request<void>('/auth/logout', token, 'POST'),
  requestReset: (email: string) => request<{ message: string }>('/auth/request-reset', '', 'POST', { email }),
  resetPassword: (token: string, password: string) => request<{ message: string }>('/auth/reset-password', '', 'POST', { token, password })
};
