// Accounts: who is signed in, and keeping their trips saved on the server.
//
// Trips still live in the browser (localStorage) so the planner works
// instantly and offline. When someone is signed in, every change is also sent
// to the server a moment later, and signing in on another device brings the
// same trips there. The sign-in itself is a cookie the page can't read
// (HttpOnly), set by server.py.

import type { Trip } from "../types";
import { createStore, useStore } from "../lib/store";
import { getTrips, replaceTrips, watchTrips } from "./trips";

export interface Person {
  id: string;
  name: string;
  email: string;
}

/** undefined = still checking; null = signed out */
const me = createStore<Person | null | undefined>(undefined);
export const usePerson = () => useStore(me);
export const currentPerson = () => me.get();

type SyncState = "idle" | "saving" | "saved" | "offline";
const syncState = createStore<SyncState>("idle");
export const useSyncState = () => useStore(syncState);

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      credentials: "same-origin",
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw Object.assign(new Error("Can't reach Driftwise right now. Check your connection and try again."), { status: 0 });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || "Something went wrong. Please try again."), { status: res.status });
  return data as T;
}

// ---------------------------------------------------------------- signing in

/** On page load: is someone already signed in (from the cookie)? */
export async function checkSession() {
  try {
    const { person } = await call<{ person: Person | null }>("GET", "/api/me");
    me.set(person);
    if (person) await pullTrips();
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
  await pullTrips().catch(() => undefined);
  resolvePrompt(true);
}

/**
 * Sign out. Trips are taken off this device (they're safe in the account), so
 * the next person on a shared computer doesn't see them. If some changes
 * haven't reached the server yet, nothing is removed and an error explains why.
 */
export async function signOut() {
  await flush();
  if (unsaved().length) throw new Error("Some changes haven't been saved to your account yet. Check your connection and try again.");
  await call("POST", "/api/logout", {});
  me.set(null);
  synced.clear();
  replaceTrips([]);
  syncState.set("idle");
}

/** Delete the account and every trip in it (the server checks the password again). */
export async function deleteAccount(password: string) {
  clearTimeout(timer);
  await call("POST", "/api/me/delete", { password });
  me.set(null);
  synced.clear();
  replaceTrips([]);
  syncState.set("idle");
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

/** The version of each trip the server has (by object identity: trips are never mutated in place). */
const synced = new Map<string, Trip>();
let timer = 0;
let running: Promise<void> = Promise.resolve();

const newer = (a: Trip, b: Trip) => (a.updatedAt ?? "") > (b.updatedAt ?? "");
const unsaved = () => getTrips().filter((t) => synced.get(t.id) !== t);

async function pullTrips() {
  const { trips: remote } = await call<{ trips: Trip[] }>("GET", "/api/my/trips");
  const local = getTrips();
  synced.clear();
  const merged = new Map<string, Trip>();
  for (const t of remote) {
    if (!t?.id) continue;
    synced.set(t.id, t);
    merged.set(t.id, t);
  }
  // keep whichever copy was changed last; trips only on this device are uploaded
  for (const t of local) {
    const r = merged.get(t.id);
    if (!r || newer(t, r)) merged.set(t.id, t);
  }
  const list = [...merged.values()].sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
  replaceTrips(list);   // (this also schedules the upload of anything the server doesn't have)
  syncState.set("saved");
}

function schedule(delay = 800) {
  if (!me.get()) return;
  clearTimeout(timer);
  timer = window.setTimeout(() => { running = running.then(push); }, delay);
}

function flush() {
  clearTimeout(timer);
  running = running.then(push);
  return running;
}

async function push() {
  if (!me.get()) return;
  const list = getTrips();
  const ids = new Set(list.map((t) => t.id));
  const changed = list.filter((t) => synced.get(t.id) !== t);
  const removed = [...synced.keys()].filter((id) => !ids.has(id));
  if (!changed.length && !removed.length) return;
  syncState.set("saving");
  try {
    for (const t of changed) {
      await call("PUT", `/api/my/trips/${encodeURIComponent(t.id)}`, t);
      synced.set(t.id, t);
    }
    for (const id of removed) {
      await call("DELETE", `/api/my/trips/${encodeURIComponent(id)}`, {});
      synced.delete(id);
    }
    syncState.set("saved");
  } catch (e) {
    if ((e as { status?: number }).status === 401) {
      // the sign-in ran out: keep everything in the browser and ask again next time
      me.set(null);
      synced.clear();
      syncState.set("idle");
      return;
    }
    syncState.set("offline");
    schedule(15_000);   // try again shortly
  }
}

watchTrips(() => schedule());
window.addEventListener("online", () => schedule(0));
// last chance to save before the tab closes
window.addEventListener("pagehide", () => { if (me.get() && unsaved().length) void flush(); });
