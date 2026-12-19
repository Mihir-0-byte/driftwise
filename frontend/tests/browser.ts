// A very small driver for a real, invisible browser (Edge, Chrome or Brave, whichever
// is installed), using the browser's own debugging connection. Used by ui.test.ts,
// so the pages can be tested without installing anything.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PLACES = [
  process.env.BROWSER_PATH,
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome", "/usr/bin/chromium",
];

type Params = Record<string, unknown>;
interface Message { id?: number; method?: string; sessionId?: string; params?: any; result?: any; error?: { message: string } }

export class Browser {
  private ws!: WebSocket;
  private next = 1;
  private waiting = new Map<number, { ok: (r: any) => void; no: (e: Error) => void }>();
  private profile = mkdtempSync(join(tmpdir(), "driftwise-browser-"));
  listeners = new Map<string, (m: Message) => void>();

  async start() {
    const path = PLACES.find((p) => p && existsSync(p));
    if (!path) throw new Error("No browser found. Set BROWSER_PATH to Edge, Chrome or Brave.");
    spawn(path, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${this.profile}`, "--no-first-run", "--no-default-browser-check",
      "--disable-extensions", "--disable-sync", "--disable-background-networking", "--mute-audio", "--enable-unsafe-swiftshader", "about:blank"], { stdio: "ignore" });
    // The browser writes its address in its profile folder. (Edge's first process
    // hands over to another one and ends, so its output and its end say nothing.)
    const file = join(this.profile, "DevToolsActivePort");
    let url = "";
    for (let i = 0; !url; i++) {
      const [port, path] = existsSync(file) ? readFileSync(file, "utf8").split("\n") : [];
      if (port && path) url = `ws://127.0.0.1:${port}${path.trim()}`;
      else if (i > 400) throw new Error("The browser didn't start.");
      else await new Promise((ok) => setTimeout(ok, 50));
    }
    this.ws = new WebSocket(url);
    await new Promise((ok) => this.ws.addEventListener("open", ok, { once: true }));
    this.ws.addEventListener("message", (e) => {
      const m = JSON.parse(String(e.data)) as Message;
      if (m.id) {
        const w = this.waiting.get(m.id);
        this.waiting.delete(m.id);
        if (m.error) w?.no(new Error(m.error.message)); else w?.ok(m.result);
      } else if (m.sessionId) this.listeners.get(m.sessionId)?.(m);
    });
    return this;
  }

