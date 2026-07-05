/**
 * Typed admin API client. The access token lives in memory only (never localStorage — XSS hygiene); the
 * refresh token is an httpOnly cookie the browser sends automatically. On a 401 the client transparently
 * calls /auth/refresh once and retries, so short-lived access tokens are invisible to the UI.
 */
import type { LoginResponse } from '@budget/shared/admin';

const BASE = '/admin/api/v1';

let accessToken: string | null = null;
export const setAccessToken = (t: string | null): void => {
  accessToken = t;
};
export const getAccessToken = (): string | null => accessToken;

export class ApiError extends Error {
  constructor(
    public status: number,
    public title: string,
    public detail?: string,
  ) {
    super(detail ?? title);
  }
}

async function refresh(): Promise<boolean> {
  const res = await fetch(`${BASE}/auth/refresh`, { method: 'POST', credentials: 'include' });
  if (!res.ok) return false;
  const data = (await res.json()) as LoginResponse;
  accessToken = data.accessToken;
  return true;
}

interface RequestOpts {
  query?: Record<string, string | number | undefined>;
  body?: unknown;
}

function buildUrl(path: string, query?: RequestOpts['query']): string {
  const url = new URL(BASE + path, window.location.origin);
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
    }
  }
  return url.pathname + url.search;
}

async function raw(method: string, path: string, opts: RequestOpts = {}): Promise<Response> {
  const headers: Record<string, string> = {};
  if (accessToken) headers.authorization = `Bearer ${accessToken}`;
  if (opts.body !== undefined) headers['content-type'] = 'application/json';

  const fire = (): Promise<Response> =>
    fetch(buildUrl(path, opts.query), {
      method,
      credentials: 'include',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });

  let res = await fire();
  if (res.status === 401 && !path.startsWith('/auth/')) {
    if (await refresh()) {
      headers.authorization = `Bearer ${accessToken}`;
      res = await fire();
    }
  }
  if (!res.ok) {
    let title = res.statusText;
    let detail: string | undefined;
    try {
      const problem = await res.json();
      title = problem.title ?? title;
      detail = problem.detail;
    } catch {
      /* non-json error body */
    }
    throw new ApiError(res.status, title, detail);
  }
  return res;
}

async function json<T>(method: string, path: string, opts?: RequestOpts): Promise<T> {
  const res = await raw(method, path, opts);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export const api = {
  get: <T>(path: string, query?: RequestOpts['query']): Promise<T> => json<T>('GET', path, { query }),
  post: <T>(path: string, body?: unknown): Promise<T> => json<T>('POST', path, { body }),

  async login(email: string, password: string, totp: string): Promise<LoginResponse> {
    const res = await raw('POST', '/auth/login', { body: { email, password, totp } });
    const data = (await res.json()) as LoginResponse;
    accessToken = data.accessToken;
    return data;
  },

  async me(): Promise<LoginResponse['admin']> {
    return json<LoginResponse['admin']>('GET', '/auth/me');
  },

  async bootstrap(): Promise<LoginResponse['admin'] | null> {
    // On app load, try to resume a session via the refresh cookie.
    if (!(await refresh())) return null;
    try {
      return await this.me();
    } catch {
      return null;
    }
  },

  async logout(): Promise<void> {
    await raw('POST', '/auth/logout').catch(() => undefined);
    accessToken = null;
  },

  /** Trigger a CSV download for a chat's transactions. */
  async downloadCsv(path: string, filename: string): Promise<void> {
    const res = await raw('GET', path);
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  },
};
