# tests/test_backend.py
# Checks the Flask backend on your computer, on Render and on Vercel (simulated):
# every route, the sign-in cookie, the place cache, Supabase errors, rate limits
# and the static files Vercel's CDN will serve.
#
# Run from the project folder:   python -m unittest discover -s tests -v
#
# Uses only Python's standard library. Nothing here touches the internet, your
# real Supabase project or your files: external services are replaced by small
# stand-ins, "Supabase" is a fake server on this computer, and every file the
# tests write goes in a temporary folder.

import builtins
import contextlib
import fnmatch
import importlib
import io
import json
import os
import pathlib
import shutil
import sqlite3
import sys
import tempfile
import threading
import time
import unittest
import urllib.parse
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
os.chdir(ROOT)

ENV_KEYS = ["VERCEL", "VERCEL_ENV", "RENDER", "SUPABASE_URL", "SUPABASE_SECRET_KEY", "SECRET_KEY",
            "NVIDIA_API_KEY", "AI_PER_DAY_TOTAL", "AI_PER_VISITOR_PER_HOUR", "GOATCOUNTER_CODE",
            "VERCEL_PROJECT_PRODUCTION_URL", "RENDER_EXTERNAL_URL", "PREVIEW_DATABASE",
            "SUPABASE_PUBLISHABLE_KEY"]
TEST_SECRET = "test-secret-key-for-unit-tests-only-0123456789"
ORIGIN = {"Origin": "http://localhost"}


# ---------------------------------------------------------------------------
# A fake Supabase (PostgREST) server, just enough for people, trips, reviews
# and rate_events
# ---------------------------------------------------------------------------

# What the server's key may write and read, as in supabase/migrations/0006
MAY_INSERT = {"reviews": {"name", "rating", "text", "place"}, "rate_events": {"kind", "who"}}
MAY_SELECT = {"reviews": {"name", "rating", "text", "place", "approved", "created_at"}, "rate_events": {"kind", "who", "at"}}


def server_key_refused(method, table, params, body, prefer):
    """Would the real database refuse this request with the server's key (42501)?
    Used by both made-up services. The easily forgotten part: asking for the rows back after a
    change (return=representation) also reads the primary key, "id", which this key may not read.
    Then the whole request is refused and nothing changes (seen for real on 20 December 2026)."""
    if table not in MAY_SELECT:
        return False
    params, back = dict(params), "return=representation" in (prefer or "")
    used = {k for k in params if k not in ("select", "order", "limit", "offset", "on_conflict", "columns")}
    used |= {c.split(".")[0] for c in (params.get("order") or "").split(",") if c}
    if method == "GET" or back:
        used |= set((params.get("select") or "*").split(","))
    if method != "GET" and back:
        used.add("id")
    allowed = {"GET": True, "POST": set(body or {}) <= MAY_INSERT[table], "DELETE": table == "rate_events"}
    return not (allowed.get(method, False) and used <= MAY_SELECT[table])


class FakeSupabase:
    def __init__(self):
        self.tables = {"people": [], "trips": [], "reviews": [], "rate_events": []}
        self.requests = []
        self.lock = threading.Lock()
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def _send(self, code, body=None):
                raw = json.dumps(body).encode() if body is not None else b""
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def _handle(self):
                parts = urllib.parse.urlsplit(self.path)
                table = parts.path.rsplit("/", 1)[-1]
                params = urllib.parse.parse_qsl(parts.query)
                length = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(length)) if length else None
                with fake.lock:
                    fake.requests.append((self.command, table, self.headers.get("apikey")))
                    if self.headers.get("apikey") != "fake-secret":
                        return self._send(401, {"message": "bad key"})
                    if table not in fake.tables:
                        return self._send(404, {"message": "no table"})
                    rows = fake.tables[table]
                    filters = [(k, v) for k, v in params if k not in ("select", "order", "limit", "on_conflict")]

                    def match(row):
                        for k, v in filters:
                            op, val = v.split(".", 1)
                            have = row.get(k)
                            have = str(have).lower() if isinstance(have, bool) else str(have)
                            if op == "eq" and have != val:
                                return False
                            if op == "gte" and not have >= val:
                                return False
                            if op == "lt" and not have < val:
                                return False
                        return True

                    if server_key_refused(self.command, table, params, body, self.headers.get("Prefer")):
                        return self._send(403, {"code": "42501", "message": f"permission denied for table {table}"})

                    if self.command == "GET":
                        found = [r for r in rows if match(r)]
                        order = dict(params).get("order")
                        if order:
                            col, direction = order.split(".")
                            found.sort(key=lambda r: str(r.get(col, "")), reverse=direction == "desc")
                        if "limit" in dict(params):
                            found = found[: int(dict(params)["limit"])]
                        sel = dict(params).get("select")
                        if sel and sel != "*":
                            found = [{c: r.get(c) for c in sel.split(",")} for r in found]
                        return self._send(200, found)
                    if self.command == "POST":
                        row = dict(body)
                        now = time.strftime("%Y-%m-%dT%H:%M:%S+00:00", time.gmtime())
                        if table == "people":
                            if any(r["email"] == row["email"] for r in rows):
                                return self._send(409, {"message": "duplicate"})
                            row.setdefault("id", str(uuid.uuid4()))
                            row.setdefault("created_at", now)
                        if table == "rate_events":
                            row.setdefault("at", now)
                        if table == "reviews":
                            row.update(approved=False, created_at=now)
                        if table == "trips" and dict(params).get("on_conflict"):
                            rows[:] = [r for r in rows if not (r["person_id"] == row["person_id"] and r["id"] == row["id"])]
                        rows.append(row)
                        if "return=representation" in (self.headers.get("Prefer") or ""):
                            return self._send(201, [row])
                        return self._send(201)
                    if self.command == "DELETE":
                        rows[:] = [r for r in rows if not match(r)]
                        return self._send(204)
                return self._send(405)

            do_GET = do_POST = do_DELETE = _handle

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()


