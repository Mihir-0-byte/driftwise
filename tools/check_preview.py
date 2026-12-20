# tools/check_preview.py
# Checks Driftwise against the TEST project, driftwise-preview (Phase 3C-5).
# Start it with tools/start_preview.ps1. Only for this computer, never online.
#
#   menu      asks for the keys once (hidden), then offers the jobs below
#   connect   is it the right project, and do the keys do what they should? READS ONLY
#   stress    makes three throwaway accounts, saves many things at the same moment,
#             tries to reach one person's data as another, then deletes the accounts
#   sql       prints the read-only query that describes the database
#   compare   compares two answers to that query, saved in files
#
# Keys: typed with hidden input, kept only in this program's memory, never printed
# or saved. The only projects it accepts are driftwise-preview and, with --practice,
# a made-up Supabase on this computer. While it runs, it can't open a connection to
# any other address (see Guard).

import argparse
import concurrent.futures
import contextlib
import getpass
import hashlib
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
REAL_STRESS_UNLOCKED = False        # approval D: the three throwaway accounts
REAL_DELETING_UNLOCKED = False      # approval E: deleting an account
REAL_EMAILS_UNLOCKED = False        # approval F: sign-up, confirmation and password emails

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
_record = None


def say(text):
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
AT_ONCE = 20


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
        self.writes, self.paused, self.lock = 0, False, threading.Lock()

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

    def change(self, opener, request, parts, *a, **k):
        method, database = request.get_method(), parts.path.startswith("/rest/v1/")
        name = re.sub(r"[^a-z_]", "", parts.path.removeprefix("/rest/v1/" if database else "/auth/v1/").split("/")[0])
        grant = urllib.parse.parse_qs(parts.query).get("grant_type", [""])[0] if name == "token" else ""
        what = f"{'DATABASE' if database else 'SIGN-IN '} {method} {name}{' ' + re.sub(r'[^a-z_]', '', grant) if grant else ''}"
        not_yet = ((name == "admin" and not REAL_DELETING_UNLOCKED) or (name in ("signup", "recover", "verify", "resend", "otp", "magiclink") and not REAL_EMAILS_UNLOCKED)
                   or (name == "user" and not REAL_EMAILS_UNLOCKED) or (name == "token" and not REAL_SIGN_IN_UNLOCKED)
                   or (name in ("trips", "favorites") and not REAL_TRIPS_UNLOCKED) or (name == "profiles" and not REAL_PROFILE_UNLOCKED)
                   or (database and method == "DELETE" and name == "rate_events" and not REAL_DELETING_UNLOCKED))
        if not_yet and not self.practice:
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
        if name == "token":
            self.who_signed_in(opener, request, found, *a, **k)
        return _Answer(status, raw)

    def who_signed_in(self, opener, request, answer, *a, **k):
        """Only the dedicated test account may go on. Anyone else's sign-in is ended at once,
        before the site hears about it."""
        user = answer.get("user") or {}
        if self.only and not self.only.is_test_account(user):
            say("  REFUSED: that isn't the dedicated test account. That sign-in is ended; nothing else was done. Report this.")
            parts = urllib.parse.urlsplit(request.full_url)
            end = urllib.request.Request(f"{parts.scheme}://{parts.netloc}/auth/v1/logout?scope=local", data=b"", method="POST",
                                         headers={**request.headers, "Authorization": f"Bearer {answer.get('access_token')}"})
            with contextlib.suppress(OSError):
                self.change(opener, end, urllib.parse.urlsplit(end.full_url), *a, **k)
            raise urllib.error.HTTPError(request.full_url, 403, "refused", {}, io.BytesIO(b'{"error_code": "not_the_test_account"}'))
        self.tokens = {**answer, "got": time.time()}

    def note(self, what, database, status, rows):
        with self.lock:
            self.writes += 1
            # (409 = "it's there already": a normal answer to adding something twice)
            failed = database and not (200 <= status < 300 or status == 409 or (self.provoking and 400 <= status < 500))
            self.paused = self.paused or failed
            say(f"  WRITE {self.writes}  {what}  answer {status or 'none'}" + (f", {rows} row{'' if rows == 1 else 's'}" if rows is not None else ""))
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
    headers = {"apikey": keys["SUPABASE_PUBLISHABLE_KEY" if key == "publishable" else "SUPABASE_SECRET_KEY"],
               "Accept": "application/json", "Content-Type": "application/json", "Prefer": "return=representation"}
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


