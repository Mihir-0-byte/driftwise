// Tests for src/services/favsync.ts: the hearts on several devices, with a pretend
// account and a network that loses requests and answers. Run in frontend/:  npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { createFavSync } from "../src/services/favsync.ts";

type Fault = "lost request" | "lost answer" | number | null;

class Account {
  who = new Map<string, Set<string>>();
  log: string[] = [];
  limit = 500;
  of(p: string) { if (!this.who.has(p)) this.who.set(p, new Set()); return this.who.get(p)!; }
  handle(p: string, method: string, path: string) {
    const id = path.split("/")[4], mine = this.of(p);
    this.log.push(`${method} ${id ?? ""}`.trim());
    if (method === "GET") return { favorites: [...mine] };
    if (method === "PUT") {
      if (!mine.has(id) && mine.size >= this.limit) throw { status: 422, code: "favorite_limit", message: "Full." };
      mine.add(id);
    } else mine.delete(id);
    return {};
  }
}

class Device {
  account: Account; who = "asha";
  storage: Record<string, string> = {};
  list: string[] = []; refused: string[] = []; signedOut = 0; lastWait = -1;
  fault: (method: string) => Fault = () => null;
  during: (() => void) | null = null;
  engine!: ReturnType<typeof createFavSync>;
  alive = { on: true };
  constructor(account: Account) { this.account = account; this.load(); }
  load() {
    this.alive.on = false;
    const alive = this.alive = { on: true };
    this.list = JSON.parse(this.storage.list ?? "[]");
    this.engine = createFavSync({
      call: async (method, path) => {
        const who = this.who;
        await null;
        const fault = this.fault(method);
        if (fault === "lost request") throw { status: 0 };
        if (typeof fault === "number") throw { status: fault };
        let answer, error;
        try { answer = this.account.handle(who, method, path); } catch (e) { error = e; }
        const during = this.during; this.during = null; during?.();
        await null;
        if (!alive.on) return new Promise(() => undefined);
        if (fault === "lost answer") throw { status: 0 };
        if (error) throw error;
        return answer!;
      },
      get: () => this.list,
      set: (l) => { this.list = l; this.storage.list = JSON.stringify(l); },
      read: (k, f) => (this.storage[k] ? JSON.parse(this.storage[k]) : f),
      write: (k, v) => { this.storage[k] = JSON.stringify(v); },
      onSignedOut: () => { this.signedOut++; },
      onRefused: (id, message) => { this.refused.push(`${id}: ${message}`); },
      later: (_run, ms) => { this.lastWait = ms; return 1; },
      cancel: () => undefined,
    });
  }
  signIn(who = this.who) { this.who = who; return this.engine.start(who); }
  get hearts() { return [...this.list].sort(); }
}
const once = (method: string, fault: Fault) => { let done = false; return (m: string): Fault => (m === method && !done ? ((done = true), fault) : null); };

test("hearts reach the other device, and so do removals", async () => {
  const account = new Account(), a = new Device(account), b = new Device(account);
  await a.signIn(); await b.signIn();
  a.engine.toggle("kyoto"); a.engine.toggle("porto"); await a.engine.flush();
  b.engine.refresh(); await b.engine.flush();
  assert.deepEqual(b.hearts, ["kyoto", "porto"]);
  b.engine.toggle("kyoto"); await b.engine.flush();
  a.load(); await a.signIn();
  assert.deepEqual([a.hearts, [...account.of("asha")]], [["porto"], ["porto"]]);
});

test("hearts given before signing in join the account, next to what's there", async () => {
  const account = new Account(), a = new Device(account);
  account.of("asha").add("porto");
  a.engine.toggle("kyoto"); a.engine.toggle("rome"); a.engine.toggle("rome");
  await a.engine.flush();
  assert.deepEqual(account.log, [], "nothing is sent while signed out");
  await a.signIn();
  assert.deepEqual([a.hearts, [...account.of("asha")].sort()], [["kyoto", "porto"], ["kyoto", "porto"]]);
});

test("offline taps survive closing the page", async () => {
  const account = new Account(), a = new Device(account);
  account.of("asha").add("porto");
  await a.signIn();
  a.fault = () => "lost request";
  a.engine.toggle("kyoto"); a.engine.toggle("porto"); await a.engine.flush();
  assert.equal(a.lastWait, 15_000);
  a.load();
  assert.deepEqual(a.hearts, ["kyoto"]);
  await a.signIn();
  assert.deepEqual(a.hearts, ["kyoto"]);
  a.fault = () => null; await a.engine.flush();
  assert.deepEqual([...account.of("asha")], ["kyoto"]);
});

