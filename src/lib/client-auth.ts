const SESSION_TOKEN_KEY = 'moveshopify.authToken';

let memoryAuthToken: string | null = null;

function readSupabaseTokenFromStorage(
  storage: Storage | undefined,
): string | null {
  if (!storage) return null;
  try {
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (!key?.startsWith('sb-') || !key.endsWith('-auth-token')) continue;
      const raw = storage.getItem(key);
      if (!raw) continue;
      try {
        const parsed = JSON.parse(raw) as {
          access_token?: string;
          currentSession?: { access_token?: string };
        };
        const token =
          parsed.access_token ?? parsed.currentSession?.access_token;
        if (token) return token;
      } catch {
        // Ignore unrelated storage entries.
      }
    }
  } catch {
    // Storage access can be blocked in restricted browser contexts.
  }
  return null;
}

export function setAuthToken(
  token: string | null,
  options: { persistInSession?: boolean } = {},
): void {
  const normalized = token?.trim() || null;
  memoryAuthToken = normalized;

  if (typeof window === 'undefined') return;
  try {
    if (normalized && options.persistInSession) {
      window.sessionStorage.setItem(SESSION_TOKEN_KEY, normalized);
    } else {
      window.sessionStorage.removeItem(SESSION_TOKEN_KEY);
    }
  } catch {
    // Ignore storage errors and keep the token in memory only.
  }
}

export function clearAuthToken(): void {
  setAuthToken(null);
}

export function readAuthToken(): string | null {
  if (memoryAuthToken) return memoryAuthToken;
  if (typeof window === 'undefined') return null;

  try {
    const sessionToken = window.sessionStorage
      .getItem(SESSION_TOKEN_KEY)
      ?.trim();
    if (sessionToken) return sessionToken;
  } catch {
    // Ignore restricted sessionStorage access.
  }

  const supabaseSessionToken = readSupabaseTokenFromStorage(
    window.sessionStorage,
  );
  if (supabaseSessionToken) return supabaseSessionToken;

  return readSupabaseTokenFromStorage(window.localStorage);
}

export function authHeaders(): HeadersInit | null {
  const token = readAuthToken();
  return token ? { Authorization: `Bearer ${token}` } : null;
}

export function authFetchOptions(extraHeaders?: HeadersInit): RequestInit {
  const headers = new Headers(extraHeaders);
  const token = readAuthToken();
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  return {
    credentials: 'same-origin',
    headers,
  };
}
