// The only file that touches localStorage. Swap these four functions for
// fetch() calls to move the data to a real backend later.

const PREFIX = "driftwise:";

export function readJSON<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function writeJSON<T>(key: string, value: T) {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(value));
  } catch {
    // Storage full or blocked (private mode): the app keeps working in memory
  }
}

/** Small notes for this tab only, gone when it's closed (for example, what to do after coming back from Google) */
export function readSession(key: string): string | null {
  try { return sessionStorage.getItem(PREFIX + key); } catch { return null; }
}

export function writeSession(key: string, value: string | null) {
  try {
    if (value === null) sessionStorage.removeItem(PREFIX + key); else sessionStorage.setItem(PREFIX + key, value);
  } catch {
    /* ignore */
  }
}

export function removeKey(key: string) {
  try {
    localStorage.removeItem(PREFIX + key);
  } catch {
    /* ignore */
  }
}