# ---------------------------------------------------------------------------
# A read-only disk, like Vercel's: only the temporary folder can be written
# ---------------------------------------------------------------------------

@contextlib.contextmanager
def read_only_disk(also_block_temp=False):
    tmp = pathlib.Path(tempfile.gettempdir()).resolve()
    blocked = []

    def allowed(path):
        if also_block_temp:
            return False
        try:
            return pathlib.Path(path).resolve().is_relative_to(tmp)
        except (TypeError, ValueError, OSError):
            return False

    def deny(path):
        blocked.append(str(path))
        raise OSError(30, "Read-only file system", str(path))

    real_open, real_write_text, real_write_bytes = builtins.open, pathlib.Path.write_text, pathlib.Path.write_bytes
    real_connect, real_mkdir = sqlite3.connect, pathlib.Path.mkdir

    def guarded_open(file, mode="r", *a, **k):
        if any(c in mode for c in "wax+") and not isinstance(file, int) and not allowed(file):
            deny(file)
        return real_open(file, mode, *a, **k)

    def guarded_write_text(self, *a, **k):
        if not allowed(self):
            deny(self)
        return real_write_text(self, *a, **k)

    def guarded_write_bytes(self, *a, **k):
        if not allowed(self):
            deny(self)
        return real_write_bytes(self, *a, **k)

    def guarded_connect(database, *a, **k):
        if database != ":memory:" and not allowed(database):
            deny(database)
        return real_connect(database, *a, **k)

    def guarded_mkdir(self, *a, **k):
        if not allowed(self):
            deny(self)
        return real_mkdir(self, *a, **k)

    builtins.open, pathlib.Path.write_text, pathlib.Path.write_bytes = guarded_open, guarded_write_text, guarded_write_bytes
    sqlite3.connect, pathlib.Path.mkdir = guarded_connect, guarded_mkdir
    try:
        yield blocked
    finally:
        builtins.open, pathlib.Path.write_text, pathlib.Path.write_bytes = real_open, real_write_text, real_write_bytes
        sqlite3.connect, pathlib.Path.mkdir = real_connect, real_mkdir


# ---------------------------------------------------------------------------
# Loading a fresh copy of the backend for each situation
# ---------------------------------------------------------------------------

FAKE_CITY = {"city": "Porto", "country": "Portugal", "lat": 41.15, "lng": -8.61,
             "areas": {"Ribeira": [{"name": "Ribeira Square", "cost": 0, "type": "sightseeing", "about": "", "estimated": False}]},
             "tips": [], "ai_checked": True}


def load_backend(env, tmp):
    """Set the environment, (re)load every backend module, and swap the internet
    for stand-ins. Returns the server module."""
    for k in ENV_KEYS:
        os.environ.pop(k, None)
    os.environ.update(env)
    import hosting, limits, people, auth, trips, reviews, ai, guide, nearby  # noqa: E401
    for mod in (hosting, limits, people, auth, trips, reviews, ai, guide, nearby):
        importlib.reload(mod)
    import server
    server = importlib.reload(server)
    limits.reset_memory()
    # local files go to the test's temporary folder, never your real ones
    people.LOCAL_DB = pathlib.Path(tmp) / "people.db"
    people._db_ready = False
    reviews.LOCAL_FILE = pathlib.Path(tmp) / "reviews.json"
    if not hosting.read_only_disk():
        server.CACHE_FILE = pathlib.Path(tmp) / "city_cache.json"
    server._cache.clear()
    # no internet: every outside service is replaced
    guide.find_city = lambda city: json.loads(json.dumps(FAKE_CITY))
    guide.suggest_cities = lambda budget, days: [{"city": "Porto"}]
    nearby.live_rates = lambda: {"base": "USD", "rates": {"EUR": 0.9}, "updated": "", "source": "test"}
    nearby.stays_and_food = lambda *a: {"stays": [], "food": [], "typical": {}, "source": "test"}
    nearby.place_info = lambda *a: {"summary": "test"}
    ai.enrich = lambda result: result
    ai.ask = lambda *a: "test answer"
    ai.autoplan = lambda *a: {"days": []}
    return server


class Base(unittest.TestCase):
    env = {}

    def setUp(self):
        self._saved_env = dict(os.environ)
        self.tmp = tempfile.mkdtemp(prefix="driftwise-test-")
        self.fake = None

    def tearDown(self):
        if self.fake:
            self.fake.close()
        os.environ.clear()
        os.environ.update(self._saved_env)
        shutil.rmtree(self.tmp, ignore_errors=True)
        with contextlib.suppress(OSError):
            (pathlib.Path(tempfile.gettempdir()) / "driftwise_city_cache.json").unlink()

    def backend(self, env, fake_supabase=False):
        env = dict(env)
        if fake_supabase:
            self.fake = FakeSupabase()
            env.update(SUPABASE_URL=self.fake.url, SUPABASE_SECRET_KEY="fake-secret")
        self.server = load_backend(env, self.tmp)
        return self.server.app.test_client()


VERCEL_PROD = {"VERCEL": "1", "VERCEL_ENV": "production", "SECRET_KEY": TEST_SECRET}
VERCEL_PREVIEW = {"VERCEL": "1", "VERCEL_ENV": "preview", "SECRET_KEY": TEST_SECRET}
RENDER = {"RENDER": "true", "SECRET_KEY": TEST_SECRET}
LOCAL = {"SECRET_KEY": TEST_SECRET}


