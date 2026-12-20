# tools/check_preview.py
# Checks Driftwise against the TEST project, driftwise-preview (Phase 3C-5).
# Start it with tools/start_preview.ps1. Only for this computer, never online.
#
#   menu      asks for the keys once (hidden), then offers the jobs below
#   connect   is it the right project, and do the keys do what they should? READS ONLY
#   stress    makes three throwaway accounts, saves one trip 20 times at the same moment
#             in 25 rounds, tries to reach one person's data as another. DELETES NOTHING
#   sql       prints the read-only query that describes the database
#   clean-up  deletes those three accounts, from an exact list. Nothing else can be deleted
#   email test   signing up, confirming and a forgotten password, with real emails to one address
#   email-sql    prints the read-only query for afterwards; check-email checks its saved answer
#   stress-owners   prints the read-only query about the three accounts and everyone else
#   inventory-sql   prints the read-only query that makes that list
#   verify    checks a saved answer to that query against everything noted after the test
#   compare   compares two answers to that query, saved in files
#
# Keys: typed with hidden input, kept only in this program's memory, never printed
# or saved. The only projects it accepts are driftwise-preview and, with --practice,
# a made-up Supabase on this computer. While it runs, it can't open a connection to
# any other address (see Guard).

import argparse
import collections
import concurrent.futures
import contextlib
import datetime
import getpass
import hashlib
import hmac
import io
import json
import os
import pathlib
import re
import secrets
import socket
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import warnings

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

# What the real project may be used for. Changed by hand, one approval at a time.
REAL_PROJECT_UNLOCKED = True        # approval B, 20 December 2026: the read-only checks
REAL_SIGN_IN_UNLOCKED = False       # the approved tests were done on 20 December 2026; locked again
REAL_TRIPS_UNLOCKED = False         # the approved trips test was done on 20 December 2026; locked again
REAL_PROFILE_UNLOCKED = False       # changing a name or home currency
REAL_STRESS_UNLOCKED = False        # approval D, done once on 20 December 2026; locked again (see Scope for all it may send)
REAL_CREATING_UNLOCKED = False      # approval D, done once on 20 December 2026; locked again. Never allows deleting
REAL_DELETING_UNLOCKED = False      # approval E, done once on 20 December 2026; locked again: deleting the three accounts of that test (see CleanScope for all it may send)
REAL_EMAILS_UNLOCKED = False        # approval F, done on 20 December 2026; locked again: sign-up, confirmation and password emails

# The only things the trips test may touch, all in the dedicated test account
MAX_SIGN_INS = 2
TEST_TRIP = "TEST 3C5 Porto"
TEST_TRIP_NAMES = {TEST_TRIP, TEST_TRIP + " (conflicting copy)", TEST_TRIP + " (restored copy)"}
TEST_PLACE = "kyoto"
HOLD_SECONDS = 40                   # (the page itself gives up after 45)

# What happened with the real project: checks, requests and writes. Never keys, names,
# addresses, codes or trips. In backup/, which Git ignores.
RECORD = ROOT / "backup" / "phase-3c5-record.txt"
# Which accounts were there before any test: fingerprints of their ids, nothing else.
# These accounts are never signed in to, changed or deleted by this program.
PROTECTED = ROOT / "backup" / "phase-3c5-protected-accounts.json"
# Which accounts the simultaneous-save test made, in the same way, for a later clean-up.
STRESS_ACCOUNTS = ROOT / "backup" / "phase-3c5-stress-accounts.json"
# Exactly what the clean-up may delete: the answer to inventory_query.
INVENTORY = ROOT / "backup" / "phase-3c5-cleanup-inventory.json"
# What the database answered right after that test, and later for the clean-up: once as the
# reference, and once more just before deleting. Without all three, nothing can be deleted.
AFTER_TEST = ROOT / "backup" / "phase-3c5-owners-after-stress.json"
REFERENCE = ROOT / "backup" / "phase-3c5-cleanup-reference.json"
PREFLIGHT = ROOT / "backup" / "phase-3c5-cleanup-preflight.json"
PREFLIGHT_MINUTES = 30
# How many emails the email test may have caused so far (a number, nothing else).
EMAILS_SENT = ROOT / "backup" / "phase-3c5-emails.json"
# Which of its steps were seen, and when its account was made and confirmed: to go on after a stop.
EMAIL_STEPS = ROOT / "backup" / "phase-3c5-email-steps.json"
_record = None


def say(text, show=True):
    if show:
        print(text)
    if _record:
        _record.write(time.strftime("%Y-%m-%d %H:%M:%S ") + text.strip() + "\n")
        _record.flush()


@contextlib.contextmanager
def keeping_record(practice):
    global _record
    if practice:
        yield
        return
    with open(RECORD, "a", encoding="utf-8") as _record:
        say("--- window opened")
        try:
            yield
        except Stop as e:
            say(f"  STOPPED: {e}")
            raise
        finally:
            say("--- window closed")
            _record = None

KEY_NAMES = ("SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY", "SUPABASE_SECRET_KEY")
PRACTICE_KEYS = {"SUPABASE_PUBLISHABLE_KEY": "sb_publishable_test", "SUPABASE_SECRET_KEY": "fake-secret"}
PERSONAL = ("profiles", "trips", "favorites", "trip_ai_runs")
SERVER_ONLY = ("reviews", "rate_events")
ADDRESS = "driftwise-check-"            # every throwaway account starts with this


class Stop(Exception):
    """Something isn't right: say so and stop. The message never contains a key."""


# ---------------------------------------------------------------------------
# 1. THE ONLY ADDRESSES THIS PROGRAM MAY REACH
# ---------------------------------------------------------------------------

class Guard:
    """Refuses every connection, and every name lookup, except to the allowed hosts."""

    def __init__(self, *hosts):
        self.hosts = set(hosts)
        self.addresses = {h for h in hosts if re.fullmatch(r"[\d.]+|[0-9a-f:]*:[0-9a-f:]+", h)}
        self.reached, self.refused = set(), []

    def __enter__(self):
        self.real = (socket.getaddrinfo, socket.socket.connect, socket.socket.connect_ex)
        look_up, connect, connect_ex = self.real

        def checked_look_up(host, *a, **k):
            name = host.decode() if isinstance(host, bytes) else host
            if name not in self.hosts and name not in self.addresses:
                self._refuse(name)
            found = look_up(host, *a, **k)
            self.addresses.update(f[4][0] for f in found)
            return found

        def check(address):
            host = address[0] if isinstance(address, tuple) else str(address)
            if host not in self.hosts and host not in self.addresses:
                self._refuse(host)
            self.reached.add(host)

        socket.getaddrinfo = checked_look_up
        socket.socket.connect = lambda s, address: (check(address), connect(s, address))[1]
        socket.socket.connect_ex = lambda s, address: (check(address), connect_ex(s, address))[1]
        return self

    def __exit__(self, *_):
        socket.getaddrinfo, socket.socket.connect, socket.socket.connect_ex = self.real

    def _refuse(self, host):
        self.refused.append(host)
        raise OSError(f"check_preview.py doesn't allow connections to {host}")


class _Answer:
    """An answer that was already read, so its rows could be counted."""

    def __init__(self, status, raw):
        self.status, self._raw = status, raw

    def read(self):
        return self._raw

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return None


class Watch:
    """Sits between the site and Supabase. Notes every request that can change something,
    refuses what hasn't been approved yet, and after one failed database write refuses
    all others, so nothing is tried again before it has been looked at. With `only`, it
    lets nobody sign in except the dedicated test account."""

    def __init__(self, url, practice=False, only=None):
        self.host, self.practice, self.only = urllib.parse.urlsplit(url).netloc, practice, only
        self.provoking = False      # during the simultaneous-save test, being refused is a normal answer
        self.tokens = None          # the test account's, for the checks below; in memory only
        self.scope, self.quiet = None, False        # (see testing)
        self.writes, self.paused, self.lock, self.tally = 0, False, threading.Lock(), collections.Counter()

    def __enter__(self):
        self.real = urllib.request.OpenerDirector.open
        watch = self

        def checked_open(opener, fullurl, data=None, *a, **k):
            request = fullurl if isinstance(fullurl, urllib.request.Request) else urllib.request.Request(fullurl, data)
            parts = urllib.parse.urlsplit(request.full_url)
            if parts.netloc != watch.host or request.get_method() in ("GET", "HEAD"):
                return watch.real(opener, fullurl, data, *a, **k)
            return watch.change(opener, request, parts, *a, **k)
        urllib.request.OpenerDirector.open = checked_open
        return self

    def __exit__(self, *_):
        urllib.request.OpenerDirector.open = self.real

    @contextlib.contextmanager
    def testing(self, scope):
        """For the simultaneous-save test and its clean-up: only what `scope` allows, instead of the other locks."""
        self.begin(scope)
        try:
            yield scope
        finally:
            self.scope = None

    def begin(self, scope):
        if not self.practice and not scope.unlocked():
            raise Stop("This is locked. Nothing was sent.")
        self.scope = scope

    def change(self, opener, request, parts, *a, **k):
        method, database = request.get_method(), parts.path.startswith("/rest/v1/")
        name = re.sub(r"[^a-z_]", "", parts.path.removeprefix("/rest/v1/" if database else "/auth/v1/").split("/")[0])
        grant = urllib.parse.parse_qs(parts.query).get("grant_type", [""])[0] if name == "token" else ""
        what = f"{'DATABASE' if database else 'SIGN-IN '} {method} {name}{' ' + re.sub(r'[^a-z_]', '', grant) if grant else ''}"
        not_yet = ((name == "admin" and not (REAL_CREATING_UNLOCKED and method == "POST")) or (name in ("signup", "recover", "verify", "resend", "otp", "magiclink") and not REAL_EMAILS_UNLOCKED)
                   or (name == "user" and not REAL_EMAILS_UNLOCKED) or (name == "token" and not REAL_SIGN_IN_UNLOCKED)
                   or (name in ("trips", "favorites") and not REAL_TRIPS_UNLOCKED) or (name == "profiles" and not REAL_PROFILE_UNLOCKED)
                   or (database and method == "DELETE" and name == "rate_events")       # (deleting: only with a CleanScope)
                   or name not in (("trips", "favorites", "profiles", "rate_events") if database else
                                   ("admin", "signup", "recover", "verify", "resend", "otp", "magiclink", "user", "token", "logout")))       # (anything else, like reviews)
        if self.scope:
            reason = self.scope.why_not(request, parts, method, name, grant)
            if reason:
                self.scope.refused.append(what)
                say(f"  REFUSED  {what}, {reason}")
                raise urllib.error.URLError("not part of this test")
        elif not_yet and not self.practice:
            say(f"  NOT ALLOWED YET  {what}")
            raise urllib.error.URLError("not approved yet")
        if database and self.paused:
            say(f"  NOT SENT (stopped after a failure)  {what}")
            raise urllib.error.URLError("stopped after a failed write")
        try:
            with self.real(opener, request, None, *a, **k) as r:
                status, raw = r.status, r.read()
        except urllib.error.HTTPError as e:
            self.note(what, database, e.code, None)
            raise
        except OSError:
            self.note(what, database, 0, None)
            raise
        rows = None
        with contextlib.suppress(ValueError):
            found = json.loads(raw) if raw.strip() else None
            rows = len(found) if database and isinstance(found, list) else None
        self.note(what, database, status, rows)
        if name == "token" or self.scope and name == "verify":
            self.who_signed_in(opener, request, found, *a, **k)
        return _Answer(status, raw)

    def who_signed_in(self, opener, request, answer, *a, **k):
        """Only the dedicated test account may go on. Anyone else's sign-in is ended at once,
        before the site hears about it."""
        user = answer.get("user") or {}
        account = getattr(self.scope, "account", None)
        if self.only and not self.only.is_test_account(user) or account and not account.is_ours(user):
            say("  REFUSED: that isn't the dedicated test account. That sign-in is ended; nothing else was done. Report this.")
            if account:
                self.scope.stopped = "another account signed in"
            parts = urllib.parse.urlsplit(request.full_url)
            end = urllib.request.Request(f"{parts.scheme}://{parts.netloc}/auth/v1/logout?scope=local", data=b"", method="POST",
                                         headers={**request.headers, "Authorization": f"Bearer {answer.get('access_token')}"})
            with contextlib.suppress(OSError):
                self.real(opener, end, None, *a, **k).close()
            raise urllib.error.HTTPError(request.full_url, 403, "refused", {}, io.BytesIO(b'{"error_code": "not_the_test_account"}'))
        if self.scope:
            (self.scope.signed_in if account else lambda found: self.scope.tokens.add(found.get("access_token")))(answer)
            return
        self.tokens = {**answer, "got": time.time()}

    def note(self, what, database, status, rows):
        with self.lock:
            self.writes += 1
            self.tally[" ".join(what.split()[1:3]), status, rows] += 1
            # (409 = "it's there already": a normal answer to adding something twice)
            failed = database and not (200 <= status < 300 or status == 409 or (self.provoking and 400 <= status < 500))
            self.paused = self.paused or failed
            say(f"  WRITE {self.writes}  {what}  answer {status or 'none'}" + (f", {rows} row{'' if rows == 1 else 's'}" if rows is not None else ""), show=not self.quiet or failed)
            if hasattr(self.scope, "answered"):
                self.scope.answered(what.split()[2], status)
            if failed:
                say("  STOPPED: a database write failed. No more writes will be sent. Report this before going on.")


# ---------------------------------------------------------------------------
# 2. ASKING FOR THE KEYS
# ---------------------------------------------------------------------------

def real_window():
    """Is there a person at a keyboard? (On Windows, isatty() also says yes to an empty input.)"""
    if not sys.stdin or not sys.stdin.isatty():
        return False
    if os.name != "nt":
        return True
    import ctypes
    import msvcrt
    handle = ctypes.c_void_p(msvcrt.get_osfhandle(sys.stdin.fileno()))
    return bool(ctypes.windll.kernel32.GetConsoleMode(handle, ctypes.byref(ctypes.c_uint())))


def hidden(question):
    """Ask for something without showing it. Refuses if it can't be hidden."""
    if not real_window():
        raise Stop("This needs a real window, so that what you type can be hidden.")
    with warnings.catch_warnings():
        warnings.simplefilter("error", getpass.GetPassWarning)
        try:
            return getpass.getpass(question).strip()
        except getpass.GetPassWarning:
            raise Stop("This window can't hide what you type. Use a normal PowerShell window.") from None


def empty_clipboard():
    """So the key you pasted isn't pasted somewhere else by accident."""
    with contextlib.suppress(Exception):
        import ctypes
        if ctypes.windll.user32.OpenClipboard(None):
            ctypes.windll.user32.EmptyClipboard()
            ctypes.windll.user32.CloseClipboard()


