# tests/test_auth.py
# Checks signing in with Supabase Auth (auth.py) against a FAKE Supabase on this
# computer. Nothing here contacts the internet, Google or a real project, so
# passing doesn't prove the real services work: see docs/ACCOUNTS.md.
#
# Run from the project folder:   python -m unittest discover -s tests -v

import base64
import concurrent.futures
import contextlib
import datetime
import hashlib
import html
import io
import json
import os
import pathlib
import re
import secrets
import sys
import threading
import time
import unittest
import urllib.parse
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import test_backend as tb  # noqa: E402

PUBLISHABLE, SECRET = "sb_publishable_test", "fake-secret"
KEYS = {"SUPABASE_PUBLISHABLE_KEY": PUBLISHABLE, "SUPABASE_SECRET_KEY": SECRET}
PASSWORD = "longpassword1"


def b64(raw):
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def now_text():
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="microseconds")


class FakeAuth:
    """Enough of Supabase Auth to test with, following its public source code:
    one-use refresh tokens, PKCE, sessions that can be ended, and its error codes."""

    def __init__(self):
        self.emails, self.email_delay = [], 0
        self.site, self.delivered = "http://localhost:5000", lambda mail: None      # what happens with an email, as a person would get it
        self.google_email = "gita@example.test"         # who Google says it is, when a browser visits
        self.favorites = []                 # (user id, place)
        self.links = {}                     # confirmation links: (token_hash, type) -> user id
        self.users, self.sessions, self.codes, self.refresh = {}, {}, {}, {}
        self.calls, self.rate, self.force = [], [], {}
        self.expires_in, self.reuse_seconds, self.refresh_delay = 3600, 10, 0
        self.trips, self.profiles, self.rest_calls = [], {}, []
        self.lose = []                      # (method, part of the path): do the work, then lose the answer
        self.lock = threading.Lock()
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def handle_any(self):
                parts = urllib.parse.urlsplit(self.path)
                query = dict(urllib.parse.parse_qsl(parts.query))
                length = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(length)) if length else None
                token = (self.headers.get("Authorization") or "").removeprefix("Bearer ")
                path = parts.path
                if path.endswith("/token") and query.get("grant_type") == "refresh_token":
                    time.sleep(fake.refresh_delay)
                with fake.lock:
                    fake.prefer = self.headers.get("Prefer") or ""
                    status, answer = fake.answer(self.command, path, query, body, token, self.headers.get("apikey"))
                    lost = next((x for x in fake.lose if x[0] == self.command and x[1] in path), None)
                    if lost:
                        fake.lose.remove(lost)
                if lost:
                    self.close_connection = True
                    return
                raw = json.dumps(answer).encode() if answer is not None else b""
                self.send_response(status)
                if status == 302:
                    self.send_header("Location", (answer or {}).get("location", "http://127.0.0.1:9/stolen"))
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            do_GET = do_POST = do_PUT = do_PATCH = do_DELETE = handle_any

        class Server(ThreadingHTTPServer):
            request_queue_size = 64

        self.server = Server(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()

    # ---- test helpers
    def add_user(self, email, password=PASSWORD, provider="email", confirmed=True, name="Asha"):
        user = {"id": str(uuid.uuid4()), "email": email, "password": password if provider == "email" else None,
                "email_confirmed_at": "2026-12-01T00:00:00Z" if confirmed else None,
                "created_at": now_text(), "updated_at": now_text(), "last_sign_in_at": None, "user_metadata": {"display_name": name}, "app_metadata": {"provider": provider, "providers": [provider]}}
        self.users[user["id"]] = user
        self.profiles[user["id"]] = {"id": user["id"], "display_name": name, "home_currency": "USD"}      # (the database trigger does this)
        return user

    def google(self, address, email):
        """What Supabase and Google do when the browser visits the authorize address."""
        q = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(address).query))
        user = next((u for u in self.users.values() if u["email"] == email), None) or self.add_user(email, provider="google")
        code = str(uuid.uuid4())
        self.codes[code] = (user["id"], q["code_challenge"])
        return urllib.parse.urlsplit(q["redirect_to"] + "&code=" + code)

    def inventory(self):
        """What inventory_query in tools/check_preview.py answers."""
        made = [u for u in self.users.values() if u["email"].startswith("driftwise-check-")]
        ids = {u["id"] for u in made}
        return {"accounts": [{"id": u["id"], "name": self.profiles[u["id"]]["display_name"], "email": u["email"], "created": u["created_at"], "providers": u["app_metadata"]["providers"]} for u in made],
                "trips": [{"row": self.row_id(t), "user": t["user_id"], "client_id": t["client_id"], "name": t["name"], "version": t["version"]} for t in self.trips if t["user_id"] in ids],
                "favorites": sum(f[0] in ids for f in self.favorites), "ai_runs": 0, "identities": len(made), "sessions": sum(s["user"] in ids for s in self.sessions.values()),
                "refresh_tokens": len(made), "one_time_tokens": 0, "mfa_factors": 0, "files": 0, "rate_events": [dict(r) for r in self.rate], "other_accounts": len(self.users) - len(made),
                "linked_tables": ["auth.identities c", "auth.sessions c", "favorites c", "profiles c", "trip_ai_runs c", "trips c"], **self._fingerprints(made, ids)}

    def _fingerprints(self, made, ids):
        printed = lambda what: hashlib.md5(json.dumps(what, sort_keys=True, default=str).encode()).hexdigest()
        when = lambda t: datetime.datetime.fromtimestamp(t["updated_at"], datetime.timezone.utc).isoformat()
        mine, rest = [t for t in self.trips if t["user_id"] in ids], [t for t in self.trips if t["user_id"] not in ids]
        others = [u for u in self.users.values() if u["id"] not in ids]
        number = lambda what: f"{len(what)} / {printed(what)[:12]}"
        wanted = {"id": "driftwise-check-trip", "name": "Check", "destination": "Porto", "country": "Portugal", "startDate": "2027-03-01", "endDate": "2027-03-02", "travellers": 2, "budget": 100, "currency": "EUR", "updatedAt": "2026-12-20T00:00:00Z"}
        as_made = lambda d: {k: v for k, v in d.items() if k not in ("days", "saveId")} == wanted and [{**x, "title": ""} for x in d["days"]] == [{"id": "d1", "title": "", "notes": "", "activities": []}]
        hearts = sum(f[0] in ids for f in self.favorites)
        none = ("public.trip_ai_runs", "public.reviews", "public.rate_events", "auth.one_time_tokens", "auth.mfa_factors", "auth.mfa_recovery_code_sets", "auth.oauth_authorizations", "auth.oauth_consents", "auth.scim_users",
                "auth.webauthn_challenges", "auth.webauthn_credentials", "auth.flow_state", "auth.audit_log_entries", "storage.objects", "storage.s3_multipart_uploads", "storage.s3_multipart_uploads_parts")
        return {"approval_d": {"check_accounts": str(len(made)), "check_profiles": str(len(made)), "check_trips": str(len(mine)), "check_trip_owners": str(len({t["user_id"] for t in mine})),
                               "check_trip_versions": ",".join(map(str, sorted(t["version"] for t in mine))), "check_favorites": str(hearts), "check_trips_elsewhere": "0", "trips_changed_by_someone_else": "0",
                               "other_accounts": number(others), "other_profiles": number([self.profiles.get(u["id"]) for u in others]), "other_trips": number(rest), "other_favorites": number([f for f in self.favorites if f[0] not in ids])},
                "trip_prints": [{"row": self.row_id(t), "title": t["data"]["days"][0]["title"], "created": when(t) if t["version"] == 1 else self.users[t["user_id"]]["created_at"], "updated": when(t),
                                 "print": printed(t), "as_made": as_made(t["data"])} for t in mine],
                "profile_prints": [{"id": u["id"], "name": self.profiles[u["id"]]["display_name"], "currency": self.profiles[u["id"]]["home_currency"], "print": printed(self.profiles[u["id"]])} for u in made],
                "related": {"public.profiles": len(made), "public.trips": len(mine), "public.favorites": hearts, "auth.users": len(made), "auth.identities": len(made),
                            "auth.sessions": sum(s["user"] in ids for s in self.sessions.values()), "auth.refresh_tokens": len(made), **dict.fromkeys(none, 0)},
                "user_tables": ["auth.identities", "auth.sessions", "public.trips", "public.favorites"], "trip_links": ["trip_ai_runs c"], "checked_at": now_text()}

    @staticmethod
    def row_id(trip):
        return str(uuid.uuid5(uuid.NAMESPACE_OID, trip["user_id"] + trip["client_id"]))

    def deliver(self, kind, to, link):
        """An email as Supabase would write it, from our own text in supabase/emails."""
        file, subject = {"email": ("confirm.html", "Confirm your email for Driftwise"), "recovery": ("reset.html", "Choose a new Driftwise password")}[kind]
        text = (pathlib.Path(__file__).resolve().parent.parent / "supabase" / "emails" / file).read_text(encoding="utf-8").replace("{{ .SiteURL }}", self.site).replace("{{ .TokenHash }}", link)
        self.delivered({"to": to, "subject": subject, "html": text, "link": html.unescape(re.search('href="([^"]+)"', text)[1])})

    def count(self, what):
        return sum(1 for c in self.calls if c[1].startswith(what))

    # ---- the service
    def _issue(self, user, session_id=None, method="password"):
        if not session_id:
            user["last_sign_in_at"] = str(time.time())
            session_id = str(uuid.uuid4())
            self.sessions[session_id] = {"user": user["id"], "amr": [{"method": method, "timestamp": int(time.time())}]}
        now = int(time.time())
        claims = {"sub": user["id"], "session_id": session_id, "exp": now + self.expires_in, "n": secrets.token_hex(4),
                  "amr": self.sessions[session_id]["amr"]}
        access = ".".join([b64(b'{"alg":"fake"}'), b64(json.dumps(claims).encode()), "sig"])
        new = secrets.token_hex(6)
        self.refresh[new] = {"session": session_id, "used": None}
        self.sessions[session_id]["access"] = access
        self.sessions[session_id]["active"] = new
        return 200, {"access_token": access, "refresh_token": new, "token_type": "bearer",
                     "expires_in": self.expires_in, "user": self._public(user)}

    def _public(self, user):
        return {k: v for k, v in user.items() if k != "password"}

    def _who(self, token):
        """(user, session id) or an error, as Supabase's requireAuthentication does."""
        try:
            part = token.split(".")[1]
            claims = json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))
        except (IndexError, ValueError):
            return None, (403, {"error_code": "bad_jwt"})
        if claims["exp"] <= time.time() or not token.endswith(".sig"):
            return None, (403, {"error_code": "bad_jwt"})
        if claims["sub"] not in self.users:
            return None, (403, {"error_code": "user_not_found"})
        if claims["session_id"] not in self.sessions:
            return None, (403, {"error_code": "session_not_found"})
        return self.users[claims["sub"]], claims["session_id"]

    # What signed-in people may write (migration 0005)
    TRIP_COLUMNS = {"name", "destination", "country", "start_date", "end_date", "travellers", "budget", "currency", "data"}

    def table(self, method, table, query, body, token, key):
        """profiles and trips, following migrations 0001, 0002 and 0005: Row Level
        Security, column rights, checks, the 200-trip limit and the version trigger."""
        self.rest_calls.append((method, table, dict(query), key))
        if key not in (PUBLISHABLE, SECRET):
            return 401, {"message": "Invalid API key"}
        if key == SECRET or not token:          # the server's key and signed-out visitors have no rights here (0005, 0006)
            return 403 if key == SECRET else 401, {"code": "42501", "message": "permission denied"}
        user, _ = self._who(token)
        if not user:
            return 401, {"code": "PGRST301", "message": "JWT"}
        for prefix, forced in self.force.items():
            if f"rest/{table}:{method}".startswith(prefix):
                return forced
        me = user["id"]
        where = {k: v.removeprefix("eq.") for k, v in query.items() if k not in ("select", "order", "limit")}

        def pick(rows):
            return [{c: r[c] for c in query.get("select", "").split(",")} for r in rows][:int(query.get("limit", 1000))]
        if table == "profiles" and method == "GET":
            return 200, pick([p for p in self.profiles.values() if p["id"] == me and where.get("id", me) == p["id"]])
        if table == "profiles" and method == "PATCH":
            if set(body) - {"display_name", "home_currency"}:
                return 403, {"code": "42501", "message": "permission denied"}
            if len(body.get("display_name", "")) > 60 or not re.fullmatch("[A-Z]{3}", body.get("home_currency", "USD")):
                return 400, {"code": "23514", "message": "check constraint"}
            mine = [p for p in self.profiles.values() if p["id"] == me and where.get("id") == me]
            for p in mine:
                p.update(body)
            return 200, pick(mine)
        if table == "favorites":
            mine = [{"user_id": u, "destination_id": d} for u, d in self.favorites
                    if u == me and where.get("destination_id", d) == d and where.get("user_id", me) == me]
            if method == "POST":
                if set(body) != {"destination_id"}:
                    return 403, {"code": "42501", "message": "permission denied"}
                if sum(u == me for u, _ in self.favorites) >= 500:
                    return 400, {"code": "P0001", "message": "favourite limit reached"}
                if (me, body["destination_id"]) in self.favorites:
                    return 409, {"code": "23505", "message": "duplicate key"}
                self.favorites.append((me, body["destination_id"]))
                return 201, [body]
            if method == "DELETE":
                self.favorites = [f for f in self.favorites if {"user_id": f[0], "destination_id": f[1]} not in mine]
            return 200, pick(mine)
        if table == "trip_ai_runs" and method == "GET":
            return 200, []
        if table != "trips":
            return 403, {"code": "42501", "message": "permission denied"}
        base = where.pop("data->>saveId", None)
        found = [t for t in self.trips if t["user_id"] == me and all(str(t[k]) == v for k, v in where.items())
                 and (base is None or t["data"].get("saveId") == (None if base == "is.null" else base))]
        if method == "GET":
            return 200, pick(sorted(found, key=lambda t: t["updated_at"], reverse=True))
        if method == "DELETE":
            self.trips = [t for t in self.trips if not any(t is f for f in found)]
            return 200, pick(found)
        if set(body) - self.TRIP_COLUMNS - ({"client_id"} if method == "POST" else set()):
            return 403, {"code": "42501", "message": "permission denied"}
        # a partial change keeps the other columns; a new row gets the table's defaults
        empty = {"name": "", "destination": "", "country": "", "start_date": None, "end_date": None, "travellers": None, "budget": None, "currency": None, "data": None}
        kept = {c: found[0].get(c, empty[c]) for c in empty} if method == "PATCH" and found else empty
        body = {**kept, **body}
        ok = (1 <= len(body["name"]) <= 120 and len(body["destination"]) <= 120 and len(body["country"]) <= 80
              and (body["travellers"] is None or 1 <= body["travellers"] <= 99) and (body["budget"] is None or body["budget"] >= 0)
              and (body["currency"] is None or re.fullmatch("[A-Z]{3}", body["currency"])) and isinstance(body["data"], dict)
              and not (body["start_date"] and body["end_date"] and body["end_date"] < body["start_date"])
              and len(json.dumps(body["data"], ensure_ascii=False).encode("utf-8", "replace")) <= 500_000)
        if "\\u0000" in json.dumps(body):
            return 400, {"code": "22P05", "message": "unsupported Unicode escape sequence"}
        body = {**body, "data": json.loads(json.dumps(body["data"], sort_keys=True))}        # (jsonb reorders the keys)
        if method == "PATCH":
            if found and not ok:
                return 400, {"code": "23514", "message": "check constraint"}
            for t in found:
                t.update(body, version=t["version"] + 1, updated_at=time.time())
            return 200, pick(found)
        if sum(t["user_id"] == me for t in self.trips) >= 200:          # the trigger runs before the unique index is checked
            return 400, {"code": "P0001", "message": "trip limit reached"}
        if not ok:
            return 400, {"code": "23514", "message": "check constraint"}
        if any(t["user_id"] == me and t["client_id"] == body["client_id"] for t in self.trips):
            return 409, {"code": "23505", "message": "duplicate key"}
        row = {**body, "user_id": me, "version": 1, "updated_at": time.time()}
        self.trips.append(row)
        return 201, pick([row])

    def answer(self, method, path, query, body, token, key):
        if path.startswith("/rest/v1/rate_events"):
            if key != SECRET:
                return 401, {"code": "42501", "message": "permission denied"}
            if tb.server_key_refused(method, "rate_events", query, body, self.prefer):
                return 403, {"code": "42501", "message": "permission denied for table rate_events"}
            if method == "POST":
                self.rate.append({**body, "id": len(self.rate) + 1, "at": now_text()})
                return 201, None
            found = [r for r in self.rate if all(query.get(c, "eq." + r[c]) == "eq." + r[c] for c in ("kind", "who"))]
            if method == "DELETE":
                times = re.findall('"([^"]+)"', query["at"]) if query.get("at", "").startswith("in.(") else []
                gone = [r for r in found if r["at"] in times]
                self.rate = [r for r in self.rate if r not in gone]
                return 204, None            # (with this key it can only be return=minimal)
            return 200, [{c: r[c] for c in ("kind", "who", "at")} for r in found][:int(query.get("limit", 1000))]
        if path.startswith("/rest/v1/reviews") and key == SECRET:
            if tb.server_key_refused(method, "reviews", query, body, self.prefer):
                return 403, {"code": "42501", "message": "permission denied for table reviews"}
            return (200, []) if method == "GET" else (201, None)
        if path.startswith("/rest/v1/"):
            return self.table(method, path.removeprefix("/rest/v1/"), query, body, token, key)
        path = path.removeprefix("/auth/v1/")
        grant = query.get("grant_type", "")
        self.calls.append((method, f"{path}:{grant}" if grant else path, key, body))
        for prefix, forced in self.force.items():
            if f"{path}:{grant}".startswith(prefix):
                return forced
        if path == "authorize":                 # (a page the browser visits, so without a key: Google says yes at once)
            back = self.google("?" + urllib.parse.urlencode(query), self.google_email)
            return 302, {"location": back.geturl()}
        if path.startswith("admin/") and key == PUBLISHABLE:
            return 403, {"error_code": "not_admin"}
        if key != (SECRET if path.startswith("admin/") else PUBLISHABLE):
            return 401, {"message": "Invalid API key"}

        if path == "verify":
            user_id = self.links.pop((body["token_hash"], body["type"]), None)
            if not user_id:
                return 403, {"error_code": "otp_expired"}
            self.users[user_id]["email_confirmed_at"] = "2026-12-20T00:00:00Z"
            return self._issue(self.users[user_id], method="recovery" if body["type"] == "recovery" else "otp")
        if path == "recover":
            user = next((u for u in self.users.values() if u["email"] == body["email"]), None)
            if user:                        # (only real accounts get an email: that's why ours must hide any difference)
                time.sleep(self.email_delay)
                link = secrets.token_hex(16)
                self.links[(link, "recovery")] = user["id"]
                self.emails.append((user["email"], link))
                self.deliver("recovery", user["email"], link)
            return 200, {}
        if path == "user" and method == "PUT":
            user, rest = self._who(token)
            if not user:
                return rest
            if body["password"] == user["password"]:
                return 422, {"error_code": "same_password"}
            if body["password"].startswith("password"):
                return 422, {"error_code": "weak_password"}
            user["password"] = body["password"]
            if "email" not in user["app_metadata"]["providers"]:
                user["app_metadata"]["providers"].append("email")
            self.sessions = {k: s for k, s in self.sessions.items() if s["user"] != user["id"] or k == rest}
            return 200, self._public(user)
        if path == "signup":
            if any(u["email"] == body["email"] for u in self.users.values()):
                return 200, {"id": str(uuid.uuid4()), "email": body["email"], "identities": []}   # hidden on purpose
            user = self.add_user(body["email"], body["password"], confirmed=False, name=body["data"]["display_name"])
            link = secrets.token_hex(28)
            self.links[(link, "email")] = user["id"]
            self.deliver("email", user["email"], link)
            return 200, self._public(user)
        if path == "token" and grant == "password":
            user = next((u for u in self.users.values() if u["email"] == body["email"]), None)
            if not user or not user["password"] or user["password"] != body["password"]:
                return 400, {"error_code": "invalid_credentials"}
            if not user["email_confirmed_at"]:
                return 400, {"error_code": "email_not_confirmed"}
            return self._issue(user)
        if path == "token" and grant == "pkce":
            if body["auth_code"] not in self.codes:
                return 404, {"error_code": "flow_state_not_found"}
            user_id, challenge = self.codes[body["auth_code"]]
            if b64(hashlib.sha256(body["code_verifier"].encode()).digest()) != challenge:
                return 400, {"error_code": "bad_code_verifier"}
            del self.codes[body["auth_code"]]
            return self._issue(self.users[user_id], method="oauth")
        if path == "token" and grant == "refresh_token":
            found = self.refresh.get(body["refresh_token"])
            if not found or found["session"] not in self.sessions:
                return 400, {"error_code": "refresh_token_not_found"}
            session = self.sessions[found["session"]]
            user = self.users[session["user"]]
            if found["used"] is not None:
                if time.time() - found["used"] < self.reuse_seconds:
                    return 200, {"access_token": session["access"], "refresh_token": session["active"],
                                 "expires_in": self.expires_in, "user": self._public(user)}
                del self.sessions[found["session"]]          # reuse outside the window ends the whole session
                return 400, {"error_code": "refresh_token_already_used"}
            found["used"] = time.time()
            return self._issue(user, found["session"])
        if path == "user" and method == "GET":
            user, rest = self._who(token)
            return (200, self._public(user)) if user else rest
        if path == "logout":
            user, rest = self._who(token)
            if not user:
                return rest
            scope = query.get("scope", "global")
            self.sessions = {k: s for k, s in self.sessions.items() if s["user"] != user["id"]
                             or (scope == "local" and k != rest) or (scope == "others" and k == rest)}
            return 204, None
        if path == "settings":
            return 200, {"external": {"google": True, "email": True}, "mailer_autoconfirm": False, "disable_signup": False}
        if path == "admin/users" and method == "GET":
            return 200, {"users": [self._public(u) for u in self.users.values()][:int(query.get("per_page", 50))]}
        if path == "admin/users" and method == "POST":
            return 200, self._public(self.add_user(body["email"], body["password"], confirmed=body["email_confirm"], name=body["user_metadata"]["display_name"]))
        if path.startswith("admin/users/") and method == "GET":
            user = self.users.get(path.rsplit("/", 1)[1])
            return (200, self._public(user)) if user else (404, {"error_code": "user_not_found"})
        if path.startswith("admin/users/") and method == "DELETE":
            gone = path.rsplit("/", 1)[1]
            if self.users.pop(gone, None) is None:
                return 404, {"error_code": "user_not_found"}
            self.profiles.pop(gone, None)
            self.favorites = [f for f in self.favorites if f[0] != gone]
            self.trips = [t for t in self.trips if t["user_id"] != gone]          # on delete cascade
            return 200, {}
        return 404, {"error_code": "not_found"}


