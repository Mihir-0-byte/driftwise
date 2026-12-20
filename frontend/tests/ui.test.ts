// Tests of the real pages in a real (invisible) browser, with the real server and a
// FAKE Supabase (tests/ui_server.py). They use the built site, so build first.
// Run in frontend/:   npm run build && npm run test:ui
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { resolve } from "node:path";
import { Browser, type Page } from "./browser.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const PASSWORD = "longpassword1";
const browser = new Browser();
const servers: ChildProcess[] = [];
let site = "", legacy = "";
const open: Page[] = [];

async function serve(...args: string[]) {
  const p = spawn("python", ["-B", "-W", "ignore", resolve(ROOT, "tests/ui_server.py"), ...args], { cwd: ROOT, stdio: ["ignore", "pipe", "ignore"] });
  servers.push(p);
  const line = await new Promise<string>((ok, no) => { p.stdout!.once("data", (d) => ok(String(d))); p.once("exit", () => no(new Error("The test server didn't start."))); });
  return `http://localhost:${JSON.parse(line).port}`;
}
before(async () => { [site, legacy] = await Promise.all([serve(), serve("legacy"), browser.start()]); });
after(async () => { servers.forEach((p) => p.kill()); await browser.stop(); });

/** Ask or change the fake service, in Python. */
async function service<T = any>(code: string, base = site): Promise<T> {
  const r = await fetch(base + "/test/do", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }) });
  assert.equal(r.status, 200, await r.clone().text());
  return (await r.json()).out;
}
let n = 0;
async function person(name = "Asha") {
  const email = `p${++n}@example.test`;
  await service(`fake.add_user(${JSON.stringify(email)}, name=${JSON.stringify(name)})`);
  return email;
}
async function device(base = site, width?: number, height?: number) {
  const page = await browser.device(base, width, height);
  open.push(page);
  return page;
}
/** Each test ends by checking that no page had a mistake in its code. */
function ui(name: string, run: () => Promise<void>) {
  test(name, async () => {
    try {
      await run();
      for (const p of open) assert.deepEqual(p.errors, [], "errors in the page");
    } finally {
      await service("fake.force.clear(); fake.lose.clear()");
      await Promise.all(open.splice(0).map((p) => p.close().catch(() => undefined)));
    }
  });
}
async function signIn(page: Page, email: string, password = PASSWORD) {
  await page.go("/login?mode=signin");
  await page.type("Email", email);
  await page.type("Password", password);
  await page.click("Sign in", "form");
  await page.until(`location.pathname === "/plan"`, "the planner after signing in");
  await page.until(`(stored("trips") ?? []).every((t) => t.sync)`);
}
const trip = (name: string, id = `t${++n}`) => ({
  id, name, destination: "Porto", country: "Portugal", startDate: "2027-03-01", endDate: "2027-03-02", travellers: 2, budget: 900, currency: "EUR", preferences: [],
  days: ["Day 1", "Day 2"].map((title, i) => ({ id: `${id}-${i}`, title, notes: "", activities: [] })), expenses: [], createdAt: "2026-12-20T00:00:00.000Z", updatedAt: "2026-12-20T00:00:00.000Z",
});
async function withTrip(email: string, name = "Porto") {
  const page = await device(), t = trip(name);
  await page.go("/privacy");
  await page.run(`localStorage.setItem("driftwise:trips", ${JSON.stringify(JSON.stringify([t]))})`);
  await signIn(page, email);
  await page.until(`stored("trips")?.[0].sync?.v === 1`, "the trip to reach the account");
  return { page, id: t.id };
}
const rename = (page: Page, title: string) => page.type("Day title", title);
const inAccount = (email: string) => service<[string, string][]>(`
u = next(u["id"] for u in fake.users.values() if u["email"] == ${JSON.stringify(email)})
out = sorted([t["name"], t["data"]["days"][0]["title"]] for t in fake.trips if t["user_id"] == u)`);
async function untilAccount(email: string, want: unknown) {
  for (let i = 0; i < 150; i++) {
    if (JSON.stringify(await inAccount(email)) === JSON.stringify(want)) return;
    await new Promise((ok) => setTimeout(ok, 80));
  }
  assert.deepEqual(await inAccount(email), want);
}

// ---------------------------------------------------------------- signing in