# ---------------------------------------------------------------------------
# 1. Every route
# ---------------------------------------------------------------------------

def a_real_file(folder):
    files = sorted(p for p in (ROOT / "public" / folder).rglob("*") if p.is_file())
    return files[0].relative_to(ROOT / "public" / folder).as_posix()


def route_requests():
    """One request for every one of the 46 URL rules, and the codes that are right for it."""
    trip = {"id": "trip1", "name": "Test trip", "updatedAt": "2026-12-17T00:00:00Z", "days": []}
    areas = {"Ribeira": [{"name": "Ribeira Square", "type": "sightseeing", "cost": 0}]}
    return [
        ("GET", "/", None, {200}),
        ("GET", "/index.html", None, {200}),
        ("GET", "/explore", None, {200}),
        ("GET", "/plan", None, {200}),
        ("GET", "/login", None, {200}),
        ("GET", "/classic", None, {200}),
        ("GET", "/reviews", None, {200}),
        ("GET", "/reviews.html", None, {200}),
        ("GET", "/privacy", None, {200}),
        ("GET", "/privacy.html", None, {200}),
        ("GET", "/data.js", None, {200}),
        ("GET", "/styles.css", None, {200}),                 # /<path:name>, a classic-site file
        ("GET", "/no-such-page", None, {404}),               # /<path:name>, the React 404 page
        ("GET", "/assets/" + a_real_file("assets"), None, {200}),
        ("GET", "/photos/" + a_real_file("photos"), None, {200}),
        ("GET", "/video/" + a_real_file("video"), None, {200}),
        ("GET", "/audio/" + a_real_file("audio"), None, {200}),
        ("GET", "/data/" + a_real_file("data"), None, {200}),
        ("GET", "/api/status", None, {200}),
        ("GET", "/api/rates", None, {200}),
        ("POST", "/api/places", {"city": "Porto"}, {200}),
        ("POST", "/api/nearby", {"lat": 41.15, "lon": -8.61, "city": "Porto", "code": "PT"}, {200}),
        ("GET", "/api/placeinfo?wikidata=Q1752", None, {200}),
        ("POST", "/api/recommend", {"budget": 500, "days": 3}, {200}),
        ("POST", "/api/ask", {"city": "Porto", "country": "Portugal", "question": "When to visit?"}, {200}),
        ("POST", "/api/autoplan", {"city": "Porto", "days": 2, "budget_per_person": 300, "areas": areas}, {200}),
        ("GET", "/api/reviews", None, {200}),
        ("POST", "/api/reviews", {"rating": 5, "text": "A lovely planner to use.", "name": "T"}, {200, 503}),
        ("GET", "/api/me", None, {200}),
        ("POST", "/api/signup", {"name": "Test", "email": "t@example.test", "password": "longpassword1"}, {200, 503}),
        ("GET", "/auth/google", None, {303}),               # (off: these runs use the original accounts)
        ("GET", "/auth/callback", None, {303}),
        ("GET", "/auth/confirm", None, {303}),
        ("POST", "/auth/confirm", {}, {303}),
        ("GET", "/auth/reset", None, {303}),
        ("POST", "/auth/reset", {}, {303}),
        ("PUT", "/api/me", {"name": "Test"}, {404, 503}),
        ("POST", "/api/password/forgot", {"email": "t@example.test"}, {404, 503}),
        ("GET", "/api/my/favorites", None, {404, 503}),
        ("PUT", "/api/my/favorites/kyoto", {}, {404, 503}),
        ("DELETE", "/api/my/favorites/kyoto", {}, {404, 503}),
        ("GET", "/api/my/trips", None, {200, 503}),
        ("PUT", "/api/my/trips/trip1", trip, {200, 503}),
        ("DELETE", "/api/my/trips/trip1", {}, {200, 503}),
        ("POST", "/api/logout", {}, {200}),
        ("POST", "/api/login", {"email": "t@example.test", "password": "longpassword1"}, {200, 503}),
        ("POST", "/api/me/delete", {"password": "longpassword1"}, {200, 503}),
    ]


class RouteInventory(Base):
    def test_inventory_has_46_rules(self):
        server = load_backend(LOCAL, self.tmp)
        rules = list(server.app.url_map.iter_rules())
        self.assertEqual(len(rules), 46)
        self.assertEqual(len([r for r in rules if r.rule.startswith("/api/")]), 23)
        covered = set()
        for method, path, *_ in route_requests():
            adapter = server.app.url_map.bind("localhost")
            endpoint, _ = adapter.match(path.split("?")[0], method=method)
            covered.add((endpoint, method))
        every = {(r.endpoint, m) for r in rules for m in r.methods if m not in ("HEAD", "OPTIONS")}
        self.assertEqual(every - covered, set(), "a route has no test request")

    def _run_all(self, client, expect_accounts):
        for method, path, body, ok in route_requests():
            with self.subTest(route=f"{method} {path}"):
                r = client.open(path, method=method, json=body, headers=ORIGIN) if body is not None else client.open(path, method=method)
                why = r.get_data()[:300].decode("utf-8", "replace")
                self.assertNotEqual(r.status_code, 500, why)
                self.assertIn(r.status_code, ok, why)
                if expect_accounts and path in ("/api/signup", "/api/login", "/api/my/trips"):
                    self.assertEqual(r.status_code, 200, why)
                r.close()

    def test_every_route_locally(self):
        self._run_all(self.backend({**LOCAL, "NVIDIA_API_KEY": "x"}), expect_accounts=True)

    def test_every_route_on_render(self):
        self._run_all(self.backend({**RENDER, "NVIDIA_API_KEY": "x"}, fake_supabase=True), expect_accounts=True)

    def test_every_route_on_vercel_with_read_only_disk(self):
        client = self.backend({**VERCEL_PROD, "NVIDIA_API_KEY": "x"}, fake_supabase=True)
        with read_only_disk() as blocked:
            self._run_all(client, expect_accounts=True)
        self.assertEqual(blocked, [], f"tried to write outside the temporary folder: {blocked}")

    def test_every_route_on_vercel_preview(self):
        client = self.backend({**VERCEL_PREVIEW, "NVIDIA_API_KEY": "x"})
        with read_only_disk() as blocked:
            self._run_all(client, expect_accounts=False)
        self.assertEqual(blocked, [])