class AuthBase(tb.Base):
    ENV = tb.VERCEL_PROD

    def setUp(self):
        super().setUp()
        self.fake = FakeAuth()
        self.log = io.StringIO()
        quiet = contextlib.redirect_stderr(self.log)
        quiet.__enter__()
        self.addCleanup(quiet.__exit__, None, None, None)
        self.client = self.backend({**self.ENV, **KEYS, "SUPABASE_URL": self.fake.url})
        self.auth = sys.modules["auth"]
        self.auth.STEADY_SECONDS = 0        # (only the test about it waits)

    @property
    def cookie_name(self):
        return ("" if self.ENV is tb.LOCAL else "__Host-") + "driftwise_auth"

    def new_browser(self, copy_of=None):
        other = self.server.app.test_client()
        if copy_of:
            other.set_cookie(self.cookie_name, copy_of.get_cookie(self.cookie_name).value, domain="localhost")
        return other

    def post(self, path, body=None, client=None, headers=tb.ORIGIN):
        return (client or self.client).post(path, json=body if body is not None else {}, headers=headers)

    def login(self, email="asha@example.test", client=None, password=PASSWORD):
        return self.post("/api/login", {"email": email, "password": password}, client)

    def me(self, client=None):
        return (client or self.client).get("/api/me").get_json().get("person")

    def google_login(self, email="gita@example.test", client=None, next_page="/explore"):
        client = client or self.client
        start = client.get("/auth/google?next=" + next_page)
        back = self.fake.google(start.headers["Location"], email)
        return client.get(f"{back.path}?{back.query}")

    def edit_cookie(self, client=None, **change):
        """Change what's inside the signed cookie (only possible here, with the key)."""
        client = client or self.client
        with self.server.app.app_context():
            signer = self.auth._signer("auth")
            value = {**signer.loads(client.get_cookie(self.cookie_name).value), **change}
            client.set_cookie(self.cookie_name, signer.dumps(value), domain="localhost")


