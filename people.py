# people.py
# Accounts: the people who use Driftwise, and the trips each of them saves.
#
# A person has a name, an email and a password. The password is never stored:
# only a scrambled "hash" of it (scrypt, via Werkzeug), which can check a
# password but can't be turned back into one.
#
# Where people and their trips are kept:
#   - Online: in the same free Supabase database as the reviews, in two
#     tables, "people" and "trips" (see README.md for the SQL to create them).
#     Set SUPABASE_URL and SUPABASE_SECRET_KEY. The secret key stays on the
#     server; it is never sent to the browser.
#   - Without those settings (e.g. testing on your computer): in people.db, a
#     small SQLite database file next to this file. Render wipes it whenever
#     the site restarts, so use Supabase online.
#   - On Vercel the disk is read-only, so accounts need Supabase there; on
#     Vercel preview deployments accounts are off unless the preview database
#     is switched on there (see hosting.py).
#
# When SUPABASE_PUBLISHABLE_KEY is set, signing in is done by auth.py (Supabase
# Auth) and trips are kept by trips.py. The tables and passwords here aren't used.
#
# Rate limits (sign-in, sign-up, deleting) are counted by limits.py, shared
# through Supabase when it's set up.

import json
import re
import sqlite3
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from contextlib import contextmanager
from pathlib import Path

from werkzeug.security import check_password_hash, generate_password_hash

import hosting
import limits

LOCAL_DB = Path(__file__).parent / "people.db"

MAX_TRIPS = 200                 # per person
MAX_TRIP_BYTES = 400_000        # one trip, as JSON
EMAIL_RE = re.compile(r"[^@\s]{1,64}@[^@\s]{1,190}\.[^@\s.]{2,24}")
TRIP_ID_RE = re.compile(r"[A-Za-z0-9_-]{1,64}")
# checked against when an email isn't found, so a wrong email takes as long as a wrong password
_DUMMY_HASH = generate_password_hash("not-a-real-password")


class AccountError(Exception):
    """Something the person should hear about. `status` is the web error code;
    `code` is an optional short word the page can act on."""

    def __init__(self, message, status=400, code=None):
        super().__init__(message)
        self.status = status
        self.code = code


def _supabase():
    return hosting.supabase()


def storage_name():
    return "supabase" if _supabase()[0] else "local file"


def available():
    """Can accounts be stored here? Not on a read-only disk without Supabase."""
    return bool(_supabase()[0]) or hosting.local_files_ok()


def unavailable_message():
    if hosting.is_preview():
        return "Accounts are turned off on preview deployments."
    return "Accounts aren't set up on this site yet."


# ---------------------------------------------------------------------------
# 1. LIMITS: slow down anyone guessing passwords or making many accounts
# ---------------------------------------------------------------------------

def check_limit(kind, who, most, seconds):
    wait = limits.check(f"account-{kind}", who, most, seconds)
    if wait:
        wait = max(1, round(wait / 60))
        raise AccountError(f"Too many tries. Please wait about {wait} minute{'s' if wait != 1 else ''} and try again.", 429)
    limits.record(f"account-{kind}", who)


# ---------------------------------------------------------------------------
# 2. CHECKING WHAT PEOPLE TYPE
# ---------------------------------------------------------------------------

def clean_email(value):
    email = str(value or "").strip().lower()
    if len(email) > 254 or not EMAIL_RE.fullmatch(email):
        raise AccountError("Please enter a valid email address.")
    return email


def clean_name(value):
    name = " ".join(str(value or "").split())
    if not 1 <= len(name) <= 60:
        raise AccountError("Please tell us your name (up to 60 characters).")
    return name


def clean_password(value):
    password = str(value or "")
    if len(password) < 8:
        raise AccountError("Use a password of at least 8 characters.")
    if len(password) > 128:
        raise AccountError("Use a password of up to 128 characters.")
    return password


def public(person):
    """What the page may see about a person: never the password hash."""
    return {"id": person["id"], "name": person["name"], "email": person["email"]}


# ---------------------------------------------------------------------------
# 3. STORAGE: Supabase online, SQLite on your computer
# ---------------------------------------------------------------------------

