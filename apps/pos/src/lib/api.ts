import type { ApiErrorBody, AuthTokens } from '@mbr/shared';
import { meta } from './db';

const BASE = (import.meta.env.VITE_API_URL as string | undefined) ?? '/api/v1';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: ApiErrorBody,
  ) {
    super(body.message);
  }
}

/** True when the request never reached the server (offline, DNS, timeout). */
export function isNetworkError(err: unknown): boolean {
  return err instanceof TypeError || (err instanceof DOMException && (err.name === 'AbortError' || err.name === 'TimeoutError'));
}

/**
 * Access token in memory; refresh token in IndexedDB so a till that rebooted
 * while offline can resume its session as soon as the network returns.
 */
let accessToken: string | null = null;
let refreshing: Promise<boolean> | null = null;
let onSessionLost: () => void = () => {};

export const session = {
  async set(tokens: AuthTokens) {
    accessToken = tokens.accessToken;
    await meta.set('refreshToken', tokens.refreshToken);
  },
  async clear() {
    accessToken = null;
    await meta.set('refreshToken', null);
  },
  onLost(fn: () => void) {
    onSessionLost = fn;
  },
};

function refresh(): Promise<boolean> {
  refreshing ??= (async () => {
    const refreshToken = await meta.get('refreshToken');
    if (!refreshToken) return false;
    const res = await fetch(`${BASE}/auth/refresh`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      await session.clear();
      return false;
    }
    await session.set((await res.json()) as AuthTokens);
    return true;
  })().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

async function request<T>(method: string, path: string, body?: unknown, retry = true): Promise<T> {
  if (!accessToken && retry && !path.startsWith('/auth/login')) await refresh();
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (accessToken) headers.authorization = `Bearer ${accessToken}`;

  // Tills sit on shaky shop Wi-Fi: fail fast and let the outbox retry later.
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });

  if (res.status === 401 && retry && !path.startsWith('/auth/login')) {
    if (await refresh()) return request<T>(method, path, body, false);
    onSessionLost();
  }
  if (res.status === 204) return undefined as T;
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
};
