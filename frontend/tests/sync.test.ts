// Tests for src/services/sync.ts: several "devices" sharing one account, with a
// pretend server that answers exactly like trips.py, and a network that loses
// requests and answers. Run in frontend/:   npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { createSync, type SyncError } from "../src/services/sync.ts";
import type { Trip } from "../src/types.ts";

let ids = 0, clock = Date.parse("2026-12-20T00:00:00Z");
const newId = () => `id${++ids}`;
const now = () => new Date((clock += 7)).toISOString();
const copy = <T>(x: T): T => JSON.parse(JSON.stringify(x));
/** jsonb gives the keys back in another order */
const reorder = (x: unknown): unknown => Array.isArray(x) ? x.map(reorder)
  : x && typeof x === "object" ? Object.fromEntries(Object.entries(x).reverse().map(([k, v]) => [k, reorder(v)])) : x;

type Fault = "lost request" | "lost answer" | number | null;

class Server {
  trips = new Map<string, Map<string, { v: number; data: Trip }>>();
  limit = 200;
  versioned = true;
  log: string[] = [];
  account(who: string) { if (!this.trips.has(who)) this.trips.set(who, new Map()); return this.trips.get(who)!; }
  handle(who: string, method: string, path: string, body: Trip | undefined, version?: string) {
    const mine = this.account(who), id = decodeURIComponent(path.split("/")[4] ?? "");
    this.log.push(`${method} ${id} ${version ?? "-"}`);
    if (method === "GET") {
      const all = [...mine.values()];
      return { trips: all.map((r) => reorder(copy(r.data)) as Trip), ...(this.versioned ? { versions: Object.fromEntries(all.map((r) => [r.data.id, r.v])) } : {}) };
    }
    const have = mine.get(id), is = have && `${have.v}/${have.data.saveId ?? ""}`;
    const conflict = () => { throw { status: 409, code: "conflict", trip: reorder(copy(have!.data)) as Trip, version: have!.v } satisfies SyncError; };
    if (!this.versioned) {
      assert.equal(version, undefined);
      if (method === "DELETE") mine.delete(id); else mine.set(id, { v: 1, data: copy(body!) });
      return {};
    }
    assert.match(version ?? "", /^(new|[1-9]\d*\/\w*)$/, "every save must name its version");
    if (method === "DELETE") {
      if (have && is !== version) conflict();
      mine.delete(id);
      return {};
    }
    assert.ok(!("sync" in body!), "our own notes must not be sent");
    if (have && is === version) { have.v++; have.data = copy(body!); return { version: have.v }; }
    if (!have && version === "new") {
      if (mine.size >= this.limit) throw { status: 422, code: "trip_limit", message: "You can keep up to 200 trips." } satisfies SyncError;
      mine.set(id, { v: 1, data: copy(body!) });
      return { version: 1 };
    }
    if (have) { if (have.data.saveId === body!.saveId) return { version: have.v }; conflict(); }
    throw { status: 410, code: "deleted" } satisfies SyncError;
  }
}

