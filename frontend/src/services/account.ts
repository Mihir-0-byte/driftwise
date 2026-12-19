// Accounts: who is signed in, and keeping their trips and hearts saved on the server.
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
import { readJSON, readSession, writeJSON, writeSession } from "./storage";
import { createSync, type SyncState } from "./sync";
import { favSync, onFavoritesSignedOut } from "./favorites";
import { setHomeCurrency } from "./money";
import { dismiss, notify } from "./notices";
import { call } from "./http";

export interface Person {
  id: string;
  name: string;
  email: string;
  /** Used for new trips */
  currency?: string | null;
  /** How they can sign in */
  password?: boolean;
  google?: boolean;
}

/** What this copy of the site can do (the server says: it depends on its settings) */
interface Features { google: boolean; reset: boolean; profile: boolean; favorites: boolean }

/** undefined = still checking; null = signed out */
const me = createStore<Person | null | undefined>(undefined);
export const usePerson = () => useStore(me);
export const currentPerson = () => me.get();

const features = createStore<Features>({ google: false, reset: false, profile: false, favorites: false });
export const useFeatures = () => useStore(features);

const syncState = createStore<SyncState>("idle");
export const useSyncState = () => useStore(syncState);

/** Trips the account refused, and why: trip id -> reason */
const problems = createStore<Record<string, string>>({});
export const useTripProblems = () => useStore(problems);

const firstName = (p: Person) => p.name.split(" ")[0];

// ---------------------------------------------------------------- signing in

let checked = false;

/** On page load: is someone already signed in (from the cookie)? If the server
 *  can't be reached, carry on signed out and ask again later: nothing is lost. */
export async function checkSession(wait = 15_000) {
  if (checked) return;
  try {
    const { person, features: can } = await call<{ person: Person | null; features?: Features }>("GET", "/api/me");
    if (checked) return;                        // (signed in by hand meanwhile)
    checked = true;
    if (can) features.set(can);
    const fromGoogle = readSession("google");
    writeSession("google", null);
    if (person) {
      if (fromGoogle) notify({ tone: "good", text: `Welcome, ${firstName(person)}. You're signed in.` });
      await begin(person);
    } else me.set(null);
  } catch {
    if (checked) return;
    if (me.get() === undefined) me.set(null);
    setTimeout(() => void checkSession(Math.min(wait * 2, 300_000)), wait);
  }
}

async function begin(person: Person) {
  checked = true;
  setHomeCurrency(person.currency);
  me.set(person);
  // trips and hearts made on this device before signing in join the account
  await Promise.all([sync.start(person.id), features.get().favorites ? favSync.start(person.id) : null]);
}

/** Creates an account. `confirm` means: they must open the link in their email first. */
export async function signUp(name: string, email: string, password: string): Promise<{ confirm: boolean }> {
  const { person } = await call<{ person: Person | null }>("POST", "/api/signup", { name, email, password });
  if (!person) return { confirm: true };
  await afterSignIn(person, `Welcome to Driftwise, ${firstName(person)}.`);
  return { confirm: false };
}

export async function signIn(email: string, password: string) {
  const { person } = await call<{ person: Person }>("POST", "/api/login", { email, password });
  await afterSignIn(person, `Welcome back, ${firstName(person)}.`);
}

async function afterSignIn(person: Person, hello: string) {
  await begin(person);
  notify({ tone: "good", text: hello });
  resolvePrompt(true);
}

/** Leave for Google's sign-in page; the server brings people back to `next`. */
export function googleSignIn(next: string) {
  writeSession("google", "1");
  location.assign(`/auth/google?next=${encodeURIComponent(next.split(/[?#]/)[0])}`);
}

/** Asks for a "choose a new password" email. The answer is the same whether or not the account exists. */
export async function forgotPassword(email: string) {
  return (await call<{ message: string }>("POST", "/api/password/forgot", { email })).message;
}

export async function updateProfile(change: { name?: string; currency?: string }) {
  const { person } = await call<{ person: Person }>("PUT", "/api/me", change);
  setHomeCurrency(person.currency);
  me.set(person);
}