def remove_test_account(keys, test, server):
    """Delete the dedicated test account, and the rate-limit rows this computer made. Nothing else:
    accounts that were there before can't be chosen, and there is no "delete everything"."""
    r = Report()
    mine = [u for u in accounts(keys) if test.is_test_account(u)]
    if len(mine) != 1:
        r.check("There is exactly one dedicated test account to delete", False, f"found {len(mine)}")
        return r.finish("Clean-up")
    print(f"  This deletes 1 account: the dedicated test account, with its profile, trips and favourites.\n  It can't be undone. Accounts that stay: {len(test.protected)}.")
    if input('  Type "delete the test account" to go on: ').strip() != "delete the test account":
        print("  Nothing was done.")
        return False
    say("Deleting the dedicated test account")
    status, found = ask(keys, "DELETE", f"/auth/v1/admin/users/{mine[0]['id']}", "secret", body={"should_soft_delete": False})
    r.check("The test account is deleted", status == 200, why(status, found))
    status, found = ask(keys, "GET", f"/auth/v1/admin/users/{mine[0]['id']}", "secret")
    r.check("It's gone", status == 404, why(status, found))
    if not r.failed:
        # only rows made from this computer: each has a code made with its own secret key
        codes = [server.people.limits._code_for(f"account-{k}", ip) for k in ("google", "login", "signup", "delete", "profile", "forgot", "reset", "confirm") for ip in ("127.0.0.1", "::1")]
        status, found = ask(keys, "DELETE", f"/rest/v1/rate_events?select=kind&who=in.({','.join(codes)})", "secret")
        r.check(f"The rate-limit rows from this computer are deleted ({len(found) if isinstance(found, list) else 0})", status == 200, why(status, found))
    r.check("The accounts that were there before are untouched", test.others_untouched())
    return r.finish("Clean-up")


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
# 4. MANY SAVES AT THE SAME MOMENT, AND KEEPING PEOPLE APART
# ---------------------------------------------------------------------------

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
        else:
            client.set_cookie("driftwise_auth", self.cookie, domain="localhost")
        return client

    def token(self):
        with self.stress.server.app.app_context():
            return self.stress.server.auth._signer("auth").loads(self.cookie)["a"]

    def trips(self):
        answer = self.browser().get("/api/my/trips").get_json()
        return {t["id"]: t for t in answer["trips"]}, answer["versions"]


SAME_SITE = {"Origin": "http://localhost"}


def put(client, trip, base="new"):
    r = client.put(f"/api/my/trips/{trip['id']}", json=trip, headers={**SAME_SITE, "X-Trip-Version": base})
    return r.status_code, r.get_json()