class Device {
  storage: Record<string, string> = {};
  trips: Trip[] = [];
  state = ""; copies: string[] = []; kept: string[] = []; signedOut = 0;
  timers = new Map<number, () => void>(); lastWait = 0;
  fault: (method: string, path: string) => Fault = () => null;
  during: (() => void) | null = null;        // something that happens while a request is on its way
  engine!: ReturnType<typeof createSync>;
  server: Server; who = "asha";
  constructor(server: Server) { this.server = server; this.load(); }
  /** Opening (or reloading) the page: only what was stored survives */
  load() {
    this.trips = JSON.parse(this.storage.trips ?? "[]");
    this.timers.clear();
    let t = 0;
    const alive = { on: true };
    if (this.alive) this.alive.on = false;
    this.alive = alive;
    this.engine = createSync({
      call: async (method, path, body, version) => {
        const who = this.who, sent = body && copy(body) as Trip;
        await null;
        const fault = this.fault(method, path);
        if (fault === "lost request") throw { status: 0 } satisfies SyncError;
        if (typeof fault === "number") throw { status: fault, message: "no" } satisfies SyncError;
        let answer, error;
        try { answer = this.server.handle(who, method, path, sent as Trip, version); } catch (e) { if (e instanceof assert.AssertionError) throw e; error = e; }
        const during = this.during; this.during = null; during?.();
        await null;
        if (!alive.on) return new Promise(() => undefined);      // the page that asked has gone
        if (fault === "lost answer") throw { status: 0 } satisfies SyncError;
        if (error) throw error;
        return answer!;
      },
      getTrips: () => this.trips,
      setTrips: (l) => this.store(l),
      read: (k, f) => (this.storage[k] ? JSON.parse(this.storage[k]) : f),
      write: (k, v) => { this.storage[k] = JSON.stringify(v); },
      newId, now,
      onState: (s) => { this.state = s; },
      onSignedOut: () => { this.signedOut++; },
      onCopy: (c, from, why) => { this.copies.push(`${why} ${from} ${c.name}`); },
      onKept: (t) => { this.kept.push(t.name); },
      later: (run, ms) => { this.lastWait = ms; this.timers.set(++t, run); return t; },
      cancel: (n) => { this.timers.delete(n); },
    });
  }
  alive?: { on: boolean };
  store(l: Trip[]) { this.trips = l; this.storage.trips = JSON.stringify(l); }
  change(l: Trip[]) { this.store(l); this.engine.changed(); }
  signIn(who = this.who) { this.who = who; return this.engine.start(who); }
  create(name: string, id = newId()) {
    this.change([{ id, name, destination: "Porto", preferences: [], days: [], expenses: [], createdAt: now(), updatedAt: now() } as unknown as Trip, ...this.trips]);
    return id;
  }
  edit(id: string, mark: string) { this.change(this.trips.map((t) => (t.id === id ? { ...t, preferences: [...t.preferences, mark], updatedAt: now() } : t))); }
  rename(id: string, name: string) { this.change(this.trips.map((t) => (t.id === id ? { ...t, name, updatedAt: now() } : t))); }
  remove(id: string) { this.change(this.trips.filter((t) => t.id !== id)); }
  get names() { return this.trips.map((t) => t.name).sort(); }
  trip(id: string) { return this.trips.find((t) => t.id === id)!; }
}
const failing = (...faults: [string, Fault][]) => (method: string): Fault => {
  const i = faults.findIndex(([m]) => m === method);
  return i < 0 ? null : faults.splice(i, 1)[0][1];
};
const marks = (s: Server, who = "asha") => [...s.account(who).values()].flatMap((r) => r.data.preferences).sort();

async function two() {
  const server = new Server(), a = new Device(server), b = new Device(server);
  await a.signIn();
  const id = a.create("Porto");
  await a.engine.flush();
  await b.signIn();
  assert.deepEqual(b.names, ["Porto"]);
  return { server, a, b, id };
}

test("trips reach the other device, and saves go up one version at a time", async () => {
  const { server, a, b, id } = await two();
  b.edit(id, "b1"); await b.engine.flush();
  a.load(); await a.signIn();
  assert.deepEqual(a.trip(id).preferences, ["b1"]);
  a.edit(id, "a1"); await a.engine.flush();
  assert.equal(server.account("asha").get(id)!.v, 3);
  assert.deepEqual([a.copies, b.copies, a.state], [[], [], "saved"]);
});

test("a conflict keeps both copies, clearly labelled", async () => {
  const { server, a, b, id } = await two();
  a.edit(id, "from A"); b.edit(id, "from B");
  await a.engine.flush(); await b.engine.flush(); await b.engine.flush();
  assert.deepEqual(b.names, ["Porto", "Porto (conflicting copy)"]);
  assert.deepEqual(b.trip(id).preferences, ["from A"], "the account's copy keeps its place");
  const second = b.trips.find((t) => t.id !== id)!;
  assert.deepEqual([second.preferences, second.copyOf], [["from B"], id]);
  assert.equal(second.copyWhy, "conflict");
  assert.deepEqual(marks(server), ["from A", "from B"]);
  assert.deepEqual(b.copies, [`conflict ${id} Porto (conflicting copy)`]);
  a.load(); await a.signIn();
  assert.deepEqual(a.names, b.names);
});

