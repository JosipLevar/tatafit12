import { ProfileId } from '../types/workout';

/**
 * In-memory holder for development local PIN v2 signed session tokens.
 * NEVER persisted to localStorage or sessionStorage so XSS/shared-browser storage
 * cannot exfiltrate long-lived server tokens.
 * In production, Firebase Auth SDK manages short-lived ID tokens automatically via `getIdToken()`.
 */
const memoryProfileTokens = new Map<ProfileId, string>();
let unauthorizedHandler: (() => void) | null = null;

export type FirebaseIdTokenProvider = (forceRefresh?: boolean) => Promise<string | null>;
let firebaseIdTokenProvider: FirebaseIdTokenProvider | null = null;

export function registerFirebaseIdTokenProvider(provider: FirebaseIdTokenProvider | null): void {
  firebaseIdTokenProvider = provider;
}

export function setInMemoryProfileToken(profileId: ProfileId, token: string): void {
  const clean = typeof token === 'string' ? token.trim() : '';
  if (clean) {
    memoryProfileTokens.set(profileId, clean);
  } else {
    memoryProfileTokens.delete(profileId);
  }
}

export function getInMemoryProfileToken(profileId: ProfileId): string {
  return memoryProfileTokens.get(profileId) || '';
}

export function clearInMemoryProfileTokens(): void {
  memoryProfileTokens.clear();
}

export function registerUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

export async function getAuthHeaders(
  profileId: ProfileId = 'joza',
  options?: { forceRefreshFirebaseToken?: boolean }
): Promise<Record<string, string>> {
  const headers: Record<string, string> = {};

  if (firebaseIdTokenProvider) {
    try {
      const idToken = await firebaseIdTokenProvider(Boolean(options?.forceRefreshFirebaseToken));
      if (idToken) {
        headers['Authorization'] = `Bearer ${idToken}`;
        return headers;
      }
    } catch (err) {
      console.warn('Could not obtain Firebase ID token:', err);
    }
  }

  const devToken = getInMemoryProfileToken(profileId);
  if (devToken) {
    headers['x-profile-token'] = devToken;
  }

  return headers;
}

export interface AuthenticatedFetchOptions {
  profileId?: ProfileId;
  notifyOnUnauthorized?: boolean;
}

export async function authenticatedFetch(
  input: RequestInfo | URL,
  init: RequestInit = {},
  options: AuthenticatedFetchOptions = {}
): Promise<Response> {
  const profileId = options.profileId || 'joza';
  const authHeaders = await getAuthHeaders(profileId);
  const mergedHeaders = new Headers(init.headers || {});
  for (const [k, v] of Object.entries(authHeaders)) {
    mergedHeaders.set(k, v);
  }

  let response = await fetch(input, {
    ...init,
    headers: mergedHeaders,
  });

  // If Firebase ID token just expired, force-refresh once and retry
  if (response.status === 401 && firebaseIdTokenProvider) {
    const refreshedHeaders = await getAuthHeaders(profileId, {
      forceRefreshFirebaseToken: true,
    });
    if (refreshedHeaders['Authorization']) {
      const retryHeaders = new Headers(init.headers || {});
      retryHeaders.set('Authorization', refreshedHeaders['Authorization']);
      response = await fetch(input, {
        ...init,
        headers: retryHeaders,
      });
    }
  }

  if (response.status === 401 && options.notifyOnUnauthorized !== false && unauthorizedHandler) {
    unauthorizedHandler();
  }

  return response;
}

export async function refreshProfileSession(profileId: ProfileId = 'joza'): Promise<boolean> {
  const token = getInMemoryProfileToken(profileId);
  if (!token) return false;
  try {
    const res = await fetch('/api/profiles/refresh', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-profile-token': token,
      },
    });
    if (!res.ok) {
      if (res.status === 401) {
        memoryProfileTokens.delete(profileId);
      }
      return false;
    }
    const json = await res.json().catch(() => ({}));
    if (json?.ok && typeof json.token === 'string' && json.token) {
      setInMemoryProfileToken(profileId, json.token);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export async function logoutProfileSession(profileId: ProfileId = 'joza'): Promise<void> {
  const token = getInMemoryProfileToken(profileId);
  clearInMemoryProfileTokens();
  if (!token) return;
  try {
    await fetch('/api/profiles/logout', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-profile-token': token,
      },
    });
  } catch {
    // Best-effort server-side jti revocation
  }
}