def remove(client, trip_id, base):
    r = client.delete(f"/api/my/trips/{trip_id}", json={}, headers={**SAME_SITE, "X-Trip-Version": base})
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
    def __init__(self, keys, server, rounds):
        self.keys, self.server, self.rounds = keys, server, rounds
        self.people, self.visitor = [], f"check-{secrets.token_hex(4)}"     # (its own rate limits, not yours)
        self.report = Report()

    def run(self):
        print(f"Making three throwaway accounts ({ADDRESS}...@example.com; no email is sent)")
        try:
            self.a, self.b, self.c = (Person(self, n) for n in ("Check A", "Check B", "Check C"))
            for job in (self.profile, self.same_trip, self.new_trip, self.save_and_delete, self.made_again, self.hearts,
                        self.keeping_apart, self.expired, self.limit):
                job()
        except Stop as e:
            self.report.check(str(e), False)
        except Exception as e:  # (an unexpected mistake must still lead to the clean-up)
            self.report.check(f"Unexpected problem: {type(e).__name__}", False)
        finally:
            self.clean_up()
        return self.report.finish("Simultaneous saves and keeping people apart")

    def profile(self):
        self.browsers = [self.a.browser() for _ in range(AT_ONCE)]
        self.report.check("A new account gets its profile by itself", self.a.hello["name"] == "Check A" and self.a.hello["currency"] == "USD")

    def same_trip(self):
        trip = make_trip("same", "start")
        version, save_id = put(self.browsers[0], trip)[1]["version"], trip["saveId"]
        bad = ""
        for i in range(self.rounds):
            mine = [make_trip("same", f"round {i}, device {d}") for d in range(AT_ONCE)]
            answers = together([lambda c=c, t=t: put(c, t, f"{version}/{save_id}") for c, t in zip(self.browsers, mine)])
            codes = [a[0] for a in answers]
            now, versions = self.a.trips()
            if sorted(codes) != [200] + [409] * (AT_ONCE - 1) or versions["same"] != version + 1:
                bad = f"round {i + 1}: {tally(codes)}, version {version} to {versions.get('same')}"
                break
            winner = mine[codes.index(200)]
            if now["same"] != winner or any(a[1].get("trip") != winner for a in answers if a[0] == 409):
                bad = f"round {i + 1}: the kept copy isn't the one that was accepted"
                break
            version, save_id = version + 1, winner["saveId"]
        self.report.check(f"The same trip, {AT_ONCE} saves at once, {self.rounds} rounds: exactly one is kept each time", not bad, bad)

    def new_trip(self):
        answers = together([lambda c=c, d=d: put(c, make_trip("new", f"device {d}")) for d, c in enumerate(self.browsers)])
        codes = [a[0] for a in answers]
        self.report.check(f"The same new trip sent {AT_ONCE} times at once becomes one trip", sorted(codes) == [200] + [409] * (AT_ONCE - 1) and self.a.trips()[1]["new"] == 1, tally(codes))
        again = make_trip("twice", "same save")
        answers = together([lambda c=c: put(c, again) for c in self.browsers])
        self.report.check("One save that arrives many times is saved once, without a conflict", {a[0] for a in answers} == {200} and self.a.trips()[1]["twice"] == 1, tally([a[0] for a in answers]))

    def save_and_delete(self):
        bad = ""
        for i in range(self.rounds):
            t = make_trip("gone", "start")
            put(self.browsers[0], t)
            base = f"1/{t['saveId']}"
            saved, deleted = together([lambda: put(self.browsers[1], make_trip("gone", "edited"), base)[0], lambda: remove(self.browsers[2], "gone", base)[0]])
            left, versions = self.a.trips()
            fine = (saved, deleted, versions.get("gone")) in ((200, 409, 2), (410, 200, None))
            if not fine:
                bad = f"round {i + 1}: save {saved}, delete {deleted}, then {'kept' if 'gone' in left else 'gone'}"
                break
            if "gone" in left:
                remove(self.browsers[0], "gone", f"2/{left['gone']['saveId']}")
        self.report.check(f"Saving and deleting at once, {self.rounds} rounds: one wins, never half of each", not bad, bad)

    def made_again(self):
        old = make_trip("again", "old")
        put(self.browsers[0], old)
        remove(self.browsers[0], "again", f"1/{old['saveId']}")
        put(self.browsers[0], make_trip("again", "made again"))
        code = put(self.browsers[1], make_trip("again", "from an old phone"), f"1/{old['saveId']}")[0]
        self.report.check("An old device can't overwrite a trip that was deleted and made again", code == 409 and self.a.trips()[0]["again"]["days"][0]["title"] == "made again", f"answer {code}")

    def hearts(self):
        codes = together([lambda c=c: c.put("/api/my/favorites/kyoto", json={}, headers=SAME_SITE).status_code for c in self.browsers])
        kept = self.browsers[0].get("/api/my/favorites").get_json()["favorites"]
        self.report.check(f"The same heart given {AT_ONCE} times at once is one heart", set(codes) == {200} and kept == ["kyoto"], tally(codes))

    def keeping_apart(self):
        """Not through our server, but asking the database directly with B's own sign-in."""
        check, b = self.report.check, self.b
        b.browser()
        token, hers = b.token(), f"client_id=eq.same&user_id=eq.{self.a.id}"
        before = self.a.trips()[0]["same"]
        for table, column in (("trips", "user_id"), ("profiles", "id"), ("favorites", "user_id"), ("trip_ai_runs", "user_id")):
            status, rows = ask(self.keys, "GET", f"/rest/v1/{table}?select={column}", token=token)
            check(f"B can't see anyone else's {table}", status == 200 and isinstance(rows, list) and all(r[column] == b.id for r in rows), why(status, rows))
        status, rows = ask(self.keys, "PATCH", f"/rest/v1/trips?{hers}&select=version", token=token, body={"name": "changed by B"})
        check("B can't change A's trip", status in (200, 204) and not rows, why(status, rows))
        status, rows = ask(self.keys, "DELETE", f"/rest/v1/trips?{hers}&select=version", token=token)
        check("B can't delete A's trip", status in (200, 204) and not rows, why(status, rows))
        status, found = ask(self.keys, "POST", "/rest/v1/trips?select=version", token=token,
                            body={"client_id": "planted", "name": "x", "data": {"id": "planted"}, "user_id": self.a.id})
        check("B can't put a trip in A's account", no_rights(status, found), why(status, found))
        status, found = ask(self.keys, "PATCH", f"/rest/v1/profiles?id=eq.{self.a.id}&select=id", token=token, body={"display_name": "changed by B"})
        check("B can't rename A", status in (200, 204) and not found, why(status, found))
        for table in SERVER_ONLY:
            status, found = ask(self.keys, "GET", f"/rest/v1/{table}?select=*&limit=1", token=token)
            check(f"B can't read {table}", no_rights(status, found), why(status, found))
        own = make_trip("same", "B's own")
        check("B can use the same trip id in B's own account", put(b.browser(), own)[0] == 200 and b.trips()[0]["same"] == own)
        after, versions = self.a.trips()
        check("A's data is exactly as it was", after["same"] == before and "planted" not in versions and self.a.browser().get("/api/me").get_json()["person"]["name"] == "Check A")

    def expired(self):
        """An access token that ran out, and many requests at the same moment."""
        auth = self.server.auth
        with self.server.app.app_context():
            signer = auth._signer("auth")
            self.c.browser()
            self.c.cookie = signer.dumps({**signer.loads(self.c.cookie), "e": 1})
        browsers = [self.c.browser() for _ in range(AT_ONCE)]
        who = together([lambda c=c: (c.get("/api/me").get_json().get("person") or {}).get("id") for c in browsers])
        self.report.check(f"A sign-in that ran out, {AT_ONCE} requests at once: everyone stays signed in", set(who) == {self.c.id}, f"{who.count(self.c.id)} of {AT_ONCE}")
        auth._renewals.clear()          # like another copy of the site, which shares no memory with this one
        again = (self.c.browser().get("/api/me").get_json().get("person") or {}).get("id")
        self.report.check("The same from another copy of the site, seconds later", again == self.c.id)
        self.c.cookie = browsers[0].get_cookie("driftwise_auth").value

    def limit(self):
        have = len(self.a.trips()[0])
        with concurrent.futures.ThreadPoolExecutor(8) as pool:
            codes = list(pool.map(lambda i: put(self.browsers[i % AT_ONCE], make_trip(f"fill{i}", "x"))[0], range(199 - have)))
        if set(codes) != {200}:
            self.report.check("Filling the account up to 199 trips", False, tally(codes))
            return
        codes = [a[0] for a in together([lambda c=c, i=i: put(c, make_trip(f"last{i}", "x")) for i, c in enumerate(self.browsers)])]
        self.report.check(f"With room for one more trip, {AT_ONCE} new ones at once: exactly one gets in", sorted(codes) == [200] + [422] * (AT_ONCE - 1) and len(self.a.trips()[0]) == 200, tally(codes))

    def clean_up(self):
        """Delete the throwaway accounts, and only those: each was made by this run and has our address."""
        print("Deleting the throwaway accounts")
        left = list(self.people)
        if len(left) == 3 and hasattr(left[0], "cookie"):
            # the first one through the site itself, as a person would
            with contextlib.suppress(Exception):
                r = left[0].browser().post("/api/me/delete", json={"password": left[0].password}, headers=SAME_SITE)
                self.report.check("An account can be deleted on the site, with its password", r.status_code == 200, f"answer {r.status_code}")
        for person in left:
            gone = False
            for wait in (0, 2, 5):
                time.sleep(wait if not gone else 0)
                with contextlib.suppress(Stop):
                    status, _ = ask(self.keys, "DELETE", f"/auth/v1/admin/users/{person.id}", "secret", body={"should_soft_delete": False})
                    status, _ = ask(self.keys, "GET", f"/auth/v1/admin/users/{person.id}", "secret")
                    gone = status == 404
                if gone:
                    break
            self.report.check(f"{person.name} and everything it had is deleted", gone, f"delete it by hand: Authentication, Users, {ADDRESS}...")