# ---------------------------------------------------------------------------
# 2. Static files for Vercel's CDN
# ---------------------------------------------------------------------------

class StaticFiles(Base):
    """The React build is split: public/ (served by Vercel's CDN) and site/index.html (Flask)."""
    FOLDERS = ["assets", "photos", "video", "audio", "data"]

    def test_layout(self):
        self.assertTrue((ROOT / "site" / "index.html").is_file())
        self.assertEqual(sorted(p.name for p in (ROOT / "site").iterdir()), ["index.html"], "site/ holds only the page")
        self.assertFalse((ROOT / "public" / "index.html").exists(), "index.html must stay with Flask, not the CDN")
        for folder in self.FOLDERS:
            self.assertTrue(any((ROOT / "public" / folder).rglob("*")), folder)

    def test_page_finds_every_script_and_style(self):
        import re
        html = (ROOT / "site" / "index.html").read_text(encoding="utf-8")
        refs = re.findall(r'(?:src|href)="/(assets/[^"]+)"', html)
        self.assertTrue(refs)
        for ref in refs:
            self.assertTrue((ROOT / "public" / ref).is_file(), ref)

    def test_media_too_big_for_a_function_is_on_the_cdn(self):
        big = [p for p in ROOT.rglob("*") if p.is_file() and p.stat().st_size > 4_500_000
               and not any(part in ("frontend", "backup", ".git", "node_modules") for part in p.relative_to(ROOT).parts)]
        for p in big:
            self.assertEqual(p.relative_to(ROOT).parts[0], "public", p)

    def test_public_is_committed_not_ignored(self):
        import subprocess
        for f in ["public/assets/x.js", "frontend/public/photos/new.webp"]:
            ignored = subprocess.run(["git", "check-ignore", "-q", "--no-index", f], cwd=ROOT).returncode == 0
            self.assertFalse(ignored, f"{f} would be left out of Git")

    def test_vercel_json(self):
        cfg = json.loads((ROOT / "vercel.json").read_text(encoding="utf-8"))
        self.assertNotIn("buildCommand", cfg, "public/ is committed; no build step is needed")
        self.assertEqual(list(cfg["functions"]), ["server.py"])
        sources = [h["source"] for h in cfg["headers"]]
        for folder in self.FOLDERS:
            self.assertIn(f"/{folder}/(.*)", sources)
        self.assertIn("immutable", json.dumps(cfg["headers"][0]))
        # the function must still contain everything Flask reads at run time
        globs = cfg["functions"]["server.py"]["excludeFiles"].strip("{}").split(",")
        needed = ["server.py", "auth.py", "trips.py", "people.py", "nearby.py", "guide.py", "ai.py", "reviews.py", "data.py", "hosting.py",
                  "limits.py", "requirements.txt", "site/index.html", "website/index.html", "website/privacy.html", "website/confirm.html",
                  "website/reviews.html", "website/styles.css", "website/script.js", "website/globe.js",
                  "website/countries.json", "website/reviews.js", "public/assets"]
        for f in needed:
            self.assertTrue((ROOT / f).exists(), f)
            self.assertFalse(any(fnmatch.fnmatch(f, g.replace("**", "*")) for g in globs), f"{f} would be left out")

    def test_python_version_file(self):
        self.assertEqual((ROOT / ".python-version").read_text().strip(), "3.12")


# ---------------------------------------------------------------------------
# 3. The sign-in cookie
# ---------------------------------------------------------------------------