class EmailSignIn(AuthBase):
    def test_login_works_and_hides_the_tokens(self):
        user = self.fake.add_user("asha@example.test")
        r = self.login("  ASHA@example.test ")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.get_json(), {"person": {"id": user["id"], "name": "Asha", "email": "asha@example.test",
                                                  "currency": "USD", "password": True, "google": False}})
        self.assertEqual(self.me()["id"], user["id"])
        session = next(iter(self.fake.sessions.values()))
        everything = r.get_data(as_text=True) + self.client.get("/api/me").get_data(as_text=True)
        self.assertNotIn(session["access"], everything)
        self.assertNotIn(session["active"], everything)

    def test_login_failures_look_the_same(self):
        self.fake.add_user("asha@example.test")
        answers = [self.login(password="wrong-password"), self.login("nobody@example.test"),
                   self.post("/api/login", {}), self.post("/api/login", {"email": "x", "password": "y"}),
                   self.post("/api/login", {"email": "asha@example.test"})]
        self.assertEqual({(r.status_code, r.get_data()) for r in answers}, {(401, answers[0].get_data())})
        self.assertFalse(any(r.headers.get("Set-Cookie") for r in answers))

    def test_sign_up_waits_for_the_email_and_never_reveals_accounts(self):
        body = {"name": "Asha", "email": "new@example.test", "password": PASSWORD}
        first = self.post("/api/signup", body)
        self.assertEqual(first.status_code, 202)
        self.assertTrue(first.get_json()["confirm_email"])
        self.assertIsNone(first.headers.get("Set-Cookie"))
        self.assertEqual(self.fake.calls[-1][3]["data"], {"display_name": "Asha"})   # the name the database trigger reads
        again = self.post("/api/signup", body)
        self.fake.force["signup"] = (422, {"error_code": "user_already_exists"})
        third = self.post("/api/signup", body)
        self.assertEqual({(r.status_code, r.get_data()) for r in (first, again, third)}, {(202, first.get_data())})
        r = self.login("new@example.test")
        self.assertEqual((r.status_code, r.get_json()["code"]), (403, "confirm_email"))

    def test_sign_up_problems(self):
        good = {"name": "A", "email": "a@example.test", "password": PASSWORD}
        for change in ({"name": ""}, {"email": "x"}, {"password": "short"}, {"password": "é" * 40}):
            self.assertEqual(self.post("/api/signup", {**good, **change}).status_code, 400, change)
        self.assertEqual(self.fake.count("signup"), 0)
        self.server.limits = sys.modules["limits"]
        for code, status in (("weak_password", 400), ("email_address_invalid", 400), ("email_address_not_authorized", 503)):
            self.fake.rate.clear()
            self.fake.force["signup"] = (422, {"error_code": code})
            self.assertEqual(self.post("/api/signup", good).status_code, status, code)

    def test_a_session_is_never_given_to_an_unconfirmed_email(self):
        self.fake.add_user("a@example.test", confirmed=False)
        answer = self.fake._issue(next(iter(self.fake.users.values())))
        self.fake.force["token:password"] = answer          # even if Supabase were set up to allow it
        r = self.login("a@example.test")
        self.assertEqual(r.status_code, 403)
        self.assertIsNone(r.headers.get("Set-Cookie"))

    def test_service_problems(self):
        self.fake.add_user("asha@example.test")
        for forced, status in (((500, {}), 503), ((302, None), 503), ((429, {}), 429), ((401, {"message": "Invalid API key"}), 503),
                               ((200, []), 503), ((200, {"access_token": "x"}), 503)):
            self.fake.force["token:password"] = forced
            r = self.login()
            self.assertEqual(r.status_code, status, forced)
            self.assertIsNone(r.headers.get("Set-Cookie"))
        os.environ["SUPABASE_URL"] = "http://127.0.0.1:9"
        self.assertEqual(self.login().status_code, 503)

    def test_login_limit(self):
        self.assertEqual([self.login("n@example.test").status_code for _ in range(11)], [401] * 10 + [429])