def stress(keys, server, rounds=25):
    return Stress(keys, server, rounds).run()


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
        if path == "/api/me/delete":
            return None if REAL_DELETING_UNLOCKED else not_yet
        if path in ("/api/signup", "/api/login", "/api/password/forgot", "/auth/confirm", "/auth/reset"):
            return None if REAL_EMAILS_UNLOCKED else not_yet
        return not_yet                                      # reviews, the AI, and anything new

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
    """While the simultaneous-save test runs: it provokes refusals on purpose."""
    watch.provoking = True
    try:
        yield
    finally:
        watch.provoking = False


def need_real_unlocked():
    if not REAL_PROJECT_UNLOCKED:
        raise Stop("The real project is locked. Nothing was asked for or contacted. Use --practice.")


def menu(practice, port):
    global PROTECTED
    service = practice_service() if practice else contextlib.nullcontext((None, None, None))
    with service as (fake, tb, folder), keeping_record(practice):
        keys = ask_for_keys(practice, fake and fake.url)
        say("  Keys entered and recognised.")
        host = urllib.parse.urlsplit(keys["SUPABASE_URL"]).hostname
        web = None
        if practice:
            PROTECTED = pathlib.Path(folder, "protected.json")      # (deleted with the practice folder)
            fake.add_user("existing@example.test", name="Someone Else")       # (an account that was there before)
        with settings_in_memory(keys), Watch(keys["SUPABASE_URL"], practice) as watch:
            server = door = None
            def lock(unlocked, until): return "" if practice or unlocked else f"   [locked until {until}]"
            while True:
                print(f"\n  1  Check the project and the keys (reads only)\n  2  Start the site on http://localhost:{port}, for the test account only{lock(REAL_SIGN_IN_UNLOCKED, 'approved')}\n"
                      f"  3  Simultaneous saves, with three throwaway accounts{lock(REAL_STRESS_UNLOCKED, 'approval D')}\n  4  Stop and forget the keys\n"
                      f"  5  After signing in: check the test account (reads only)\n  6  After signing out: check that it worked\n"
                      f"  7  Delete the test account{lock(REAL_DELETING_UNLOCKED, 'approval E')}\n"
                      f"  8  Hold the next save from each browser, and let both go at once{lock(REAL_TRIPS_UNLOCKED, 'approved')}\n"
                      f"  9  Check the test trips and favourites (reads only)")
                choice = input("Choose: ").strip()
                print()
                if choice in ("5", "6", "7", "8", "9") and not watch.only:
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
                elif choice == "7" and not practice and not REAL_DELETING_UNLOCKED:
                    print("  Locked until approval E. Nothing was done.")
                elif choice == "7":
                    remove_test_account(keys, watch.only, server)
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
                elif choice == "3" and not practice and not REAL_STRESS_UNLOCKED:
                    print("  Locked until approval D. Nothing was done.")
                elif choice == "3":
                    if web:
                        print("  Stop first (4), then start again and choose 3 before starting the site.")
                        continue
                    if input('This makes and deletes three test accounts. Type "create test accounts" to go on: ').strip() != "create test accounts":
                        print("  Nothing was done.")
                        continue
                    server = server or load_site((tb, keys, folder) if practice else None)
                    with Guard(host, "localhost"), refusals_are_normal(watch):
                        stress(keys, server, 3 if practice else 25)
                elif choice == "4":
                    break
        if web:
            web.shutdown()
        keys.clear()
        print("Stopped. The keys are forgotten.")


def main(args=None):
    parser = argparse.ArgumentParser(description="Checks Driftwise against the test project. Keys are never options: they're asked for, hidden.")
    parser.add_argument("job", choices=["menu", "sql", "owners", "compare"])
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
