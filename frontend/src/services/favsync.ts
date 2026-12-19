// Keeping the hearts (favourites) the same on every device. Like sync.ts, there's
// no page code here, so it can be tested on its own: frontend/tests/favsync.test.ts.
//
// Every tap is noted as "add" or "remove" until the account has it. So hearts work
// at once and offline, a change made offline isn't lost, and what's on the account
// is never overwritten by an old list: only the taps themselves are sent. Sending
// one twice does no harm.

type Op = "add" | "remove";
type Ops = Record<string, Op>;
interface Mine { owner: string | null; ops: Ops }

interface FavError { status?: number; code?: string; message?: string }

export interface FavDeps {
  call(method: string, path: string, body?: unknown): Promise<{ favorites?: string[] }>;
  get(): string[];
  set(list: string[]): void;
  read<T>(key: string, fallback: T): T;
  write<T>(key: string, value: T): void;
  onSignedOut(): void;
  /** The account refused a place (for example, it has 500 already) */
  onRefused(id: string, message: string): void;
  later(run: () => void, ms: number): number;
  cancel(timer: number): void;
}

const FIRST_RETRY = 15_000, LONGEST_RETRY = 300_000;

export function createFavSync(d: FavDeps) {
  let person: string | null = null;
  let timer = 0;
  let retry = FIRST_RETRY;
  let stale = true;             // the account's list should be fetched (again)
  let running: Promise<void> = Promise.resolve();

  // always read from storage: another tab may have added something
  const mine = () => d.read<Mine>("favoriteChanges", { owner: null, ops: {} });
  const setOps = (change: (ops: Ops) => void) => {
    const m = mine(), ops = { ...m.ops };
    change(ops);
    d.write("favoriteChanges", { ...m, ops });
  };
  const apply = (list: string[], ops: Ops) => {
    const out = new Set(list);
    for (const [id, op] of Object.entries(ops)) if (op === "add") out.add(id); else out.delete(id);
    return [...out];
  };

  function toggle(id: string) {
    const had = d.get().includes(id);
    d.set(had ? d.get().filter((x) => x !== id) : [...d.get(), id]);
    // (before the first sign-in nothing needs noting: the whole list joins the account then)
    if (mine().owner) setOps((ops) => { ops[id] = had ? "remove" : "add"; });
    if (person) schedule(400);
  }

  function schedule(ms: number) {
    d.cancel(timer);
    timer = d.later(() => { void flush(); }, ms);
  }

  function flush() {
    d.cancel(timer);
    running = running.then(work);
    return running;
  }

  async function work() {
    const me = person;
    if (!me) return;
    try {
      if (stale) {
        const { favorites } = await d.call("GET", "/api/my/favorites");
        if (person !== me) return;
        if (!Array.isArray(favorites)) throw { status: 503 } satisfies FavError;
        show(favorites);
        stale = false;
      }
      const tried = new Set<string>();
      for (;;) {
        const next = Object.entries(mine().ops).find(([id, op]) => !tried.has(id + op));
        if (!next) break;
        const [id, op] = next;
        tried.add(id + op);
        try {
          await d.call(op === "add" ? "PUT" : "DELETE", `/api/my/favorites/${encodeURIComponent(id)}`, {});
        } catch (e) {
          const { status = 0, message = "" } = e as FavError;
          if (person !== me) return;
          if (status < 400 || status >= 500 || [401, 408, 425, 429].includes(status)) throw e;
          d.onRefused(id, message);                       // trying again can't help: undo the tap
          if (mine().ops[id] === op) d.set(apply(d.get(), { [id]: op === "add" ? "remove" : "add" }));
        }
        if (person !== me) return;
        setOps((ops) => { if (ops[id] === op) delete ops[id]; });      // (unless it was tapped again meanwhile)
      }
      retry = FIRST_RETRY;
    } catch (e) {
      if (person !== me) return;
      if ((e as FavError).status === 401) {
        stop();
        d.onSignedOut();
        return;
      }
      schedule(retry);
      retry = Math.min(retry * 2, LONGEST_RETRY);
    }
  }

  /** The account's hearts, plus the taps it hasn't heard about yet. */
  function show(account: string[]) {
    const list = apply(account, mine().ops), now = d.get();
    if (list.length !== now.length || list.some((id) => !now.includes(id))) d.set(list);
  }

  function stop() {
    d.cancel(timer);
    person = null;
    stale = true;
    retry = FIRST_RETRY;
  }

  /** Put this person's unsent taps aside and empty the list, for whoever uses this browser next. */
  function putAside() {
    const m = mine(), held = { ...d.read<Record<string, Ops>>("favoriteChangesHeld", {}) };
    if (m.owner && Object.keys(m.ops).length) held[m.owner] = { ...held[m.owner], ...m.ops };
    d.write("favoriteChangesHeld", held);
    d.write("favoriteChanges", { owner: null, ops: {} });
    d.set([]);
  }

  return {
    toggle,
    flush,
    stop,
    start(who: string) {
      stop();
      if (mine().owner && mine().owner !== who) putAside();
      const m = mine(), held = { ...d.read<Record<string, Ops>>("favoriteChangesHeld", {}) };
      // hearts given before signing in join the account
      const early: Ops = m.owner ? {} : Object.fromEntries(d.get().map((id) => [id, "add" as Op]));
      d.write("favoriteChanges", { owner: who, ops: { ...held[who], ...early, ...m.ops } });
      if (held[who]) { delete held[who]; d.write("favoriteChangesHeld", held); }
      person = who;
      return flush();
    },
    /** See what changed on other devices. */
    refresh() { if (person) { stale = true; schedule(0); } },
    online() { if (person) { retry = FIRST_RETRY; schedule(0); } },
    /** After signing out: the next person on this browser doesn't see these hearts. */
    clear(everything = false) {
      stop();
      if (!mine().owner) return;                  // never connected to an account: they stay in this browser
      if (everything) setOps((ops) => { for (const id of Object.keys(ops)) delete ops[id]; });
      putAside();
    },
  };
}