test("a conflict found when opening the page keeps both too", async () => {
  const { server, a, b, id } = await two();
  a.edit(id, "from A"); await a.engine.flush();
  b.edit(id, "from B"); b.load(); await b.signIn();
  assert.deepEqual(b.names, ["Porto", "Porto (conflicting copy)"]);
  assert.deepEqual(marks(server), ["from A", "from B"]);
});

test("a copy of a copy isn't labelled twice, and long names fit", async () => {
  const { a, b, id } = await two();
  a.rename(id, "x".repeat(120) ); await a.engine.flush(); b.load(); await b.signIn();
  a.rename(id, "y".repeat(120)); b.rename(id, "z".repeat(99) + " (conflicting copy)");
  await a.engine.flush(); await b.engine.flush();
  const name = b.trips.find((t) => t.id !== id)!.name;
  assert.equal(name, "z".repeat(99) + " (conflicting copy)");
});

test("the same change on both devices isn't a conflict", async () => {
  const { a, b, id } = await two();
  a.rename(id, "Lisbon"); b.rename(id, "Lisbon");
  await a.engine.flush(); await b.engine.flush();
  assert.deepEqual([b.names, b.copies], [["Lisbon"], []]);
});

for (const [what, reload] of [["", false], [", even after closing the page", true]] as const) {
  test(`a lost answer isn't a conflict${what}`, async () => {
    const { server, a, id } = await two();
    a.fault = failing(["PUT", "lost answer"]);
    a.edit(id, "one"); await a.engine.flush();
    assert.equal(a.state, "offline");
    a.edit(id, "two");                         // and the person carried on working
    if (reload) { a.load(); await a.signIn(); } else await a.engine.flush();
    assert.deepEqual([a.copies, a.names, a.state], [[], ["Porto"], "saved"]);
    assert.deepEqual(marks(server), ["one", "two"]);
  });
  test(`a lost answer to a new trip doesn't make a second one${what}`, async () => {
    const server = new Server(), a = new Device(server);
    await a.signIn();
    a.fault = failing(["PUT", "lost answer"], ["PUT", "lost answer"]);
    const id = a.create("Rome"); await a.engine.flush();
    a.edit(id, "more"); await a.engine.flush();
    if (reload) { a.load(); await a.signIn(); } else await a.engine.flush();
    assert.equal(server.account("asha").size, 1);
    assert.deepEqual([a.names, a.copies, marks(server)], [["Rome"], [], ["more"]]);
  });
}

test("a lost answer AND a real change elsewhere is still a conflict", async () => {
  const { server, a, b, id } = await two();
  a.fault = failing(["PUT", "lost answer"]);
  a.edit(id, "a1"); await a.engine.flush();
  b.load(); await b.signIn();
  b.edit(id, "b1"); await b.engine.flush();
  a.edit(id, "a2"); await a.engine.flush(); await a.engine.flush();
  assert.equal(a.copies.length, 1);
  assert.deepEqual([...new Set(marks(server))], ["a1", "a2", "b1"]);
});

test("a trip deleted on one device isn't brought back by another", async () => {
  const { server, a, b, id } = await two();
  a.remove(id); await a.engine.flush();
  b.load(); await b.signIn();
  assert.deepEqual([b.names, server.account("asha").size], [[], 0]);
});

test("unsaved work on a trip that was deleted elsewhere is kept as a new trip", async () => {
  for (const reload of [false, true]) {
    const { server, a, b, id } = await two();
    a.remove(id); await a.engine.flush();
    b.edit(id, "work");
    if (reload) { b.load(); await b.signIn(); }
    await b.engine.flush(); await b.engine.flush();
    assert.deepEqual(b.names, ["Porto (restored copy)"]);
    assert.ok(!server.account("asha").has(id), "the deleted trip itself stays deleted");
    assert.deepEqual(marks(server), ["work"]);
  }
});