class Cookie(Base):
    def _signup_cookie(self, client):
        r = client.post("/api/signup", json={"name": "Asha", "email": "asha@example.test", "password": "longpassword1"}, headers=ORIGIN)
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        return r.headers.get("Set-Cookie")

    def test_secure_on_vercel_production(self):
        client = self.backend(VERCEL_PROD, fake_supabase=True)
        with read_only_disk():
            cookie = self._signup_cookie(client)
        for flag in ["Secure", "HttpOnly", "SameSite=Lax", "driftwise_session="]:
            self.assertIn(flag, cookie)

    def test_secure_on_render(self):
        cookie = self._signup_cookie(self.backend(RENDER, fake_supabase=True))
        self.assertIn("Secure", cookie)

    def test_not_secure_on_plain_http_locally(self):
        cookie = self._signup_cookie(self.backend(LOCAL))
        self.assertNotIn("Secure", cookie)
        self.assertIn("HttpOnly", cookie)

    def test_cookie_works_on_another_copy_of_the_server(self):
        client = self.backend(VERCEL_PROD, fake_supabase=True)
        with read_only_disk():
            self._signup_cookie(client)
            limits_mod = sys.modules["limits"]
            limits_mod.reset_memory()           # a fresh copy keeps nothing in memory...
            importlib.reload(self.server)       # ...and builds its app again from the same SECRET_KEY
            other = self.server.app.test_client()
            other.set_cookie("driftwise_session", client.get_cookie("driftwise_session").value, domain="localhost")
            me = other.get("/api/me").get_json()
        self.assertEqual(me["person"]["email"], "asha@example.test")

    def test_forged_cookie_rejected(self):
        client = self.backend(VERCEL_PROD, fake_supabase=True)
        with read_only_disk():
            self._signup_cookie(client)
            value = client.get_cookie("driftwise_session").value
            client.set_cookie("driftwise_session", value[:-3] + ("aaa" if not value.endswith("aaa") else "bbb"), domain="localhost")
            self.assertIsNone(client.get("/api/me").get_json()["person"])

    def test_no_secret_key_on_vercel_switches_accounts_off(self):
        env = dict(VERCEL_PROD)
        env.pop("SECRET_KEY")
        with contextlib.redirect_stderr(io.StringIO()) as err:
            client = self.backend(env, fake_supabase=True)
        self.assertIn("SECRET_KEY isn't set", err.getvalue())
        with read_only_disk():
            r = client.post("/api/signup", json={"name": "A", "email": "a@example.test", "password": "longpassword1"}, headers=ORIGIN)
        self.assertEqual(r.status_code, 503)
        self.assertEqual([x for x in self.fake.requests if x[1] == "people"], [])

    def test_security_headers(self):
        client = self.backend(VERCEL_PROD, fake_supabase=True)
        r = client.get("/api/status")
        self.assertEqual(r.headers["X-Content-Type-Options"], "nosniff")
        self.assertEqual(r.headers["X-Frame-Options"], "SAMEORIGIN")
        self.assertIn("max-age", r.headers["Strict-Transport-Security"])
        local = self.backend(LOCAL).get("/api/status")
        self.assertNotIn("Strict-Transport-Security", local.headers)

    def test_other_websites_blocked(self):
        client = self.backend(VERCEL_PROD, fake_supabase=True)
        r = client.post("/api/login", json={"email": "a@b.co", "password": "x"}, headers={"Origin": "https://evil.example"})
        self.assertEqual(r.status_code, 403)


# ---------------------------------------------------------------------------
# 4. The place cache
# ---------------------------------------------------------------------------

class CacheFallback(Base):
    def test_cache_goes_to_temp_folder_on_vercel(self):
        repo_cache = ROOT / "city_cache.json"
        before = repo_cache.stat().st_mtime if repo_cache.exists() else None
        client = self.backend(VERCEL_PROD, fake_supabase=True)
        self.assertTrue(self.server.CACHE_FILE.resolve().is_relative_to(pathlib.Path(tempfile.gettempdir()).resolve()))
        with read_only_disk() as blocked:
            r = client.post("/api/places", json={"city": "Porto"})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(blocked, [])
        self.assertTrue(self.server.CACHE_FILE.exists())
        self.assertEqual(before, repo_cache.stat().st_mtime if repo_cache.exists() else None, "your real cache was touched")

    def test_request_still_works_when_cache_cannot_be_saved(self):
        client = self.backend(VERCEL_PROD, fake_supabase=True)
        with read_only_disk(also_block_temp=True), contextlib.redirect_stderr(io.StringIO()) as err:
            r = client.post("/api/places", json={"city": "Porto"})
            again = client.post("/api/places", json={"city": "Porto"})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(again.get_json()["city"], "Porto")   # served from memory
        self.assertIn("couldn't save the place cache", err.getvalue())


# ---------------------------------------------------------------------------
# 5. Supabase missing, turned off or failing
# ---------------------------------------------------------------------------

