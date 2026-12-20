# auth.py
# Signing in with Supabase Auth: email and password, and Google.
#
# Used only when SUPABASE_PUBLISHABLE_KEY is set (see hosting.account_mode).
# Without it, accounts work as before, in people.py.
#
# How it stays safe:
#   - The browser never gets a Supabase token it can read. Flask talks to
#     Supabase, and keeps the tokens in a cookie that is signed (so it can't be
#     faked or swapped) and HttpOnly (so scripts on the page can't read it).
#   - Who is signed in always comes from Supabase's answer to "whose token is
#     this?" (GET /user), never from anything the page sends.
#   - Google sign-in uses PKCE and a one-time "state", so a sign-in can only be
#     finished by the browser that started it.
#   - The secret key is used for one thing here: deleting an account.
#
# docs/ACCOUNTS.md says what has been tested and what still needs the real service.

import base64
import hashlib
import hmac
import json
import re
import secrets
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

from flask import current_app, g, request
from itsdangerous import BadData, URLSafeTimedSerializer

import hosting
import people

SESSION_SECONDS = 30 * 24 * 3600    # stay signed in for 30 days after the last refresh
FLOW_SECONDS = 10 * 60              # time to finish signing in with Google
EARLY_SECONDS = 60                  # renew a token this long before it runs out
FRESH_SECONDS = 10 * 60             # "you signed in with Google just now", for deleting an account
STEADY_SECONDS = 1.5                # answers about emails always take at least this long
MAX_COOKIE = 3900                   # browsers silently drop cookies over about 4096 bytes
NEXT_PAGES = ("/", "/explore", "/plan", "/login")

WRONG = "That email and password don't match an account."
DOWN = "Accounts are unavailable right now. Please try again later."

# Supabase's error codes that really mean "this sign-in is over". Anything else
# (a wrong key, an outage) must not sign people out.
SESSION_OVER = {"bad_jwt", "session_not_found", "session_expired", "refresh_token_not_found",
                "user_not_found", "user_banned"}


class Refused(Exception):
    """Supabase Auth said no. `code` is its error_code (see its documentation)."""

    def __init__(self, code):
        super().__init__(code)
        self.code = code


# ---------------------------------------------------------------------------
# 1. TALKING TO SUPABASE AUTH
# ---------------------------------------------------------------------------

class _NoRedirects(urllib.request.HTTPRedirectHandler):
    """Tokens and keys must never follow a redirect to another address."""

    def redirect_request(self, *args, **kwargs):
        return None


opener = urllib.request.build_opener(_NoRedirects)