test("a trip made again under the same id is never taken for the old one", async () => {
  for (const reload of [false, true]) {
    const { server, a, b, id } = await two();
    a.remove(id); await a.engine.flush();
    a.create("Made again", id); await a.engine.flush();
    assert.equal(server.account("asha").get(id)!.v, 1, "the same number as the copy B has");
    b.edit(id, "from B");
    if (reload) { b.load(); await b.signIn(); }
    await b.engine.flush(); await b.engine.flush();
    assert.deepEqual(b.names, ["Made again", "Porto (conflicting copy)"]);
  }
});

test("deleting a trip that was changed elsewhere keeps the changed one", async () => {
  for (const reload of [false, true]) {
    const { server, a, b, id } = await two();
    a.edit(id, "new work"); await a.engine.flush();
    b.remove(id);
    if (reload) { b.load(); await b.signIn(); }
    await b.engine.flush();
    assert.deepEqual([b.names, marks(server), b.storage.trash], [["Porto"], ["new work"], "{}"]);
    assert.deepEqual(b.kept, ["Porto"], "and the person is told");
  }
});

test("a deletion made offline survives closing the page", async () => {
  const { server, a, id } = await two();
  a.fault = () => "lost request";
  a.remove(id); await a.engine.flush();
  assert.equal(a.engine.waiting().deletions, 1);
  a.fault = () => null; a.load(); await a.signIn();
  assert.deepEqual([a.names, server.account("asha").size], [[], 0]);
});

test("deleting a trip while it's being saved, or after a lost answer, works", async () => {
  const { server, a, id } = await two();
  a.edit(id, "x"); a.during = () => a.remove(id);
  await a.engine.flush(); await a.engine.flush();
  assert.deepEqual([a.names, server.account("asha").size], [[], 0]);
  const other = a.create("Rome");
  a.fault = failing(["PUT", "lost answer"]);
  await a.engine.flush();
  a.remove(other); await a.engine.flush();
  assert.deepEqual([a.names, server.account("asha").size], [[], 0]);
});

test("editing while a save is on its way loses nothing", async () => {
  const { server, a, id } = await two();
  a.edit(id, "1"); a.during = () => a.edit(id, "2");
  await a.engine.flush(); await a.engine.flush();
  assert.deepEqual([marks(server), a.copies], [["1", "2"], []]);
});

test("one trip that can't be saved doesn't hold up the others", async () => {
  for (const problem of [422, 413, 500, "lost request"] as Fault[]) {
    const server = new Server(), a = new Device(server);
    await a.signIn();
    const good1 = a.create("Good 1"), bad = a.create("Bad"), good2 = a.create("Good 2");
    a.fault = (m, p) => (m === "PUT" && p.endsWith(bad) ? problem : null);
    await a.engine.flush();
    assert.deepEqual([...server.account("asha").keys()].sort(), [good1, good2].sort(), String(problem));
    assert.equal(a.trips.length, 3);
    const final = typeof problem === "number" && problem < 500;
    assert.equal(a.state, final ? "problem" : "offline");
    assert.equal(a.engine.waiting().trips[0].name, "Bad");
    const before = server.log.length;
    await a.engine.flush();
    if (final) assert.equal(server.log.length, before, "a refused trip isn't tried again...");
    a.fault = () => null; a.edit(bad, "fixed"); await a.engine.flush();
    assert.ok(server.account("asha").has(bad), "...until it changes");
    assert.equal(a.state, "saved");
  }
});

test("retries wait longer each time, then start again", async () => {
  const { a, id } = await two();
  a.fault = () => "lost request";
  a.edit(id, "x");
  const waits = [];
  for (let i = 0; i < 7; i++) { await a.engine.flush(); waits.push(a.lastWait / 1000); }
  assert.deepEqual(waits, [15, 30, 60, 120, 240, 300, 300]);
  a.fault = () => null; await a.engine.flush();
  assert.equal(a.state, "saved");
  a.fault = () => "lost request"; a.edit(id, "y"); await a.engine.flush();
  assert.equal(a.lastWait, 15_000);
});