def check_settings(keys, practice):
    """Are these the right kind of values, for the right project?"""
    import hosting
    url = keys["SUPABASE_URL"]
    if practice:
        if not re.fullmatch(r"http://127\.0\.0\.1:\d{1,5}", url):
            raise Stop("Practice only works with the made-up Supabase on this computer.")
        if any(keys[k] != v for k, v in PRACTICE_KEYS.items()):
            raise Stop("That isn't a practice key. Never type a real key in practice mode. If you just did, close this window.")
        return
    if not (hosting._is_preview_database(url) and hosting._is_plain_https(url)):
        raise Stop("That isn't the driftwise-preview project's address. Nothing was contacted.")
    for name, start in (("SUPABASE_PUBLISHABLE_KEY", "sb_publishable_"), ("SUPABASE_SECRET_KEY", "sb_secret_")):
        if not re.fullmatch(start + r"[A-Za-z0-9_-]{16,200}", keys[name]):
            raise Stop(f"The {start.split('_')[1]} key should start with {start}. Were the two keys swapped? Nothing was contacted.")


def ask_for_keys(practice, url=None):
    """Ask, and ask again after a slip (up to three times). Nothing has been contacted yet."""
    for tries_left in (2, 1, 0):
        try:
            return _ask_once(practice, url)
        except Stop as e:
            # (in practice a wrong key may be a real one: don't go on)
            if practice or not tries_left or not real_window():
                raise
            say(f"  NOT RIGHT YET: {e}")
            print("  Let's try again from the start. To paste, click in this window with the RIGHT mouse button.\n")


def _ask_once(practice, url=None):
    keys = {}
    if practice:
        print("PRACTICE: a made-up Supabase on this computer. Never type a real key here.")
        print(f"The practice keys are {' and '.join(PRACTICE_KEYS.values())}.\n")
        keys["SUPABASE_URL"] = url
    else:
        print("The TEST project, driftwise-preview. What you type or paste stays hidden,")
        print("is kept only until this window is closed, and is never saved.\n")
        keys["SUPABASE_URL"] = input("Project URL (not secret): ").strip().rstrip("/")
    for name, what in (("SUPABASE_PUBLISHABLE_KEY", "Publishable key"), ("SUPABASE_SECRET_KEY", "Secret key")):
        keys[name] = hidden(f"{what} (hidden): ")
        if not practice:
            empty_clipboard()
        print(f"  received, {len(keys[name])} characters")
        if not practice and len(keys[name]) < 20:
            raise Stop(f"Only {len(keys[name])} characters of the {what.lower()} arrived, so it wasn't pasted completely.")
        if not practice and len(re.findall("sb_(?:publishable|secret)_", keys[name])) > 1:
            raise Stop(f"The {what.lower()} was pasted more than once. Paste it one time only, then press Enter.")
    check_settings(keys, practice)
    print("  All three look right.\n")
    return keys


@contextlib.contextmanager
def settings_in_memory(keys):
    """Let the site's code read the keys, in this program only, and take them away again."""
    before = {k: os.environ.get(k) for k in KEY_NAMES}
    os.environ.update(keys)
    try:
        yield
    finally:
        for k, v in before.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v


# ---------------------------------------------------------------------------
# 3. ASKING SUPABASE DIRECTLY
# ---------------------------------------------------------------------------

class _NoRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None


_opener = urllib.request.build_opener(_NoRedirects)


