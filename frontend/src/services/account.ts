// Accounts: who is signed in, and keeping their trips saved on the server.
//
// Trips still live in the browser (localStorage) so the planner works
// instantly and offline. When someone is signed in, every change is also sent
// to the server a moment later, and signing in on another device brings the
// same trips there. How that stays safe is in sync.ts. The sign-in itself is a
// cookie the page can't read (HttpOnly), set by the server.

import type { Trip } from "../types";
import { createStore, useStore } from "../lib/store";
import { uid } from "../lib/format";
import { getTrips, replaceTrips, setActiveTrip, getActiveTrip, watchTrips } from "./trips";
import { readJSON, writeJSON } from "./storage";
import { createSync, type SyncState } from "./sync";

export interface Person {
  id: string;
  name: string;
  email: string;
}

/** undefined = still checking; null = signed out */
const me = createStore<Person | null | undefined>(undefined);
export const usePerson = () => useStore(me);
export const currentPerson = () => me.get();

const syncState = createStore<SyncState>("idle");
export const useSyncState = () => useStore(syncState);

async function call<T>(method: string, url: string, body?: unknown, version?: string, leaving = false): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      credentials: "same-origin",
      headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(version ? { "X-Trip-Version": version } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
      keepalive: leaving,                       // let it finish after the tab has closed
      signal: AbortSignal.timeout(45_000),      // never wait forever for an answer
    });
  } catch {
    throw Object.assign(new Error("Can't reach Driftwise right now. Check your connection and try again."), { status: 0 });
  }
  const data = await res.json().catch(() => null);
  // (a "fine" that isn't ours, like a hotel wifi sign-in page, must not count as saved)
  if (!data && res.ok) throw Object.assign(new Error("Can't reach Driftwise right now. Check your connection and try again."), { status: 0 });
  if (!res.ok) throw Object.assign(new Error(data?.error || "Something went wrong. Please try again."), { status: res.status, code: data?.code, trip: data?.trip, version: data?.version });
  return data as T;
}

// ---------------------------------------------------------------- signing in

/** On page load: is someone already signed in (from the cookie)? */
export async function checkSession() {
  try {
    const { person } = await call<{ person: Person | null }>("GET", "/api/me");
    me.set(person);
    if (person) await sync.start(person.id);
  } catch {
    me.set(null);   // the server is unreachable: carry on signed out, trips stay in the browser
  }
}

export async function signUp(name: string, email: string, password: string) {
  const { person } = await call<{ person: Person }>("POST", "/api/signup", { name, email, password });
  await afterSignIn(person);
  return person;
}

export async function signIn(email: string, password: string) {
  const { person } = await call<{ person: Person }>("POST", "/api/login", { email, password });
  await afterSignIn(person);
  return person;
}

async function afterSignIn(person: Person) {
  me.set(person);
  // trips made on this device before signing in join the account
  await sync.start(person.id);
  resolvePrompt(true);
}

/**
 * Sign out. Trips are taken off this device (they're safe in the account), so
 * the next person on a shared computer doesn't see them. If some changes
 * haven't reached the server yet, nothing is removed and an error explains why.
 */
export async function signOut() {
  await sync.flush();
  const { trips, deletions } = sync.waiting();
  const refused = trips.find((t) => t.reason);
  if (refused) throw new Error(`"${refused.name}" isn't in your account yet: ${refused.reason}`);
  if (trips.length || deletions) throw new Error("Some changes haven't been saved to your account yet. Check your connection and try again.");
  await call("POST", "/api/logout", {});
  me.set(null);
  sync.clear();
}

/** Delete the account and every trip in it (the server checks the password again). */
export async function deleteAccount(password: string) {
  await call("POST", "/api/me/delete", { password });
  me.set(null);
  sync.clear(true);
}

// ---------------------------------------------------------------- "sign in to continue"

let pending: ((ok: boolean) => void) | null = null;
const prompt = createStore<string | null>(null);
export const useSignInPrompt = () => useStore(prompt);

/** Resolves true once signed in (at once if already), false if the person closes the dialog. */
export function requireSignIn(reason: string): Promise<boolean> {
  if (me.get()) return Promise.resolve(true);
  pending?.(false);
  return new Promise((resolve) => {
    pending = resolve;
    prompt.set(reason);
  });
}

export function resolvePrompt(ok: boolean) {
  const done = pending;
  pending = null;
  prompt.set(null);
  done?.(ok);
}

// ---------------------------------------------------------------- syncing trips

const sync = createSync({
  call: (method, path, body, version, leaving) => call(method, path, body, version, leaving),
  getTrips,
  setTrips: replaceTrips,
  read: readJSON,
  write: writeJSON,
  newId: uid,
  now: () => new Date().toISOString(),
  onState: (s) => syncState.set(s),
  onSignedOut: () => me.set(null),
  // keep working on your own copy; the account's copy stays under the old name
  onCopy: (copy: Trip, originalId) => { if (getActiveTrip() === originalId || getActiveTrip() === null) setActiveTrip(copy.id); },
  later: (run, ms) => window.setTimeout(run, ms),
  cancel: (timer) => clearTimeout(timer),
});

watchTrips(sync.changed);
window.addEventListener("online", sync.online);
// last chance to save before the tab closes
window.addEventListener("pagehide", sync.leaving);