class SupabaseErrors(Base):
    SIGNUP = {"name": "A", "email": "a@example.test", "password": "longpassword1"}

    def test_vercel_without_supabase(self):
        client = self.backend(VERCEL_PROD)
        with read_only_disk() as blocked:
            r = client.post("/api/signup", json=self.SIGNUP, headers=ORIGIN)
            self.assertEqual(r.status_code, 503)
            self.assertIn("aren't set up", r.get_json()["error"])
            self.assertIsNone(client.get("/api/me").get_json()["person"])
            self.assertEqual(client.get("/api/my/trips").status_code, 503)
            self.assertEqual(client.get("/api/reviews").get_json()["count"], 0)
            self.assertEqual(client.post("/api/reviews", json={"rating": 5, "text": "A lovely planner to use."}).status_code, 503)
        self.assertEqual(blocked, [], "no local database or file may be attempted on Vercel")

    def test_preview_never_uses_supabase_even_if_set(self):
        client = self.backend(VERCEL_PREVIEW, fake_supabase=True)   # credentials present by mistake
        with read_only_disk():
            r = client.post("/api/signup", json=self.SIGNUP, headers=ORIGIN)
            client.post("/api/login", json=self.SIGNUP, headers=ORIGIN)
            client.get("/api/reviews")
            client.post("/api/ask", json={"city": "Porto", "question": "When to visit?"})
        self.assertEqual(r.status_code, 503)
        self.assertIn("turned off on preview", r.get_json()["error"])
        self.assertEqual(self.fake.requests, [], "a preview contacted the database")

    def test_supabase_unreachable(self):
        env = {**VERCEL_PROD, "SUPABASE_URL": "http://127.0.0.1:9", "SUPABASE_SECRET_KEY": "fake-secret"}
        client = self.backend(env)
        with read_only_disk(), contextlib.redirect_stderr(io.StringIO()):
            r = client.post("/api/signup", json=self.SIGNUP, headers=ORIGIN)
            reviews_list = client.get("/api/reviews")
        self.assertEqual(r.status_code, 503)
        self.assertIn("unavailable right now", r.get_json()["error"])
        self.assertEqual(reviews_list.status_code, 503)

    def test_wrong_supabase_key(self):
        client = self.backend(VERCEL_PROD, fake_supabase=True)
        os.environ["SUPABASE_SECRET_KEY"] = "wrong"
        with read_only_disk(), contextlib.redirect_stderr(io.StringIO()):
            r = client.post("/api/signup", json=self.SIGNUP, headers=ORIGIN)
        self.assertEqual(r.status_code, 503)
        self.assertIn("aren't set up correctly", r.get_json()["error"])

    def test_full_account_flow_through_supabase(self):
        client = self.backend(VERCEL_PROD, fake_supabase=True)
        trip = {"id": "t1", "name": "Porto trip", "updatedAt": "2026-12-17T00:00:00Z", "days": []}
        with read_only_disk() as blocked:
            self.assertEqual(client.post("/api/signup", json=self.SIGNUP, headers=ORIGIN).status_code, 200)
            self.assertEqual(client.put("/api/my/trips/t1", json=trip, headers=ORIGIN).status_code, 200)
            self.assertEqual(client.get("/api/my/trips").get_json()["trips"][0]["name"], "Porto trip")
            self.assertEqual(client.post("/api/logout", json={}, headers=ORIGIN).status_code, 200)
            self.assertEqual(client.post("/api/login", json=self.SIGNUP, headers=ORIGIN).status_code, 200)
            self.assertEqual(client.post("/api/me/delete", json={"password": "longpassword1"}, headers=ORIGIN).status_code, 200)
        self.assertEqual(blocked, [])
        stored = self.fake.tables["people"]
        self.assertTrue(all("longpassword1" not in json.dumps(p) for p in stored))


# ---------------------------------------------------------------------------
# 6. Rate limits
# ---------------------------------------------------------------------------

class RateLimits(Base):
    BAD = {"email": "nobody@example.test", "password": "wrong-password"}

    def _fresh_copy(self):
        """Act like Vercel starting another copy of the site: memory is empty."""
        sys.modules["limits"].reset_memory()

    def test_login_limit_shared_between_copies(self):
        client = self.backend(VERCEL_PROD, fake_supabase=True)
        with read_only_disk():
            codes = []
            for _ in range(10):
                self._fresh_copy()
                codes.append(client.post("/api/login", json=self.BAD, headers=ORIGIN).status_code)
            self._fresh_copy()
            blocked = client.post("/api/login", json=self.BAD, headers=ORIGIN)
        self.assertEqual(codes, [401] * 10)
        self.assertEqual(blocked.status_code, 429)
        self.assertIn("Too many tries", blocked.get_json()["error"])

    def test_ip_address_is_never_stored(self):
        client = self.backend(VERCEL_PROD, fake_supabase=True)
        with read_only_disk():
            client.post("/api/login", json=self.BAD, headers={**ORIGIN, "X-Real-IP": "203.0.113.77"})
        stored = json.dumps(self.fake.tables["rate_events"])
        self.assertTrue(self.fake.tables["rate_events"])
        self.assertNotIn("203.0.113.77", stored)

    def test_vercel_uses_x_real_ip_not_a_faked_forwarded_for(self):
        client = self.backend(VERCEL_PROD, fake_supabase=True)
        with read_only_disk():
            for i in range(10):
                client.post("/api/login", json=self.BAD, headers={**ORIGIN, "X-Real-IP": "203.0.113.5", "X-Forwarded-For": f"10.0.0.{i}"})
            r = client.post("/api/login", json=self.BAD, headers={**ORIGIN, "X-Real-IP": "203.0.113.5", "X-Forwarded-For": "10.9.9.9"})
        self.assertEqual(r.status_code, 429, "changing X-Forwarded-For must not reset the limit")

    def test_ai_daily_limit_shared_between_copies(self):
        client = self.backend({**VERCEL_PROD, "NVIDIA_API_KEY": "x", "AI_PER_DAY_TOTAL": "3"}, fake_supabase=True)
        q = {"city": "Porto", "question": "When to visit?"}
        with read_only_disk():
            codes = []
            for i in range(4):
                self._fresh_copy()
                codes.append(client.post("/api/ask", json=q, headers={"X-Real-IP": f"198.51.100.{i}"}).status_code)
        self.assertEqual(codes, [200, 200, 200, 429])

    def test_ai_per_visitor_limit(self):
        client = self.backend({**VERCEL_PROD, "NVIDIA_API_KEY": "x", "AI_PER_VISITOR_PER_HOUR": "2"}, fake_supabase=True)
        q = {"city": "Porto", "question": "When to visit?"}
        with read_only_disk():
            codes = [client.post("/api/ask", json=q, headers={"X-Real-IP": "198.51.100.9"}).status_code for _ in range(3)]
            other = client.post("/api/ask", json=q, headers={"X-Real-IP": "198.51.100.10"}).status_code
        self.assertEqual(codes, [200, 200, 429])
        self.assertEqual(other, 200)

    def test_limits_still_apply_when_supabase_is_down(self):
        env = {**VERCEL_PROD, "SUPABASE_URL": "http://127.0.0.1:9", "SUPABASE_SECRET_KEY": "fake-secret", "NVIDIA_API_KEY": "x", "AI_PER_DAY_TOTAL": "2"}
        client = self.backend(env)
        with read_only_disk(), contextlib.redirect_stderr(io.StringIO()) as err:
            codes = [client.post("/api/ask", json={"city": "Porto", "question": "When to visit?"}).status_code for _ in range(3)]
        self.assertEqual(codes, [200, 200, 429])
        self.assertIn("counting in memory instead", err.getvalue())

    def test_local_limits_unchanged(self):
        client = self.backend(LOCAL)
        codes = [client.post("/api/login", json=self.BAD, headers=ORIGIN).status_code for _ in range(11)]
        self.assertEqual(codes, [401] * 10 + [429])

    def test_review_limit(self):
        client = self.backend(VERCEL_PROD, fake_supabase=True)
        review = {"rating": 5, "text": "A lovely planner to use."}
        with read_only_disk():
            codes = []
            for _ in range(4):
                self._fresh_copy()
                codes.append(client.post("/api/reviews", json=review).status_code)
        self.assertEqual(codes, [200, 200, 200, 429])