ui("creating an account: check your email, confirm, sign in, welcome", async () => {
  const p = await device(), email = `new${++n}@example.test`;
  await p.go("/login");
  await p.type("Your name", "Noor");
  await p.type("Email", email);
  await p.type("Password", "short");
  await p.click("Create account", "form");
  await p.see("at least 8 characters");
  await p.type("Password", PASSWORD);
  await p.click("Create account", "form");
  await p.see("Check your email");
  await p.see(email);
  assert.equal(await p.run("document.cookie"), "");
  // the email's link
  await service(`fake.links[("confirm-link-0123456789", "email")] = next(u["id"] for u in fake.users.values() if u["email"] == "${email}")`);
  await p.go("/auth/confirm?token_hash=confirm-link-0123456789&type=email");
  await p.click("Confirm my email");
  await p.see("Your email is confirmed");
  await p.click("Go to sign in");
  await p.see("Your email is confirmed. Sign in to start planning.");
  assert.equal(await p.run("location.search"), "?mode=signin", "the message is shown once");
  await p.type("Email", email);
  await p.type("Password", "wrong-password");
  await p.click("Sign in", "form");
  await p.see("don't match an account");
  await p.type("Password", PASSWORD);
  await p.click("Sign in", "form");
  await p.see("Welcome back, Noor.");
});

ui("signing out says so, and takes the trips off this browser", async () => {
  const email = await person(), { page: p } = await withTrip(email);
  await p.go("/login");
  await p.see("Hi, Asha.");
  await p.click("Sign out");
  await p.see("You're signed out");
  assert.deepEqual(await p.run(`stored("trips")`), []);
  await p.see("Create account");
  assert.deepEqual(await inAccount(email), [["Porto", "Day 1"]]);
});

ui("Google, from the trip form: what was typed is still there afterwards", async () => {
  const email = await person("Gita");
  await service(`fake.google_email = "${email}"`);
  const p = await device();
  await p.go("/plan");
  await p.until(`!!document.querySelector("form input")`, "the trip form");
  await p.run(`fill(document.querySelector("form input"), "Porto")`);
  await p.until(`document.querySelector("form input").value === "Porto"`);
  await p.run(`document.querySelector("form").requestSubmit()`);
  await p.see("Sign in to plan Porto");
  await p.click("Continue with Google");
  await p.see("Welcome, Gita. You're signed in.");
  assert.equal(await p.run("location.pathname"), "/plan");
  await p.until(`[...document.querySelectorAll("form input")].some((i) => i.value === "Porto")`, "the trip form to be filled in again");
  assert.equal(await p.run(`sessionStorage.length`), 0);
});

ui("Google problems are explained, once", async () => {
  const p = await device();
  for (const [problem, text] of [["cancelled", "was cancelled"], ["expired", "took too long"], ["failed", "didn't work"], ["unavailable", "isn't available"], ["odd", "didn't work"]]) {
    await p.go(`/login?problem=${problem}`);
    await p.see(text);
    assert.equal(await p.run("location.search"), "");
  }
  await p.go("/auth/callback?state=x&code=12345678");
  await p.see("took too long");
});

ui("forgot password, from the first click to signing in with the new one", async () => {
  const email = await person(), p = await device();
  await p.go("/login?mode=signin");
  await p.click("Forgot your password?");
  await p.type("Email", "nobody@example.test");
  await p.click("Send me a link");
  await p.see("If there's an account with that email");
  const said = await p.run(`document.querySelector("[role=status] h3").parentElement.innerText`);
  await p.click("Go to sign in");
  await p.click("Forgot your password?");
  await p.type("Email", email);
  await p.click("Send me a link");
  await p.see("If there's an account with that email");
  assert.equal(await p.run(`document.querySelector("[role=status] h3").parentElement.innerText`), said, "the same answer for both");
  const link = await service<string>("out = fake.emails[-1][1]");
  await p.go(`/auth/reset?token_hash=${link}&type=recovery`);
  await p.type("New password", "my-second-password");
  await p.type("The same password again", "something-else");
  await p.click("Save my new password");
  await p.see("aren't the same");
  await p.type("New password", "my-second-password");
  await p.type("The same password again", "my-second-password");
  await p.click("Save my new password");
  await p.see("Your password is changed");
  await p.click("Go to sign in");
  await p.see("Sign in with the new one");
  await p.type("Email", email);
  await p.type("Password", PASSWORD);
  await p.click("Sign in", "form");
  await p.see("don't match an account");
  await p.type("Password", "my-second-password");
  await p.click("Sign in", "form");
  await p.see("Welcome back");
  await p.go(`/auth/reset?token_hash=${link}&type=recovery`);
  await p.type("New password", "my-third-password");
  await p.type("The same password again", "my-third-password");
  await p.click("Save my new password");
  await p.see("doesn't work any more");
  await (await device()).go("/login");                       // (this browser is signed in: the link is for one that isn't)
  const fresh = open.at(-1)!;
  await fresh.go("/login?mode=forgot");
  await fresh.see("Forgot your password?");
});

