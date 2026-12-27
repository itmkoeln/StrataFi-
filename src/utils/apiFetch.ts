/**
 * StrataFi Controller — Authenticated API Fetch Helper
 *
 * Stores the ML-DSA-87 Bearer session token strictly in JavaScript memory (never in
 * localStorage or sessionStorage) to prevent token theft via browser storage inspection.
 * Automatically injects Authorization: Bearer <token> and dispatches a global
 * `stratafi:auth-required` event whenever the backend responds with HTTP 401.
 */

export const AUTH_REQUIRED_EVENT = 'stratafi:auth-required';

let inMemoryBearerToken = '';

export function setAuthToken(token: string): void {
  inMemoryBearerToken = token.trim();
}

export function getAuthToken(): string {
  return inMemoryBearerToken;
}

export function clearAuthToken(): void {
  inMemoryBearerToken = '';
}

export async function apiFetch(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response> {
  const headers = new Headers(init?.headers ?? undefined);
  if (inMemoryBearerToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${inMemoryBearerToken}`);
  }

  const response = await fetch(input, {
    ...init,
    headers,
  });

  if (response.status === 401 && typeof window !== 'undefined') {
    const urlStr = typeof input === 'string' ? input : input.toString();
    // Do not clear/re-trigger on login attempts themselves
    if (!urlStr.includes('/api/auth/login')) {
      window.dispatchEvent(new CustomEvent(AUTH_REQUIRED_EVENT));
    }
  }

  return response;
}