class CookieSafety(AuthBase):
    def test_attributes_online(self):
        self.fake.add_user("asha@example.test")
        cookie, = self.login().headers.getlist("Set-Cookie")
        self.assertTrue(cookie.startswith("__Host-driftwise_auth="))
        flags = {p.strip() for p in cookie.split(";")[1:]}
        self.assertLessEqual({"Secure", "HttpOnly", "Path=/", "SameSite=Lax", "Max-Age=2592000"}, flags)
        self.assertNotIn("domain", cookie.lower())
        flow, = self.client.get("/auth/google").headers.getlist("Set-Cookie")
        self.assertTrue(flow.startswith("__Host-driftwise_flow="))
        for flag in ("Secure", "HttpOnly", "Path=/", "SameSite=Lax", "Max-Age=600"):
            self.assertIn(flag, flow)

    def test_changed_or_borrowed_cookies_are_refused(self):
        self.fake.add_user("asha@example.test")
        self.login()
        good = self.client.get_cookie(self.cookie_name).value
        calls = len(self.fake.calls)
        with self.server.app.app_context():
            other_kind = self.auth._signer("flow").dumps({"a": "x", "r": "x", "e": 9e9, "u": "x"})
            wrong_shape = self.auth._signer("auth").dumps(["x"])
        for bad in (good[:-3] + "abc", "x" + good, "", "a.b.c", other_kind, wrong_shape):
            browser = self.new_browser()
            browser.set_cookie(self.cookie_name, bad, domain="localhost")
            self.assertIsNone(self.me(browser), bad[:20])
        self.assertEqual(len(self.fake.calls), calls, "a bad cookie must not reach Supabase")

    def test_a_cookie_too_big_for_browsers_is_an_error_not_a_silent_failure(self):
        user = self.fake.add_user("asha@example.test")
        status, answer = self.fake._issue(user)
        self.fake.force["token:password"] = (status, {**answer, "access_token": secrets.token_urlsafe(5000)})
        r = self.login()
        self.assertEqual(r.status_code, 503)
        self.assertIsNone(r.headers.get("Set-Cookie"))

    def test_the_cookie_is_only_sent_when_it_changes(self):
        self.fake.add_user("asha@example.test")
        self.login()
        self.assertIsNone(self.client.get("/api/me").headers.get("Set-Cookie"))