// ---------------------------------------------------------------- trips

ui("a conflict is explained, both versions are marked, and both can be kept", async () => {
  const email = await person(), { page: a } = await withTrip(email), b = await device();
  await signIn(b, email);
  await rename(b, "From B");
  await untilAccount(email, [["Porto", "From B"]]);
  await rename(a, "From A");
  await a.see("was also changed on another device");
  await a.see("There are two versions of this trip");
  await a.see("Your version");
  assert.equal(await a.run(`field("Day title").value`), "From A", "the person carries on with their own version");
  await untilAccount(email, [["Porto", "From B"], ["Porto (conflicting copy)", "From A"]]);
  await a.click("See the other one");
  await a.until(`field("Day title").value === "From B"`);
  await a.click("See it", "[role=status]");
  await a.click("Keep both");
  await a.gone("There are two versions of this trip");
  await b.go("/plan");
  await b.see("Porto (conflicting copy)");
});

ui("unsaved work on a trip deleted elsewhere is restored, and says so", async () => {
  const email = await person(), { page: a } = await withTrip(email), b = await device();
  await signIn(b, email);
  await b.click("Delete trip");
  await b.see("from your account, on every device");
  await b.click("Delete trip", "[role=dialog]");
  await untilAccount(email, []);
  await rename(a, "Still here");
  await a.see("This trip was deleted on another device");
  await a.see("Restored");
  await untilAccount(email, [["Porto (restored copy)", "Still here"]]);
  await a.click("Keep it");
  await a.until(`!document.querySelector('[aria-label="About this copy"]') && !stored("trips")[0].copyWhy`);
});

ui("a full account: the trip stays here, clearly marked, and is saved once there's room", async () => {
  const email = await person(), { page: p } = await withTrip(email);
  await service(`
u = next(u["id"] for u in fake.users.values() if u["email"] == "${email}")
fake.trips += [{"user_id": u, "client_id": f"x{i}", "version": 1, "data": {"id": f"x{i}", "name": "x", "days": [{"title": "x"}]}, "name": "x", "updated_at": 0} for i in range(199)]`);
  await p.until(`!!document.querySelector('[aria-label="Duplicate trip"], [title*="uplicate"]')`, "the planner to open");
  await p.run(`document.querySelector('[aria-label="Duplicate trip"], [title*="uplicate"]').click()`);
  await p.see("You can keep up to 200 trips");
  await p.see("Not in your account");
  await p.see("One of your trips couldn't be saved");
  await service(`fake.trips = [t for t in fake.trips if t["client_id"][0] != "x"]`);
  await rename(p, "Edited");
  await untilAccount(email, [["Porto", "Day 1"], ["Porto (copy)", "Edited"]]);
  await p.gone("Not in your account");
});

ui("no connection: work is kept through a reload and saved when it's back", async () => {
  const email = await person(), { page: p } = await withTrip(email);
  await p.offline(true);
  await rename(p, "Written offline");
  await p.see("Not saved yet: we'll keep trying");
  await p.offline(false);
  await service(`fake.force["rest/trips:PATCH"] = (500, {})`);          // and then the service is down
  await p.go("/plan");
  await p.until(`field("Day title")?.value === "Written offline"`);
  await p.see("Not saved yet");
  assert.deepEqual(await inAccount(email), [["Porto", "Day 1"]]);
  await p.go("/login");
  await p.click("Sign out");
  await p.see("Some changes haven't been saved");
  await service("fake.force.clear()");
  await p.click("Sign out");
  await p.see("You're signed out");
  assert.deepEqual(await inAccount(email), [["Porto", "Written offline"]]);
});

ui("the sign-in runs out while working: nothing is lost", async () => {
  const email = await person(), { page: p } = await withTrip(email);
  await service("fake.sessions.clear()");
  await rename(p, "After it ran out");
  await p.see("You've been signed out. Your trips are still here");
  assert.equal(await p.run(`field("Day title").value`), "After it ran out");
  await p.click("Sign in", "[role=status]");
  await p.type("Email", email);
  await p.type("Password", PASSWORD);
  await p.click("Sign in", "form");
  await untilAccount(email, [["Porto", "After it ran out"]]);
  assert.equal((await p.run(`stored("trips")`)).length, 1);
});

ui("the server can't be reached at first: the page works, and finds the sign-in later", async () => {
  const email = await person(), { page: p } = await withTrip(email);
  await service(`fake.force["user"] = (500, {})`);
  await p.go("/plan");
  await p.until(`!!field("Day title")`);
  await service("fake.force.clear()");
  await p.run(`dispatchEvent(new Event("online"))`);
  await p.see("Trips saved to your account");
});