test("with no connection it stops after two tries instead of trying every trip", async () => {
  const server = new Server(), a = new Device(server);
  await a.signIn();
  let calls = 0;
  a.fault = () => { calls++; return "lost request"; };
  for (let i = 0; i < 20; i++) a.create(`T${i}`);
  await a.engine.flush();
  assert.equal(calls, 2);
});

test("at 200 trips the new one stays here, and is saved once there's room", async () => {
  const { server, a, id } = await two();
  server.limit = 1;
  const extra = a.create("Extra"); await a.engine.flush();
  assert.deepEqual([a.state, a.engine.waiting().trips], ["problem", [{ id: extra, name: "Extra", reason: "You can keep up to 200 trips." }]]);
  a.remove(id); await a.engine.flush(); await a.engine.flush();
  assert.deepEqual([...server.account("asha").keys()], [extra]);
  assert.equal(a.state, "saved");
});

test("an incomplete or broken answer never removes trips from this device", async () => {
  const { server, a } = await two();
  const real = server.handle.bind(server);
  for (const broken of [{}, { trips: [], versions: { x: 1 } }, { trips: [{ id: "y" } as Trip], versions: {} }, { trips: "no" }]) {
    server.handle = (() => broken) as unknown as typeof server.handle;
    a.load(); await a.signIn();
    assert.deepEqual([a.names, a.state], [["Porto"], "offline"], JSON.stringify(broken));
  }
  server.handle = real; await a.engine.flush();
  assert.deepEqual([a.names, a.state], [["Porto"], "saved"]);
});

test("when the sign-in runs out, work is kept and saved after signing in again", async () => {
  const { server, a, id } = await two();
  a.edit(id, "x"); a.fault = failing(["PUT", 401]);
  await a.engine.flush();
  assert.equal(a.signedOut, 1);
  a.edit(id, "y");
  await a.signIn();
  assert.deepEqual([marks(server), a.copies], [["x", "y"], []]);
});

test("another person on the same browser never gets the first one's trips", async () => {
  const { server, a, id } = await two();
  a.edit(id, "private"); a.fault = failing(["PUT", 401]); await a.engine.flush();
  await a.signIn("bela");
  assert.deepEqual([a.names, server.account("bela").size], [[], 0]);
  a.create("Bela's"); await a.engine.flush();
  await a.signIn("asha");
  assert.deepEqual([a.names, marks(server), a.storage.held], [["Porto"], ["private"], '{"bela":' + a.storage.held.slice(8)]);
  assert.deepEqual([...server.account("bela").values()].map((r) => r.data.name), ["Bela's"]);
  assert.equal(server.account("asha").size, 1);
});

test("trips made before signing in join the account", async () => {
  const server = new Server(), a = new Device(server);
  a.create("Early");
  await a.signIn();
  assert.equal(server.account("asha").size, 1);
});

test("closing the tab sends what's left, and it counts as saved later", async () => {
  const { server, a, id } = await two();
  a.edit(id, "last words"); a.engine.leaving();
  a.load(); await new Promise((r) => setTimeout(r, 5));
  await a.signIn();
  assert.deepEqual([marks(server), a.copies, a.state], [["last words"], [], "saved"]);
});

test("coming back to the page fetches what changed elsewhere", async () => {
  const { a, b, id } = await two();
  a.edit(id, "a1"); await a.engine.flush();
  b.engine.refresh(); assert.equal(b.lastWait, 0); await b.engine.flush();
  assert.deepEqual([b.trip(id).preferences, b.copies], [["a1"], []]);
});

test("signing out clears this device", async () => {
  const { a } = await two();
  a.engine.clear();
  assert.deepEqual([a.names, a.storage.trash ?? "{}"], [[], "{}"]);
});

test("the original accounts, without versions, work as before", async () => {
  const server = new Server(); server.versioned = false;
  const a = new Device(server), b = new Device(server);
  await a.signIn(); const id = a.create("Porto"); await a.engine.flush();
  await b.signIn();
  b.edit(id, "b"); await b.engine.flush();
  a.load(); await a.signIn();
  assert.deepEqual([a.trip(id).preferences, a.state], [["b"], "saved"]);
  a.remove(id); await a.engine.flush();
  assert.equal(server.account("asha").size, 0);
});