test("a lost answer, and a second tap while the first is being sent", async () => {
  const account = new Account(), a = new Device(account);
  await a.signIn();
  a.fault = once("PUT", "lost answer");
  a.engine.toggle("kyoto"); await a.engine.flush(); await a.engine.flush();
  assert.deepEqual([...account.of("asha")], ["kyoto"]);
  a.engine.toggle("porto"); a.during = () => a.engine.toggle("porto");
  await a.engine.flush(); await a.engine.flush();
  assert.deepEqual([a.hearts, [...account.of("asha")]], [["kyoto"], ["kyoto"]]);
});

test("a full account: the heart is taken back, the person is told, the others go through", async () => {
  const account = new Account(), a = new Device(account);
  account.limit = 1; account.of("asha").add("porto");
  await a.signIn();
  a.engine.toggle("kyoto"); a.engine.toggle("porto"); await a.engine.flush();
  assert.deepEqual([a.hearts, a.refused], [[], ["kyoto: Full."]]);
  assert.deepEqual([...account.of("asha")], []);
});

test("another person never gets them; the first one's unsent taps wait", async () => {
  const account = new Account(), a = new Device(account);
  await a.signIn();
  a.fault = (m) => (m === "PUT" ? 401 : null);
  a.engine.toggle("kyoto"); await a.engine.flush();
  assert.equal(a.signedOut, 1);
  a.engine.toggle("rome");
  a.fault = () => null;
  await a.signIn("bela");
  assert.deepEqual([a.hearts, [...account.of("bela")]], [[], []]);
  a.engine.toggle("oslo"); await a.engine.flush();
  await a.signIn("asha");
  assert.deepEqual([a.hearts, [...account.of("bela")]], [["kyoto", "rome"], ["oslo"]]);
});

test("signing out empties the list; a list that never joined an account stays", async () => {
  const account = new Account(), a = new Device(account);
  a.engine.toggle("kyoto"); a.engine.clear();
  assert.deepEqual(a.hearts, ["kyoto"]);
  await a.signIn(); a.engine.clear();
  assert.deepEqual([a.hearts, [...account.of("asha")]], [[], ["kyoto"]]);
});

test("a broken answer never empties the list", async () => {
  const account = new Account(), a = new Device(account);
  a.engine.toggle("kyoto"); await a.signIn();
  account.handle = () => ({}) as never;
  a.load(); await a.signIn();
  assert.deepEqual(a.hearts, ["kyoto"]);
});

test("a tap is one request, not a fresh list every time", async () => {
  const account = new Account(), a = new Device(account);
  await a.signIn();
  account.log.length = 0;
  a.engine.toggle("kyoto"); await a.engine.flush();
  assert.deepEqual(account.log, ["PUT kyoto"]);
});

test("500 random runs: the last tap on each place wins, on every device", async () => {
  for (let seed = 1; seed <= 500; seed++) {
    let s = seed * 2654435761;
    const r = () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
    const account = new Account(), a = new Device(account), b = new Device(account);
    const bad = (): Fault => { const x = r(); return x < 0.2 ? "lost request" : x < 0.4 ? "lost answer" : x < 0.45 ? 503 : null; };
    for (const d of [a, b]) { d.fault = bad; await d.signIn(); }
    // each device has its own places, so "the last tap" is clear
    const want = new Map<string, boolean>();
    for (let i = 0; i < 40; i++) {
      const [d, key] = r() < 0.5 ? [a, "a"] : [b, "b"], place = `${key}${Math.floor(r() * 4)}`;
      if (r() < 0.6) { d.engine.toggle(place); want.set(place, d.list.includes(place)); }
      else if (r() < 0.3) { d.load(); void d.signIn(); }
      else void d.engine.flush();
      if (r() < 0.5) await new Promise((go) => setImmediate(go));
    }
    for (const d of [a, b]) d.fault = () => null;
    for (let i = 0; i < 3; i++) for (const d of [a, b]) { d.load(); await d.signIn(); await d.engine.flush(); }
    const expected = [...want].filter(([, on]) => on).map(([p]) => p).sort();
    assert.deepEqual([...account.of("asha")].sort(), expected, `seed ${seed}`);
    assert.deepEqual([a.hearts, b.hearts], [expected, expected], `seed ${seed}`);
  }
});