def ask(keys, method, path, key="publishable", token=None, body=None):
    """(status, answer). Errors are answers too; only "no answer at all" stops the check."""
    # After a change, the changed rows are asked back, so they can be counted. Not for the server's own
    # tables: that also reads their "id", which no key may do, and then the change itself is refused.
    table = urllib.parse.urlsplit(path).path.removeprefix("/rest/v1/")
    back = "minimal" if table in SERVER_ONLY and method != "GET" else "representation"
    headers = {"apikey": keys["SUPABASE_PUBLISHABLE_KEY" if key == "publishable" else "SUPABASE_SECRET_KEY"],
               "Accept": "application/json", "Content-Type": "application/json", "Prefer": f"return={back}"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    data = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request(keys["SUPABASE_URL"] + path, data=data, method=method, headers=headers)
    try:
        with _opener.open(request, timeout=20) as r:
            status, raw = r.status, r.read()
    except urllib.error.HTTPError as e:
        status, raw = e.code, e.read()
    except OSError as e:
        raise Stop(f"No answer from the project ({type(e).__name__}). Is it paused, or is the internet off?") from None
    try:
        return status, json.loads(raw) if raw.strip() else None
    except ValueError:
        return status, None


class Report:
    """PASS and FAIL lines. Details are short words and numbers, never what was received."""

    def __init__(self):
        self.failed, self.passed = [], 0

    def check(self, name, ok, detail=""):
        say(f"  {'PASS' if ok else 'FAIL'}  {name}" + (f"  ({detail})" if detail and not ok else ""))
        if ok:
            self.passed += 1
        else:
            self.failed.append(name)
        return ok

    def finish(self, title):
        total = self.passed + len(self.failed)
        print()
        say(f"{title}: {self.passed} of {total} passed." + ("" if not self.failed else " STOP HERE and report it. Don't try again yet."))
        return not self.failed


# ---------------------------------------------------------------------------
# 3b. ONE DEDICATED TEST ACCOUNT, AND NOBODY ELSE
# ---------------------------------------------------------------------------

def same_address(email):
    """Gmail ignores dots and anything after "+", so those are the same account."""
    name, _, host = str(email or "").strip().lower().partition("@")
    if host in ("gmail.com", "googlemail.com"):
        name, host = name.split("+")[0].replace(".", ""), "gmail.com"
    return f"{name}@{host}"


def mark(text):
    return hashlib.sha256(str(text).encode()).hexdigest()


def accounts(keys):
    """Every account in the project (a read). Kept in memory, never shown."""
    status, found = ask(keys, "GET", "/auth/v1/admin/users?page=1&per_page=1000", "secret")
    users = found.get("users") if isinstance(found, dict) else None
    if status != 200 or not isinstance(users, list) or len(users) >= 1000:
        raise Stop(f"The list of accounts couldn't be read ({why(status, found)}).")
    return users


class TestAccount:
    """The one Google account these tests may use, and the accounts they must leave alone."""

    def __init__(self, keys, email):
        self.keys, self.address = keys, same_address(email)
        if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[a-z]{2,}", self.address):
            raise Stop("That isn't an email address.")
        now = accounts(keys)
        if PROTECTED.exists():
            self.protected = set(json.loads(PROTECTED.read_text(encoding="utf-8"))["accounts"])
        else:
            if len(now) != int(KNOWN["accounts"]):
                raise Stop(f"Expected {KNOWN['accounts']} existing account, found {len(now)}. Nothing was started.")
            self.protected = {mark(u["id"]) for u in now}
        # check everything before noting anything
        if any(same_address(u.get("email")) == self.address for u in now if mark(u["id"]) in self.protected):
            raise Stop("That address belongs to an account that was there before. Use a separate Google account.")
        if any(same_address(u.get("email")) != self.address for u in now if mark(u["id"]) not in self.protected):
            raise Stop("There's an account that is neither an old one nor this test account. Nothing was started.")
        if not {mark(u["id"]) for u in now} >= self.protected:
            raise Stop("An account that was there before is missing. Nothing was started.")
        if not PROTECTED.exists():
            PROTECTED.write_text(json.dumps({"what": "SHA-256 of the ids of accounts that existed before testing", "accounts": sorted(self.protected)}), encoding="utf-8")
        self.others = [u["id"] for u in now if mark(u["id"]) in self.protected]
        self.before = self.state_of_others(now)

    def is_test_account(self, user):
        return bool(user.get("id")) and mark(user["id"]) not in self.protected and same_address(user.get("email")) == self.address

    def state_of_others(self, users):
        """One fingerprint of everything Supabase tells about the old accounts."""
        return mark(json.dumps(sorted((u for u in users if mark(u["id"]) in self.protected), key=lambda u: u["id"]), sort_keys=True))

    def others_untouched(self):
        return self.state_of_others(accounts(self.keys)) == self.before


def check_account(keys, test, tokens, door=None):
    """After signing in: is it the right person, and can they see only their own things? Reads only."""
    if door and tokens and door.after_in() is None:
        print("  First press F5 on the site, wait until it has loaded, then choose 5 again. Nothing was checked yet.")
        return None
    say("Checking the signed-in test account (reads only)")
    r = Report()
    if door and tokens:
        say(f"  {'PASS' if door.after_in() else 'FAIL'}  Extra: still signed in after F5")
        if not door.after_in():
            r.failed.append("Still signed in after F5")
    if not tokens:
        r.check("The test account has signed in", False, "nobody has signed in since the site was started")
        return r.finish("Test account")
    token = tokens["access_token"]
    status, user = ask(keys, "GET", "/auth/v1/user", token=token)
    user = user if status == 200 and isinstance(user, dict) else {}
    r.check("The sign-in is valid at Supabase", bool(user), f"answer {status}")
    r.check("It is the dedicated test account", test.is_test_account(user))
    r.check("It is a new account, not one that was there before", mark(user.get("id")) not in test.protected)
    r.check("It signs in with Google, and has no password", (user.get("app_metadata") or {}).get("providers") == ["google"])
    r.check("Google says the address is confirmed", bool(user.get("email_confirmed_at")))
    everyone = accounts(keys)
    r.check("Exactly one account was added", len(everyone) == len(test.protected) + 1, f"{len(everyone)} in total")
    status, rows = ask(keys, "GET", "/rest/v1/profiles?select=id", token=token)
    r.check("It sees one profile: its own", status == 200 and rows == [{"id": user.get("id")}], why(status, rows))
    for table in ("trips", "favorites", "trip_ai_runs"):
        status, rows = ask(keys, "GET", f"/rest/v1/{table}?select=user_id", token=token)
        r.check(f"It sees nobody else's {table}", status == 200 and isinstance(rows, list) and all(x["user_id"] == user.get("id") for x in rows), why(status, rows))
    for other in test.others:
        answers = [ask(keys, "GET", f"/rest/v1/{t}?select={c}&{c}=eq.{other}", token=token) for t, c in (("profiles", "id"), ("trips", "user_id"), ("favorites", "user_id"))]
        r.check("Asking for an existing account's data by its id gives nothing", all(a == (200, []) for a in answers))
    for table in SERVER_ONLY:
        status, found = ask(keys, "GET", f"/rest/v1/{table}?select=*&limit=1", token=token)
        r.check(f"It can't read {table}", no_rights(status, found), why(status, found))
    r.check("The accounts that were there before are untouched", test.others_untouched())
    return r.finish("Test account")


def check_signed_out(keys, test, tokens, door=None):
    """After signing out: does a copy of the old sign-in still open anything?"""
    if door and tokens and door.after_out() is None:
        print("  First sign out in every browser, and press F5 there. Then choose 6 again. Nothing was checked yet.")
        return None
    say("Checking that signing out worked")
    r = Report()
    if door and tokens:
        say(f"  {'FAIL' if door.after_out() else 'PASS'}  Extra: still signed out after F5")
        if door.after_out():
            r.failed.append("Still signed out after F5")
    if not tokens:
        r.check("The test account has signed in and out", False, "nobody has signed in since the site was started")
        return r.finish("Signing out")
    status, found = ask(keys, "GET", "/auth/v1/user", token=tokens["access_token"])
    r.check("Supabase no longer accepts the old sign-in", status in (401, 403) and (found or {}).get("error_code") in ("session_not_found", "bad_jwt"), why(status, found))
    status, found = ask(keys, "POST", "/auth/v1/token?grant_type=refresh_token", body={"refresh_token": tokens["refresh_token"]})
    r.check("The old sign-in can't be renewed", status in (400, 401, 403) and not (found or {}).get("access_token"), why(status, found))
    r.check("The accounts that were there before are untouched", test.others_untouched())
    status, _ = ask(keys, "GET", "/rest/v1/profiles?select=id", token=tokens["access_token"])
    left = max(0, round((tokens.get("got", 0) + int(tokens.get("expires_in", 0)) - time.time()) / 60))
    if status == 200:
        say(f"  NOTE  Known limit: asked directly, the database itself accepts a copied token until it runs out, at most {left} minutes from now. The site does not.")
    return r.finish("Signing out")


def no_rights(status, answer):
    """Refused by the database's permissions (42501), not because the key itself is wrong."""
    return status in (401, 403) and isinstance(answer, dict) and answer.get("code") == "42501"


def why(status, answer):
    code = (answer.get("code") or answer.get("error_code") or "") if isinstance(answer, dict) else ""
    return f"answer {status} {re.sub(r'[^A-Za-z0-9_]', '', str(code))[:30]}".strip()


def connect(keys):
    """Step 3 of the plan. Only GET requests: nothing can be changed."""
    say("Checking the project and the keys (reads only)")
    r = Report()
    status, found = ask(keys, "GET", "/auth/v1/settings")
    if not r.check("The publishable key works", status == 200 and isinstance(found, dict), why(status, found)):
        return r.finish("Connection")
    external = found.get("external") or {}
    r.check("Google sign-in is on", external.get("google") is True)
    r.check("Email sign-in is on", external.get("email") is True)
    r.check("Email confirmation is on", found.get("mailer_autoconfirm") is False)
    r.check("New accounts are allowed", found.get("disable_signup") is False)
    for table, column in (("reviews", "rating"), ("rate_events", "kind")):
        status, found = ask(keys, "GET", f"/rest/v1/{table}?select={column}&limit=1", "secret")
        r.check(f"The secret key can read {table}", status == 200, why(status, found))
    for table in PERSONAL:
        status, found = ask(keys, "GET", f"/rest/v1/{table}?select=*&limit=1", "secret")
        r.check(f"The secret key can NOT read {table}", no_rights(status, found), why(status, found))
    for table in PERSONAL + SERVER_ONLY:
        status, found = ask(keys, "GET", f"/rest/v1/{table}?select=*&limit=1")
        r.check(f"A signed-out visitor can NOT read {table}", no_rights(status, found), why(status, found))
    status, found = ask(keys, "GET", "/auth/v1/admin/users?page=1&per_page=1", "secret")
    r.check("The secret key can manage accounts (needed for deleting one)", status == 200, why(status, found))
    status, found = ask(keys, "GET", "/auth/v1/admin/users?page=1&per_page=1")
    r.check("The publishable key can NOT manage accounts", status in (401, 403), why(status, found))
    return r.finish("Connection")


# ---------------------------------------------------------------------------
# 4. MANY SAVES AT THE SAME MOMENT, AND KEEPING PEOPLE APART (approval D)
# ---------------------------------------------------------------------------
# Three throwaway accounts with one trip each. The first one's trip is saved by 20
# devices at the same moment, 25 times. It stops at the first unexpected result, and
# deletes nothing: the accounts stay until a clean-up is approved (approval E).

ROUNDS, AT_ONCE = 25, 20
CHECK_TRIP = "driftwise-check-trip"
SAME_SITE = {"Origin": "http://localhost"}


class Halt(Stop):
    """A check failed (and was noted): go no further."""


class Scope:
    """Everything the simultaneous-save test may send that could change something, and how
    often. All else is refused before it is sent, in practice too: above all, every DELETE."""

    MOST = {"POST admin": 3, "POST token": 3, "POST rate_events": 3, "POST trips": 3 + 6, "PATCH trips": ROUNDS * AT_ONCE + 6, "PATCH profiles": 6}

    def __init__(self):
        self.sent, self.refused, self.lock = collections.Counter(), [], threading.Lock()
        self.emails, self.tokens = set(), set()     # the three accounts', in memory only

    @staticmethod
    def unlocked():
        return REAL_STRESS_UNLOCKED and REAL_CREATING_UNLOCKED

    def why_not(self, request, parts, method, name, grant):
        """None if it may be sent (and then it's counted), or a short reason."""
        what = f"{method} {name}"
        if what not in self.MOST:
            return "not part of this test"
        body = json.loads(request.data or b"{}")
        if name == "admin":
            if parts.path != "/auth/v1/admin/users" or not re.fullmatch(ADDRESS + r"[0-9a-f]{12}@example\.com", body.get("email", "")):
                return "not a throwaway account"
            self.emails.add(body["email"])
        elif name == "token" and (grant != "password" or body.get("email") not in self.emails):
            return "not one of the three accounts"
        elif name in ("trips", "profiles") and (request.get_header("Authorization") or "").removeprefix("Bearer ") not in self.tokens:
            return "not one of the three accounts"
        with self.lock:
            if self.sent[what] >= self.MOST[what]:
                return "more than was approved"
            self.sent[what] += 1
        return None


def make_trip(trip_id, title, **more):
    return {"id": trip_id, "name": "Check", "destination": "Porto", "country": "Portugal", "startDate": "2027-03-01", "endDate": "2027-03-02",
            "travellers": 2, "budget": 100, "currency": "EUR", "days": [{"id": "d1", "title": title, "notes": "", "activities": []}],
            "updatedAt": "2026-12-20T00:00:00Z", "saveId": secrets.token_hex(6), **more}


class Person:
    """One throwaway account, using the site itself (server.py) like a browser would."""

    def __init__(self, stress, name):
        self.stress, self.name = stress, name
        self.email, self.password = f"{ADDRESS}{secrets.token_hex(6)}@example.com", secrets.token_urlsafe(24)
        status, found = ask(stress.keys, "POST", "/auth/v1/admin/users", "secret",
                            body={"email": self.email, "password": self.password, "email_confirm": True, "user_metadata": {"display_name": name}})
        if status not in (200, 201) or not isinstance(found, dict) or found.get("email") != self.email:
            raise Stop(f"A test account couldn't be made ({why(status, found)}).")
        self.id = found["id"]
        stress.people.append(self)
        # for a later clean-up: which accounts these were (fingerprints of their ids only)
        STRESS_ACCOUNTS.write_text(json.dumps({"what": "SHA-256 of the ids of the accounts made by the simultaneous-save test",
                                               "accounts": [mark(p.id) for p in stress.people]}), encoding="utf-8")

    def browser(self):
        """A browser that's signed in as this person (the first one signs in, the others copy its cookie)."""
        client = self.stress.server.app.test_client()
        client.environ_base["REMOTE_ADDR"] = self.stress.visitor
        if not hasattr(self, "cookie"):
            r = client.post("/api/login", json={"email": self.email, "password": self.password}, headers=SAME_SITE)
            if r.status_code != 200:
                raise Stop(f"A test account couldn't sign in (answer {r.status_code}).")
            self.hello = r.get_json()["person"]
            self.cookie = client.get_cookie("driftwise_auth").value
            with self.stress.server.app.app_context():
                self.token = self.stress.server.auth._signer("auth").loads(self.cookie)["a"]
        else:
            client.set_cookie("driftwise_auth", self.cookie, domain="localhost")
        return client

    def rows(self):
        """Every trip this person can see, asked from the database directly."""
        status, found = ask(self.stress.keys, "GET", "/rest/v1/trips?select=client_id,user_id,version,name,data,updated_at", token=self.token)
        return found if status == 200 and isinstance(found, list) else None


def put(client, trip, base="new"):
    r = client.put(f"/api/my/trips/{trip['id']}", json=trip, headers={**SAME_SITE, "X-Trip-Version": base})
    return r.status_code, r.get_json()


def together(jobs):
    """Start every job at the same moment; their answers, in order."""
    ready = threading.Barrier(len(jobs))

    def go(job):
        ready.wait()
        return job()
    with concurrent.futures.ThreadPoolExecutor(len(jobs)) as pool:
        return list(pool.map(go, jobs))


def tally(codes):
    return ", ".join(f"{codes.count(c)} x {c}" for c in sorted(set(codes)))


class Stress:
    def __init__(self, keys, server, watch):
        self.keys, self.server, self.watch = keys, server, watch
        self.people, self.visitor = [], f"check-{secrets.token_hex(4)}"     # (its own rate limits, not yours)
        self.report, self.codes, self.rounds_done = Report(), [], 0

    def must(self, name, ok, detail=""):
        """A check that has to pass: otherwise nothing more is done."""
        if not self.report.check(name, ok, detail):
            raise Halt(name)

    def run(self):
        say(f"Three throwaway accounts ({ADDRESS}...@example.com; no email is sent), then {ROUNDS} rounds of {AT_ONCE} saves at once")
        try:
            with self.watch.testing(Scope()) as self.scope:
                self.who_is_there()
                self.three_accounts()
                self.keeping_apart("Before")
                self.same_trip()
                self.keeping_apart("After")
                self.at_the_end()
        except Halt:
            pass
        except Stop as e:
            self.report.check(str(e), False)
        except Exception as e:  # (never its details: they could hold something private)
            self.report.check(f"Unexpected problem: {type(e).__name__}", False)
        finally:
            self.summary()
        return self.report.finish("Simultaneous saves and keeping people apart")

    # ---- the accounts that were there before
    def who_is_there(self):
        """Exactly two: the one from before all testing, and the earlier Google test account."""
        now = accounts(self.keys)
        old = set(json.loads(PROTECTED.read_text(encoding="utf-8"))["accounts"]) if PROTECTED.exists() else set()
        rest = [u for u in now if mark(u["id"]) not in old]
        self.must("Only the two expected accounts are there", len(old) == 1 and len(now) == 2 and len(rest) == 1
                  and (rest[0].get("app_metadata") or {}).get("providers") == ["google"] and not str(rest[0].get("email")).startswith(ADDRESS), f"{len(now)} found")
        self.before = {u["id"]: mark(json.dumps(u, sort_keys=True)) for u in now}

    def others_problem(self):
        now = {u["id"]: mark(json.dumps(u, sort_keys=True)) for u in accounts(self.keys)}
        if set(now) != set(self.before) | {p.id for p in self.people}:
            return f"unexpected accounts: {len(now)} in total"
        return "" if all(now[i] == m for i, m in self.before.items()) else "an account from before this test changed"

    # ---- the three new ones
    def three_accounts(self):
        for name in ("Check A", "Check B", "Check C"):
            person = Person(self, name)
            person.browser()
            self.must(f"{name} is made, signs in, and gets its own profile", person.hello["id"] == person.id and person.hello["name"] == name)
        self.a, self.b, self.c = self.people
        self.kept = {}                      # what B's and C's trips looked like at the start
        for person in self.people:
            trip = make_trip(CHECK_TRIP, f"{person.name}, start")       # (the same trip id in every account, on purpose)
            status, answer = put(person.browser(), trip)
            self.must(f"{person.name} has one trip, version 1", status == 200 and answer.get("version") == 1, f"answer {status}")
            self.kept[person.id] = person.rows()
            if person is self.a:
                self.version, self.trip = 1, trip
        self.must("Everything is as it should be at the start", not self.problem(), self.problem())

    def problem(self):
        """Is every account's data exactly what it should be now? "" or what's wrong. Reads only."""
        mine = self.a.rows()
        if mine is None or len(mine) != 1 or (mine[0]["user_id"], mine[0]["client_id"]) != (self.a.id, CHECK_TRIP):
            return "A doesn't see exactly its own trip"
        if mine[0]["version"] != self.version:
            return f"A's trip is version {mine[0]['version']}, not {self.version}"
        if mine[0]["data"] != self.trip:
            return "A's trip isn't the save that was accepted"
        for person in (self.b, self.c):
            rows = person.rows()
            if rows is None or len(rows) != 1 or rows[0]["user_id"] != person.id or rows != self.kept[person.id]:
                return f"{person.name}'s trip changed, or it sees someone else's"
        return self.others_problem()

    # ---- 20 saves at once, 25 times
    def same_trip(self):
        devices = [self.a.browser() for _ in range(AT_ONCE)]
        before = self.watch.tally.copy()

        def save(client, trip, base):
            try:
                return put(client, trip, base)
            except Exception:  # (counted as an unexpected answer)
                return 0, {}
        self.watch.quiet = True             # (500 lines: in the record, not on the screen)
        try:
            for i in range(1, ROUNDS + 1):
                mine = [make_trip(CHECK_TRIP, f"round {i}, device {d}") for d in range(1, AT_ONCE + 1)]
                base = f"{self.version}/{self.trip['saveId']}"
                answers = together([lambda c=c, t=t: save(c, t, base) for c, t in zip(devices, mine)])
                codes = [a[0] for a in answers]
                self.codes += codes
                if sorted(codes) != [200] + [409] * (AT_ONCE - 1):
                    self.must(f"Round {i}: one save accepted, {AT_ONCE - 1} conflicts", False, tally(codes))
                self.trip, self.version = mine[codes.index(200)], self.version + 1
                if any((a[1] or {}).get("version") != self.version or (a[0] == 409 and a[1].get("trip") != self.trip) for a in answers):
                    self.must(f"Round {i}: every device is told the same, true result", False, "an answer names another version or trip")
                wrong = self.problem()
                if wrong:
                    self.must(f"Round {i}: the data is right afterwards", False, wrong)
                self.rounds_done = i
                say(f"  ROUND {i:2} of {ROUNDS}  {AT_ONCE} saves: 1 accepted, {AT_ONCE - 1} conflicts. Version {self.version}. All accounts as they should be.")
        finally:
            self.watch.quiet = False
        total = ROUNDS * AT_ONCE
        self.must(f"Exactly {total} saves were tried", len(self.codes) == total, str(len(self.codes)))
        self.must(f"Exactly {ROUNDS} were accepted", self.codes.count(200) == ROUNDS, str(self.codes.count(200)))
        self.must(f"Exactly {total - ROUNDS} were conflicts", self.codes.count(409) == total - ROUNDS, str(self.codes.count(409)))
        self.must(f"The final version is exactly {ROUNDS + 1}", self.a.rows()[0]["version"] == ROUNDS + 1)
        sent = self.watch.tally - before
        self.must("The database's own answers say the same: one row changed for each accepted save, none for a conflict",
                  sent == {("PATCH trips", 200, 1): ROUNDS, ("PATCH trips", 200, 0): total - ROUNDS})

    # ---- not through the site, but asking the database directly with someone's own sign-in
    def keeping_apart(self, when):
        """Each account tries to reach the next one's things. (Nobody tries to delete: if that
        worked, it would delete something.)"""
        pairs = ((self.b, self.a), (self.a, self.c), (self.c, self.b))
        for table, column in (("trips", "user_id"), ("profiles", "id"), ("favorites", "user_id"), ("trip_ai_runs", "user_id")):
            bad = ""
            for me, other in pairs:
                status, rows = ask(self.keys, "GET", f"/rest/v1/{table}?select={column}", token=me.token)
                fine = status == 200 and isinstance(rows, list) and all(r[column] == me.id for r in rows) and len(rows) == (1 if table in ("trips", "profiles") else 0)
                by_id = [ask(self.keys, "GET", f"/rest/v1/{table}?select={column}&{column}=eq.{i}", token=me.token) for i in (other.id, *self.before)]
                if not fine or any(a != (200, []) for a in by_id):
                    bad = f"{me.name}, {why(status, rows)}"
                    break
            self.must(f"{when}: nobody sees anyone else's {table}", not bad, bad)
        for table in SERVER_ONLY:
            answers = [ask(self.keys, "GET", f"/rest/v1/{table}?select=*&limit=1", token=me.token) for me, _ in pairs]
            self.must(f"{when}: nobody can read {table}", all(no_rights(*a) for a in answers))
        for me, other in pairs:
            status, rows = ask(self.keys, "PATCH", f"/rest/v1/trips?client_id=eq.{CHECK_TRIP}&user_id=eq.{other.id}&select=version", token=me.token, body={"name": "changed by someone else"})
            self.must(f"{when}: {me.name} can't change {other.name}'s trip", status in (200, 204) and not rows, why(status, rows))
            status, rows = ask(self.keys, "PATCH", f"/rest/v1/profiles?id=eq.{other.id}&select=id", token=me.token, body={"display_name": "changed by someone else"})
            self.must(f"{when}: {me.name} can't rename {other.name}", status in (200, 204) and not rows, why(status, rows))
            with refusals_are_normal(self.watch):
                status, found = ask(self.keys, "POST", "/rest/v1/trips?select=version", token=me.token,
                                    body={"client_id": "planted", "name": "x", "data": {"id": "planted"}, "user_id": other.id})
            self.must(f"{when}: {me.name} can't put a trip in {other.name}'s account", no_rights(status, found), why(status, found))
        names = [ask(self.keys, "GET", "/rest/v1/profiles?select=id,display_name", token=p.token) for p in self.people]
        self.must(f"{when}: everyone still has their own name", names == [(200, [{"id": p.id, "display_name": p.name}]) for p in self.people])
        wrong = self.problem()
        self.must(f"{when}: every trip is exactly as it was, and so are the two accounts from before", not wrong, wrong)

    def at_the_end(self):
        shown = [p.browser().get("/api/my/trips").get_json() for p in self.people]
        self.must("The site shows each person exactly their own trip", [s.get("trips") for s in shown] == [[self.trip]] + [[self.kept[p.id][0]["data"]] for p in (self.b, self.c)]
                  and [s.get("versions") for s in shown] == [{CHECK_TRIP: v} for v in (ROUNDS + 1, 1, 1)])
        self.must("Nothing outside this test was sent", not self.scope.refused and not any("DELETE" in what for what, _, _ in self.watch.tally))

    def summary(self):
        good, conflicts = self.codes.count(200), self.codes.count(409)
        print()
        say(f"  RESULT  saves tried {len(self.codes)}, accepted {good}, conflicts {conflicts}, unexpected {len(self.codes) - good - conflicts}; rounds completed {self.rounds_done} of {ROUNDS}")
        say(f"  KEPT  {len(self.people)} throwaway accounts with their data. Nothing was deleted.")


def stress(keys, server, watch):
    return Stress(keys, server, watch).run()


# ---------------------------------------------------------------------------
# 4b. CLEANING UP AFTER THAT TEST (approval E)
# ---------------------------------------------------------------------------
# The only thing in this program that deletes. It works from a list of exactly what to
# delete (INVENTORY, made with inventory_query), and there is no way to choose anything
# else. If anything differs from the list, it stops, and nothing (more) is deleted.

LOGIN_ROWS = "account-login"
CLEAN_UP_WORDS = "delete the three stress-test accounts"


def moment(text):
    return datetime.datetime.fromisoformat(str(text).replace("Z", "+00:00"))


def saved(file, what):
    try:
        return json.loads(file.read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise Stop(f"{what} is missing. Nothing was deleted.") from None
    except ValueError:
        raise Stop(f"{what} can't be read. Nothing was deleted.") from None


def read_inventory(file=None):
    """The list, checked against everything else that's known. Any doubt: Stop."""
    file = file or INVENTORY
    def need(ok, what):
        if not ok:
            raise Stop(f"The clean-up list isn't right: {what}. Nothing was deleted.")
    for path, what in ((file, "the list"), (STRESS_ACCOUNTS, "the fingerprints of the three accounts"), (PROTECTED, "the fingerprints of the accounts to keep")):
        need(path.exists(), f"{what} is missing")
    try:
        found = json.loads(file.read_text(encoding="utf-8"))
        made = json.loads(STRESS_ACCOUNTS.read_text(encoding="utf-8"))["accounts"]
        keep = json.loads(PROTECTED.read_text(encoding="utf-8"))["accounts"]
        people, trips = found["accounts"], found["trips"]
        ids = [p["id"] for p in people]
        need(len(people) == 3 and [p["name"] for p in people] == ["Check A", "Check B", "Check C"] and len(set(ids)) == 3, "there must be exactly Check A, Check B and Check C")
        need(all(re.fullmatch(r"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}", i) for i in ids), "an account id looks wrong")
        need(len(made) == 3 and [mark(i) for i in ids] == made, "these aren't the accounts the test made")
        need(len(keep) == 1 and not set(keep) & {mark(i) for i in ids}, "an account to keep is on it")
        need(all(re.fullmatch(ADDRESS + r"[0-9a-f]{12}@example\.com", p["email"]) and p["providers"] == ["email"] for p in people), "an address isn't a throwaway one")
        need(sorted((ids.index(t["user"]), t["client_id"], t["name"], t["version"]) for t in trips)
             == [(0, CHECK_TRIP, "Check", ROUNDS + 1), (1, CHECK_TRIP, "Check", 1), (2, CHECK_TRIP, "Check", 1)], "the trips aren't the three test trips")
        need(not any(found[k] for k in ("favorites", "ai_runs", "files", "one_time_tokens", "mfa_factors")) and found["identities"] == 3, "the accounts have something unexpected")
        need([t for t in found["linked_tables"] if not t.startswith("auth.")] == ["favorites c", "profiles c", "trip_ai_runs c", "trips c"], "other tables are linked to accounts")
        need(found["other_accounts"] == 2, "there must be exactly two accounts to keep")
        rows = [r for r in found["rate_events"] if r["kind"] == LOGIN_ROWS]
        who = {r["who"] for r in rows}
        need(len(rows) == 3 and len(who) == 1 and re.fullmatch("[0-9a-f]{40}", rows[0]["who"]) and not any(r["who"] in who for r in found["rate_events"] if r not in rows), "the rate-limit rows can't be told apart")
        need(all(0 <= (moment(r["at"]) - moment(p["created"])).total_seconds() <= 60 for r, p in zip(sorted(rows, key=lambda r: r["at"]), people)), "the rate-limit rows don't belong to these sign-ins")
    except Stop:
        raise
    except Exception:  # (missing or odd values: never guess)
        raise Stop("The clean-up list isn't right: it can't be read. Nothing was deleted.") from None
    return {"people": people, "rows": rows, "keep": keep[0]}


# every table that could hold something of an account -> how many rows may mention these three
RELATED = {"public.profiles": 3, "public.trips": 3, "public.favorites": 0, "public.trip_ai_runs": 0, "public.reviews": 0, "public.rate_events": 0,
           "auth.users": 3, "auth.identities": 3, "auth.sessions": 3, "auth.refresh_tokens": 3, "auth.one_time_tokens": 0, "auth.mfa_factors": 0, "auth.mfa_recovery_code_sets": 0,
           "auth.oauth_authorizations": 0, "auth.oauth_consents": 0, "auth.scim_users": 0, "auth.webauthn_challenges": 0, "auth.webauthn_credentials": 0,
           "auth.flow_state": 0, "auth.audit_log_entries": 0, "storage.objects": 0, "storage.s3_multipart_uploads": 0, "storage.s3_multipart_uploads_parts": 0}


def verify(file, reference=None):
    """[(what was checked, "" or what's wrong)] for a saved answer to inventory_query. It must agree
    with the list, with what was noted right after the test, and with the reference. Reads files only."""
    found, listed, after = saved(file, "The answer of the database"), saved(INVENTORY, "The clean-up list"), saved(AFTER_TEST, "What was noted after the test")
    if not isinstance(found, dict) or set(found) != set(inventory_lines()) or any(v is None for v in found.values()):
        return [("The answer is complete", "something is missing")]
    checks = [("The answer is complete", "")]

    def check(name, problem):
        """`problem` says what's wrong, or ""; anything unreadable is wrong too."""
        try:
            checks.append((name, problem()))
        except Stop as e:
            checks.append((name, str(e)))
        except Exception:  # (missing or odd values: never guess)
            checks.append((name, "it can't be read"))
    pick = lambda rows, *names: [[r[n] for n in names] for r in rows]
    same = lambda key, *names: pick(found[key], *names) == pick(listed[key], *names)
    prints = lambda: found["trip_prints"]
    check("The three accounts, their trips and their rate-limit rows pass every check of the list", lambda: read_inventory(file) and "")
    check("They are the accounts on the list: id, name, address and time", lambda: "" if same("accounts", "id", "name", "email", "created", "providers") else "they differ")
    check("Trips: the three rows on the list, each with its owner and version", lambda: "" if same("trips", "row", "user", "client_id", "name", "version") else "they differ")
    check("Everything noted right after the test is still the same (12 values: versions, owners, and the fingerprints of everyone else)",
          lambda: "" if len(after) == 12 and found["approval_d"] == after else "changed: " + ", ".join(sorted(k for k in after if found["approval_d"].get(k) != after[k])))

    def contents():
        titles = [rf"round {ROUNDS}, device ([1-9]|1\d|20)", "Check B, start", "Check C, start"]
        for p, t, title in zip(prints(), found["trips"], titles, strict=True):
            if p["row"] != t["row"] or not re.fullmatch(title, p["title"]) or not p["as_made"] or not re.fullmatch("[0-9a-f]{32}", p["print"]):
                return f"the trip of {p['title'][:40]}"
        return ""
    check("Contents: A's trip is the last accepted save, B's and C's are as first made, and nothing was added", contents)

    def times():
        a, b, c = prints()
        start = moment(found["accounts"][0]["created"])
        if any(moment(p["updated"]) != moment(p["created"]) for p in (b, c)):
            return "the trip of B or C was saved again"
        return "" if all(0 <= (moment(p[k]) - start).total_seconds() <= 120 for p in (a, b, c) for k in ("created", "updated")) else "a trip was saved outside the test"
    check("Times: no trip was saved after the test", times)
    check("Profiles: the three own names, with the starting currency", lambda: "" if [[p["id"], p["name"], p["currency"]] for p in found["profile_prints"]] == [[a["id"], a["name"], "USD"] for a in found["accounts"]] else "they differ")
    check("No unexpected records mention these accounts, in any table", lambda: "" if found["related"] == RELATED else "unexpected: " + ", ".join(sorted(k for k in {*RELATED, *found["related"]} if found["related"].get(k) != RELATED.get(k))))
    check("No other table is linked to accounts, trips or profiles", lambda: "" if set(found["user_tables"]) <= set(RELATED) and found["trip_links"] == ["trip_ai_runs c"]
          and all((t.split()[0] if "." in t else "public." + t.split()[0]) in RELATED for t in found["linked_tables"]) else "there is an unknown one")
    check("Rate-limit rows: exactly the same ones, ours and the others", lambda: "" if same("rate_events", "id", "kind", "who", "at") else "they differ")
    if reference:
        before = saved(reference, "The reference")
        changed = lambda: sorted(k for k in {*found, *before} if k != "checked_at" and found.get(k) != before.get(k))
        check("Nothing at all changed since the reference, fingerprints of the whole trips and profiles included", lambda: "changed: " + ", ".join(changed()) if changed() else "")
    return checks


def preflight_age():
    """"" if the check just before deleting is recent enough, or what's wrong."""
    try:
        minutes = (datetime.datetime.now(datetime.timezone.utc) - moment(saved(PREFLIGHT, "The check just before deleting")["checked_at"])).total_seconds() / 60
    except (KeyError, TypeError, ValueError):
        return "its time can't be read"
    return "" if -2 <= minutes <= PREFLIGHT_MINUTES else f"it's older than {PREFLIGHT_MINUTES} minutes"


def rows_query(listed):
    """Exactly the listed rate-limit rows: by kind, by visitor code and by time (to the microsecond)."""
    times = ",".join(f'"{r["at"]}"' for r in listed["rows"])
    return urllib.parse.urlencode({"select": "kind,who,at", "kind": f"eq.{LOGIN_ROWS}", "who": f"eq.{listed['rows'][0]['who']}", "at": f"in.({times})"})


class CleanScope:
    """Everything the clean-up may send that changes something: one DELETE for each listed account,
    and then one for the listed rate-limit rows. All else is refused before it's sent."""

    def __init__(self, listed):
        self.accounts = {f"/auth/v1/admin/users/{p['id']}" for p in listed["people"]}
        self.rows, self.refused, self.lock = rows_query(listed), [], threading.Lock()

    @staticmethod
    def unlocked():
        return REAL_DELETING_UNLOCKED

    def why_not(self, request, parts, method, name, grant):
        with self.lock:
            if method == "DELETE" and parts.path in self.accounts and not parts.query:
                self.accounts.remove(parts.path)
                return None
            if method == "DELETE" and parts.path == "/rest/v1/rate_events" and parts.query == self.rows and not self.accounts:
                self.rows = None
                return None
        return "not on the clean-up list"


class CleanUp:
    def __init__(self, keys, watch):
        self.keys, self.watch, self.report = keys, watch, Report()

    def must(self, name, problem):
        if not self.report.check(name, not problem, problem):
            raise Halt(name)

    def run(self):
        say("Cleaning up after the simultaneous-save test: three accounts, and nothing else")
        self.deleted = 0
        try:
            self.listed = read_inventory()
            for name, problem in verify(PREFLIGHT, REFERENCE):
                self.must(name, problem)
            self.must("That check of the database is recent", preflight_age())
            self.gone, self.keep, self.other_rows = set(), None, None
            self.look("Before")
            if not self.agreed():
                print("  Nothing was done.")
                return False
            with self.watch.testing(CleanScope(self.listed)):
                self.must("Nothing changed while waiting for your answer", preflight_age() or self.accounts_problem() or self.rows_problem())
                for person in self.listed["people"]:
                    self.delete(person)
                self.delete_rows()
            self.look("After")
        except Halt:
            pass
        except Stop as e:
            self.report.check(str(e), False)
        except Exception as e:  # (never its details)
            self.report.check(f"Unexpected problem: {type(e).__name__}", False)
        say(f"  RESULT  accounts deleted: {self.deleted} of 3. Nothing is tried again by itself.")
        return self.report.finish("Clean-up")

    # ---- looking (reads only)
    def accounts_problem(self):
        """Are there exactly the listed accounts (minus the deleted ones) and the two to keep? "" or what's wrong."""
        now = {u["id"]: u for u in accounts(self.keys)}
        left = [p for p in self.listed["people"] if p["id"] not in self.gone]
        for p in left:
            u = now.get(p["id"])
            if not u:
                return f"{p['name']} isn't there"
            if self.differs(u, p):
                return f"{p['name']} isn't the account on the list"
        keep = {i: u for i, u in now.items() if i not in {p["id"] for p in left}}
        old = [i for i in keep if mark(i) == self.listed["keep"]]
        rest = [u for i, u in keep.items() if i not in old]
        if len(keep) != 2 or len(old) != 1 or (rest[0].get("app_metadata") or {}).get("providers") != ["google"] or str(rest[0].get("email")).startswith(ADDRESS):
            return "the accounts to keep aren't exactly the two expected ones"
        marks = {i: mark(json.dumps(u, sort_keys=True)) for i, u in keep.items()}
        self.keep = self.keep or marks
        return "" if marks == self.keep else "an account to keep has changed"

    @staticmethod
    def differs(user, person):
        try:
            return not (user["id"] == person["id"] and user["email"] == person["email"] and user["app_metadata"]["providers"] == ["email"]
                        and user["user_metadata"]["display_name"] == person["name"] and moment(user["created_at"]) == moment(person["created"]))
        except (KeyError, TypeError, ValueError):
            return True

    def rows_problem(self, left=3):
        status, found = ask(self.keys, "GET", "/rest/v1/rate_events?select=kind,who,at&order=at.asc&limit=1000", "secret")
        if status != 200 or not isinstance(found, list) or len(found) >= 1000:
            return f"the rate-limit rows couldn't be read ({why(status, found)})"
        same = lambda r: (r["kind"], r["who"], moment(r["at"]))
        listed = sorted(map(same, self.listed["rows"]))
        ours = sorted(x for x in map(same, found) if x in listed)
        others = sorted(x for x in map(same, found) if x not in listed)
        if ours != (listed if left else []):
            return f"{len(ours)} of the 3 listed rate-limit rows are there"
        if any(x[1] == listed[0][1] for x in others):
            return "another rate-limit row has the same code"
        self.other_rows = others if self.other_rows is None else self.other_rows
        return "" if others == self.other_rows else "other rate-limit rows have changed"

    def look(self, when):
        left = 3 - len(self.gone)
        self.must(f"{when}: {'the three listed accounts' if left else 'no test account'} and the two to keep, exactly", self.accounts_problem())
        self.must(f"{when}: {'the three listed' if left else 'none of the listed'} rate-limit rows, and the others as they were", self.rows_problem(left))

    def agreed(self):
        print("\n  This deletes, and it can't be undone:")
        for p in self.listed["people"]:
            print(f"    {p['name']}  {p['email']}  {p['id']}\n             with its profile and 1 trip")
        print(f"    3 rate-limit rows from their sign-ins\n  It keeps: the 2 other accounts, and {len(self.other_rows)} other rate-limit rows.")
        return input(f'  Type "{CLEAN_UP_WORDS}" to go on: ').strip() == CLEAN_UP_WORDS

    # ---- deleting
    def delete(self, person):
        path = f"/auth/v1/admin/users/{person['id']}"
        status, found = ask(self.keys, "GET", path, "secret")       # (looked at once more, just before)
        self.must(f"{person['name']} is still exactly the listed account", "" if status == 200 and not self.differs(found, person) else why(status, found))
        status, found = ask(self.keys, "DELETE", path, "secret", body={"should_soft_delete": False})
        self.must(f"{person['name']} is deleted", "" if status == 200 else why(status, found))
        self.deleted += 1
        self.gone.add(person["id"])
        status, found = ask(self.keys, "GET", path, "secret")
        self.must(f"{person['name']} is gone", "" if status == 404 else why(status, found))
        self.must("The other accounts are untouched", self.accounts_problem())

    def delete_rows(self):
        status, found = ask(self.keys, "DELETE", "/rest/v1/rate_events?" + rows_query(self.listed), "secret")
        self.must("The listed rate-limit rows may be deleted, and nothing was refused", "" if status in (200, 204) else why(status, found))
        # (how many went isn't in the answer, so it's counted: our three, and not one of the others)
        self.must("Exactly the three listed rate-limit rows are deleted", self.rows_problem(0))


def clean_up(keys, watch):
    return CleanUp(keys, watch).run()


# ---------------------------------------------------------------------------
# 4c. REAL EMAILS: SIGNING UP, CONFIRMING, AND A FORGOTTEN PASSWORD (approval F)
# ---------------------------------------------------------------------------
# One new account, with the Google test account's address and "+mailtest" (the same inbox,
# but a new person to Supabase). You use the site; this notes what happens, checks it at
# Supabase, and stops everything at the first surprise.

MOST_EMAILS = 4
MAIL_TAG = "+mailtest"
MAIL_STEPS = {      # what must be seen -> what to do for it
    "signed_up": ("Signing up says: check your email", "In browser 1, open /login?mode=signup and create an account with the test address."),
    "too_early": ("Signing in before confirming is refused", "In browser 1, try to sign in now, before opening the email."),
    "link_opened": ("Opening the emailed link changes nothing", "Open the email, and its link in browser 1. Don't press the button there yet."),
    "confirmed": ("The button confirms the address, and signs nobody in", "Press \"Confirm my email\"."),
    "used_link": ("A used confirmation link is refused", "Open the same link once more and press the button again."),
    "signed_in": ("Signing in works, in two browsers", "Sign in, in browser 1 and also in browser 2."),
    "stayed_in": ("Still signed in after F5", "Press F5 in browser 1."),
    "same_answer": ("Signing up again gives the same answer, and no second account", "In a third window, or after signing out of browser 1, sign up again with the same address."),
    "nobody": ("A reset for an unknown address gives the same answer", "On the sign-in page, choose \"Forgot your password?\" and enter the made-up address shown above."),
    "reset_asked": ("A reset for the test address is asked for", "Wait a minute, then do the same with the test address."),
    "reset_opened": ("The reset link opens our page", "Open the new email, and its link in browser 1."),
    "changed": ("A new password is saved", "Choose a new password, different from the first."),
    "out_everywhere": ("The other browser is signed out", "Press F5 in browser 2."),
    "old_refused": ("The old password is refused", "Try to sign in with the old password."),
    "used_reset": ("A used reset link is refused", "Open the reset link once more and try to choose a password."),
    "new_works": ("The new password works", "Sign in with the new password."),
}


class MailAccount:
    """The one address that may be used, and the two accounts that must stay as they are."""

    def __init__(self, keys, base):
        base = str(base or "").strip().lower()
        if not re.fullmatch(r"[a-z0-9._-]+@[a-z0-9.-]+\.[a-z]{2,}", base):
            raise Stop("That isn't the plain address of the Google test account (without a +).")
        if not PROTECTED.exists():
            raise Stop("The fingerprints of the accounts to keep are missing. Nothing was started.")
        self.keys, self.protected = keys, set(json.loads(PROTECTED.read_text(encoding="utf-8"))["accounts"])
        self.address = base.replace("@", MAIL_TAG + "@")
        self.nobody = f"driftwise-nobody-{secrets.token_hex(4)}@example.com"
        now = accounts(keys)
        old = [u for u in now if mark(u["id"]) in self.protected]
        google = [u for u in now if u not in old and (u.get("app_metadata") or {}).get("providers") == ["google"] and same_address(u.get("email")) == same_address(base)]
        self.before = {u["id"]: mark(json.dumps(u, sort_keys=True)) for u in (*old, *google)}
        if len(self.protected) != 1 or len(old) != 1 or len(google) != 1:
            raise Stop("The original account and this Google test account aren't both there, exactly once. Nothing was started.")
        if any(u["id"] not in self.before and not self.is_ours(u) for u in now) or len(now) > 3:
            raise Stop("There's an account that doesn't belong to this test. Nothing was started.")

    def is_ours(self, user):
        return bool(user.get("id")) and user["id"] not in self.before and str(user.get("email") or "").lower() == self.address

    def look(self):
        """(the new account or None, "" or what's wrong). A read."""
        now = accounts(self.keys)
        ours, kept = [u for u in now if self.is_ours(u)], {u["id"]: mark(json.dumps(u, sort_keys=True)) for u in now if u["id"] in self.before}
        wrong = ("an account to keep has changed" if kept != self.before else "there's more than one new account" if len(ours) > 1
                 else "there's an unexpected account" if len(now) != len(kept) + len(ours) else "")
        return (ours[0] if ours else None), wrong


# After a stop, these are done again: which browsers were signed in is only known while the window is open
DO_AGAIN = {"signed_in", "stayed_in"}


def steps_so_far(account):
    """The steps seen before the test was stopped, or [] for a new test. Going on is only allowed with
    exactly the same account, in the state it was left in, and with the other two unchanged since
    before it was made. Any doubt: Stop. (Reads only.)"""
    user, wrong = account.look()
    if not user and not EMAIL_STEPS.exists() and not EMAILS_SENT.exists() and not wrong:
        return []
    no = lambda why: Stop(f"The email test can't go on safely: {why}. Nothing was started.")
    if wrong or not user:
        raise no(wrong or "it was started before, but its account isn't there")
    noted, sent = saved(EMAIL_STEPS, "The list of steps seen before"), saved(EMAILS_SENT, "The number of emails so far")
    try:
        steps, count = noted["steps"], sent["at_most"]
        if not steps or len(set(steps)) != len(steps) or not set(steps) <= set(MAIL_STEPS) or "signed_up" not in steps:
            raise no("the noted steps aren't right")
        if "changed" in steps:
            raise no("the password was changed already, and what it was isn't kept")
        if type(count) is not int or not 1 <= count <= MOST_EMAILS or "reset_asked" in steps and count < 2:
            raise no("the number of emails so far isn't right")
        if moment(user["created_at"]) != moment(noted["created"]):
            raise no("this isn't the account the steps were seen with")
        confirmed = user.get("email_confirmed_at")
        if bool(confirmed) != ("confirmed" in steps) or confirmed and moment(confirmed) != moment(noted["confirmed"]):
            raise no("the account isn't in the state it was left in")
        if (user.get("app_metadata") or {}).get("providers") != ["email"]:
            raise no("the account doesn't sign in with email only")
        for other in accounts(account.keys):
            if other["id"] != user["id"] and any(moment(other[k]) >= moment(user["created_at"]) for k in ("created_at", "updated_at", "last_sign_in_at") if other.get(k) or k != "last_sign_in_at"):
                raise no("another account was used or changed since this test began")
    except (KeyError, TypeError, ValueError, AttributeError):
        raise no("what was noted can't be read") from None
    return [s for s in steps if s not in DO_AGAIN]


class MailScope:
    """Everything the email test may send that changes something, and how often. All else is refused."""

    MOST = {"POST signup": 3, "POST recover": 3, "POST verify": 10, "POST token": 20, "PUT user": 4, "POST logout": 20, "POST rate_events": 60}

    def __init__(self, account):
        self.account, self.sent, self.refused, self.lock = account, collections.Counter(), [], threading.Lock()
        self.tokens, self.refresh, self.stopped = set(), set(), ""      # (tokens: in memory only)
        self.emails = int(json.loads(EMAILS_SENT.read_text(encoding="utf-8"))["at_most"]) if EMAILS_SENT.exists() else 0

    @staticmethod
    def unlocked():
        return REAL_EMAILS_UNLOCKED

    def why_not(self, request, parts, method, name, grant):
        what, body = f"{method} {name}", json.loads(request.data or b"{}")
        token = (request.get_header("Authorization") or "").removeprefix("Bearer ")
        if what not in self.MOST:
            return "not part of this test"
        with self.lock:
            if self.stopped:
                return "stopped after something unexpected"
            if self.sent[what] >= self.MOST[what]:
                return "more than was approved"
            if name == "signup" and body.get("email") != self.account.address or name == "recover" and body.get("email") not in (self.account.address, self.account.nobody):
                return "not the test address"
            if name == "token" and not (grant == "password" and body.get("email") == self.account.address or grant == "refresh_token" and body.get("refresh_token") in self.refresh):
                return "not the test account"
            if name in ("user", "logout") and token not in self.tokens or name == "user" and set(body) != {"password"}:
                return "not the test account"
            if name == "verify" and body.get("type") not in ("email", "recovery"):
                return "not part of this test"
            if name in ("signup", "recover") and body["email"] == self.account.address:
                if self.emails >= MOST_EMAILS:
                    return f"{MOST_EMAILS} emails is the most that was approved"
                self.emails += 1            # (counted before sending, and kept for the next time this is started)
                EMAILS_SENT.write_text(json.dumps({"at_most": self.emails}), encoding="utf-8")
                say(f"  EMAIL  this may send one: at most {self.emails} of {MOST_EMAILS}")
            self.sent[what] += 1
        return None

    def signed_in(self, answer):
        self.tokens.add(answer.get("access_token"))
        self.refresh.add(answer.get("refresh_token"))

    def answered(self, name, status):
        if name in ("signup", "recover") and (status == 429 or not 200 <= status < 500):
            self.stopped = self.stopped or f"Supabase couldn't send it (answer {status or 'none'})"
            say(f"  STOPPED: {self.stopped}. No more emails will be asked for. Report this.")


class MailDoor:
    """Stands in front of the site during the email test: refuses everything else before any of the
    site's code runs, and notes which steps were really seen. Passwords and links are compared as
    fingerprints made with a key that's forgotten when this window is closed."""

    def __init__(self, server, scope, before=()):
        self.server, self.scope, self.account = server, scope, scope.account
        self.resumed = bool(before)
        self.seen, self.used, self.passwords, self.key = dict.fromkeys(before, True), set(), {}, secrets.token_bytes(32)
        self.inside, self.reloading, self.changed_in, self.lock = set(), set(), None, threading.RLock()
        server.app.before_request_funcs.setdefault(None, []).insert(0, self.before)
        server.app.after_request_funcs.setdefault(None, []).append(self.after)

    def print_of(self, text):
        return hmac.new(self.key, str(text or "").encode(), hashlib.sha256).hexdigest()

    def why_not(self, request):
        method, path = request.method, request.path
        if path == "/auth/google" or path.startswith("/tool/"):
            return "not part of the email test"
        if method in ("GET", "HEAD", "OPTIONS") or path in Door.HARMLESS:
            return None
        if self.scope.stopped:
            return "stopped after something unexpected"
        if path in ("/auth/confirm", "/auth/reset"):
            return None
        body = request.get_json(silent=True)
        email = str(body.get("email") or "").strip().lower() if isinstance(body, dict) else ""
        if path in ("/api/signup", "/api/login", "/api/password/forgot"):
            if path != "/api/login" and email == self.account.address and self.scope.emails >= MOST_EMAILS:
                return f"{MOST_EMAILS} emails is the most that was approved"
            return None if email == self.account.address or path == "/api/password/forgot" and email == self.account.nobody else "not the test address"
        return "not part of the email test"

    def before(self):
        from flask import jsonify, request
        reason = self.why_not(request)
        if reason:
            say(f"  NOT ALLOWED YET  site: {request.method} {re.sub(r'[^a-z/]', '', request.path)[:60]}, {reason} (stopped before anything was written)")
            return jsonify(error="This isn't part of the test. Nothing was sent or saved."), 403
        if request.method == "GET" and request.path in self.server.APP_ROUTES and request.headers.get("Sec-Fetch-Mode", "navigate") == "navigate":
            self.reloading.add(request.headers.get("User-Agent", ""))
        return None

    def saw(self, step):
        if step not in self.seen:
            self.seen[step] = True
            user, _ = self.account.look()
            EMAIL_STEPS.write_text(json.dumps({"steps": list(self.seen), "created": user["created_at"], "confirmed": user.get("email_confirmed_at")}), encoding="utf-8")
            say(f"  SEEN  {MAIL_STEPS[step][0]}")
            print(f"  NEXT  {self.next_step()}")

    def surprise(self, what):
        self.scope.stopped = self.scope.stopped or what
        say(f"  FAIL  {what}. Everything is stopped: nothing more will be sent. Report this.")

    def next_step(self):
        return next((todo for step, (_, todo) in MAIL_STEPS.items() if step not in self.seen), "Everything was seen. Choose 11 for the last check.")

    def after(self, response):
        from flask import request
        if request.method == "POST" and request.path in ("/api/signup", "/api/login", "/api/password/forgot", "/auth/confirm", "/auth/reset") \
                or request.method == "GET" and request.path in ("/auth/confirm", "/auth/reset", "/api/me"):
            try:
                with self.lock:
                    self.judge(request, response)
            except Stop as e:
                self.surprise(str(e))
            except Exception as e:  # (never its details)
                self.surprise(f"Unexpected problem: {type(e).__name__}")
        return response

    def judge(self, request, response):
        path, status, browser = request.path, response.status_code, request.headers.get("User-Agent", "")
        form, body = request.form, (request.get_json(silent=True) or {}) if request.is_json else {}
        signs_in = any(re.match(r"driftwise_auth(_\d)?=[^;]", c) for c in response.headers.getlist("Set-Cookie"))
        if status == 403 and path != "/api/login" or status == 429:
            return                                          # (refused by this door, or by the site's own limits)
        if status >= 500:
            return self.surprise(f"The site answered {status} to {path}")
        if path == "/api/me":
            return self.who(browser, response)
        if path == "/api/signup":
            if status not in (200, 202):
                return None                                 # (a password that's too weak, for example: try again)
            user, wrong = self.account.look()
            if wrong or status != 202 or signs_in or not user:
                return self.surprise(wrong or "Signing up didn't wait for the email")
            if user.get("email_confirmed_at"):
                return self.saw("same_answer") if "confirmed" in self.seen else self.surprise("The address was confirmed without the email")
            self.passwords.setdefault("first", self.print_of(body.get("password")))
            return self.saw("signed_up")
        if path == "/api/login":
            return self.login(browser, status, self.print_of(body.get("password")))
        if path == "/api/password/forgot":
            if status == 200:
                self.saw("nobody" if str(body.get("email")).strip().lower() == self.account.nobody else "reset_asked")
            return None
        if path == "/auth/confirm":
            return self.confirm(request, status, signs_in, self.print_of(form.get("token_hash")))
        return self.reset(request, status, signs_in, self.print_of(form.get("token_hash")), form.get("password"))

    def who(self, browser, response):
        here = bool((response.get_json() or {}).get("person"))
        if browser in self.reloading:
            self.reloading.discard(browser)
            if here and "signed_in" in self.seen and "changed" not in self.seen:
                self.saw("stayed_in")
            elif not here and browser in self.inside and "changed" in self.seen and browser != self.changed_in:
                self.saw("out_everywhere")
            elif here and "changed" in self.seen and browser in self.inside:
                self.surprise("A browser is still signed in after the new password")
        return None

    def login(self, browser, status, password):
        user, wrong = self.account.look()
        if wrong:
            return self.surprise(wrong)
        confirmed, changed = bool(user and user.get("email_confirmed_at")), "changed" in self.seen
        if status == 200:
            if not confirmed or "confirmed" not in self.seen:
                return self.surprise("Signing in worked before the address was confirmed here")
            if changed and password != self.passwords.get("new"):
                return self.surprise("Signing in worked with another password than the new one")
            if changed:
                self.inside.discard(browser)                # (from now on it may be signed in again)
                return self.saw("new_works")
            self.inside.add(browser)
            self.passwords.setdefault("first", password)        # (after a stop, this is where it's learned again)
            return self.saw("signed_in") if len(self.inside) > 1 else None
        if status == 403 and not confirmed and password == self.passwords.get("first"):
            return self.saw("too_early")
        if status == 401 and changed and password == self.passwords.get("first"):
            return self.saw("old_refused")
        if changed and password == self.passwords.get("new"):
            return self.surprise("The new password is refused")
        return None

    def confirm(self, request, status, signs_in, link):
        user, wrong = self.account.look()
        confirmed = bool(user and user.get("email_confirmed_at"))
        if wrong or signs_in:
            return self.surprise(wrong or "The confirmation page signed someone in")
        if request.method == "GET":
            if status == 200 and "confirmed" not in self.seen:
                return self.saw("link_opened") if user and not confirmed else self.surprise("Opening the link already confirmed the address")
            if status == 400:
                say("  NOTE  That link wasn't complete, so nothing was tried. Right-click the button in the email and copy the link's address.")
            return None
        if link in self.used:
            return self.saw("used_link") if status == 400 else self.surprise("A used confirmation link worked again")
        if self.resumed and "confirmed" in self.seen:           # (the link was used before the stop)
            return self.saw("used_link") if status == 400 else self.surprise("A used confirmation link worked again")
        if status == 200:
            self.used.add(link)
            return self.saw("confirmed") if confirmed else self.surprise("The site says confirmed, but Supabase doesn't")
        return None

    def reset(self, request, status, signs_in, link, password):
        _, wrong = self.account.look()
        if wrong or signs_in:
            return self.surprise(wrong or "The reset page signed someone in")
        if request.method == "GET":
            return self.saw("reset_opened") if status == 200 and "changed" not in self.seen else None
        if link in self.used:
            return self.saw("used_reset") if status == 400 else self.surprise("A used reset link worked again")
        if status == 200:
            self.used.add(link)
            self.passwords["new"], self.changed_in = self.print_of(password), request.headers.get("User-Agent", "")
            return self.saw("changed")
        return None


def check_mail(door):
    """Was every step seen, and is everything at Supabase as it should be? Reads only."""
    missing = [s for s in MAIL_STEPS if s not in door.seen]
    if missing and not door.scope.stopped:
        say(f"  SEEN SO FAR  {len(door.seen)} of {len(MAIL_STEPS)} steps")
        print(f"  NEXT  {door.next_step()}")
        return None
    say("Checking the email test (reads only)")
    r = Report()
    for step, (what, _) in MAIL_STEPS.items():
        r.check(what, step in door.seen, "not seen yet")
    user, wrong = door.account.look()
    r.check("There is exactly one new account, and the two others are unchanged", user is not None and not wrong, wrong or "it isn't there yet")
    r.check("It is confirmed, and signs in with email only", bool(user and user.get("email_confirmed_at")) and (user.get("app_metadata") or {}).get("providers") == ["email"])
    r.check(f"At most {MOST_EMAILS} emails were asked for", door.scope.emails <= MOST_EMAILS, str(door.scope.emails))
    r.check("Nothing unexpected happened, and nothing else was sent", not door.scope.stopped and not door.scope.refused, door.scope.stopped or "something was refused")
    return r.finish("Email test")


def start_mail_test(keys, watch, server, base):
    """Checks the settings and the accounts (reads), and opens the site for this test only."""
    status, found = ask(keys, "GET", "/auth/v1/settings")
    if status != 200 or not isinstance(found, dict) or not (found.get("external") or {}).get("email") or found.get("mailer_autoconfirm") is not False or found.get("disable_signup") is not False:
        raise Stop("Email sign-up, with confirmation, isn't switched on in the project. Nothing was started.")
    account = MailAccount(keys, base)
    before = steps_so_far(account)
    scope = MailScope(account)
    watch.begin(scope)
    if before:
        say(f"  GOING ON with the same account: {len(before)} of {len(MAIL_STEPS)} steps were seen before the stop")
    return MailDoor(server, scope, before)


# ---------------------------------------------------------------------------
# 5. WHAT THE DATABASE LOOKS LIKE, BEFORE AND AFTER
# ---------------------------------------------------------------------------
# No key of ours may read the tables' rules and permissions, so this query is run
# in Supabase's SQL Editor. It only reads, and answers with counts and fingerprints:
# no names, emails or trips.

_TABLES = "'public.profiles'::regclass, 'public.trips'::regclass, 'public.favorites'::regclass, 'public.trip_ai_runs'::regclass"
_SERVER = "'public.reviews'::regclass, 'public.rate_events'::regclass"
_ACL = ("(select left(md5(string_agg(c.relname || coalesce(c.relacl::text, '') || coalesce((select string_agg(attname || attacl::text, ',' order by attnum) "
        "from pg_attribute where attrelid = c.oid and attacl is not null), ''), '|' order by c.relname)), 12) from pg_class c where c.oid in ({}))")
_CONSTRAINTS = ("(select count(*)::text || ' / ' || left(md5(string_agg(conrelid::regclass::text || conname || pg_get_constraintdef(oid), '|' "
                "order by conrelid::regclass::text, conname)), 12) from pg_constraint where conrelid in ({}))")
_INDEXES = ("(select count(*)::text || ' / ' || left(md5(string_agg(pg_get_indexdef(indexrelid), '|' order by indexrelid::regclass::text)), 12) "
            "from pg_index where indrelid in ({}))")

# name -> (how it's compared, the question)
STATE = {
    "migrations": ("same", "(select string_agg(version, ',' order by version) from private.schema_migrations)"),
    "tables": ("same", "(select string_agg(table_name, ',' order by table_name) from information_schema.tables where table_schema = 'public')"),
    "rls_on": ("same", "(select count(*)::text from pg_class where relrowsecurity and relnamespace = 'public'::regnamespace and relkind::text = 'r')"),
    "policies": ("same", "(select count(*)::text || ' / ' || left(md5(string_agg(tablename || policyname || cmd || coalesce(qual, '') || coalesce(with_check, '') "
                         "|| array_to_string(roles, ','), '|' order by tablename, policyname)), 12) from pg_policies where schemaname = 'public')"),
    "permissions_personal": ("same", _ACL.format(_TABLES)),
    "permissions_server": ("same", _ACL.format(_SERVER)),
    "constraints_personal": ("same", _CONSTRAINTS.format(_TABLES)),
    "constraints_server": ("same", _CONSTRAINTS.format(_SERVER)),
    "indexes_personal": ("same", _INDEXES.format(_TABLES)),
    "indexes_server": ("same", _INDEXES.format(_SERVER)),
    "triggers": ("same", "(select count(*)::text || ' / ' || left(md5(string_agg(pg_get_triggerdef(oid) || tgenabled::text, '|' order by tgrelid::regclass::text, tgname)), 12) "
                         "from pg_trigger where not tgisinternal and (tgrelid = 'auth.users'::regclass or tgrelid in (select c.oid from pg_class c "
                         "join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public')))"),
    "functions": ("same", "(select count(*)::text || ' / ' || left(md5(string_agg(pg_get_functiondef(p.oid) || coalesce(p.proacl::text, ''), '|' order by p.proname)), 12) "
                          "from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'private')"),
    "accounts": ("count", "(select count(*)::text from auth.users)"),
    "check_accounts": ("zero", f"(select count(*)::text from auth.users where email like '{ADDRESS}%@example.com')"),
    "profiles": ("count", "(select count(*)::text from public.profiles)"),
    "trips": ("count", "(select count(*)::text from public.trips)"),
    "favorites": ("count", "(select count(*)::text from public.favorites)"),
    "trip_ai_runs": ("count", "(select count(*)::text from public.trip_ai_runs)"),
    "reviews": ("count", "(select count(*)::text from public.reviews)"),
    "rate_events": ("may grow", "(select count(*)::text from public.rate_events)"),
    "reviews_counter": ("may grow", "(select last_value::text from public.reviews_id_seq)"),
    "rate_events_counter": ("may grow", "(select last_value::text from public.rate_events_id_seq)"),
}
# What was measured on 19 December 2026, after the 17 RLS checks
KNOWN = {
    "migrations": "0000,0001,0002,0003,0004,0005,0006", "tables": "favorites,profiles,rate_events,reviews,trip_ai_runs,trips",
    "policies": "10 / 4551b52563a6", "permissions_personal": "a3f2912ff80c", "constraints_personal": "30 / 976d8deff4b6",
    "permissions_server": "d151982eb4f6", "rls_on": "6",
    "indexes_personal": "9 / 9b55e7951769", "triggers": "5 / 716a434f0fc1", "functions": "5 / d5e77e9620fd",
    "accounts": "1", "check_accounts": "0", "profiles": "1", "trips": "0", "favorites": "0", "trip_ai_runs": "0", "reviews": "0",
    "rate_events": "0", "reviews_counter": "1", "rate_events_counter": "1",
}


def state_query():
    parts = ",\n  ".join(f"'{name}', {question}" for name, (_, question) in STATE.items())
    return f"-- Driftwise: what the database looks like. Reads only: counts and fingerprints, nothing personal.\nselect jsonb_build_object(\n  {parts}\n)::text as state"


def read_state(text):
    """Check a saved answer: exactly the expected names, and only counts, fingerprints and table names."""
    try:
        state = json.loads(text)
    except ValueError:
        raise Stop("That file isn't an answer to the query.") from None
    if not isinstance(state, dict) or set(state) != set(STATE):
        raise Stop("That answer doesn't have exactly the expected lines. Was it copied completely?")
    for name, value in state.items():
        allowed = r"[a-z_,]+" if name == "tables" else r"[0-9a-f,/ ]{1,120}"
        if not isinstance(value, str) or not re.fullmatch(allowed, value):
            raise Stop(f"The line '{name}' holds something unexpected, so it wasn't used.")
    return state


# Who owns what, in numbers only. "Old" means there before testing began (19 December 2026, 20:00 UTC).
OWNERS_SINCE = "2026-12-19 20:00:00+00"


def owners_query():
    old, new = (f"(select id from auth.users where created_at {sign} '{OWNERS_SINCE}')" for sign in ("<", ">="))
    names = ", ".join(f"'{n}'" for n in sorted(TEST_TRIP_NAMES))
    lines = {
        "old_accounts": f"select count(*) from auth.users where created_at < '{OWNERS_SINCE}'",
        "test_accounts": f"select count(*) from auth.users where created_at >= '{OWNERS_SINCE}'",
        "old_accounts_changed_since": f"select count(*) from auth.users where created_at < '{OWNERS_SINCE}' and (updated_at >= '{OWNERS_SINCE}' or last_sign_in_at >= '{OWNERS_SINCE}')",
        "old_profiles_changed_since": f"select count(*) from public.profiles where id in {old} and updated_at >= '{OWNERS_SINCE}'",
        "trips_of_test_account": f"select count(*) from public.trips where user_id in {new}",
        "trips_of_old_accounts": f"select count(*) from public.trips where user_id in {old}",
        "trips_with_another_name": f"select count(*) from public.trips where name not in ({names})",
        "trips_named_exactly": f"select count(*) from public.trips where name = '{TEST_TRIP}'",
        "favorites_of_test_account": f"select count(*) from public.favorites where user_id in {new}",
        "favorites_of_old_accounts": f"select count(*) from public.favorites where user_id in {old}",
    }
    body = ",\n  ".join(f"'{k}', ({v})::text" for k, v in lines.items())
    return f"-- Driftwise: who owns the test trips and favourites. Reads only: numbers, nothing personal.\nselect jsonb_build_object(\n  {body}\n)::text as owners"


def stress_lines(made=None):
    """After the simultaneous-save test: the three accounts' own things in numbers, and one
    fingerprint of everything that belongs to anyone else (the same before and after)."""
    made = made or f"(select id from auth.users where email like '{ADDRESS}%@example.com')"
    theirs = lambda table, column: f"(select count(*)::text || ' / ' || coalesce(left(md5(string_agg(t::text, '|' order by t::text)), 12), 'none') from public.{table} t where t.{column} not in {made})"
    lines = {
        "check_accounts": f"(select count(*)::text from {made} m)",
        "check_profiles": f"(select count(*)::text from public.profiles where id in {made} and display_name in ('Check A', 'Check B', 'Check C'))",
        "check_trips": f"(select count(*)::text from public.trips where user_id in {made})",
        "check_trip_owners": f"(select count(distinct user_id)::text from public.trips where user_id in {made})",
        "check_trip_versions": f"(select coalesce(string_agg(version::text, ',' order by version), 'none') from public.trips where user_id in {made})",
        "check_favorites": f"(select count(*)::text from public.favorites where user_id in {made})",
        "check_trips_elsewhere": f"(select count(*)::text from public.trips where user_id not in {made} and client_id in ('{CHECK_TRIP}', 'planted'))",
        "trips_changed_by_someone_else": "(select count(*)::text from public.trips where client_id = 'planted' or name = 'changed by someone else')",
        "other_accounts": f"(select count(*)::text || ' / ' || left(md5(string_agg(concat_ws(',', id, created_at, updated_at, last_sign_in_at), '|' order by id)), 12) from auth.users where id not in {made})",
        "other_profiles": theirs("profiles", "id"), "other_trips": theirs("trips", "user_id"), "other_favorites": theirs("favorites", "user_id"),
    }
    return lines


def stress_query():
    body = ",\n  ".join(f"'{k}', {v}" for k, v in stress_lines().items())
    return f"-- Driftwise: the three throwaway accounts, and everyone else. Reads only: numbers and fingerprints.\nselect jsonb_build_object(\n  {body}\n)::text as owners"


# The email test's account is the only one made after the clean-up (20 December 2026, 07:30 UTC)
EMAIL_SINCE = "2026-12-20 07:30:00+00"


def email_query():
    made = f"(select id from auth.users where created_at >= '{EMAIL_SINCE}')"
    lines = {k: v for k, v in stress_lines(made).items() if k.startswith("other_") or k == "trips_changed_by_someone_else"}
    lines["new_accounts"] = f"(select count(*)::text from {made} m)"
    lines["new_with_test_address"] = f"(select count(*)::text from auth.users where id in {made} and email like '%{MAIL_TAG}@%')"
    lines["new_confirmed"] = f"(select count(*)::text from auth.users where id in {made} and email_confirmed_at is not null)"
    lines["new_with_email_only"] = f"(select count(*)::text from auth.users where id in {made} and raw_app_meta_data->'providers' = jsonb_build_array('email'))"
    lines["new_profiles"] = f"(select count(*)::text from public.profiles where id in {made})"
    lines["new_trips"] = f"(select count(*)::text from public.trips where user_id in {made})"
    lines["new_favorites"] = f"(select count(*)::text from public.favorites where user_id in {made})"
    body = ",\n  ".join(f"'{k}', {v}" for k, v in lines.items())
    return f"-- Driftwise: the email test's account, and everyone else. Reads only: numbers and fingerprints.\nselect jsonb_build_object(\n  {body}\n)::text as emails"


def verify_mail(file, finished=True):
    """A saved answer to email_query. Before the test (finished=False) there may be no new account."""
    found, after, r = saved(file, "The answer of the database"), saved(AFTER_TEST, "What was noted after the test"), Report()
    kept = [k for k in after if k.startswith("other_")]
    want = {"new_accounts": "1", "new_with_test_address": "1", "new_confirmed": "1", "new_with_email_only": "1", "new_profiles": "1", "new_trips": "0", "new_favorites": "0"}
    if not finished:
        want = dict.fromkeys(want, "0")
    complete = isinstance(found, dict) and set(found) == {*kept, *want, "trips_changed_by_someone_else"} and len(kept) == 4
    r.check("The answer is complete", complete)
    if complete:
        for k in kept:
            r.check(f"{k}: exactly as before", found[k] == after[k], "it changed")
        for k, v in want.items():
            r.check(f"{k}: {v}", found[k] == v, str(found[k])[:20])
        r.check("No trip was changed by someone else", found["trips_changed_by_someone_else"] == "0")
    return r.finish("After the email test" if finished else "Before the email test")


def inventory_lines():
    """Everything the three throwaway accounts have, to delete exactly that. It also lists which
    tables are linked to accounts ("c": their rows go with the account)."""
    made = f"(select id from auth.users where email like '{ADDRESS}%@example.com')"
    count = lambda table, column="user_id", ids=made: f"(select count(*) from {table} where {column} in {ids})"
    text_ids = f"(select x.id::text from {made} x)"
    lines = {
        "accounts": "(select jsonb_agg(jsonb_build_object('id', u.id, 'name', p.display_name, 'email', u.email, 'created', u.created_at, 'providers', u.raw_app_meta_data->'providers') order by u.created_at) "
                    f"from auth.users u left join public.profiles p on p.id = u.id where u.id in {made})",
        "trips": "(select jsonb_agg(jsonb_build_object('row', t.id, 'user', t.user_id, 'client_id', t.client_id, 'name', t.name, 'version', t.version) order by t.created_at) "
                 f"from public.trips t where t.user_id in {made})",
        "favorites": count("public.favorites"), "ai_runs": count("public.trip_ai_runs"), "identities": count("auth.identities"), "sessions": count("auth.sessions"),
        "refresh_tokens": count("auth.refresh_tokens", ids=text_ids), "one_time_tokens": count("auth.one_time_tokens"), "mfa_factors": count("auth.mfa_factors"),
        "files": count("storage.objects", "owner_id", text_ids),
        "linked_tables": "(select jsonb_agg(conrelid::regclass::text || ' ' || confdeltype::text order by conrelid::regclass::text) from pg_constraint where contype = 'f' and confrelid = 'auth.users'::regclass)",
        "rate_events": "(select jsonb_agg(jsonb_build_object('id', id, 'kind', kind, 'who', who, 'at', at) order by id) from public.rate_events)",
        "other_accounts": f"(select count(*) from auth.users where id not in {made})",
        # for verify: what was noted after the test, fingerprints of whole rows, and anything else that mentions these accounts
        "approval_d": "jsonb_build_object(" + ", ".join(f"'{k}', {v}" for k, v in stress_lines().items()) + ")",
        "trip_prints": "(select jsonb_agg(jsonb_build_object('row', t.id, 'title', t.data->'days'->0->>'title', 'created', t.created_at, 'updated', t.updated_at, 'print', md5(t::text), "
                       "'as_made', (t.data - 'days' - 'saveId') = jsonb_build_object('id', t.client_id, 'name', 'Check', 'destination', 'Porto', 'country', 'Portugal', 'startDate', '2027-03-01', 'endDate', '2027-03-02', "
                       "'travellers', 2, 'budget', 100, 'currency', 'EUR', 'updatedAt', '2026-12-20T00:00:00Z') and jsonb_array_length(t.data->'days') = 1 "
                       "and (t.data->'days'->0) - 'title' = jsonb_build_object('id', 'd1', 'notes', '', 'activities', jsonb_build_array())) order by t.created_at) "
                       f"from public.trips t where t.user_id in {made})",
        "profile_prints": "(select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.display_name, 'currency', p.home_currency, 'print', md5(p::text)) order by u.created_at) "
                          f"from public.profiles p join auth.users u on u.id = p.id where p.id in {made})",
        "related": "jsonb_build_object(" + ", ".join(f"'{t}', (select count(*) from {t} t where exists (select 1 from {made} m where to_jsonb(t)::text like '%' || m.id::text || '%'))" for t in RELATED) + ")",
        "user_tables": "(select jsonb_agg(distinct c.table_schema || '.' || c.table_name) from information_schema.columns c join information_schema.tables b using (table_schema, table_name) "
                       "where c.column_name in ('user_id', 'owner_id', 'owner') and b.table_type = 'BASE TABLE' and c.table_schema in ('public', 'auth', 'storage', 'private') "
                       "and (c.table_schema, c.table_name) <> ('storage', 'buckets'))",
        "trip_links": "(select jsonb_agg(conrelid::regclass::text || ' ' || confdeltype::text order by conrelid::regclass::text) from pg_constraint "
                      "where contype = 'f' and confrelid in ('public.trips'::regclass, 'public.profiles'::regclass))",
        "checked_at": "to_jsonb(now())",
    }
    return lines


def inventory_query():
    lines = inventory_lines()
    body = ",\n  ".join(f"'{k}', {v}" for k, v in lines.items())
    return f"-- Driftwise: what the three throwaway accounts have. Reads only.\nselect jsonb_build_object(\n  {body}\n)::text as inventory"


def compare(before, after, title="Before and after", expected=None):
    """`expected`: values that were meant to change, like {"trips": "1"}."""
    r = Report()
    for name, (rule, _) in STATE.items():
        if name not in before:
            continue
        old, new = before[name], after[name]
        if name in (expected or {}):
            r.check(f"{name}: {old} to {new}, as expected", new == expected[name], f"expected {expected[name]}")
        elif rule == "zero":
            r.check(f"{name}: none left", new == "0", f"{new} left")
        elif rule == "may grow":
            r.check(f"{name}: {old} to {new} (may go up)", int(new) >= int(old), "it went down")
        else:
            r.check(f"{name}: unchanged", old == new, f"{old} became {new}")
    return r.finish(title)


# ---------------------------------------------------------------------------
# 6. THE SITE, AND THE MENU
# ---------------------------------------------------------------------------

def load_site(practice_tools=None):
    """The real server.py, reading its settings from this program's memory."""
    if practice_tools:
        tb, keys, folder = practice_tools
        server = tb.load_backend({**tb.LOCAL, **keys}, folder)
        server.auth.STEADY_SECONDS = 0
    else:
        import server
    if server.hosting.account_mode() != "supabase":
        raise Stop("The site doesn't accept these settings, so accounts are off.")
    # now and then limits.py deletes rate-limit rows older than two days: not while testing
    server.people.limits.random = type("Never", (), {"random": staticmethod(lambda: 1.0)})
    return server


class Window:
    """What was seen of one browser (told apart by its name, so use two different browsers)."""

    def __init__(self):
        self.signed_in = self.signed_out = self.reloaded = False
        self.arriving = 0
        self.after_in = self.after_out = None       # what a reload showed: True = signed in
        self.has_trip = False                       # it has loaded the account's trips since the test trip was saved


class Door:
    """Stands in front of the site in real mode. Anything that isn't approved is refused here,
    before any of the site's code runs, so not even a counting row is written. It also
    notes page reloads, so "still signed in after F5" is seen and not assumed, and can hold
    two saves and let them go at the same moment."""

    # these change nothing in the database
    HARMLESS = {"/api/logout", "/api/places", "/api/nearby", "/api/recommend"}

    def __init__(self, server, watch):
        self.server, self.watch = server, watch
        self.sign_ins, self.windows = 0, {}
        self.trip_id = f"test3c5-{secrets.token_hex(4)}"
        self.trips, self.deleted, self.titles, self.heart = set(), set(), {}, None
        self.saved = False                          # the test trip is in the account
        self.holding, self.held, self.pair, self.turn = False, {}, False, threading.Condition()
        app = server.app
        app.before_request_funcs.setdefault(None, []).insert(0, self.before)
        app.after_request_funcs.setdefault(None, []).append(self.after)

    def window(self):
        from flask import request
        return self.windows.setdefault(request.headers.get("User-Agent", ""), Window())

    def after_in(self):
        """None until a signed-in window was reloaded; False if any of them lost its sign-in."""
        seen = [w.after_in for w in self.windows.values() if w.signed_in and w.after_in is not None]
        return all(seen) if seen else None

    def after_out(self):
        windows = [w for w in self.windows.values() if w.signed_in]
        if not windows or any(not w.signed_out or w.after_out is None for w in windows):
            return None
        return any(w.after_out for w in windows)

    def why_not(self, request):
        """None if this request is part of what was approved, or a short reason."""
        method, path, not_yet = request.method, request.path, "not approved"
        if path == "/auth/google":
            return None if self.sign_ins < MAX_SIGN_INS else "there were enough sign-ins"
        if method in ("GET", "HEAD", "OPTIONS") or path in self.HARMLESS:
            return None
        if path.startswith("/api/my/trips/"):
            trip_id = path.rsplit("/", 1)[1]
            if not REAL_TRIPS_UNLOCKED:
                return not_yet
            if method == "DELETE":
                return None if trip_id in self.trips else "not a trip made in this test"
            body = request.get_json(silent=True)
            if not isinstance(body, dict) or body.get("name") not in TEST_TRIP_NAMES:
                return "not the test trip"
            return None if trip_id in self.trips or len(self.trips) < 4 else "there are enough test trips"
        if path.startswith("/api/my/favorites/"):
            return not_yet if not REAL_TRIPS_UNLOCKED else None if path.endswith("/" + TEST_PLACE) else "not the test favourite"
        if path == "/api/me" and method == "PUT":
            return None if REAL_PROFILE_UNLOCKED else not_yet
        if path in ("/api/signup", "/api/login", "/api/password/forgot", "/auth/confirm", "/auth/reset"):
            return None if REAL_EMAILS_UNLOCKED else not_yet
        return not_yet                                      # deleting an account, reviews, the AI, and anything new

    def before(self):
        from flask import Response, jsonify, redirect, request
        reason = self.why_not(request)
        if reason:
            say(f"  NOT ALLOWED YET  site: {request.method} {re.sub(r'[^a-z/]', '', request.path)[:60]}, {reason} (stopped before anything was written)")
            return jsonify(error="This isn't part of the test. Nothing was sent or saved."), 403
        w = self.window()
        if request.method == "GET" and request.path == "/tool/test-trip":
            if self.saved:
                return redirect("/plan", 303)               # it's there already: the site shows it
            return Response(TEST_TRIP_PAGE.replace("TRIP", json.dumps(self.make_test_trip())), mimetype="text/html", headers={"Cache-Control": "no-store"})
        if request.method == "GET" and request.path in self.server.APP_ROUTES and request.headers.get("Sec-Fetch-Mode", "navigate") == "navigate":
            if w.arriving:
                w.arriving -= 1                             # arriving from Google isn't a reload
            else:
                w.reloaded = True
        if request.method == "PUT" and request.path.startswith("/api/my/trips/"):
            body = request.get_json(silent=True)
            self.trips.add(request.path.rsplit("/", 1)[1])
            self.titles[id(w)] = ((body.get("days") or [{}])[0] or {}).get("title")
            self.wait_for_the_other(w)
        return None

    def make_test_trip(self):
        day = lambda n: {"id": f"{self.trip_id}-{n}", "title": f"Day {n}", "notes": "", "activities": []}
        return {"id": self.trip_id, "name": TEST_TRIP, "destination": "Porto", "country": "Portugal", "center": {"lat": 41.15, "lng": -8.61},
                "startDate": "2027-03-01", "endDate": "2027-03-02", "travellers": 2, "budget": 900, "currency": "EUR", "preferences": [],
                "days": [day(1), day(2)], "expenses": [], "createdAt": "2026-12-20T00:00:00.000Z", "updatedAt": "2026-12-20T00:00:00.000Z"}

    def wait_for_the_other(self, w):
        """While holding: keep a save here until the other browser's save arrives too."""
        with self.turn:
            if not self.holding:
                return
            self.held[id(w)] = True
            if len(self.held) >= 2:
                self.pair, self.holding = True, False
                say("  SEEN  a save from each browser, let go at the same moment")
                self.turn.notify_all()
            elif not self.turn.wait_for(lambda: not self.holding, timeout=HOLD_SECONDS):
                self.holding = False
                say("  SEEN  only one save arrived in time, so it was let go alone. Choose 8 and try again.")
                self.turn.notify_all()

    def missing(self):
        """What still has to happen before two saves can be held, or None."""
        ready = [w for w in self.windows.values() if w.signed_in and not w.signed_out and w.has_trip]
        if not self.saved:
            return "The test trip isn't in the account yet. In the first browser, open http://localhost:5000/tool/test-trip and press the button."
        if len(ready) < 2:
            return "Only one browser has the test trip. Sign in with the second browser, and wait until it shows the trip."
        return None

    def hold(self):
        with self.turn:
            self.holding, self.held = True, {}

    def next_step(self):
        if self.missing():
            return self.missing()
        if not self.pair:
            return "Choose 8, then change the title in both browsers."
        if self.heart is None:
            return "In one browser, open http://localhost:5000/explore?d=kyoto and press Save."
        if self.heart:
            return "In the OTHER browser, open the same page and press Saved, so it says Save."
        if not self.deleted:
            return "Delete the conflicting copy."
        return "Sign out in both browsers, press F5 in both, then choose 6."

    def after(self, response):
        from flask import request
        w, path, ok = self.window(), request.path, response.status_code == 200
        if path == "/auth/callback" and response.status_code == 303 and "problem=" not in response.headers.get("Location", ""):
            w.signed_in, w.signed_out, w.reloaded = True, False, False
            w.arriving += 1
            self.sign_ins += 1
            if REAL_TRIPS_UNLOCKED and not self.saved:
                response.headers["Location"] = "/tool/test-trip"        # the first thing to do, so it can't be missed
        elif path == "/api/logout" and ok and w.signed_in:
            w.signed_out, w.reloaded = True, False
        elif path == "/api/me" and request.method == "GET" and ok and w.reloaded and w.signed_in:
            signed_in, w.reloaded = bool((response.get_json() or {}).get("person")), False
            if w.signed_out:
                w.after_out = signed_in
            else:
                w.after_in = signed_in
            say(f"  SEEN  page reloaded after signing {'out' if w.signed_out else 'in'}: {'signed in' if signed_in else 'signed out'}")
        elif path.startswith("/api/my/trips/") and request.method == "PUT" and ok:
            if not self.saved:
                say("  SEEN  the test trip is saved in the account")
            self.saved = w.has_trip = True
        elif path == "/api/my/trips" and ok and self.saved:
            w.has_trip = True
        elif path.startswith("/api/my/trips/") and request.method == "DELETE" and ok:
            self.deleted.add(path.rsplit("/", 1)[1])
        elif path == f"/api/my/favorites/{TEST_PLACE}" and ok:
            self.heart = request.method == "PUT"
        return response


# Puts the test trip in this browser, exactly as if it had been made there. The site
# then saves it to the account by itself, in the normal way.
TEST_TRIP_PAGE = """<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Test trip</title>
<body style="font:18px system-ui;background:#0e0e10;color:#f4f2ee;display:grid;place-items:center;min-height:90vh">
<main style="max-width:26rem"><h1>Make the test trip</h1><p id="p">This adds one trip, "TEST 3C5 Porto", to the test account you're signed in with.</p>
<button id="b" style="font:inherit;padding:.8rem 1.4rem;border-radius:99px;border:0">Make "TEST 3C5 Porto"</button></main>
<script>
const trip = TRIP, key = "driftwise:trips";
document.getElementById("b").onclick = async () => {
  const me = await (await fetch("/api/me")).json();
  if (!me.person) { document.getElementById("p").textContent = "Sign in with the test account first."; return; }
  const list = JSON.parse(localStorage.getItem(key) || "[]");
  if (!list.some((t) => t.id === trip.id)) list.unshift(trip);
  localStorage.setItem(key, JSON.stringify(list));
  localStorage.setItem("driftwise:activeTrip", JSON.stringify(trip.id));
  location.href = "/plan";
};
</script></body></html>"""


def check_things(keys, test, tokens, door):
    """Which trips and favourites does the database have now? Reads only."""
    if not door.saved:
        say("  NOT YET  There is no test trip to check.")
        print(f"  NEXT  {door.next_step()}")
        return None
    say("Checking the test trips and favourites (reads only)")
    r = Report()
    token = (tokens or {}).get("access_token")
    status, trips = ask(keys, "GET", "/rest/v1/trips?select=client_id,version,name,user_id,data&order=created_at.asc", token=token)
    if not r.check("The trips could be read as the test account", bool(token) and status == 200 and isinstance(trips, list), why(status, trips)):
        return r.finish("Trips and favourites")
    status, hearts = ask(keys, "GET", "/rest/v1/favorites?select=user_id,destination_id", token=token)
    hearts = hearts if status == 200 and isinstance(hearts, list) else None
    me = tokens["user"]["id"]
    title = lambda t: ((t["data"].get("days") or [{}])[0] or {}).get("title")
    say(f"  NOW  {len(trips)} trip{'' if len(trips) == 1 else 's'}: " + (", ".join(f"{t['name']} (version {t['version']})" for t in sorted(trips, key=lambda t: t["name"]) if t["name"] in TEST_TRIP_NAMES) or "none") + f"; favourites: {len(hearts or [])}")
    r.check("Every trip belongs to the test account", all(t["user_id"] == me for t in trips))
    r.check("Every trip is a test trip made in this test", all(t["name"] in TEST_TRIP_NAMES and t["client_id"] in door.trips for t in trips))
    r.check("Deleted trips are gone, and stay gone", not {t["client_id"] for t in trips} & door.deleted)
    r.check("The other test trips are all there", {t["client_id"] for t in trips} == door.trips - door.deleted, f"{len(trips)} of {len(door.trips - door.deleted)}")
    r.check("Each trip is saved once", len({t["client_id"] for t in trips}) == len(trips))
    if door.pair and not door.deleted:
        r.check("After the two saves at once, there are exactly two versions", len(trips) == 2 and sorted(t["name"] for t in trips) == [TEST_TRIP, TEST_TRIP + " (conflicting copy)"], f"{len(trips)} found")
        r.check("What was written in each browser is kept", {title(t) for t in trips} == set(door.titles.values()) and len(set(door.titles.values())) == 2)
    r.check("Favourites belong to the test account, and only the test favourite is there",
            hearts is not None and all(h == {"user_id": me, "destination_id": TEST_PLACE} for h in hearts) and len(hearts) <= 1, why(status, hearts))
    r.check("The heart is as it was last pressed", len(hearts or []) == (1 if door.heart else 0))
    r.check("The accounts that were there before are untouched", test.others_untouched())
    ok = r.finish("Trips and favourites")
    if ok:
        print(f"  NEXT  {door.next_step()}")
    return ok


def start_site(server, port):
    """Serve the site to this computer only. Its log leaves out everything after '?',
    because sign-in and email links carry one-time codes there."""
    from werkzeug.serving import WSGIRequestHandler, make_server

    class Quiet(WSGIRequestHandler):
        def log_request(self, code="-", size="-"):
            path = re.sub(r"[^\x21-\x7e]", "?", self.path.split("?")[0])[:120]
            say(f"  site: {self.command} {path} {getattr(code, 'value', code)}")

    try:
        web = make_server("127.0.0.1", port, server.app, threaded=True, request_handler=Quiet)
    except (OSError, SystemExit):
        raise Stop(f"Port {port} is in use. Close the other Driftwise window first.") from None
    threading.Thread(target=web.serve_forever, daemon=True).start()
    return web


@contextlib.contextmanager
def practice_service():
    """The made-up Supabase from the tests, and a folder that's deleted afterwards."""
    sys.path.insert(0, str(ROOT / "tests"))
    import test_auth as ta
    import test_backend as tb
    fake = ta.FakeAuth()
    with tempfile.TemporaryDirectory(prefix="driftwise-practice-", ignore_cleanup_errors=True) as folder:
        try:
            yield fake, tb, folder
        finally:
            fake.close()


@contextlib.contextmanager
def refusals_are_normal(watch):
    """While one account tries to reach another's things: being refused is the right answer."""
    watch.provoking = True
    try:
        yield
    finally:
        watch.provoking = False


def need_real_unlocked():
    if not REAL_PROJECT_UNLOCKED:
        raise Stop("The real project is locked. Nothing was asked for or contacted. Use --practice.")


def menu(practice, port):
    global PROTECTED, STRESS_ACCOUNTS, INVENTORY, AFTER_TEST, REFERENCE, PREFLIGHT, EMAILS_SENT, EMAIL_STEPS
    service = practice_service() if practice else contextlib.nullcontext((None, None, None))
    with service as (fake, tb, folder), keeping_record(practice):
        keys = ask_for_keys(practice, fake and fake.url)
        say("  Keys entered and recognised.")
        host = urllib.parse.urlsplit(keys["SUPABASE_URL"]).hostname
        web = None
        if practice:
            PROTECTED, STRESS_ACCOUNTS = pathlib.Path(folder, "protected.json"), pathlib.Path(folder, "stress.json")
            INVENTORY, AFTER_TEST = pathlib.Path(folder, "inventory.json"), pathlib.Path(folder, "after.json")
            REFERENCE, PREFLIGHT = pathlib.Path(folder, "reference.json"), pathlib.Path(folder, "preflight.json")      # (deleted with the practice folder)
            EMAILS_SENT, EMAIL_STEPS = pathlib.Path(folder, "emails.json"), pathlib.Path(folder, "steps.json")
            existing = fake.add_user("existing@example.test", name="Someone Else")       # (an account that was there before)
        with settings_in_memory(keys), Watch(keys["SUPABASE_URL"], practice) as watch:
            server = door = mail = None
            def lock(unlocked, until): return "" if practice or unlocked else f"   [locked until {until}]"
            while True:
                print(f"\n  1  Check the project and the keys (reads only)\n  2  Start the site on http://localhost:{port}, for the test account only{lock(REAL_SIGN_IN_UNLOCKED, 'approved')}\n"
                      f"  3  Simultaneous saves, with three throwaway accounts{lock(REAL_STRESS_UNLOCKED and REAL_CREATING_UNLOCKED, 'approval D')}\n  4  Stop and forget the keys\n"
                      f"  5  After signing in: check the test account (reads only)\n  6  After signing out: check that it worked\n"
                      f"  7  Clean up: delete those three throwaway accounts{lock(REAL_DELETING_UNLOCKED, 'approval E')}\n"
                      f"  8  Hold the next save from each browser, and let both go at once{lock(REAL_TRIPS_UNLOCKED, 'approved')}\n"
                      f"  9  Check the test trips and favourites (reads only)\n"
                      f" 10  Email test: start the site for one new address{lock(REAL_EMAILS_UNLOCKED, 'approval F')}\n 11  Email test: what was seen so far, and the last check (reads only)")
                choice = input("Choose: ").strip()
                print()
                if choice in ("5", "6", "8", "9") and not watch.only:
                    print("  First start the site (2) and sign in.")
                elif choice in ("8", "9") and not door:
                    print("  Only with the real test project.")
                elif choice == "8" and not REAL_TRIPS_UNLOCKED:
                    print("  Locked: the trips test hasn't been approved. Nothing was done.")
                elif choice == "8" and door.missing():
                    print(f"  NOT YET  {door.missing()}")
                elif choice == "8":
                    door.hold()
                    print(f"  Holding. Now change the trip in BOTH browsers within {HOLD_SECONDS} seconds.")
                elif choice == "9":
                    check_things(keys, watch.only, watch.tokens, door)
                elif choice == "5":
                    check_account(keys, watch.only, watch.tokens, door)
                elif choice == "6":
                    check_signed_out(keys, watch.only, watch.tokens, door)
                elif choice == "10" and not practice and not REAL_EMAILS_UNLOCKED:
                    print("  Locked until approval F. Nothing was done.")
                elif choice == "10":
                    if web:
                        print("  Stop first (4), then start again and choose 10 before starting the site.")
                        continue
                    if practice:        # (the earlier Google test account, as in the real project)
                        fake.add_user("gita@example.test", provider="google", name="Earlier Test")
                        PROTECTED.write_text(json.dumps({"accounts": [mark(existing["id"])]}), encoding="utf-8")
                        fake.site, fake.delivered = f"http://localhost:{port}", lambda mail: print(f"\n  A MADE-UP EMAIL ARRIVED: {mail['subject']}\n  Its link: {mail['link']}")
                        print("  In practice, type gita@example.test. The made-up emails appear in this window.")
                    server = server or load_site((tb, keys, folder) if practice else None)
                    mail = start_mail_test(keys, watch, server, input("Address of the Google test account, without a + (not saved): "))
                    web = start_site(server, port)
                    say(f"  Only the new test address can be used. Accounts left alone: {len(mail.account.before)}. Emails asked for so far: {mail.scope.emails} of {MOST_EMAILS}.")
                    print(f"  The test address:           {mail.account.address}\n  An address without account: {mail.account.nobody}\n"
                          f"  Use two different browsers, each with a private window, and open http://localhost:{port}\n  NEXT  {mail.next_step()}")
                elif choice == "11":
                    check_mail(mail) if mail else print("  First start the email test (10).")
                elif choice == "7" and not practice and not REAL_DELETING_UNLOCKED:
                    print("  Locked until approval E. Nothing was done.")
                elif choice == "7":
                    if web:
                        print("  Stop first (4), then start again and choose 7 before starting the site.")
                        continue
                    if practice and STRESS_ACCOUNTS.exists():
                        answer = fake.inventory()       # (what the query answers in the real project)
                        for file in (INVENTORY, REFERENCE, PREFLIGHT):
                            file.write_text(json.dumps(answer), encoding="utf-8")
                        AFTER_TEST.write_text(json.dumps(answer["approval_d"]), encoding="utf-8")
                    with Guard(host):
                        clean_up(keys, watch)
                elif choice == "2" and not practice and not REAL_SIGN_IN_UNLOCKED:
                    print("  Locked: starting the site hasn't been approved yet. Nothing was done.")
                elif choice == "1":
                    with Guard(host):
                        connect(keys)
                elif choice == "2":
                    if web:
                        print("  It's already running.")
                        continue
                    if practice:
                        print("  In practice, Google always answers gita@example.test: type that address.")
                    watch.only = TestAccount(keys, input("Address of the dedicated Google test account (not saved): "))
                    say(f"  Only the dedicated test account can sign in. Accounts left alone: {len(watch.only.protected)}.")
                    server = server or load_site((tb, keys, folder) if practice else None)
                    if not practice:
                        door = Door(server, watch)
                    web = start_site(server, port)
                    print(f"  Use a new InPrivate or Incognito window, so no other Google account is signed in.\n  Open http://localhost:{port} (not 127.0.0.1). It stops when this window is closed.")
                elif choice == "3" and not practice and not (REAL_STRESS_UNLOCKED and REAL_CREATING_UNLOCKED):
                    print("  Locked until approval D. Nothing was done.")
                elif choice == "3":
                    if web:
                        print("  Stop first (4), then start again and choose 3 before starting the site.")
                        continue
                    if input('This makes three test accounts, which stay afterwards. Type "create test accounts" to go on: ').strip() != "create test accounts":
                        print("  Nothing was done.")
                        continue
                    server = server or load_site((tb, keys, folder) if practice else None)
                    if practice:        # (the earlier Google test account, as in the real project)
                        fake.add_user("earlier-test@example.test", provider="google", name="Earlier Test")
                        PROTECTED.write_text(json.dumps({"accounts": [mark(existing["id"])]}), encoding="utf-8")
                    with Guard(host, "localhost"):
                        stress(keys, server, watch)
                elif choice == "4":
                    break
        if web:
            web.shutdown()
        keys.clear()
        print("Stopped. The keys are forgotten.")


def main(args=None):
    parser = argparse.ArgumentParser(description="Checks Driftwise against the test project. Keys are never options: they're asked for, hidden.")
    parser.add_argument("job", choices=["menu", "sql", "owners", "stress-owners", "inventory-sql", "verify", "email-sql", "check-email", "compare"])
    parser.add_argument("files", nargs="*", help="compare: BEFORE AFTER, or just one file to compare with what was measured on 19 December 2026")
    parser.add_argument("--practice", action="store_true", help="use a made-up Supabase on this computer")
    parser.add_argument("--port", type=int, default=5000)
    parser.add_argument("--expect", action="append", default=[], metavar="NAME=VALUE", help="compare: a value that was meant to change")
    o = parser.parse_args(args)
    try:
        if o.job == "sql":
            print(state_query())
        elif o.job == "owners":
            print(owners_query())
        elif o.job == "stress-owners":
            print(stress_query())
        elif o.job == "inventory-sql":
            print(inventory_query())
        elif o.job == "email-sql":
            print(email_query())
        elif o.job == "check-email":        # ("before" as a second word: there's no new account yet)
            if len(o.files) not in (1, 2) or o.files[1:] not in ([], ["before"]):
                raise Stop("Give one file, and the word before if the test hasn't started.")
            return 0 if verify_mail(pathlib.Path(o.files[0]), finished=len(o.files) == 1) else 1
        elif o.job == "verify":
            if len(o.files) not in (1, 2):
                raise Stop("Give one or two files.")
            r = Report()
            for name, problem in verify(*map(pathlib.Path, o.files)):
                r.check(name, not problem, problem)
            return 0 if r.finish("Before cleaning up") else 1
        elif o.job == "compare":
            if len(o.files) not in (1, 2):
                raise Stop("Give one or two files.")
            states = [read_state(pathlib.Path(f).read_text(encoding="utf-8-sig")) for f in o.files]
            expected = dict(e.split("=", 1) for e in o.expect)
            if set(expected) - set(STATE):
                raise Stop("--expect names something that isn't in the query.")
            ok = compare(*states, expected=expected) if len(states) == 2 else compare(KNOWN, states[0], "Compared with 19 December 2026")
            return 0 if ok else 1
        else:
            if not o.practice:
                need_real_unlocked()
            menu(o.practice, o.port)
        return 0
    except Stop as e:
        print(f"\nSTOPPED: {e}")
    except FileNotFoundError:
        print("\nSTOPPED: that file isn't there.")
    except (KeyboardInterrupt, EOFError):
        print("\nStopped. The keys are forgotten.")
    except Exception as e:  # (never print the details: they could contain something private)
        print(f"\nSTOPPED: unexpected problem ({type(e).__name__}).")
    return 1


if __name__ == "__main__":
    sys.exit(main())