class LocalCookie(AuthBase):
    ENV = tb.LOCAL

    def test_works_over_plain_http_on_your_computer(self):
        self.fake.add_user("asha@example.test")
        cookie = self.login().headers["Set-Cookie"]
        self.assertTrue(cookie.startswith("driftwise_auth="))
        self.assertNotIn("Secure", cookie)
        self.assertIn("HttpOnly", cookie)
        self.assertIsNotNone(self.me())
        self.assertFalse((pathlib.Path(self.tmp) / "people.db").exists(), "the local account file must not be used")


class Google(AuthBase):
    def start(self, client=None, query=""):
        r = (client or self.client).get("/auth/google" + query)
        self.assertEqual(r.status_code, 302)
        address = urllib.parse.urlsplit(r.headers["Location"])
        return r.headers["Location"], dict(urllib.parse.parse_qsl(address.query))

    def test_start_uses_pkce_and_state(self):
        where, q = self.start()
        self.assertTrue(where.startswith(self.fake.url + "/auth/v1/authorize?"))
        self.assertEqual((q["provider"], q["code_challenge_method"], q["prompt"]), ("google", "s256", "select_account"))
        self.assertRegex(q["code_challenge"], r"^[A-Za-z0-9_-]{43}$")
        back = urllib.parse.urlsplit(q["redirect_to"])
        self.assertEqual((back.scheme, back.netloc, back.path), ("https", "localhost", "/auth/callback"))
        with self.server.app.app_context():
            flow = self.auth._signer("flow").loads(self.client.get_cookie("__Host-driftwise_flow").value)
        self.assertEqual(back.query, "state=" + flow["s"])
        self.assertEqual(b64(hashlib.sha256(flow["v"].encode()).digest()), q["code_challenge"])
        self.assertNotIn(flow["v"], where, "the verifier must never be sent to the browser's address bar")
        _, q2 = self.start()
        self.assertNotEqual(q["code_challenge"], q2["code_challenge"])
        self.assertNotEqual(q["redirect_to"], q2["redirect_to"])

    def test_whole_flow(self):
        r = self.google_login()
        self.assertEqual((r.status_code, r.headers["Location"]), (303, "/explore"))
        self.assertEqual((r.headers["Cache-Control"], r.headers["Referrer-Policy"]), ("no-store", "no-referrer"))
        self.assertIsNone(self.client.get_cookie("__Host-driftwise_flow"), "the flow cookie must be removed")
        self.assertEqual(self.me()["email"], "gita@example.test")

    def finish(self, client, query):
        r = client.get("/auth/callback" + query)
        self.assertEqual(r.status_code, 303)
        return r.headers["Location"]

    def test_bad_callbacks(self):
        def fresh():
            browser = self.new_browser()
            where, _ = self.start(browser)
            return browser, self.fake.google(where, "gita@example.test").query
        failed, expired = "/login?problem=failed", "/login?problem=expired"
        browser, query = fresh()
        state, code = query.split("&")
        self.assertEqual(self.finish(self.new_browser(), "?" + query), expired)          # another browser: no flow cookie
        for bad in ("?state=wrong&" + code, "?" + code, "?state=&" + code, "?state=%C3%A9&" + code,
                    "?" + state, "?" + state + "&code=", "?" + state + "&code=<script>",
                    "?" + state + "&code=" + str(uuid.uuid4()), "?" + state + "&error=server_error"):
            browser, query = fresh()
            state_now = query.split("&")[0]
            self.fake.rate.clear()
            self.assertEqual(self.finish(browser, bad.replace(state, state_now)), failed, bad)
            self.assertIsNone(self.me(browser))
        browser, query = fresh()
        self.assertEqual(self.finish(browser, "?" + query.split("&")[0] + "&error=access_denied&error_description=<b>x"),
                         "/login?problem=cancelled")

    def test_wrong_state_never_reaches_supabase(self):
        self.start()
        self.finish(self.client, "?state=wrong&code=" + str(uuid.uuid4()))
        self.assertEqual(self.fake.count("token"), 0)

    def test_each_try_works_once(self):
        where, _ = self.start()
        query = self.fake.google(where, "gita@example.test").query
        flow = self.client.get_cookie("__Host-driftwise_flow").value
        self.assertEqual(self.finish(self.client, "?" + query), "/plan")
        self.assertEqual(self.finish(self.client, "?" + query), "/login?problem=expired")
        replay = self.new_browser()                                # even with a copy of the flow cookie
        replay.set_cookie("__Host-driftwise_flow", flow, domain="localhost")
        self.assertEqual(self.finish(replay, "?" + query), "/login?problem=failed")

    def test_a_code_from_another_sign_in_is_useless(self):
        """Login CSRF: an attacker can't sign a visitor in to the attacker's account."""
        attacker, visitor = self.new_browser(), self.new_browser()
        bad_code = self.fake.google(self.start(attacker)[0], "attacker@example.test").query.split("&")[1]
        _, q = self.start(visitor)
        state = urllib.parse.urlsplit(q["redirect_to"]).query
        self.assertEqual(self.finish(visitor, f"?{state}&{bad_code}"), "/login?problem=failed")   # the PKCE check fails
        self.assertIsNone(self.me(visitor))

    def test_flow_runs_out(self):
        where, _ = self.start()
        query = self.fake.google(where, "gita@example.test").query
        self.auth.FLOW_SECONDS = -1
        self.assertEqual(self.finish(self.client, "?" + query), "/login?problem=expired")

    def test_only_goes_on_to_our_own_pages(self):
        for bad in ("https://evil.example", "//evil.example", "/\\evil.example", "javascript:alert(1)", "/plan@evil.example", ""):
            r = self.google_login(client=self.new_browser(), next_page=urllib.parse.quote(bad, safe=""))
            self.assertEqual(r.headers["Location"], "/plan", bad)

    def test_service_down(self):
        where, _ = self.start()
        query = self.fake.google(where, "gita@example.test").query
        self.fake.force["token:pkce"] = (500, {})
        self.assertEqual(self.finish(self.client, "?" + query), "/login?problem=unavailable")