def _call(method, path, body=None, token=None, admin=False):
    url, key = hosting.supabase() if admin else hosting.supabase_auth()
    if not url:
        raise people.AccountError(people.unavailable_message(), 503)
    headers = {"apikey": key, "Accept": "application/json", "Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(f"{url}/auth/v1/{path}", data=data, method=method, headers=headers)
    try:
        with opener.open(req, timeout=10) as response:
            raw = response.read().decode("utf-8")
        answer = json.loads(raw) if raw.strip() else {}
        if not isinstance(answer, dict):
            raise ValueError("not an object")
        return answer
    except urllib.error.HTTPError as e:
        if e.code == 429:
            raise people.AccountError("Too many tries right now. Please wait a few minutes and try again.", 429) from None
        if not 400 <= e.code < 500:
            raise people.AccountError(DOWN, 503) from None
        try:
            code = json.loads(e.read().decode("utf-8")).get("error_code")
        except (ValueError, AttributeError, OSError):
            code = None
        raise Refused(str(code or "unknown")) from None
    except (OSError, ValueError):
        raise people.AccountError(DOWN, 503, "unreachable") from None


def _steady(started):
    """Wait until STEADY_SECONDS have passed. Supabase only sends an email when the
    account exists (or is new), which takes longer: without this, a stopwatch could
    tell who has an account."""
    time.sleep(max(0.0, started + STEADY_SECONDS - time.monotonic()))


def _log(what, code):
    """For the server's log: only Supabase's short error code, never a token or email."""
    print(f"auth.py: {what}: {re.sub(r'[^a-z0-9_]', '?', code)[:60]}", file=sys.stderr)


def _person(user):
    """Our view of a Supabase user. The id and email come only from Supabase."""
    try:
        person_id = str(uuid.UUID(str(user["id"])))
        email = str(user["email"] or "")
    except (KeyError, TypeError, ValueError):
        raise people.AccountError(DOWN, 503) from None
    if not email or not (user.get("email_confirmed_at") or user.get("confirmed_at")):
        raise people.AccountError("Please confirm your email address first: open the link we sent you.", 403, "confirm_email")
    meta = user.get("user_metadata") if isinstance(user.get("user_metadata"), dict) else {}
    name = " ".join(str(meta.get("display_name") or meta.get("full_name") or meta.get("name") or "").split())
    return {"id": person_id, "name": name[:60] or email.split("@")[0][:60], "email": email}


def _tokens(answer):
    """The parts of a token answer we keep: access, refresh, expiry and whose they are."""
    try:
        access, refresh = answer["access_token"], answer["refresh_token"]
        if not (isinstance(access, str) and isinstance(refresh, str) and access and refresh):
            raise ValueError
        return {"a": access, "r": refresh, "e": int(time.time()) + int(answer["expires_in"]),
                "u": str(uuid.UUID(str(answer["user"]["id"])))}
    except (KeyError, TypeError, ValueError):
        raise people.AccountError(DOWN, 503) from None


# ---------------------------------------------------------------------------
# 2. THE COOKIES
# ---------------------------------------------------------------------------
# The session cookie is only sent when it changes. (Flask's own session is sent
# with every answer, so a slow request could put an old token back over a new one.)

def _cookie_name(kind):
    # "__Host-" makes the browser insist on https, this exact host and path "/"
    return ("__Host-" if hosting.uses_https() else "") + f"driftwise_{kind}"


def _signer(kind):
    return URLSafeTimedSerializer(current_app.secret_key, salt=f"driftwise-{kind}-v1")


def _read(kind, seconds, fields):
    try:
        value = _signer(kind).loads(request.cookies.get(_cookie_name(kind), ""), max_age=seconds)
    except BadData:
        return None
    return value if isinstance(value, dict) and fields <= set(value) else None


def _write(kind, value):
    """Set a cookie (or remove it, when value is None) on this request's answer."""
    text = _signer(kind).dumps(value) if value is not None else None
    if text and len(text) > MAX_COOKIE:
        _log("cookie not set", "too_big")
        raise people.AccountError(DOWN, 503)
    g.setdefault("auth_cookies", {})[kind] = text


def apply_cookies(response):
    """Called after every request (server.py)."""
    for kind, text in g.get("auth_cookies", {}).items():
        flags = {"path": "/", "secure": hosting.uses_https(), "httponly": True, "samesite": "Lax"}
        if text is None:
            response.delete_cookie(_cookie_name(kind), **flags)
        else:
            response.set_cookie(_cookie_name(kind), text, max_age=SESSION_SECONDS if kind == "auth" else FLOW_SECONDS, **flags)
        response.headers["Cache-Control"] = "no-store"
    return response


def _start(answer):
    """Sign in with a token answer from Supabase. Returns the person."""
    tokens, person = _tokens(answer), _person(answer.get("user"))
    _write("auth", tokens)
    g.auth_current = (person, answer["user"], tokens)
    return person


# ---------------------------------------------------------------------------
# 3. WHO IS SIGNED IN, AND RENEWING TOKENS
# ---------------------------------------------------------------------------
# An access token lasts an hour; a refresh token gets the next one and works
# only once. A page sends several requests at the same moment, so the first one
# renews and the others wait and share its result. Between separate copies of
# the site (Vercel), Supabase itself accepts a repeat within 10 seconds.

class _Renewal:
    def __init__(self):
        self.lock, self.made = threading.Lock(), time.monotonic()
        self.tokens = self.error = None
        self.failed = 0.0


_renewals = {}                      # hash of the old refresh token -> _Renewal, for 30 seconds
_renewals_lock = threading.Lock()


def _renew(old):
    asked = time.monotonic()
    key = hashlib.sha256(old["r"].encode()).hexdigest()
    with _renewals_lock:
        for k in [k for k, r in _renewals.items() if asked - r.made > 30]:
            del _renewals[k]
        renewal = _renewals.setdefault(key, _Renewal())
    with renewal.lock:
        if renewal.error and renewal.failed >= asked:
            raise renewal.error     # it failed while we waited: don't queue up more tries
        if not renewal.tokens:
            try:
                new = _tokens(_call("POST", "token?grant_type=refresh_token", {"refresh_token": old["r"]}))
                if new["u"] != old["u"]:
                    raise Refused("bad_jwt")
                renewal.tokens, renewal.error = new, None
            except (Refused, people.AccountError) as e:
                renewal.error, renewal.failed = e, time.monotonic()
                raise
        return renewal.tokens


def _renew_or_end(old):
    """New tokens (and cookie), or None if the sign-in is over."""
    try:
        new = _renew(old)
    except people.AccountError:
        if old["e"] > time.time() + 5:
            return old              # Supabase is busy or away, but this token still works
        raise
    except Refused as e:
        if e.code == "refresh_token_already_used":
            # Another request may have just set a newer cookie: don't remove it
            return None
        if e.code in SESSION_OVER:
            _write("auth", None)
            return None
        _log("renewing failed", e.code)
        raise people.AccountError(DOWN, 503) from None
    _write("auth", new)
    return new


def _user(tokens):
    """Ask Supabase whose token this is. None if it's no longer good."""
    try:
        return _call("GET", "user", token=tokens["a"])
    except Refused as e:
        if e.code in SESSION_OVER:
            return None
        _log("checking the sign-in failed", e.code)
        raise people.AccountError(DOWN, 503) from None


def _current():
    """(person, user, tokens) for this request, or None. Checked once per request."""
    if "auth_current" in g:
        return g.auth_current
    g.auth_current = None
    tokens = _read("auth", SESSION_SECONDS, {"a", "r", "e", "u"})
    if not tokens:
        return None
    renewed = tokens["e"] - time.time() < EARLY_SECONDS
    if renewed:
        tokens = _renew_or_end(tokens)
    user = _user(tokens) if tokens else None
    if tokens and user is None and not renewed:
        tokens = _renew_or_end(tokens)
        user = _user(tokens) if tokens else None
    if not tokens:
        return None
    if user is None or str(user.get("id")) != tokens["u"]:
        _write("auth", None)
        return None
    g.auth_current = (_person(user), user, tokens)
    return g.auth_current


def current_person():
    found = _current()
    return found[0] if found else None


def sign_in_methods():
    """How the signed-in person can sign in: {"password": bool, "google": bool}."""
    found = _current()
    app_data = (found[1].get("app_metadata") if found else None) or {}
    providers = app_data.get("providers") if isinstance(app_data, dict) else None
    return {"password": "email" in (providers or []), "google": "google" in (providers or [])}


def current_token():
    """The signed-in person's own access token, for asking the database as them."""
    found = _current()
    return found[2]["a"] if found else None


# ---------------------------------------------------------------------------
# 4. EMAIL AND PASSWORD
# ---------------------------------------------------------------------------

def _password(value):
    password = people.clean_password(value)
    if len(password.encode("utf-8")) > 72:
        raise people.AccountError("Use a password of up to 72 characters.")   # Supabase's limit
    return password


def sign_up(body):
    started = time.monotonic()
    try:
        return _sign_up(body)
    finally:
        _steady(started)


def _sign_up(body):
    """Returns the person if they're signed in at once, or None if they must
    confirm their email first. An email that already has an account gets the same
    answer, so nobody can find out who uses Driftwise."""
    name, email = people.clean_name(body.get("name")), people.clean_email(body.get("email"))
    password = _password(body.get("password"))
    try:
        answer = _call("POST", "signup", {"email": email, "password": password, "data": {"display_name": name}})
    except Refused as e:
        if e.code in ("user_already_exists", "email_exists"):
            return None
        if e.code == "weak_password":
            raise people.AccountError("That password is too easy to guess. Please choose a stronger one.") from None
        if e.code == "email_address_invalid":
            raise people.AccountError("Please enter a valid email address.") from None
        _log("sign-up refused", e.code)
        raise people.AccountError("New accounts can't be created with an email address right now.", 503) from None
    return _start(answer) if answer.get("access_token") else None


def link_ok(token_hash, kind, kinds=("email", "signup")):
    """Does this look like an email link's contents? (Nothing is used up yet.)"""
    return bool(re.fullmatch(r"[A-Za-z0-9_-]{16,200}", token_hash or "", re.ASCII)) and kind in kinds


def confirm_email(token_hash, kind):
    """Confirm an email address, after the person pressed the button. True if it
    worked. It deliberately does NOT sign anyone in: otherwise a link sent by an
    attacker could sign someone in to the attacker's account."""
    if not link_ok(token_hash, kind):
        return False
    try:
        answer = _call("POST", "verify", {"type": kind, "token_hash": token_hash})
    except Refused as e:
        if e.code not in ("otp_expired", "validation_failed", "user_not_found", "unknown"):
            _log("confirming an email failed", e.code)
        return False
    # Supabase answers with a new session. We don't want it: end it at once.
    try:
        _call("POST", "logout?scope=local", token=str(answer["access_token"]))
    except (KeyError, Refused, people.AccountError):
        _log("an unused session wasn't ended", "after_confirming")   # (nobody has its tokens)
    return True


def forgot_password(value):
    """Ask Supabase to email a link for choosing a new password. The page always gets
    the same answer, whether or not the account exists. (Supabase's "too many" and
    "couldn't send" errors only happen for real accounts, so they're only logged.)"""
    email, started = people.clean_email(value), time.monotonic()
    try:
        _call("POST", "recover", {"email": email})
    except Refused as e:
        _log("a password email was refused", e.code)
    except people.AccountError as e:
        if e.code == "unreachable":
            raise
        _log("a password email wasn't sent", str(e.status))
    finally:
        _steady(started)


def new_password(token_hash, value):
    """Choose a new password with the link from the email. Returns None when it
    worked, or what's wrong: "link" (used, too old or made up), "weak" or "same".

    The link works once. If the password itself is refused, the person can try
    another without a new link: the link's short session waits in an HttpOnly
    cookie for a few minutes. It never signs anyone in to the site."""
    password = _password(value)
    if token_hash:
        if not link_ok(token_hash, "recovery", ("recovery",)):
            return "link"
        try:
            token = str(_call("POST", "verify", {"type": "recovery", "token_hash": token_hash}).get("access_token") or "")
        except Refused as e:
            if e.code not in ("otp_expired", "validation_failed", "user_not_found"):
                _log("a password link was refused", e.code)
            return "link"
    else:
        token = (_read("reset", FLOW_SECONDS, {"a"}) or {}).get("a", "")
    if not token:
        return "link"
    _write("reset", {"a": token})
    try:
        _call("PUT", "user", {"password": password}, token=token)
    except Refused as e:
        if e.code == "same_password":
            return "same"
        if e.code == "weak_password":
            return "weak"
        if e.code in SESSION_OVER:
            _write("reset", None)
            return "link"
        _log("a new password was refused", e.code)
        raise people.AccountError(DOWN, 503) from None
    # Whoever knew the old password is signed out everywhere, this browser included
    _write("reset", None)
    _write("auth", None)
    g.auth_current = None
    try:
        _call("POST", "logout?scope=global", token=token)
    except (Refused, people.AccountError):
        _log("signing out everywhere failed", "after_new_password")
    return None


def sign_in(body):
    email, password = str(body.get("email") or "").strip().lower(), str(body.get("password") or "")
    if not people.EMAIL_RE.fullmatch(email) or not password:
        raise people.AccountError(WRONG, 401)
    return _start(_check_password(email, password, WRONG))


def _check_password(email, password, message):
    try:
        return _call("POST", "token?grant_type=password", {"email": email, "password": password})
    except Refused as e:
        if e.code == "email_not_confirmed":   # (Supabase says this only when the password is right)
            raise people.AccountError("Please confirm your email address first: open the link we sent you.", 403, "confirm_email") from None
        if e.code in ("invalid_credentials", "validation_failed", "user_banned"):
            raise people.AccountError(message, 401) from None
        _log("sign-in refused", e.code)
        raise people.AccountError(DOWN, 503) from None


def sign_out():
    """End the sign-in here and at Supabase, so a copied cookie stops working too."""
    tokens = _read("auth", SESSION_SECONDS, {"a", "r", "e", "u"})
    _write("auth", None)
    g.auth_current = None
    if not tokens:
        return
    try:
        if tokens["e"] - time.time() < EARLY_SECONDS:
            tokens = _renew(tokens)
        _call("POST", "logout?scope=local", token=tokens["a"])
    except Refused as e:
        if e.code not in SESSION_OVER:
            _log("sign-out at Supabase failed", e.code)
    except people.AccountError:
        _log("sign-out at Supabase failed", "unreachable")   # the browser is signed out either way


# ---------------------------------------------------------------------------
# 5. GOOGLE (OAuth with PKCE)
# ---------------------------------------------------------------------------

def safe_next(value):
    """Only ever send people on to one of our own pages."""
    return value if value in NEXT_PAGES else "/plan"


def _site():
    host = request.host
    if not re.fullmatch(r"[A-Za-z0-9.-]+(:\d{1,5})?", host):
        raise people.AccountError("That address isn't right.", 400)
    return f"{'https' if hosting.uses_https() else request.scheme}://{host}"


def google_start(next_page):
    """The address to send the browser to. Remembers the state and the PKCE
    verifier in a short-lived cookie."""
    url, _ = hosting.supabase_auth()
    state, verifier = secrets.token_urlsafe(32), secrets.token_urlsafe(64)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    _write("flow", {"s": state, "v": verifier, "n": safe_next(next_page)})
    return f"{url}/auth/v1/authorize?" + urllib.parse.urlencode({
        "provider": "google",
        "redirect_to": f"{_site()}/auth/callback?" + urllib.parse.urlencode({"state": state}),
        "code_challenge": challenge,
        "code_challenge_method": "s256",
        "prompt": "select_account",     # always let people choose: on a shared computer, Google
                                        # would otherwise sign in whoever was there last
    })


def google_finish(args):
    """Finish signing in. Returns (page, problem): problem is None when it worked."""
    flow = _read("flow", FLOW_SECONDS, {"s", "v", "n"})
    _write("flow", None)                       # each try works once, whatever happens
    if not flow:
        return "/login", "expired"
    if not hmac.compare_digest(flow["s"].encode(), args.get("state", "").encode()):
        return "/login", "failed"
    if args.get("error"):
        return "/login", "cancelled" if args["error"] == "access_denied" else "failed"
    code = args.get("code", "")
    if not re.fullmatch(r"[A-Za-z0-9_-]{8,200}", code):
        return "/login", "failed"
    try:
        _start(_call("POST", "token?grant_type=pkce", {"auth_code": code, "code_verifier": flow["v"]}))
    except Refused as e:
        _log("Google sign-in refused", e.code)
        return "/login", "failed"
    except people.AccountError as e:
        return "/login", "confirm_email" if e.code == "confirm_email" else "unavailable"
    return safe_next(flow["n"]), None


# ---------------------------------------------------------------------------
# 6. DELETING AN ACCOUNT
# ---------------------------------------------------------------------------

def _google_just_now(tokens):
    """Did this session start with a Google sign-in in the last few minutes? Read
    from the token Supabase has just confirmed in this same request. Renewing a
    token keeps the time of the original sign-in."""
    try:
        part = tokens["a"].split(".")[1]
        methods = json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))["amr"]
        latest = max(int(m["timestamp"]) for m in methods if m["method"] == "oauth")
    except (IndexError, KeyError, TypeError, ValueError):
        return False
    return -60 <= time.time() - latest <= FRESH_SECONDS


def delete_account(password):
    """Delete the signed-in person's account (the database removes their trips with it)."""
    found = _current()
    if not found:
        raise people.AccountError("Please sign in first.", 401)
    person, _, tokens = found
    if password:
        answer = _check_password(person["email"], str(password), "That password isn't right.")
        if _tokens(answer)["u"] != person["id"]:
            raise people.AccountError("That password isn't right.", 401)
    elif not _google_just_now(tokens):
        if sign_in_methods()["google"]:
            raise people.AccountError("To delete your account, sign in with Google again first, then delete it within 10 minutes.",
                                      403, "google_again")
        raise people.AccountError("That password isn't right.", 401)
    try:
        _call("DELETE", f"admin/users/{person['id']}", {"should_soft_delete": False}, admin=True)
    except Refused as e:
        if e.code != "user_not_found":         # (already gone is fine)
            _log("deleting an account failed", e.code)
            raise people.AccountError("Your account couldn't be deleted right now. Please try again later.", 503) from None
    _write("auth", None)
    g.auth_current = None