# ---------------------------------------------------------------------------
# 7. Reviews: sending, approving and listing
# ---------------------------------------------------------------------------

class Reviews(Base):
    REVIEW = {"rating": 4, "text": "A lovely planner to use.", "name": "Asha", "place": "Porto"}

    def test_supabase_is_never_sent_approved(self):
        client = self.backend(VERCEL_PROD, fake_supabase=True)
        with read_only_disk():
            r = client.post("/api/reviews", json={**self.REVIEW, "approved": True, "created_at": "2001-01-01", "id": 1})
            self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
            self.assertEqual(client.get("/api/reviews").get_json()["count"], 0, "shown before approval")
            row, = self.fake.tables["reviews"]
            self.assertEqual({k: row[k] for k in self.REVIEW}, self.REVIEW)
            self.assertIs(row["approved"], False)
            row["approved"] = True                       # (you, in the Supabase dashboard)
            self.server.reviews._cache["time"] = 0       # (a minute later)
            shown = client.get("/api/reviews").get_json()
        self.assertEqual((shown["count"], shown["average"]), (1, 4))
        self.assertEqual(set(shown["reviews"][0]), {"name", "rating", "text", "place", "date"})

    def test_local_file_still_works_as_before(self):
        client = self.backend(LOCAL)
        self.assertEqual(client.post("/api/reviews", json={**self.REVIEW, "approved": True}).status_code, 200)
        file = pathlib.Path(self.tmp) / "reviews.json"
        saved = json.loads(file.read_text(encoding="utf-8"))
        self.assertIs(saved[0]["approved"], False)       # the field you edit to approve one
        self.assertEqual(set(saved[0]), {"name", "rating", "text", "place", "approved", "created_at"})
        self.assertEqual(client.get("/api/reviews").get_json()["count"], 0)
        saved[0]["approved"] = True
        file.write_text(json.dumps(saved), encoding="utf-8")
        self.server.reviews._cache["time"] = 0
        self.assertEqual(client.get("/api/reviews").get_json()["reviews"][0]["name"], "Asha")

    def test_bad_reviews_are_refused(self):
        client = self.backend(VERCEL_PROD, fake_supabase=True)
        with read_only_disk():
            for change in ({"rating": 0}, {"rating": 6}, {"rating": "x"}, {"text": "short"}, {"text": "x" * 601},
                           {"text": "see http://a.example and http://b.example"}, {"website": "bot"}):
                with self.subTest(change=change):
                    self.assertEqual(client.post("/api/reviews", json={**self.REVIEW, **change}).status_code, 400)
        self.assertEqual(self.fake.tables["reviews"], [])


# ---------------------------------------------------------------------------
# 8. Which database each place may use (hosting.py)
# ---------------------------------------------------------------------------