class Renewing(AuthBase):
    def setUp(self):
        super().setUp()
        self.user = self.fake.add_user("asha@example.test")
        self.login()

    def expire(self):
        self.edit_cookie(e=int(time.time()) - 5)

    def tokens(self, client=None):
        with self.server.app.app_context():
            return self.auth._signer("auth").loads((client or self.client).get_cookie(self.cookie_name).value)

    def test_expired_token_is_renewed_and_rotated(self):
        old = self.tokens()
        self.expire()
        self.assertEqual(self.me()["id"], self.user["id"])
        new = self.tokens()
        self.assertNotEqual((old["a"], old["r"]), (new["a"], new["r"]))
        self.assertGreater(new["e"], time.time() + 3000)
        self.assertEqual(self.fake.count("token:refresh"), 1)
        self.me()
        self.assertEqual(self.fake.count("token:refresh"), 1, "a good token must not be renewed again")

    def test_token_refused_early_is_renewed_once(self):
        self.edit_cookie(a="not.a.token")
        self.assertIsNotNone(self.me())
        self.assertEqual(self.fake.count("token:refresh"), 1)

    def _together(self, browsers):
        ready = threading.Barrier(len(browsers))

        def go(browser):
            ready.wait()
            return browser.get("/api/me")
        with concurrent.futures.ThreadPoolExecutor(len(browsers)) as pool:
            return list(pool.map(go, browsers))

    def test_many_requests_at_once_renew_only_once(self):
        self.fake.reuse_seconds = 0              # the strictest case: a second use would end the session
        self.fake.refresh_delay = 0.3
        self.expire()
        browsers = [self.new_browser(self.client) for _ in range(12)]
        answers = self._together(browsers)
        self.assertEqual([r.get_json()["person"]["id"] for r in answers], [self.user["id"]] * 12)
        self.assertEqual(self.fake.count("token:refresh"), 1)
        self.assertEqual(len({self.tokens(b)["r"] for b in browsers}), 1)
        self.assertIsNotNone(self.me(browsers[5]))

    def test_a_token_that_still_works_is_used_when_supabase_is_busy(self):
        self.edit_cookie(e=int(time.time()) + 30)
        for forced in ((429, {}), (500, {})):
            self.fake.force = {"token:refresh": forced}
            self.assertIsNotNone(self.me(), forced)

    def test_failure_is_shared_with_waiting_requests(self):
        self.fake.refresh_delay = 0.3
        self.fake.force["token:refresh"] = (500, {})
        self.expire()
        answers = self._together([self.new_browser(self.client) for _ in range(6)])
        self.assertEqual({r.status_code for r in answers}, {503})
        self.assertLess(self.fake.count("token:refresh"), 6)

    def test_two_copies_of_the_site_at_once(self):
        self.expire()
        second = self.new_browser(self.client)
        self.assertIsNotNone(self.me())
        self.auth._renewals.clear()              # another copy of the site doesn't share our memory
        self.assertIsNotNone(self.me(second))    # Supabase's 10-second allowance covers it
        self.assertEqual(self.tokens()["r"], self.tokens(second)["r"])

    def test_old_refresh_token_used_later_is_refused(self):
        self.expire()
        stale = self.new_browser(self.client)
        self.me()
        self.auth._renewals.clear()
        self.fake.reuse_seconds = 0
        r = stale.get("/api/me")
        self.assertIsNone(r.get_json()["person"])
        self.assertIsNone(r.headers.get("Set-Cookie"), "it must not remove a newer cookie")
        self.assertIsNone(self.me(), "Supabase ended the session, so nobody keeps it")

    def test_ended_session_clears_the_cookie(self):
        self.fake.sessions.clear()
        r = self.client.get("/api/me")
        self.assertIsNone(r.get_json()["person"])
        self.assertIn("Max-Age=0", r.headers["Set-Cookie"])
        self.assertIn("Secure", r.headers["Set-Cookie"])

    def test_an_outage_or_wrong_key_does_not_sign_people_out(self):
        for forced in ((500, {}), (401, {"message": "Invalid API key"}), (429, {})):
            for path in ("user", "token:refresh"):
                self.fake.force = {path: forced}
                self.expire()
                r = self.client.get("/api/me")
                self.assertIn(r.status_code, (429, 503))
                self.assertNotIn("Max-Age=0", r.headers.get("Set-Cookie", ""))
                self.auth._renewals.clear()
        self.fake.force = {}
        self.assertIsNotNone(self.me())

    def test_old_cookies_run_out(self):
        self.auth.SESSION_SECONDS = -1
        self.assertIsNone(self.me())


