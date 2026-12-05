import type { ApiErrorBody, AuthTokens } from '@mbr/shared';

const BASE = (import.meta.env.VITE_API_URL as string | undefined) ?? '/api/v1';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: ApiErrorBody,
  ) {
    super(body.message);
  }
}

/**
 * Access token lives in memory only. The refresh token is an httpOnly,
 * SameSite=Strict cookie set by the API (`x-auth-mode: cookie`), so no page
 * script can read it (M4 hardening). localStorage only keeps a "there may be
 * a session" hint to skip a pointless refresh call on the login screen.
 */
const HINT_KEY = 'mbr.session';
let accessToken: string | null = null;
let refreshing: Promise<boolean> | null = null;
let onSessionLost: () => void = () => {};

const AUTH_INIT: RequestInit = { credentials: 'include', headers: { 'content-type': 'application/json', 'x-auth-mode': 'cookie' } };

export const session = {
  set(tokens: AuthTokens) {
    accessToken = tokens.accessToken;
    localStorage.setItem(HINT_KEY, '1');
    localStorage.removeItem('mbr.refresh'); // token stored by M1-M3 builds
  },
  clear() {
    accessToken = null;
    localStorage.removeItem(HINT_KEY);
    localStorage.removeItem('mbr.refresh');
  },
  maybeSignedIn: () => localStorage.getItem(HINT_KEY) !== null || localStorage.getItem('mbr.refresh') !== null,
  onLost(fn: () => void) {
    onSessionLost = fn;
  },
};

/** Single-flight refresh: concurrent 401s share one rotation. */
export function refreshSession(): Promise<boolean> {
  refreshing ??= (async () => {
    const res = await fetch(`${BASE}/auth/refresh`, { ...AUTH_INIT, method: 'POST', body: '{}' });
    if (!res.ok) {
      session.clear();
      return false;
    }
    session.set((await res.json()) as AuthTokens);
    return true;
  })().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

export const auth = {
  async login(input: unknown): Promise<void> {
    const res = await fetch(`${BASE}/auth/login`, { ...AUTH_INIT, method: 'POST', body: JSON.stringify(input) });
    const data: unknown = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = data as Partial<ApiErrorBody>;
      throw new ApiError(res.status, {
        statusCode: res.status,
        code: err.code ?? 'CONFLICT',
        message: err.message ?? res.statusText,
        details: err.details,
      });
    }
    session.set(data as AuthTokens);
  },
  async logout(): Promise<void> {
    await fetch(`${BASE}/auth/logout`, { ...AUTH_INIT, method: 'POST', body: '{}' }).catch(() => undefined);
    session.clear();
  },
};

async function request<T>(method: string, path: string, body?: unknown, retry = true, as: 'json' | 'blob' = 'json'): Promise<T> {
  const headers: Record<string, string> = {};
  const form = typeof FormData !== 'undefined' && body instanceof FormData;
  if (body !== undefined && !form) headers['content-type'] = 'application/json';
  if (accessToken) headers.authorization = `Bearer ${accessToken}`;

  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : form ? (body as FormData) : JSON.stringify(body),
  });

  if (res.status === 401 && retry && !path.startsWith('/auth/login')) {
    if (await refreshSession()) return request<T>(method, path, body, false, as);
    onSessionLost();
  }
  if (res.status === 204) return undefined as T;
  if (as === 'blob' && res.ok) return (await res.blob()) as T;

  const data: unknown = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = data as Partial<ApiErrorBody>;
    throw new ApiError(res.status, {
      statusCode: res.status,
      code: err.code ?? 'CONFLICT',
      message: err.message ?? res.statusText,
      details: err.details,
    });
  }
  return data as T;
}

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body ?? {}),
  patch: <T>(path: string, body: unknown) => request<T>('PATCH', path, body),
  put: <T>(path: string, body: unknown) => request<T>('PUT', path, body),
  delete: (path: string) => request<void>('DELETE', path),
  /** multipart/form-data (receipt photos). */
  upload: <T>(path: string, form: FormData, method = 'POST') => request<T>(method, path, form),
  /** Authenticated file download; saves it with the given name. */
  async download(path: string, fileName: string): Promise<void> {
    const blob = await request<Blob>('GET', path, undefined, true, 'blob');
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  },
  /** Authenticated blob (e.g. to preview a receipt photo). */
  blob: (path: string) => request<Blob>('GET', path, undefined, true, 'blob'),
};
