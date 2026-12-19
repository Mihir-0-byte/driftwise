// Keeping the trips in this browser and the trips in the account the same,
// without ever losing anyone's work. (No page code here, so it can be tested on
// its own: frontend/tests/sync.test.ts.)
//
// Every trip in the account has a version number. Each trip here remembers, in
// `trip.sync`, which version it came from, so:
//   - a save says "I started from version 3, made by save abc". If the account
//     has moved on, the server changes nothing and sends its copy back. We then keep BOTH: the
//     account's copy stays as it is, and ours becomes a second, labelled trip.
//   - a trip that came from the account but isn't there any more was deleted on
//     another device, so it's removed here instead of being uploaded again.
//   - every save has an id, noted here BEFORE it's sent. If the answer gets lost
//     and the account's copy turns out to carry one of our ids, the save worked:
//     that's not a conflict.
//
// The original accounts (people.py) have no versions. With those, the newest copy
// wins, as it always did.

import type { Trip, TripSync } from "../types";

export type SyncState = "idle" | "saving" | "saved" | "offline" | "problem";
export type CopyReason = "conflict" | "deleted";
type Mark = Pick<TripSync, "v" | "base" | "sent">;
type Trash = Record<string, Record<string, Mark>>;   // person -> trip id -> what we knew when it was deleted here
type Held = Record<string, Trip[]>;                  // person -> their trips, while someone else is signed in

export interface SyncError { status?: number; code?: string; message?: string; trip?: Trip; version?: number }

export interface SyncDeps {
  /** Talk to the server. Rejects with a SyncError; status 0 means no answer arrived. */
  call(method: string, path: string, body?: unknown, version?: string, leaving?: boolean): Promise<{ trips?: Trip[]; versions?: Record<string, number>; version?: number }>;
  getTrips(): Trip[];
  setTrips(list: Trip[]): void;
  read<T>(key: string, fallback: T): T;
  write<T>(key: string, value: T): void;
  newId(): string;
  now(): string;
  onState(state: SyncState): void;
  onSignedOut(): void;
  /** A second copy was made so that nothing is lost. */
  onCopy(copy: Trip, originalId: string, reason: CopyReason): void;
  /** A deletion wasn't done, because the trip was changed on another device meanwhile. */
  onKept(trip: Trip): void;
  later(run: () => void, ms: number): number;
  cancel(timer: number): void;
}

const LABEL: Record<CopyReason, string> = { conflict: " (conflicting copy)", deleted: " (restored copy)" };
const FIRST_RETRY = 15_000, LONGEST_RETRY = 300_000, LEAVING_BYTES = 60_000;
const stamp = (t: Trip) => t.updatedAt ?? "";

/** The trip as the server keeps it: without our own notes about syncing. */
function plain(t: Trip): Trip {
  const { sync: _, ...rest } = t;
  return rest;
}

/** Text that's equal when two copies hold the same plan, whatever order the database put the keys in. */
function contents(t: Trip) {
  const { updatedAt: _u, saveId: _s, ...rest } = plain(t);
  return JSON.stringify(rest, (_k, v) =>
    v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v);
}