class SignOut(AuthBase):
    def test_ends_the_session_everywhere_the_cookie_went(self):
        self.fake.add_user("asha@example.test")
        self.login()
        copy = self.new_browser(self.client)
        r = self.post("/api/logout")
        self.assertEqual(r.status_code, 200)
        self.assertIn("Max-Age=0", r.headers["Set-Cookie"])
        self.assertIsNone(self.client.get_cookie(self.cookie_name))
        self.assertEqual(self.fake.sessions, {})
        self.assertIsNone(self.me(copy), "a copied cookie must stop working")

    def test_with_an_expired_token(self):
        self.fake.add_user("asha@example.test")
        self.login()
        self.edit_cookie(e=1)
        self.post("/api/logout")
        self.assertEqual(self.fake.sessions, {})

    def test_other_devices_stay_signed_in(self):
        self.fake.add_user("asha@example.test")
        phone = self.new_browser()
        self.login()
        self.login(client=phone)
        self.post("/api/logout")
        self.assertIsNotNone(self.me(phone))

    def test_works_when_supabase_is_down_or_nobody_is_signed_in(self):
        self.assertEqual(self.post("/api/logout").status_code, 200)
        self.fake.add_user("asha@example.test")
        self.login()
        self.fake.force["logout"] = (500, {})
        self.assertEqual(self.post("/api/logout").status_code, 200)
        self.assertIsNone(self.me())


class OtherWebsites(AuthBase):
    """CSRF: another website must not be able to change an account."""
    ROUTES = [("POST", "/api/signup"), ("POST", "/api/login"), ("POST", "/api/logout"), ("POST", "/api/me/delete"),
              ("PUT", "/api/my/trips/t1"), ("DELETE", "/api/my/trips/t1"), ("POST", "/auth/confirm"),
              ("PUT", "/api/me"), ("POST", "/api/password/forgot"), ("POST", "/auth/reset"),
              ("PUT", "/api/my/favorites/kyoto"), ("DELETE", "/api/my/favorites/kyoto")]

    def test_every_account_route_is_covered(self):
        unsafe = {(m, r.rule.replace("<trip_id>", "t1").replace("<place_id>", "kyoto")) for r in self.server.app.url_map.iter_rules()
                  for m in r.methods & {"POST", "PUT", "PATCH", "DELETE"}}
        not_accounts = {("POST", p) for p in ("/api/places", "/api/recommend", "/api/nearby", "/api/autoplan", "/api/ask", "/api/reviews")}
        self.assertEqual(unsafe - not_accounts, set(self.ROUTES), "a new route needs the CSRF check")

    def test_refused(self):
        self.fake.add_user("asha@example.test")
        self.login()
        calls = len(self.fake.calls)
        for headers in ({}, {"Origin": ""}, {"Origin": "null"}, {"Origin": "https://evil.example"}, {"Origin": "http://localhost.evil.example"},
                        {"Origin": "http://localhost:8080"}, {"Origin": "https://[bad"}, {"Sec-Fetch-Site": "cross-site"},
                        {"Sec-Fetch-Site": "same-site"}, {"Sec-Fetch-Site": "none"},
                        {"Origin": "https://evil.example", "Sec-Fetch-Site": "same-origin"}):
            for method, path in self.ROUTES:
                r = self.client.open(path, method=method, json={"password": PASSWORD}, headers=headers)
                self.assertEqual(r.status_code, 403, (headers, path))
        self.assertEqual(len(self.fake.calls), calls)
        self.assertIsNotNone(self.me())

    def test_allowed(self):
        self.fake.add_user("asha@example.test")
        body = {"email": "asha@example.test", "password": PASSWORD}
        self.assertEqual(self.post("/api/login", body, headers={"Sec-Fetch-Site": "same-origin"}).status_code, 200)
        r = self.client.post("/api/login", data=body, headers=tb.ORIGIN)     # a plain form, not JSON
        self.assertEqual(r.status_code, 415)