class DatabaseSafety(Base):
    TEST_DB = "https://test-project.supabase.co"
    LIVE_DB = "https://live-project.supabase.co"

    def _allowed(self, env, url, flag=None):
        import hashlib
        hosting = importlib.reload(importlib.import_module("hosting"))
        hosting.PREVIEW_DATABASE_HOST_SHA256 = hashlib.sha256(b"test-project.supabase.co").hexdigest()
        for k in ENV_KEYS:
            os.environ.pop(k, None)
        os.environ.update(env, SUPABASE_URL=url, SUPABASE_SECRET_KEY="fake-secret")
        if flag is not None:
            os.environ["PREVIEW_DATABASE"] = flag
        problem = hosting.database_problem() or ""
        self.assertNotIn("supabase.co", problem)
        self.assertNotIn("fake-secret", problem)
        pair = hosting.supabase()
        self.assertEqual(pair == (None, None), bool(problem))
        return not problem

    def test_preview_needs_the_switch_and_the_test_project(self):
        self.assertTrue(self._allowed(VERCEL_PREVIEW, self.TEST_DB, "on"))
        self.assertTrue(self._allowed(VERCEL_PREVIEW, self.TEST_DB + "/", " ON "))
        for flag in (None, "", "off", "true", "1", "yes"):
            self.assertFalse(self._allowed(VERCEL_PREVIEW, self.TEST_DB, flag), flag)
        for url in (self.LIVE_DB, "http://test-project.supabase.co", self.TEST_DB + ".evil.example",
                    "https://evil.example/test-project.supabase.co", "https://test-project.supabase.co@evil.example",
                    "https://evil.example#test-project.supabase.co", "https://x@test-project.supabase.co",
                    self.TEST_DB + ":8443", self.TEST_DB + "/rest/v1", self.TEST_DB + "?x=1",
                    "test-project.supabase.co", "https://[bad", "https://"):
            self.assertFalse(self._allowed(VERCEL_PREVIEW, url, "on"), url)

    def test_unknown_vercel_environments_follow_the_preview_rules(self):
        for name in ("", "development", "staging"):
            env = {**VERCEL_PREVIEW, "VERCEL_ENV": name}
            self.assertFalse(self._allowed(env, self.LIVE_DB, "on"), name)
            self.assertFalse(self._allowed(env, self.TEST_DB), name)

    def test_production_refuses_the_test_project(self):
        for env in (VERCEL_PROD, RENDER):
            self.assertTrue(self._allowed(env, self.LIVE_DB))
            for url in (self.TEST_DB, "https://TEST-project.supabase.co", self.TEST_DB + ":443", self.TEST_DB + "/rest/v1",
                        "http://test-project.supabase.co", "https://test-project.supabase.co."):
                for flag in (None, "on"):
                    self.assertFalse(self._allowed(env, url, flag), url)

    def test_your_computer_is_unchanged(self):
        self.assertTrue(self._allowed(LOCAL, self.LIVE_DB))
        self.assertTrue(self._allowed(LOCAL, self.TEST_DB))

    def _with_test_project(self, env, right_project):
        """A backend whose stand-in database does (or doesn't) count as the test project."""
        client = self.backend(env, fake_supabase=True)
        hosting = sys.modules["hosting"]
        hosting._is_preview_database = lambda url: right_project
        hosting._is_plain_https = lambda url: True       # (the stand-in is http://127.0.0.1)
        return client

    def test_reviews_work_on_a_preview_with_the_test_project(self):
        client = self._with_test_project({**VERCEL_PREVIEW, "PREVIEW_DATABASE": "on"}, True)
        with read_only_disk() as blocked:
            self.assertEqual(client.post("/api/reviews", json=Reviews.REVIEW).status_code, 200)
            self.assertEqual(client.get("/api/reviews").get_json()["count"], 0)
        self.assertEqual(blocked, [])
        self.assertEqual(len(self.fake.tables["reviews"]), 1)
        self.assertEqual(len(self.fake.tables["rate_events"]), 1)

    def test_preview_never_contacts_another_database(self):
        client = self._with_test_project({**VERCEL_PREVIEW, "PREVIEW_DATABASE": "on"}, False)
        with read_only_disk() as blocked:
            self.assertEqual(client.post("/api/reviews", json=Reviews.REVIEW).status_code, 503)
            r = client.post("/api/signup", json=SupabaseErrors.SIGNUP, headers=ORIGIN)
            self.assertEqual(r.status_code, 503)
        self.assertEqual((blocked, self.fake.requests), ([], []))

    def test_refused_database_on_render_does_not_fall_back_to_files(self):
        client = self._with_test_project(RENDER, True)
        self.assertEqual(client.post("/api/signup", json=SupabaseErrors.SIGNUP, headers=ORIGIN).status_code, 503)
        self.assertEqual(client.post("/api/reviews", json=Reviews.REVIEW).status_code, 503)
        self.assertIsNone(client.get("/api/me").get_json()["person"])
        self.assertEqual(client.get("/api/reviews").get_json()["count"], 0)
        self.assertEqual(self.fake.requests, [])
        self.assertFalse((pathlib.Path(self.tmp) / "people.db").exists())
        self.assertFalse((pathlib.Path(self.tmp) / "reviews.json").exists())


# ---------------------------------------------------------------------------
# 9. Your computer works exactly as before
# ---------------------------------------------------------------------------

class LocalUnchanged(Base):
    def test_local_files_still_used(self):
        client = self.backend(LOCAL)
        client.post("/api/signup", json={"name": "A", "email": "a@example.test", "password": "longpassword1"}, headers=ORIGIN)
        self.assertTrue((pathlib.Path(self.tmp) / "people.db").exists())
        client.post("/api/places", json={"city": "Porto"})
        self.assertTrue((pathlib.Path(self.tmp) / "city_cache.json").exists())
        client.post("/api/reviews", json={"rating": 5, "text": "A lovely planner to use."})
        self.assertTrue((pathlib.Path(self.tmp) / "reviews.json").exists())

    def test_simulated_disk_really_is_read_only(self):
        with read_only_disk() as blocked:
            with self.assertRaises(OSError):
                (ROOT / "should-not-exist.txt").write_text("x")
            with self.assertRaises(OSError):
                sqlite3.connect(str(ROOT / "should-not-exist.db"))
            with self.assertRaises(OSError):
                open(ROOT / "should-not-exist.txt", "w")
            ok = pathlib.Path(tempfile.gettempdir()) / "driftwise-allowed.txt"
            ok.write_text("fine")
            ok.unlink()
        self.assertEqual(len(blocked), 3)
        self.assertFalse((ROOT / "should-not-exist.txt").exists())

    def test_hosting_detection(self):
        import hosting
        os.environ.pop("VERCEL", None)
        os.environ.pop("RENDER", None)
        self.assertFalse(hosting.read_only_disk())
        self.assertFalse(hosting.uses_https())
        os.environ.update(VERCEL="1", VERCEL_ENV="development")
        self.assertFalse(hosting.uses_https())
        os.environ["VERCEL_ENV"] = "preview"
        self.assertTrue(hosting.is_preview() and hosting.uses_https() and not hosting.is_production())

    def test_user_agent_names_the_site(self):
        load_backend({**VERCEL_PROD, "VERCEL_PROJECT_PRODUCTION_URL": "driftwise.example.app"}, self.tmp)
        self.assertIn("https://driftwise.example.app", sys.modules["guide"].USER_AGENT)


if __name__ == "__main__":
    unittest.main(verbosity=2)