  send(method: string, params: Params = {}, sessionId?: string): Promise<any> {
    const id = this.next++;
    return new Promise((ok, no) => {
      this.waiting.set(id, { ok, no });
      this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }

  /** A new "device": its own cookies and storage, like another computer. */
  async device(base: string, width = 1280, height = 900) {
    const { browserContextId } = await this.send("Target.createBrowserContext");
    const { targetId } = await this.send("Target.createTarget", { url: "about:blank", browserContextId });
    const { sessionId } = await this.send("Target.attachToTarget", { targetId, flatten: true });
    const page = new Page(this, sessionId, base, browserContextId);
    this.listeners.set(sessionId, (m) => page.heard(m));
    await Promise.all(["Page.enable", "Runtime.enable", "Network.enable", "Log.enable"].map((m) => this.send(m, {}, sessionId)));
    await this.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
    await page.size(width, height);
    return page;
  }

  async stop() {
    if (this.ws) {
      const closed = new Promise((ok) => this.ws.addEventListener("close", ok, { once: true }));
      this.send("Browser.close").catch(() => undefined);
      await Promise.race([closed, new Promise((ok) => setTimeout(ok, 5000).unref())]);
    }
    try { rmSync(this.profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* the system's temporary folder is cleaned up anyway */ }
  }
}

export class Page {
  /** Mistakes in the page's own code, and errors written to the console */
  errors: string[] = [];
  /** "GET /api/me 200", in the order the answers came */
  requests: string[] = [];
  private methods = new Map<string, string>();
  private browser: Browser; private session: string; private base: string; private context: string;
  constructor(browser: Browser, session: string, base: string, context: string) {
    this.browser = browser; this.session = session; this.base = base; this.context = context;
  }

  heard(m: Message) {
    const p = m.params;
    if (m.method === "Runtime.exceptionThrown") this.errors.push(p.exceptionDetails.exception?.description ?? p.exceptionDetails.text);
    if (m.method === "Runtime.consoleAPICalled" && p.type === "error") this.errors.push(p.args.map((a: any) => a.value ?? a.description).join(" "));
    if (m.method === "Network.requestWillBeSent") this.methods.set(p.requestId, p.request.method);
    if (m.method === "Network.responseReceived") {
      const u = new URL(p.response.url);
      if (u.origin === this.base) this.requests.push(`${this.methods.get(p.requestId)} ${u.pathname} ${p.response.status}`);
      else if (!u.protocol.startsWith("data") && !u.protocol.startsWith("blob")) this.requests.push(`OTHER ${u.origin}`);
    }
  }

  send(method: string, params: Params = {}) { return this.browser.send(method, params, this.session); }
  size(width: number, height: number) { return this.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 700 }); }
  offline(on: boolean) { return this.send("Network.emulateNetworkConditions", { offline: on, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }); }

  async go(path: string) {
    await this.send("Page.navigate", { url: this.base + path });
    await this.until(`document.readyState === "complete" && location.href !== "about:blank"`, "the page to load");
  }

  /** Run something in the page and get the answer. */
  async run<T = any>(code: string): Promise<T> {
    const r = await this.send("Runtime.evaluate", { expression: `(async () => { ${HELPERS}; return (${code}); })()`, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}\n  in: ${code.slice(0, 200)}`);
    return r.result.value;
  }

  async until(code: string, what = code, ms = 12_000) {
    const end = Date.now() + ms;
    for (;;) {
      // (while the page is changing, there's a moment when nothing can be asked)
      if (await this.run(code).catch(() => false)) return;
      if (Date.now() > end) {
        throw new Error(`Waited too long for ${what}\n  at ${await this.run("location.href").catch(() => "?")}\n  showing: ${(await this.text().catch(() => "?")).replace(/\s+/g, " ").slice(0, 700)}`);
      }
      await new Promise((ok) => setTimeout(ok, 60));
    }
  }

  text(): Promise<string> { return this.run("document.body.innerText"); }
  see(text: string) { return this.until(`seen(${JSON.stringify(text)})`, `"${text}"`); }
  gone(text: string) { return this.until(`!seen(${JSON.stringify(text)})`, `"${text}" to go away`); }

  /** Click what a person would click: the visible button or link with this text (or label). */
  async click(text: string, within = "body") {
    await this.until(`!!button(${JSON.stringify(text)}, ${JSON.stringify(within)})`, `the button "${text}"`);
    await this.run(`button(${JSON.stringify(text)}, ${JSON.stringify(within)}).click()`);
  }

  /** Type into the field with this label. */
  async type(label: string, value: string) {
    await this.until(`!!field(${JSON.stringify(label)})`, `the field "${label}"`);
    await this.run(`fill(field(${JSON.stringify(label)}), ${JSON.stringify(value)})`);
  }

  async picture(file: string) {
    const { data } = await this.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(file, Buffer.from(data, "base64"));
  }

  close() { return this.browser.send("Target.disposeBrowserContext", { browserContextId: this.context }); }
}

const HELPERS = `
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden"; };
  const clean = (s) => (s ?? "").replace(/\\s+/g, " ").trim();
  const seen = (t) => clean(document.body.innerText).toLowerCase().includes(clean(t).toLowerCase());
  const button = (t, within) => [...document.querySelectorAll(within)].flatMap((w) => [...w.querySelectorAll("button, a, [role=tab], [role=menuitem]")])
    .filter((el) => visible(el) && !el.disabled && [clean(el.innerText), clean(el.getAttribute("aria-label"))].includes(t)).at(-1);
  const field = (l) => [...document.querySelectorAll("input, textarea, select")].find((el) => visible(el) &&
    (clean(el.getAttribute("aria-label")) === l || [...(el.labels ?? [])].some((x) => clean(x.innerText).startsWith(l))));
  const fill = (el, v) => { const p = { INPUT: HTMLInputElement, TEXTAREA: HTMLTextAreaElement, SELECT: HTMLSelectElement }[el.tagName].prototype;
    Object.getOwnPropertyDescriptor(p, "value").set.call(el, v); el.dispatchEvent(new Event(el.tagName === "SELECT" ? "change" : "input", { bubbles: true })); };
  const stored = (k) => JSON.parse(localStorage.getItem("driftwise:" + k) ?? "null");
`;