def _request(method, path, body=None, extra_headers=None):
    url, key = _supabase()
    headers = {"apikey": key, "Content-Type": "application/json", "Accept": "application/json"}
    if key.startswith("eyJ"):
        headers["Authorization"] = f"Bearer {key}"   # a legacy service_role key
    headers.update(extra_headers or {})
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(f"{url}/rest/v1/{path}", data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=20) as response:
            raw = response.read().decode("utf-8")
            return json.loads(raw) if raw.strip() else None
    except urllib.error.HTTPError as e:
        if e.code == 409:
            raise AccountError("conflict", 409) from e
        if e.code in (401, 403, 404):
            raise AccountError("Accounts aren't set up correctly on this site yet.", 503) from e
        raise AccountError("Accounts are unavailable right now. Please try again later.", 503) from e
    except OSError as e:
        raise AccountError("Accounts are unavailable right now. Please try again later.", 503) from e


_db_lock = threading.Lock()
_db_ready = False


@contextmanager
def _local():
    """The local SQLite database: one connection per use, saved and closed after."""
    global _db_ready
    if hosting.read_only_disk():
        # (never reached in normal use: every caller checks available() first)
        raise AccountError(unavailable_message(), 503)
    with _db_lock:
        con = sqlite3.connect(LOCAL_DB, timeout=10)
        con.row_factory = sqlite3.Row
        con.execute("PRAGMA foreign_keys = ON")
        try:
            if not _db_ready:
                con.executescript("""
                    CREATE TABLE IF NOT EXISTS people (
                        id TEXT PRIMARY KEY,
                        created_at TEXT NOT NULL,
                        name TEXT NOT NULL,
                        email TEXT NOT NULL UNIQUE,
                        password_hash TEXT NOT NULL
                    );
                    CREATE TABLE IF NOT EXISTS trips (
                        person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
                        id TEXT NOT NULL,
                        data TEXT NOT NULL,
                        updated_at TEXT NOT NULL,
                        PRIMARY KEY (person_id, id)
                    );
                """)
                _db_ready = True
            with con:   # commits on success, rolls back on error
                yield con
        finally:
            con.close()


def _now():
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def _find_by_email(email):
    if _supabase()[0]:
        q = urllib.parse.urlencode({"select": "id,name,email,password_hash", "email": f"eq.{email}", "limit": "1"})
        rows = _request("GET", f"people?{q}") or []
        return rows[0] if rows else None
    with _local() as con:
        row = con.execute("SELECT id, name, email, password_hash FROM people WHERE email = ?", (email,)).fetchone()
        return dict(row) if row else None


def get_person(person_id):
    if not person_id or not available():
        return None
    if _supabase()[0]:
        try:
            uuid.UUID(str(person_id))
        except ValueError:
            return None
        q = urllib.parse.urlencode({"select": "id,name,email", "id": f"eq.{person_id}", "limit": "1"})
        rows = _request("GET", f"people?{q}") or []
        return rows[0] if rows else None
    with _local() as con:
        row = con.execute("SELECT id, name, email FROM people WHERE id = ?", (str(person_id),)).fetchone()
        return dict(row) if row else None


def _insert_person(name, email, password_hash):
    taken = AccountError("There's already an account with that email. Try signing in instead.", 409)
    if _supabase()[0]:
        try:
            rows = _request("POST", "people", {"name": name, "email": email, "password_hash": password_hash},
                            {"Prefer": "return=representation"})
        except AccountError as e:
            if e.status == 409:
                raise taken from e
            raise
        return rows[0]
    person = {"id": str(uuid.uuid4()), "name": name, "email": email}
    try:
        with _local() as con:
            con.execute("INSERT INTO people (id, created_at, name, email, password_hash) VALUES (?, ?, ?, ?, ?)",
                        (person["id"], _now(), name, email, password_hash))
    except sqlite3.IntegrityError as e:
        raise taken from e
    return person


# ---------------------------------------------------------------------------
# 4. SIGNING UP AND SIGNING IN
# ---------------------------------------------------------------------------

def sign_up(body):
    name = clean_name(body.get("name"))
    email = clean_email(body.get("email"))
    password = clean_password(body.get("password"))
    if _find_by_email(email):
        raise AccountError("There's already an account with that email. Try signing in instead.", 409)
    return public(_insert_person(name, email, generate_password_hash(password)))