export function createSync(d: SyncDeps) {
  let owner: string | null = null;
  let versioned = false;
  let pulled = false;
  let quiet = false;
  let timer = 0;
  let retry = FIRST_RETRY;
  let running: Promise<void> = Promise.resolve();
  let before = new Map(d.getTrips().map((t) => [t.id, t]));
  /** Trips the server will keep refusing until they change, and why */
  const refused = new Map<string, { at: string; code?: string; message: string }>();
  const tries = new Map<string, number>();

  // ---------------------------------------------------------------- small helpers

  const find = (id: string) => d.getTrips().find((t) => t.id === id);
  const dirty = (t: Trip) => !(t.sync && t.sync.owner === owner && t.sync.at === stamp(t));
  const accept = (r: Trip, v: number | null): Trip => ({ ...plain(r), sync: { owner: owner!, v, base: r.saveId ?? "", at: stamp(r), sent: [] } });
  const oursIn = (mark: Mark | undefined, r: Trip) => (r.saveId ? mark?.sent.find((s) => s.id === r.saveId) : undefined);
  /** Is this exactly the copy we started from? (A trip that was deleted and made again can have the same number.) */
  const isBase = (mark: Mark | undefined, r: Trip, v: number | null) => !!mark?.v && mark.v === v && (mark.base ?? "") === (r.saveId ?? "");
  const trash = () => d.read<Trash>("trash", {})[owner!] ?? {};

  /** Change the list ourselves: not an edit by the person, so nothing to notice or schedule. */
  function put(list: Trip[]) {
    quiet = true;
    try { d.setTrips(list); } finally { quiet = false; }
    before = new Map(list.map((t) => [t.id, t]));
  }
  const patch = (id: string, change: (t: Trip) => Trip) => put(d.getTrips().map((t) => (t.id === id ? change(t) : t)));

  function setTrash(who: string, id: string, mark: Mark | null) {
    const all = { ...d.read<Trash>("trash", {}) };
    const theirs = { ...all[who] };
    if (mark) theirs[id] = mark; else delete theirs[id];
    if (Object.keys(theirs).length) all[who] = theirs; else delete all[who];
    d.write("trash", all);
  }

  function copyOf(t: Trip, reason: CopyReason): Trip {
    const name = Object.values(LABEL).reduce((n, l) => (n.endsWith(l) ? n.slice(0, -l.length) : n), t.name);
    const { saveId: _, ...rest } = plain(t);
    return { ...rest, id: d.newId(), name: name.slice(0, 120 - LABEL[reason].length) + LABEL[reason], copyOf: t.id, copyWhy: reason, updatedAt: d.now() };
  }

  /** Our copy becomes a second trip; the account's copy (if there still is one) takes its old place. */
  function split(mine: Trip, theirs: Trip | null, reason: CopyReason) {
    const copy = copyOf(mine, reason);
    put(d.getTrips().flatMap((t) => (t.id === mine.id ? (theirs ? [copy, theirs] : [copy]) : [t])));
    d.onCopy(copy, mine.id, reason);
  }

  // ---------------------------------------------------------------- noticing changes

  /** Call after every change to the list. */
  function changed() {
    if (quiet) return;
    const list = d.getTrips();
    const ids = new Set(list.map((t) => t.id));
    for (const [id, t] of before) {
      // deleted by the person: remember it, even if the page closes before the server hears
      if (!ids.has(id) && t.sync && (t.sync.v !== 0 || t.sync.sent.length)) setTrash(t.sync.owner, id, { v: t.sync.v, base: t.sync.base, sent: t.sync.sent });
    }
    before = new Map(list.map((t) => [t.id, t]));
    schedule(800);
  }

  function schedule(ms: number) {
    if (!owner) return;
    d.cancel(timer);
    timer = d.later(() => { void flush(); }, ms);
  }

  /** Do everything there is to do now. Never rejects. */
  function flush() {
    d.cancel(timer);
    running = running.then(work);
    return running;
  }

  // ---------------------------------------------------------------- getting the account's trips

  async function pull() {
    const me = owner!;
    const answer = await d.call("GET", "/api/my/trips");
    if (owner !== me) return;
    if (!Array.isArray(answer.trips)) throw { status: 503 } satisfies SyncError;
    const versions = answer.versions;
    versioned = !!versions;
    const remote = new Map<string, [Trip, number | null]>();
    for (const r of answer.trips) {
      if (!r?.id) continue;
      const v = versions ? versions[r.id] : null;
      // (an incomplete answer must never look like "deleted on another device")
      if (v === undefined) throw { status: 503 } satisfies SyncError;
      remote.set(r.id, [r, v]);
    }
    if (versions && Object.keys(versions).some((id) => !remote.has(id))) throw { status: 503 } satisfies SyncError;

    const list: Trip[] = [], copies: [Trip, string, CopyReason][] = [];
    const keepBoth = (mine: Trip, reason: CopyReason) => {
      const copy = copyOf(mine, reason);
      list.push(copy);
      copies.push([copy, mine.id, reason]);
    };
    const local = new Set<string>();
    for (const l of d.getTrips()) {
      local.add(l.id);
      const mark = l.sync;
      const known = typeof mark?.v === "number" && mark.v > 0;
      const found = remote.get(l.id);
      if (!found) {
        if (versioned && known) { if (dirty(l)) keepBoth(l, "deleted"); }   // deleted elsewhere; unsaved work is kept
        else list.push(l);                                                  // never reached the account: upload it
        continue;
      }
      const [r, v] = found;
      if (!versioned) {
        list.push(stamp(l) > stamp(r) ? { ...l, sync: { owner: me, v: null, at: null, sent: [] } } : accept(r, null));
        continue;
      }
      const ours = oursIn(mark, r), same = isBase(mark, r, v);
      if (known && !dirty(l)) list.push(same ? l : accept(r, v));
      else if (same) list.push(l);
      else if (ours) list.push({ ...l, sync: { owner: me, v, base: ours.id, at: ours.at, sent: [] } });
      else if (contents(l) === contents(r)) list.push(accept(r, v));
      else { list.push(accept(r, v)); keepBoth(l, "conflict"); }
    }
    const bin = trash(), kept: Trip[] = [];
    for (const [id, [r, v]] of remote) {
      if (local.has(id)) continue;
      const mark = bin[id];
      if (mark && (!versioned || isBase(mark, r, v) || oursIn(mark, r))) setTrash(me, id, { v, base: r.saveId ?? "", sent: [] });   // still to be deleted
      else { if (mark) { setTrash(me, id, null); kept.push(r); } list.push(accept(r, v)); }      // changed elsewhere since: keep it
    }
    for (const id of Object.keys(bin)) if (!remote.has(id)) setTrash(me, id, null);
    put(list.sort((a, b) => stamp(b).localeCompare(stamp(a))));
    copies.forEach((c) => d.onCopy(...c));
    kept.forEach(d.onKept);
    pulled = true;
  }

  // ---------------------------------------------------------------- sending ours

  const versionFor = (mark: Mark) => (versioned ? (mark.v ? `${mark.v}/${mark.base ?? ""}` : "new") : undefined);

  /** Note the save's id in the trip, then hand back what to send. */
  function prepare(id: string) {
    const t = find(id)!;
    const mark: TripSync = t.sync?.owner === owner ? t.sync! : { owner: owner!, v: versioned ? 0 : null, at: null, sent: [] };
    const last = mark.sent.at(-1);
    const save = last?.at === stamp(t) ? last : { id: d.newId(), at: stamp(t) };
    patch(id, (x) => ({ ...x, sync: { ...mark, sent: [...mark.sent.filter((s) => s !== last || s !== save), save].slice(-20) } }));
    return { body: { ...plain(t), saveId: save.id }, version: versionFor(mark), at: save.at, saveId: save.id };
  }

  async function save(id: string, again = 0): Promise<void> {
    const me = owner;
    const { body, version, at, saveId } = prepare(id);
    try {
      const answer = await d.call("PUT", `/api/my/trips/${encodeURIComponent(id)}`, body, version);
      if (owner !== me) return;
      if (versioned && !answer.version) throw { status: 503 } satisfies SyncError;
      const v = versioned ? answer.version! : null;
      if (find(id)) patch(id, (t) => ({ ...t, sync: { owner: me!, v, base: saveId, at, sent: [] } }));
      else if (trash()[id]) setTrash(me!, id, { v, base: saveId, sent: [] });     // deleted here while it was being saved
    } catch (e) {
      if (owner !== me) return;
      const err = e as SyncError;
      const mine = find(id);
      if (versioned && err.status === 409 && err.trip && err.version) {
        if (!mine) return;
        const ours = oursIn(mine.sync, err.trip);
        if (ours) {                                                 // an earlier save of ours did work
          patch(id, (t) => ({ ...t, sync: { owner: me!, v: err.version!, base: ours.id, at: ours.at, sent: [] } }));
          if (dirty(find(id)!) && again < 3) return save(id, again + 1);
        } else if (contents(mine) === contents(err.trip)) {
          patch(id, () => accept(err.trip!, err.version!));
        } else split(mine, accept(err.trip, err.version), "conflict");
        return;
      }
      if (versioned && err.status === 410) {
        if (mine) split(mine, null, "deleted");
        return;
      }
      throw e;
    }
  }

  async function remove(id: string, again = 0): Promise<void> {
    const me = owner;
    const mark = trash()[id];
    if (!mark) return;
    try {
      await d.call("DELETE", `/api/my/trips/${encodeURIComponent(id)}`, {}, versionFor(mark));
      if (owner === me) setTrash(me!, id, null);
      for (const [k, r] of refused) if (r.code === "trip_limit") refused.delete(k);   // there's room again
    } catch (e) {
      const err = e as SyncError;
      if (owner !== me) return;
      if (!(versioned && err.status === 409 && err.trip && err.version)) throw e;
      if (oursIn(mark, err.trip) && again < 3) {
        setTrash(me!, id, { v: err.version, base: err.trip.saveId ?? "", sent: [] });
        return remove(id, again + 1);
      }
      setTrash(me!, id, null);                                      // changed on another device since: keep it
      if (!find(id)) put([accept(err.trip, err.version), ...d.getTrips()]);
      d.onKept(err.trip);
    }
  }

  async function work() {
    if (!owner) return;
    const me = owner;
    let unfinished = false, noAnswer = 0;
    /** One job. A failure never stops the other jobs, except when there's no point in trying them. */
    const attempt = async (key: string, job: () => Promise<void>, at?: string) => {
      try {
        await job();
        noAnswer = 0;
        tries.delete(key);
        return true;
      } catch (e) {
        const err = e as SyncError;
        if (owner !== me) return false;
        if (err.status === 401) {
          // the sign-in ran out: keep everything here and carry on after the next sign-in
          stop();
          d.onSignedOut();
          return false;
        }
        const s = err.status ?? 0;
        if (at !== undefined && s >= 400 && s < 500 && ![408, 425, 429].includes(s)) {
          refused.set(key, { at, code: err.code, message: err.message ?? "" });   // trying again can't help until it changes
          return true;
        }
        unfinished = true;
        tries.set(key, (tries.get(key) ?? 0) + 1);
        return s === 429 ? false : s !== 0 || ++noAnswer < 2;
      }
    };
    const toSave = () => d.getTrips().filter((t) => dirty(t) && refused.get(t.id)?.at !== stamp(t));

    if (!pulled) {
      d.onState("saving");
      if (!(await attempt("pull", pull)) || !pulled) {
        if (owner === me) pause();
        return;
      }
    }
    const jobs: [string, () => Promise<void>, string][] = [
      ...Object.keys(trash()).map((id): [string, () => Promise<void>, string] => [id, () => remove(id), "deleted"]),
      ...toSave().map((t): [string, () => Promise<void>, string] => [t.id, async () => {
        const now = find(t.id);
        if (now && dirty(now)) await save(t.id);
      }, stamp(t)]),
    ].filter(([id, , at]) => refused.get(id)?.at !== at) as [string, () => Promise<void>, string][];
    // trips that failed before go last, so they can't hold up the others
    jobs.sort((a, b) => (tries.get(a[0]) ?? 0) - (tries.get(b[0]) ?? 0));
    if (jobs.length) d.onState("saving");
    for (const [id, job, at] of jobs) {
      const goOn = await attempt(id, job, at);
      if (owner !== me) return;
      if (!goOn) { unfinished = true; break; }
    }
    if (unfinished) return pause();
    retry = FIRST_RETRY;
    if (toSave().length) schedule(800);                             // edited meanwhile, or a new copy to upload
    d.onState(unsaved().some((t) => refused.get(t.id)?.at === stamp(t)) ? "problem" : "saved");
  }

  /** Something didn't work: try again later, waiting longer each time. */
  function pause() {
    d.onState("offline");
    schedule(retry);
    retry = Math.min(retry * 2, LONGEST_RETRY);
  }

  function stop() {
    d.cancel(timer);
    owner = null;
    pulled = false;
    retry = FIRST_RETRY;
    refused.clear();
    tries.clear();
    d.onState("idle");
  }

  const unsaved = () => (owner ? d.getTrips().filter(dirty) : []);

  return {
    changed,
    flush,
    stop,
    /** Someone signed in. Trips belonging to another person are put aside, never shown or uploaded. */
    start(person: string) {
      stop();
      owner = person;
      const held = { ...d.read<Held>("held", {}) };
      const mine: Trip[] = [];
      for (const t of d.getTrips()) {
        const who = t.sync?.owner;
        if (who && who !== person) held[who] = [...(held[who] ?? []).filter((h) => h.id !== t.id), t];
        else mine.push(t);
      }
      const back = (held[person] ?? []).filter((h) => !mine.some((t) => t.id === h.id));
      const rest = { ...held };
      delete rest[person];
      d.write("held", { ...rest, ...(back.length ? { [person]: back } : {}) });   // (saved before the list changes)
      put([...mine, ...back]);
      d.write("held", rest);
      return flush();
    },
    online() { retry = FIRST_RETRY; schedule(0); },
    /** See what changed on other devices. */
    refresh() { if (owner) { pulled = false; schedule(0); } },
    /** What still isn't in the account, with the reason if the server refused it. */
    waiting() {
      const trips = unsaved().map((t) => ({ id: t.id, name: t.name, reason: refused.get(t.id)?.at === stamp(t) ? refused.get(t.id)!.message : "" }));
      return { trips, deletions: owner ? Object.keys(trash()).length : 0 };
    },
    /** Take every trip off this device (after signing out or deleting the account). */
    clear(everything = false) {
      if (everything && owner) for (const id of Object.keys(trash())) setTrash(owner, id, null);
      stop();
      put([]);
    },
    /** The tab is closing: send what we can without waiting for answers. */
    leaving() {
      if (!owner || !pulled) return;
      let room = LEAVING_BYTES;
      for (const t of unsaved()) {
        if (refused.get(t.id)?.at === stamp(t)) continue;
        const size = new Blob([JSON.stringify(plain(t))]).size + 200;
        if (size > room) continue;
        room -= size;
        const { body, version } = prepare(t.id);
        d.call("PUT", `/api/my/trips/${encodeURIComponent(t.id)}`, body, version, true).catch(() => undefined);
      }
    },
  };
}