// ---------------------------------------------------------------- random work on a bad network

function random(seed: number) {
  return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
}

test("500 random runs: three devices on a bad network never lose an edit", async () => {
  let copies = 0, edits = 0;
  for (let seed = 1; seed <= 500; seed++) {
    const r = random(seed), pick = <T>(l: T[]) => l[Math.floor(r() * l.length)];
    const server = new Server(), devices = [new Device(server), new Device(server), new Device(server)];
    const made = new Set<string>(), gone = new Set<string>();
    const bad = (): Fault => { const x = r(); return x < 0.12 ? "lost request" : x < 0.27 ? "lost answer" : x < 0.32 ? 503 : null; };
    for (const d of devices) { d.fault = bad; await d.signIn(); }
    const jobs: Promise<unknown>[] = [];
    for (let step = 0; step < 60; step++) {
      const d = pick(devices), x = r();
      if (x < 0.08 || !d.trips.length) { if (d.trips.length < 5) d.create(`T${step}`); }
      else if (x < 0.5) { const m = `s${seed}-${step}`; made.add(m); d.edit(pick(d.trips).id, m); }
      else if (x < 0.56) { const t = pick(d.trips); t.preferences.forEach((m) => gone.add(m)); d.remove(t.id); }
      else if (x < 0.66) { d.engine.leaving(); d.load(); jobs.push(d.signIn()); }
      else jobs.push(d.engine.flush());
      if (r() < 0.6) await new Promise((go) => setImmediate(go));       // otherwise things overlap
    }
    for (const d of devices) d.fault = () => null;
    for (let i = 0; i < 4; i++) for (const d of devices) { d.load(); await d.signIn(); await d.engine.flush(); }
    const kept = new Set(marks(server));
    const lost = [...made].filter((m) => !kept.has(m) && !gone.has(m));
    assert.deepEqual(lost, [], `seed ${seed} lost edits`);
    const view = (l: Trip[]) => l.map((t) => `${t.id} ${t.name} ${t.preferences}`).sort();
    for (const d of devices) {
      assert.deepEqual(view(d.trips), view([...server.account("asha").values()].map((x) => x.data)), `seed ${seed}: devices differ`);
      assert.equal(d.state, "saved");
      assert.equal(d.engine.waiting().deletions, 0);
    }
    copies += [...server.account("asha").values()].filter((x) => x.data.copyOf).length; edits += made.size;
  }
  assert.ok(copies > 100 && edits > 5000, `the runs must really collide (${copies} copies, ${edits} edits)`);
});

test("300 random runs: one device on a bad network never makes a needless copy", async () => {
  for (let seed = 1; seed <= 300; seed++) {
    const r = random(seed * 7919), server = new Server(), d = new Device(server);
    d.fault = () => { const x = r(); return x < 0.2 ? "lost request" : x < 0.45 ? "lost answer" : null; };
    await d.signIn();
    const wanted = new Map<string, string[]>();
    for (let step = 0; step < 40; step++) {
      const x = r(), t = d.trips[Math.floor(r() * d.trips.length)];
      if (x < 0.1 || !t) wanted.set(d.create(`T${step}`), []);
      else if (x < 0.55) { d.edit(t.id, `${step}`); wanted.get(t.id)!.push(`${step}`); }
      else if (x < 0.6) { d.remove(t.id); wanted.delete(t.id); }
      else if (x < 0.7) { d.engine.leaving(); d.load(); await d.signIn(); }
      else await d.engine.flush();
    }
    d.fault = () => null; d.load(); await d.signIn(); await d.engine.flush(); await d.engine.flush();
    assert.deepEqual(d.copies, [], `seed ${seed}`);
    assert.deepEqual([...server.account("asha").entries()].map(([id, x]) => [id, x.data.preferences]).sort(), [...wanted].sort(), `seed ${seed}`);
  }
});