def sign_in(body):
    email = str(body.get("email") or "").strip().lower()
    password = str(body.get("password") or "")
    person = _find_by_email(email) if EMAIL_RE.fullmatch(email) else None
    # always check a hash, so a wrong email and a wrong password take the same time
    ok = check_password_hash(person["password_hash"] if person else _DUMMY_HASH, password)
    if not (person and ok):
        raise AccountError("That email and password don't match an account.", 401)
    return public(person)


# ---------------------------------------------------------------------------
# 5. EACH PERSON'S TRIPS
# ---------------------------------------------------------------------------

def list_trips(person_id):
    if _supabase()[0]:
        q = urllib.parse.urlencode({"select": "data", "person_id": f"eq.{person_id}", "order": "updated_at.desc", "limit": str(MAX_TRIPS)})
        return [r["data"] for r in (_request("GET", f"trips?{q}") or [])]
    with _local() as con:
        rows = con.execute("SELECT data FROM trips WHERE person_id = ? ORDER BY updated_at DESC LIMIT ?", (person_id, MAX_TRIPS)).fetchall()
        return [json.loads(r["data"]) for r in rows]


def _count_trips(person_id):
    if _supabase()[0]:
        q = urllib.parse.urlencode({"select": "id", "person_id": f"eq.{person_id}", "limit": str(MAX_TRIPS + 1)})
        return len(_request("GET", f"trips?{q}") or [])
    with _local() as con:
        return con.execute("SELECT COUNT(*) FROM trips WHERE person_id = ?", (person_id,)).fetchone()[0]


def _has_trip(person_id, trip_id):
    if _supabase()[0]:
        q = urllib.parse.urlencode({"select": "id", "person_id": f"eq.{person_id}", "id": f"eq.{trip_id}", "limit": "1"})
        return bool(_request("GET", f"trips?{q}"))
    with _local() as con:
        return con.execute("SELECT 1 FROM trips WHERE person_id = ? AND id = ?", (person_id, trip_id)).fetchone() is not None


def save_trip(person_id, trip_id, trip):
    if not TRIP_ID_RE.fullmatch(trip_id or ""):
        raise AccountError("That trip can't be saved.")
    if not isinstance(trip, dict) or trip.get("id") != trip_id:
        raise AccountError("That trip can't be saved.")
    raw = json.dumps(trip, ensure_ascii=False, separators=(",", ":"))
    if len(raw.encode("utf-8")) > MAX_TRIP_BYTES:
        raise AccountError("That trip is too big to save.", 413, "too_big")
    if not _has_trip(person_id, trip_id) and _count_trips(person_id) >= MAX_TRIPS:
        raise AccountError(f"You can keep up to {MAX_TRIPS} trips. Delete one to save another.", 422, "trip_limit")
    if _supabase()[0]:
        _request("POST", "trips?on_conflict=person_id,id",
                 {"person_id": person_id, "id": trip_id, "data": trip, "updated_at": _now()},
                 {"Prefer": "resolution=merge-duplicates,return=minimal"})
        return
    with _local() as con:
        con.execute("""INSERT INTO trips (person_id, id, data, updated_at) VALUES (?, ?, ?, ?)
                       ON CONFLICT (person_id, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at""",
                    (person_id, trip_id, raw, _now()))


def delete_trip(person_id, trip_id):
    if not TRIP_ID_RE.fullmatch(trip_id or ""):
        raise AccountError("That trip can't be found.", 404)
    if _supabase()[0]:
        q = urllib.parse.urlencode({"person_id": f"eq.{person_id}", "id": f"eq.{trip_id}"})
        _request("DELETE", f"trips?{q}", extra_headers={"Prefer": "return=minimal"})
        return
    with _local() as con:
        con.execute("DELETE FROM trips WHERE person_id = ? AND id = ?", (person_id, trip_id))


def delete_person(person_id, password):
    """Delete an account and every trip in it, after checking the password again."""
    person = get_person(person_id)
    full = _find_by_email(person["email"]) if person else None
    if not (full and check_password_hash(full["password_hash"], str(password or ""))):
        raise AccountError("That password isn't right.", 401)
    if _supabase()[0]:
        q = urllib.parse.urlencode({"id": f"eq.{person_id}"})
        _request("DELETE", f"people?{q}", extra_headers={"Prefer": "return=minimal"})   # trips go with it (on delete cascade)
        return
    with _local() as con:
        con.execute("DELETE FROM people WHERE id = ?", (person_id,))