/**
 * Sign out. Trips are taken off this device (they're safe in the account), so
 * the next person on a shared computer doesn't see them. If some changes
 * haven't reached the server yet, nothing is removed and an error explains why.
 */
export async function signOut() {
  await Promise.all([sync.flush(), favSync.flush()]);
  if (!me.get()) return;                        // (the sign-in had run out already, and the page said so)
  const { trips, deletions } = sync.waiting();
  const refused = trips.find((t) => t.reason);
  if (refused) throw new Error(`"${refused.name}" isn't in your account yet: ${refused.reason}`);
  if (trips.length || deletions) throw new Error("Some changes haven't been saved to your account yet. Check your connection and try again.");
  await call("POST", "/api/logout", {});
  forget();
  notify({ tone: "good", text: "You're signed out. Your trips are safe in your account." });
}

/** Delete the account and everything in it (the server checks it's really them). */
export async function deleteAccount(password: string) {
  await call("POST", "/api/me/delete", { password });
  forget(true);
  notify({ tone: "good", text: "Your account and everything in it has been deleted." });
}

function forget(everything = false) {
  me.set(null);
  setHomeCurrency(null);
  sync.clear(everything);
  favSync.clear(everything);
}

/** The sign-in ran out, or was ended on another device. Everything stays in this browser. */
function ranOut() {
  sync.stop();
  favSync.stop();
  if (!me.get()) return;
  me.set(null);
  notify({ tone: "info", stay: true, text: "You've been signed out. Your trips are still here, and new changes will be saved when you sign in again.", action: { label: "Sign in", to: "/login?mode=signin" } });
}
onFavoritesSignedOut(ranOut);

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

/** Which message says a trip wasn't saved: trip id -> message id */
const told = new Map<string, number>();

const sync = createSync({
  call,
  getTrips,
  setTrips: replaceTrips,
  read: readJSON,
  write: writeJSON,
  newId: uid,
  now: () => new Date().toISOString(),
  onState(state) {
    syncState.set(state);
    const before = problems.get(), now = Object.fromEntries(sync.waiting().trips.filter((t) => t.reason).map((t) => [t.id, t.reason]));
    if (JSON.stringify(before) !== JSON.stringify(now)) problems.set(now);
    for (const t of sync.waiting().trips) {
      if (t.reason && before[t.id] !== t.reason) told.set(t.id, notify({ tone: "problem", stay: true, text: `"${t.name}" is only in this browser, not in your account yet. ${t.reason}` }));
    }
    // once it's solved, the message goes too
    for (const [id, notice] of told) if (!now[id]) { dismiss(notice); told.delete(id); }
  },
  onSignedOut: ranOut,
  onCopy(copy: Trip, originalId, reason) {
    // keep working on your own copy; the account's copy stays under the old name
    if (getActiveTrip() === originalId || getActiveTrip() === null) setActiveTrip(copy.id);
    notify({
      tone: "info",
      stay: true,
      text: reason === "conflict"
        ? `This trip was also changed on another device, so both versions are kept. Yours is now called "${copy.name}".`
        : `This trip was deleted on another device, but you had changes here that weren't saved yet. They're kept as "${copy.name}".`,
      action: { label: "See it", run: () => setActiveTrip(copy.id), to: undefined },
    });
  },
  onKept: (trip) => notify({ tone: "info", stay: true, text: `"${trip.name}" was changed on another device, so it wasn't deleted. Have a look, and delete it again if you still want to.` }),
  later: (run, ms) => window.setTimeout(run, ms),
  cancel: (timer) => clearTimeout(timer),
});

watchTrips(sync.changed);
window.addEventListener("online", () => { sync.online(); favSync.online(); void checkSession(); });
// last chance to save before the tab closes
window.addEventListener("pagehide", sync.leaving);
// coming back to the page after a while: see what changed on other devices
let away = 0;
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") away = Date.now();
  else if (me.get() && away && Date.now() - away > 60_000) { sync.refresh(); favSync.refresh(); }
});