// ---------------------------------------------------------------- hearts

ui("hearts: saved to the account, on the other device, and taken away again", async () => {
  const email = await person(), a = await device(), b = await device();
  await a.go("/explore");
  await a.until(`!!document.querySelector('[aria-label^="Save "]')`);
  const label = await a.run<string>(`document.querySelector('[aria-label^="Save "]').getAttribute("aria-label")`);
  const place = label.replace("Save ", "");
  await a.run(`document.querySelector('[aria-label="${label}"]').click()`);            // before signing in
  await a.until(`!!document.querySelector('[aria-label="Unsave ${place}"]')`);
  await signIn(a, email);
  await signIn(b, email);
  await b.go("/explore");
  await b.until(`document.querySelector('[aria-label="Unsave ${place}"]')?.getAttribute("aria-pressed") === "true"`, "the heart on the other device");
  await b.run(`document.querySelector('[aria-label="Unsave ${place}"]').click()`);
  await b.until(`!stored("favoriteChanges").ops || !Object.keys(stored("favoriteChanges").ops).length`);
  await a.go("/explore");
  await a.until(`!!document.querySelector('[aria-label="Save ${place}"]')`, "the heart to go on the first device");
  const other = await person("Bela"), c = await device();
  await b.run(`document.querySelector('[aria-label="Save ${place}"]').click()`);
  await signIn(c, other);
  assert.deepEqual(await c.run(`stored("favorites") ?? []`), [], "someone else's account has its own hearts");
});

// ---------------------------------------------------------------- the account

ui("the profile: name and home currency", async () => {
  const email = await person(), p = await device();
  await signIn(p, email);
  await p.go("/login");
  await p.see("You sign in with your email and password.");
  await p.type("Your name", "Asha Rao");
  await p.type("Home currency", "INR");
  await p.click("Save changes");
  await p.see("Saved.");
  await p.go("/plan");
  await p.until(`field("Currency")?.value === "INR"`, "new trips to use the home currency");
  await p.go("/login");
  await p.see("Hi, Asha.");
  assert.equal(await p.run(`field("Your name").value`), "Asha Rao");
});

ui("deleting an account with a password", async () => {
  const email = await person(), { page: p } = await withTrip(email);
  await p.go("/login");
  await p.click("Delete my account");
  await p.see("This can't be undone");
  await p.type("Type your password", "wrong-password");
  await p.click("Delete everything");
  await p.see("That password isn't right");
  await p.type("Type your password", PASSWORD);
  await p.click("Delete everything");
  await p.see("Your account and everything in it has been deleted.");
  assert.equal(await service(`out = sum(u["email"] == "${email}" for u in fake.users.values())`), 0);
  assert.deepEqual(await p.run(`stored("trips")`), []);
});

ui("deleting a Google account: sign in again, then type the address", async () => {
  const email = `g${++n}@example.test`, p = await device();
  await service(`fake.google_email = "${email}"`);
  await p.go("/login");
  await p.click("Continue with Google");
  await p.until(`location.pathname === "/plan"`);
  // as if they had signed in an hour ago (test_auth.py checks how that's worked out)
  await service("server.auth.real = server.auth._google_just_now; server.auth._google_just_now = lambda tokens: False");
  await p.go("/login");
  await p.see("You sign in with Google.");
  await p.click("Delete my account");
  assert.equal(await p.run(`[...document.querySelectorAll("button")].find((b) => b.innerText.includes("Delete everything")).disabled`), true);
  await p.type(`Type ${email}`, email);
  await p.click("Delete everything");
  await p.see("sign in with Google again first");
  await service("server.auth._google_just_now = server.auth.real");
  await p.click("Sign in with Google again");
  await p.see("Delete your account?");
  await p.type(`Type ${email}`, email);
  await p.click("Delete everything");
  await p.see("Your account and everything in it has been deleted.");
  assert.equal(await service(`out = sum(u["email"] == "${email}" for u in fake.users.values())`), 0);
});

// ---------------------------------------------------------------- the original accounts (today's live site)

ui("with the original accounts, only what works is offered", async () => {
  const p = await device(legacy), email = `old${++n}@example.test`;
  await p.go("/login");
  await p.see("Create account");
  for (const text of ["Continue with Google", "Forgot your password?"]) assert.ok(!(await p.text()).includes(text), text);
  await p.type("Your name", "Olga");
  await p.type("Email", email);
  await p.type("Password", PASSWORD);
  await p.click("Create account", "form");
  await p.see("Welcome to Driftwise, Olga.");
  await p.go("/login");
  await p.see("Hi, Olga.");
  assert.ok(!(await p.text()).includes("Home currency"));
  await p.click("Delete my account");
  await p.type("Type your password", PASSWORD);
  await p.click("Delete everything");
  await p.see("has been deleted");
  assert.ok(!p.requests.some((r) => r.includes("favorites")));
});