class Identity(AuthBase):
    def test_two_people_never_mix(self):
        people_ = [self.fake.add_user(f"p{i}@example.test", name=f"P{i}") for i in range(6)]
        browsers = [self.new_browser() for _ in people_]
        for person, browser in zip(people_, browsers):
            self.fake.rate.clear()
            self.login(person["email"], browser)
            self.edit_cookie(browser, e=1)           # make everyone renew at the same time too
        self.fake.refresh_delay = 0.05

        def check(i):
            return self.me(browsers[i % 6])["id"] == people_[i % 6]["id"]
        for _ in range(4):
            with concurrent.futures.ThreadPoolExecutor(6) as pool:
                self.assertTrue(all(pool.map(check, range(6))))
        self.post("/api/logout", client=browsers[0])
        self.assertIsNone(self.me(browsers[0]))
        self.assertEqual(self.me(browsers[1])["id"], people_[1]["id"])

    def test_ids_from_the_page_are_ignored(self):
        a, b = self.fake.add_user("a@example.test"), self.fake.add_user("b@example.test")
        r = self.post("/api/login", {"email": "a@example.test", "password": PASSWORD, "id": b["id"], "user_id": b["id"]})
        self.assertEqual(r.get_json()["person"]["id"], a["id"])
        with self.client.session_transaction(base_url="https://localhost") as s:
            s["person"] = b["id"]                     # a leftover cookie from the original accounts
        self.assertEqual(self.me()["id"], a["id"])
        self.post("/api/me/delete", {"password": PASSWORD, "id": b["id"]})
        self.assertEqual(list(self.fake.users), [b["id"]])

    def test_original_cookie_alone_signs_nobody_in(self):
        user = self.fake.add_user("a@example.test")
        with self.client.session_transaction(base_url="https://localhost") as s:
            s["person"] = user["id"]
        self.assertIsNone(self.me())

    def test_tokens_for_someone_else_are_refused(self):
        a, b = self.fake.add_user("a@example.test"), self.fake.add_user("b@example.test")
        self.login("a@example.test")
        self.edit_cookie(u=b["id"])
        self.assertIsNone(self.me())
        self.login("a@example.test")
        self.fake.force["token:refresh"] = self.fake._issue(b)
        self.edit_cookie(e=1)
        self.assertIsNone(self.me())

    def test_no_sign_in_needed_credentials(self):
        self.assertIsNone(self.me())
        self.assertEqual(self.client.get("/api/my/trips").status_code, 401)
        self.assertEqual(self.post("/api/me/delete", {"password": PASSWORD}).status_code, 401)
        self.assertEqual(self.fake.calls, [])


class Deleting(AuthBase):
    def delete(self, password=None, client=None):
        return self.post("/api/me/delete", {"password": password} if password else {}, client)

    def test_with_the_password(self):
        user = self.fake.add_user("asha@example.test")
        self.login()
        self.assertEqual(self.delete("wrong-password").status_code, 401)
        self.assertEqual(self.delete().status_code, 401)      # a recent password sign-in isn't enough
        self.assertIn(user["id"], self.fake.users)
        r = self.delete(PASSWORD)
        self.assertEqual(r.status_code, 200)
        self.assertIn("Max-Age=0", r.headers["Set-Cookie"])
        self.assertEqual(self.fake.users, {})
        admin = [c for c in self.fake.calls if c[2] == SECRET]
        self.assertEqual([c[:2] for c in admin], [("DELETE", "admin/users/" + user["id"])], "the secret key has one use")

    def test_google_needs_a_recent_sign_in(self):
        self.google_login()
        session = next(iter(self.fake.sessions.values()))
        session["amr"][0]["timestamp"] -= 3600
        self.edit_cookie(e=1)                                 # renewing must not count as signing in again
        r = self.delete()
        self.assertEqual((r.status_code, r.get_json()["code"]), (403, "google_again"))
        self.assertEqual(len(self.fake.users), 1)
        self.google_login()
        self.assertEqual(self.delete().status_code, 200)
        self.assertEqual(self.fake.users, {})

    def test_failure_is_reported_and_keeps_the_account(self):
        self.fake.add_user("asha@example.test")
        self.login()
        self.fake.force["admin/"] = (403, {"error_code": "not_admin"})
        self.assertEqual(self.delete(PASSWORD).status_code, 503)
        self.assertIsNotNone(self.me())


class Switch(AuthBase):
    """Which account system is used (hosting.account_mode)."""

    def mode(self, env, **more):
        for k in tb.ENV_KEYS:
            os.environ.pop(k, None)
        os.environ.update(env, **more)
        return sys.modules["hosting"].account_mode()

    def test_modes(self):
        url = {"SUPABASE_URL": "https://live-project.supabase.co"}
        secret = {"SUPABASE_SECRET_KEY": "sb_secret_test"}
        public = {"SUPABASE_PUBLISHABLE_KEY": PUBLISHABLE}
        for env in (tb.LOCAL, tb.RENDER, tb.VERCEL_PROD):
            self.assertEqual(self.mode(env), "legacy")
            self.assertEqual(self.mode(env, **url, **secret), "legacy", "today's settings must behave as today")
            self.assertEqual(self.mode(env, **url, **secret, **public), "supabase")
            self.assertEqual(self.mode(env, **public), "off")
            self.assertEqual(self.mode(env, **url, **public), "off")
            self.assertEqual(self.mode(env, **url, **secret, SUPABASE_PUBLISHABLE_KEY="sb_secret_test"), "off")
            self.assertEqual(self.mode(env, **url, **public, SUPABASE_SECRET_KEY=PUBLISHABLE), "off")
        self.assertEqual(self.mode(tb.VERCEL_PREVIEW, **url, **secret, **public), "off")

    def test_half_finished_settings_on_render_do_not_use_files(self):
        client = self.backend({**tb.RENDER, "SUPABASE_PUBLISHABLE_KEY": PUBLISHABLE})
        body = {"name": "A", "email": "a@example.test", "password": PASSWORD}
        self.assertEqual(self.post("/api/signup", body, client).status_code, 503)
        self.assertEqual(self.post("/api/login", body, client).status_code, 503)
        self.assertEqual(client.get("/auth/google").headers["Location"], "/login?problem=unavailable")
        self.assertEqual(client.get("/auth/callback?code=x&state=y").headers["Location"], "/login?problem=unavailable")
        self.assertFalse((pathlib.Path(self.tmp) / "people.db").exists())

    def test_logs_hold_no_secrets(self):
        self.fake.add_user("asha@example.test")
        self.login()
        session = next(iter(self.fake.sessions.values()))
        secrets_ = [session["access"], session["active"], "asha@example.test", PASSWORD, PUBLISHABLE, SECRET, self.fake.url]
        self.fake.force = {"user": (401, {"error_code": "odd " + PASSWORD.upper()}), "logout": (500, {}), "token:password": (418, {})}
        self.me()
        self.login()
        self.post("/api/logout")
        written = self.log.getvalue()
        self.assertIn("auth.py:", written)
        for s in secrets_:
            self.assertNotIn(s, written)


if __name__ == "__main__":
    unittest.main(verbosity=2)