// ---------------------------------------------------------------- the whole site

ui("every page opens without errors, and nothing is asked for twice", async () => {
  const email = await person(), p = await device();
  await signIn(p, email);
  for (const [path, sees] of [["/", "Every trip starts with a view"], ["/explore", "Kyoto"], ["/plan", "Plan"], ["/login", "Hi, Asha."], ["/nowhere", "map"],
    ["/reviews", "review"], ["/privacy", "Privacy"], ["/classic", "Driftwise"]]) {
    p.requests.length = 0;
    await p.go(path);
    await p.see(sees);
    await p.run("new Promise((ok) => setTimeout(ok, 700))");
    const own = p.requests.filter((r) => r.includes(" /api/"));
    assert.deepEqual(own.filter((r, i) => own.indexOf(r) !== i), [], `asked twice on ${path}`);
    assert.deepEqual(p.requests.filter((r) => / [45]\d\d$/.test(r) && !r.endsWith("/nowhere 404")), [], `failed requests on ${path}`);
  }
  await p.go("/");
  for (const [link, path] of [["Explore", "/explore"], ["Planner", "/plan"], ["Home", "/"]]) {
    await p.click(link, "nav[aria-label=Main]");
    await p.until(`location.pathname === "${path}"`);
  }
  await p.run("history.back()");
  await p.until(`location.pathname === "/plan"`);
});

for (const [name, width, height] of [["small phone", 360, 740], ["phone", 375, 812], ["tablet", 768, 1024], ["laptop", 1280, 800]] as const) {
  ui(`on a ${name}, nothing runs off the side and the account is within reach`, async () => {
    const email = await person("Maximiliana Featherstonehaugh"), p = await device(site, width, height);
    // Always against the real width of the screen. Not innerWidth: a phone makes that bigger when the
    // page is too wide, so comparing with it never shows anything.
    const fits = async (where: string) => {
      const wide = await p.run<string[]>(`[...document.querySelectorAll("main *, [role=status] *, [role=dialog] *")].filter((el) => { const r = el.getBoundingClientRect(); return visible(el) && (r.right > ${width} + 1 || r.left < -1) && !el.closest(".leaflet-container, canvas, [aria-hidden=true], ul, svg, [class*=overflow-x]"); }).slice(0, 4).map((el) => el.tagName + "." + String(el.className).slice(0, 60))`);
      const over = `Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - ${width}`;
      await p.until(`${over} <= 0`, "").catch(() => {});       // (an opening animation may stick out for a moment)
      const page = await p.run<number>(over);
      assert.ok(page <= 0, `${where} is ${page}px too wide for ${width}px`);
      return wide;
    };
    const pages = async (who: string) => {
      for (const [path, shows] of [["/", "Every trip starts"], ["/explore", "The atlas"], ["/plan", "Total budget"]]) {
        await p.go(path);
        await p.see(shows);
        await fits(`${path}, ${who}`);
        if (path === "/plan") {              // a date needs about 140px to be read, with its calendar button
          const dates = await p.run<number[]>(`[...document.querySelectorAll("main input[type=date]")].map((e) => Math.round(e.getBoundingClientRect().width))`);
          assert.ok(dates.length === 2 && dates.every((w) => w >= 140), `the dates are cut off: ${dates}px wide`);
        }
      }
    };
    await pages("signed out");
    await p.go("/login");
    await p.see("Continue with Google");
    assert.deepEqual(await fits("/login"), []);
    await signIn(p, email);
    await p.see("Welcome back");
    assert.deepEqual(await p.run(`(() => { const r = [...document.querySelectorAll("[role=status]")].find((x) => x.innerText.includes("Welcome back")).getBoundingClientRect(); return [r.left >= 0, r.right <= innerWidth, r.bottom <= innerHeight]; })()`), [true, true, true]);
    await pages("signed in");
    await p.go("/login");
    await p.see("Home currency");
    await p.click("Delete my account");
    assert.deepEqual(await fits("/login, signed in"), []);
    if (width < 768) {
      await p.click("Open menu");
      await p.see("your account");
      await p.see("Trips saved to your account");
    } else {
      await p.run(`document.querySelector('[aria-label^="Account:"]').click()`);
      await p.see("Trips saved to your account");
    }
    if (process.env.PICTURES) await p.picture(`${process.env.PICTURES}/${width}.png`);
  });
}
