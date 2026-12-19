# server.py
# Driftwise backend: serves the website and finds places for any city.
#
#   GET  /data.js        -> the places from data.py, for the website
#   POST /api/places     {"city": "Tokyo"}            -> areas and places for any city
#   POST /api/recommend  {"budget": 300, "days": 2}   -> cities that fit a per-person budget ($)
#   GET  /countries.json -> every country with its states, for "Browse the world"
#   GET  /api/status     -> whether the optional AI features are switched on
#   GET  /api/rates      -> today's exchange rates (per US dollar)
#   POST /api/nearby     {"lat", "lon", "city", "code", "group"} -> hotels ("stay") or restaurants ("food") near a point
#   GET  /api/placeinfo?wikidata=Q..&file=.. -> a real photo (Wikimedia Commons) and a short summary for a place
#   POST /api/autoplan   -> AI: pick an area and places for each day
#   POST /api/ask        -> AI: answer a travel question about the destination
#   GET  /, /explore, /plan -> the new site (built from frontend/ into site/)
#   GET  /classic        -> the previous one-page planner, kept as it was
#   GET  /reviews        -> the reviews page;  GET /privacy -> the privacy page
#   GET  /api/reviews    -> approved reviews;  POST /api/reviews -> send a new one
#   POST /api/signup, /api/login, /api/logout; GET /api/me -> accounts (people.py)
#   GET  /api/my/trips;  PUT/DELETE /api/my/trips/<id> -> the signed-in person's trips
#   POST /api/me/delete {password} -> delete the account and all its trips
#   GET  /auth/google, /auth/callback -> sign in with Google (auth.py)
#   GET  /auth/confirm, /auth/reset -> the pages our emails open; their buttons POST back here
#   PUT  /api/me {name, currency} -> edit the profile;  POST /api/password/forgot {email}
#   GET  /api/my/favorites;  PUT/DELETE /api/my/favorites/<id> -> the hearts in Explore
#
# Visitor counting: set GOATCOUNTER_CODE (your GoatCounter site code) and the
# pages load GoatCounter's counter. Without it, nothing is counted or loaded.
#
# Places for other cities come from guide.py, which reads the free
# Wikivoyage travel guide. They come back in the same shape as data.py
# (area -> list of places with a name, a cost in US dollars and a type), so the
# planner works the same way. That part is free: no account or key.
#
# The AI features (ai.py) are optional. They switch on when NVIDIA_API_KEY is
# set: in the .env file on your computer, or in Render's Environment settings.
#
# Run on your computer:  python server.py   then open http://localhost:5000
# Online, Render runs it with gunicorn (see render.yaml), or Vercel runs this
# file's `app` as a serverless function (see vercel.json and hosting.py; on
# Vercel the disk is read-only, so only the temporary folder is written).

import json
import os
import sys
import threading
import webbrowser
from pathlib import Path

ROOT = Path(__file__).parent


def load_env_file():
    """Read KEY=value lines from .env into the environment, if the file exists.
    A value already set (like Render's settings) wins."""
    env_file = ROOT / ".env"
    if not env_file.exists():
        return
    for line in env_file.read_text(encoding="utf-8-sig").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        value = value.strip().strip('"').strip("'")
        if value:
            os.environ.setdefault(key.strip(), value)


load_env_file()   # before ai.py reads its settings

from flask import Flask, Response, abort, g, jsonify, redirect, request, send_from_directory, session  # noqa: E402

import html  # noqa: E402
import re  # noqa: E402
import urllib.parse  # noqa: E402

import ai  # noqa: E402
import auth  # noqa: E402
import hosting  # noqa: E402
import reviews  # noqa: E402
import people  # noqa: E402
import trips  # noqa: E402
import guide  # noqa: E402
import nearby  # noqa: E402
from data import city_info, places  # noqa: E402

WEBSITE = ROOT / "website"
SITE = ROOT / "site"            # the React app's page, index.html (npm run build in frontend/)
STATIC = ROOT / "public"        # its scripts, styles, photos, video, audio and data: on Vercel the
                                # CDN serves this folder directly; locally and on Render, Flask does
APP_ROUTES = ("/", "/explore", "/plan", "/login")
# On Vercel the code's folder is read-only, so the place cache lives in the
# temporary folder there (it's only for speed: losing it just means looking up again)
CACHE_FILE = (hosting.scratch_dir() / "driftwise_city_cache.json") if hosting.read_only_disk() else ROOT / "city_cache.json"
PORT = int(os.environ.get("PORT", 5000))   # hosting services choose the port

# Only these files are served, so your code and the cache stay private.
SITE_FILES = {"styles.css", "script.js", "globe.js", "countries.json", "reviews.js"}


# ---------------------------------------------------------------------------
# 1. CACHE
# Each city is only looked up once, then saved to city_cache.json, so asking
# for the same city again is instant and doesn't bother the travel guide.
# ---------------------------------------------------------------------------

_cache_lock = threading.Lock()

# Bump this when guide.py changes how places are found, so old saved results
# are looked up again instead of being reused.
CACHE_VERSION = 4   # 4 = places say which prices are estimates


def load_cache():
    try:
        saved = json.loads(CACHE_FILE.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}
    if not isinstance(saved, dict) or saved.get("version") != CACHE_VERSION:
        return {}   # saved by an older version: start fresh
    return saved.get("places", {})


_cache = load_cache()


def save_to_cache(keys, value):
    with _cache_lock:
        for key in keys:
            _cache[key] = value
        data = {"version": CACHE_VERSION, "places": _cache}
        try:
            CACHE_FILE.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        except OSError as err:
            # (the places stay cached in memory; a full disk or read-only folder
            # must never stop the visitor getting their answer)
            print(f"server.py: couldn't save the place cache ({err})", file=sys.stderr)


# ---------------------------------------------------------------------------
# 2. WEB SERVER
# ---------------------------------------------------------------------------

app = Flask(__name__, static_folder=None)
app.json.sort_keys = False   # keep areas in order (best first), not alphabetical


# False when no lasting key is available (Vercel without SECRET_KEY): accounts
# are then switched off, because each copy of the site would sign cookies with
# a different key and people would be signed out at random.
SECRET_KEY_OK = True


def secret_key():
    """The key that signs the sign-in cookie, so nobody can fake one.
    Online, set SECRET_KEY in Render's or Vercel's Environment settings (any
    long random text). On your computer one is made once and kept in .secret_key."""
    global SECRET_KEY_OK
    key = os.environ.get("SECRET_KEY", "").strip()
    if key:
        if hosting.is_production() and len(key) < 32:
            print("server.py: SECRET_KEY is short; use at least 32 random characters.", file=sys.stderr)
        return key
    if hosting.read_only_disk():
        import secrets
        SECRET_KEY_OK = False
        if not hosting.is_preview():
            print("server.py: SECRET_KEY isn't set, so accounts are switched off. "
                  "Add it in Vercel's Environment Variables.", file=sys.stderr)
        return secrets.token_hex(32)   # (a throwaway key: accounts are off, so nothing depends on it)
    file = ROOT / ".secret_key"
    try:
        return file.read_text(encoding="utf-8").strip()
    except FileNotFoundError:
        import secrets
        key = secrets.token_hex(32)
        try:
            file.write_text(key, encoding="utf-8")
        except OSError:
            pass   # (e.g. a read-only disk: the key lasts until the server restarts)
        return key


app.secret_key = secret_key()
if hosting.database_problem():
    print(f"server.py: Supabase settings ignored: {hosting.database_problem()}.", file=sys.stderr)
if hosting.account_mode() == "off":
    print("server.py: accounts are off: SUPABASE_PUBLISHABLE_KEY is set, but the other Supabase "
          "settings are missing, mixed up or not allowed here.", file=sys.stderr)
app.config.update(
    SESSION_COOKIE_NAME="driftwise_session",
    SESSION_COOKIE_HTTPONLY=True,            # page scripts can't read it
    SESSION_COOKIE_SAMESITE="Lax",           # other sites can't send it with their requests
    SESSION_COOKIE_SECURE=hosting.uses_https(),             # https only, online (Render, Vercel)
    PERMANENT_SESSION_LIFETIME=60 * 60 * 24 * 30,           # stay signed in for 30 days
    MAX_CONTENT_LENGTH=1_000_000,
)


class BadRequest(Exception):
    pass


@app.errorhandler(guide.GuideError)
def guide_error(err):
    return jsonify(error=str(err)), err.status


@app.errorhandler(BadRequest)
def bad_request(err):
    return jsonify(error=str(err)), 400


@app.errorhandler(ai.AIError)
def ai_error(err):
    return jsonify(error=str(err)), err.status


def visitor_id():
    """Who is asking, for the rate limits. Online, Render passes the visitor's
    address in X-Forwarded-For; Vercel sets X-Real-IP itself (a visitor can't
    fake it), and also overwrites X-Forwarded-For."""
    if hosting.on_vercel():
        real = request.headers.get("X-Real-IP", "").strip()
        if real:
            return real
    forwarded = request.headers.get("X-Forwarded-For", "")
    return forwarded.split(",")[0].strip() or request.remote_addr or "unknown"


@app.after_request
def security_headers(response):
    """Basic protections on every page and answer (static files on Vercel get
    the same ones from vercel.json)."""
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    response.headers.setdefault("X-Frame-Options", "SAMEORIGIN")
    if hosting.is_production():
        response.headers.setdefault("Strict-Transport-Security", "max-age=31536000")
    return response


app.after_request(auth.apply_cookies)


@app.errorhandler(reviews.ReviewError)
def review_error(err):
    return jsonify(error=str(err)), err.status


def page(filename, folder=WEBSITE, status=200):
    """Send a page, with GoatCounter's counter added when GOATCOUNTER_CODE is set."""
    text = (folder / filename).read_text(encoding="utf-8")
    code = os.environ.get("GOATCOUNTER_CODE", "").strip().lower()
    if re.fullmatch(r"[a-z0-9][a-z0-9-]{1,49}", code):
        tag = (f'<script data-goatcounter="https://{code}.goatcounter.com/count" '
               'async src="https://gc.zgo.at/count.js"></script>')
        text = text.replace("<!-- analytics -->", tag, 1)
    response = Response(text, mimetype="text/html", status=status)
    response.headers["Cache-Control"] = "no-cache"   # always check for a newer version
    return response


def app_shell(status=200):
    """The new site is one page that draws Home, Explore and the Planner itself."""
    if (SITE / "index.html").exists():
        return page("index.html", SITE, status)
    return page("index.html")   # not built yet: fall back to the classic page


@app.get("/")
@app.get("/index.html")
@app.get("/explore")
@app.get("/plan")
@app.get("/login")
def home():
    return app_shell()


@app.get("/classic")
def classic():
    return page("index.html")


@app.get("/assets/<path:name>")
def app_asset(name):
    # File names contain a content hash, so browsers may keep them for a year
    response = send_from_directory(STATIC / "assets", name, max_age=31536000)
    response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
    return response


@app.get("/photos/<path:name>")
def app_photo(name):
    return send_from_directory(STATIC / "photos", name, max_age=604800)


@app.get("/video/<path:name>")
def app_video(name):
    # Short travel clips (Mixkit free licence); browsers stream them in ranges
    return send_from_directory(STATIC / "video", name, max_age=604800, conditional=True)


@app.get("/audio/<path:name>")
def app_audio(name):
    # Sound for the globe (NASA's Earth chorus recording, public domain)
    return send_from_directory(STATIC / "audio", name, max_age=604800, conditional=True)


@app.get("/data/<path:name>")
def app_data(name):
    # Static data files the site draws with (e.g. the world map's land points).
    # Big JSON files have a ready-made gzip copy next to them: send that when the browser accepts it.
    gz = STATIC / "data" / (name + ".gz")
    if name.endswith(".json") and gz.is_file() and "gzip" in request.headers.get("Accept-Encoding", ""):
        response = send_from_directory(STATIC / "data", name + ".gz", max_age=604800, mimetype="application/json")
        response.headers["Content-Encoding"] = "gzip"
        response.headers["Vary"] = "Accept-Encoding"
        return response
    return send_from_directory(STATIC / "data", name, max_age=604800)


@app.get("/reviews")
@app.get("/reviews.html")
def reviews_page():
    return page("reviews.html")


@app.get("/privacy")
@app.get("/privacy.html")
def privacy_page():
    return page("privacy.html")


@app.get("/api/reviews")
def list_reviews():
    found = reviews.approved()
    average = round(sum(r["rating"] for r in found) / len(found), 1) if found else None
    return jsonify(reviews=found, count=len(found), average=average)


@app.post("/api/reviews")
def send_review():
    body = request.get_json(silent=True) or {}
    review = reviews.clean(body)
    reviews.check_limit(visitor_id())
    reviews.add(review)
    return jsonify(ok=True)


# ---------------------------------------------------------------------------
# Accounts (people.py): sign up, sign in, and each person's saved trips
# ---------------------------------------------------------------------------

@app.errorhandler(people.AccountError)
def account_error(err):
    body = {"error": str(err)}
    if err.code:
        body["code"] = err.code
    body.update(getattr(err, "extra", {}))   # (a conflict carries the account's copy: trips.py)
    return jsonify(body), err.status


def from_our_pages():
    """Did one of our own pages send this? Browsers add these headers themselves
    and no page can change them. Origin comes with every POST, PUT and DELETE;
    Sec-Fetch-Site covers a browser that leaves it out. With neither, the answer is no."""
    origin = request.headers.get("Origin")
    if origin is None:
        return request.headers.get("Sec-Fetch-Site") == "same-origin"
    try:
        # (compare host names only: online, Render's proxy turns https into http before Flask sees it)
        return urllib.parse.urlsplit(origin).netloc == request.host
    except ValueError:
        return False


def account_body():
    """The JSON a page sent. Every route that changes an account starts here, so
    another website can't make a signed-in visitor's browser change anything (CSRF)."""
    if not from_our_pages():
        raise people.AccountError("That request came from another website.", 403)
    if not request.is_json:
        raise people.AccountError("Send the details as JSON.", 415)
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        raise people.AccountError("Send the details as JSON.", 400)
    return body


def accounts_ready():
    """Raise a clear error if accounts can't work here (e.g. a Vercel preview)."""
    if not accounts_work():
        raise people.AccountError(people.unavailable_message(), 503)


def accounts_work():
    mode = hosting.account_mode()
    return SECRET_KEY_OK and (mode == "supabase" or (mode == "legacy" and people.available()))


def use_supabase():
    return hosting.account_mode() == "supabase"


def signed_in_person():
    if not accounts_work():
        return None
    if use_supabase():
        return auth.current_person()      # (checked with Supabase on every request)
    person = people.get_person(session.get("person"))
    if not person:
        session.pop("person", None)
    return person


def start_session(person):
    session.clear()
    session.permanent = True
    session["person"] = person["id"]


def about(person):
    """What the page may know about the signed-in person."""
    if not person or not use_supabase():
        return people.public(person) if person else None
    if "currency" not in person:
        person = trips.with_profile(person, auth.current_token())
    return {**people.public(person), "currency": person["currency"], **auth.sign_in_methods()}


@app.get("/api/me")
def me():
    # "features": what this copy of the site can do, so the page only offers what works
    new = accounts_work() and use_supabase()
    response = jsonify(person=about(signed_in_person()),
                       features={"google": new, "reset": new, "profile": new, "favorites": new})
    response.headers["Cache-Control"] = "no-store"
    return response


@app.put("/api/me")
def edit_me():
    """Change your name or home currency."""
    body = account_body()
    person = require_person()
    needs_new_accounts()
    people.check_limit("profile", visitor_id(), 30, 900)
    return jsonify(person=about(trips.edit_profile(person, body, auth.current_token())))


def needs_new_accounts():
    if not use_supabase():
        raise people.AccountError("That isn't available on this site yet.", 404, "not_available")


@app.post("/api/password/forgot")
def forgot_password():
    """Email a link for choosing a new password. The answer never says whether the account exists."""
    body = account_body()
    accounts_ready()
    needs_new_accounts()
    people.check_limit("forgot", visitor_id(), 5, 3600)
    auth.forgot_password(body.get("email"))
    return jsonify(ok=True, message="If there's an account with that email, we've sent it a link for choosing a new password.")


@app.post("/api/signup")
def sign_up():
    body = account_body()
    accounts_ready()
    people.check_limit("signup", visitor_id(), 5, 3600)
    if use_supabase():
        person = auth.sign_up(body)
        if not person:
            return jsonify(person=None, confirm_email=True,
                           message="Almost there! Open the link we've emailed you, then sign in."), 202
        return jsonify(person=about(person))
    person = people.sign_up(body)
    start_session(person)
    return jsonify(person=person)


@app.post("/api/login")
def log_in():
    body = account_body()
    accounts_ready()
    people.check_limit("login", visitor_id(), 10, 900)
    if use_supabase():
        return jsonify(person=about(auth.sign_in(body)))
    person = people.sign_in(body)
    start_session(person)
    return jsonify(person=person)


@app.post("/api/logout")
def log_out():
    account_body()
    session.clear()
    if accounts_work() and use_supabase():
        auth.sign_out()
    return jsonify(ok=True)


@app.get("/auth/google")
def google_start():
    """Send the browser to Google. ?next=/plan says where to go afterwards."""
    if not (accounts_work() and use_supabase()):
        return redirect("/login?problem=unavailable", 303)
    return redirect(auth.google_start(request.args.get("next")), 302)


@app.get("/auth/callback")
def google_callback():
    """Google (through Supabase) sends the browser back here."""
    if not (accounts_work() and use_supabase()):
        return redirect("/login?problem=unavailable", 303)
    try:
        people.check_limit("google", visitor_id(), 20, 900)
        to, problem = auth.google_finish(request.args)
    except people.AccountError:
        to, problem = "/login", "busy"
    response = redirect(f"{to}?problem={problem}" if problem else to, 303)
    response.headers["Cache-Control"] = "no-store"
    response.headers["Referrer-Policy"] = "no-referrer"   # this address held a one-time code
    return response


def confirm_page(title, text, action, status=200):
    page_text = (WEBSITE / "confirm.html").read_text(encoding="utf-8")
    for mark, value in (("title", title), ("text", text), ("action", action)):
        page_text = page_text.replace(f"<!-- {mark} -->", value, 1)
    response = Response(page_text, mimetype="text/html", status=status)
    response.headers["Cache-Control"] = "no-store"
    response.headers["Referrer-Policy"] = "same-origin"   # (the link holds a one-time code; the form still needs an Origin)
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Content-Security-Policy"] = ("default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; "
                                                   "base-uri 'none'; frame-ancestors 'none'")
    return response


SIGN_IN_LINK = '<a class="go" href="/login?mode=signin">Go to sign in</a>'


def sign_in_link(notice):
    return SIGN_IN_LINK.replace("mode=signin", f"mode=signin&amp;notice={notice}")


def confirm_failed():
    return confirm_page("This link doesn't work any more", "It may have been used already, or be too old. If you've already "
                        "confirmed your email, just sign in. Otherwise, create your account again to get a new link.", SIGN_IN_LINK, 400)


@app.get("/auth/confirm")
def confirm_email_page():
    """The address in a confirmation email. Opening it changes nothing, so an email
    scanner that follows links can't use the link up: the person presses the button."""
    if not (accounts_work() and use_supabase()):
        return redirect("/login?problem=unavailable", 303)
    token_hash, kind = request.args.get("token_hash", ""), request.args.get("type", "")
    if not auth.link_ok(token_hash, kind):
        return confirm_failed()
    return confirm_page("Confirm your email", "Press the button to confirm that this email address is yours and finish creating your "
                        "Driftwise account. You can then sign in. If you didn't ask for an account, just close this page.",
                        '<form method="post" action="/auth/confirm">'
                        f'<input type="hidden" name="token_hash" value="{html.escape(token_hash)}">'
                        f'<input type="hidden" name="type" value="{html.escape(kind)}">'
                        '<button type="submit">Confirm my email</button></form>')


@app.post("/auth/confirm")
def confirm_email():
    if not from_our_pages():
        raise people.AccountError("That request came from another website.", 403)
    if not (accounts_work() and use_supabase()):
        return redirect("/login?problem=unavailable", 303)
    try:
        people.check_limit("confirm", visitor_id(), 10, 900)
        worked = auth.confirm_email(request.form.get("token_hash"), request.form.get("type"))
    except people.AccountError as e:
        return confirm_page("Please try again", html.escape(str(e)), SIGN_IN_LINK, e.status)
    if not worked:
        return confirm_failed()
    return confirm_page("Your email is confirmed", "Thank you. Now sign in with your email and password.", sign_in_link("confirmed"))


def reset_page(token_hash, problem="", status=200):
    return confirm_page("Choose a new password", "Use at least 8 characters. You'll be signed out on every device, and can then sign in "
                        "with the new password.",
                        '<form method="post" action="/auth/reset">'
                        + (f'<p class="problem" role="alert">{html.escape(problem)}</p>' if problem else "")
                        + f'<input type="hidden" name="token_hash" value="{html.escape(token_hash)}">'
                        '<label>New password<input type="password" name="password" minlength="8" maxlength="72" autocomplete="new-password" required autofocus></label>'
                        '<label>The same password again<input type="password" name="again" minlength="8" maxlength="72" autocomplete="new-password" required></label>'
                        '<button type="submit">Save my new password</button></form>', status)


def reset_failed():
    return confirm_page("This link doesn't work any more", "It may have been used already, or be too old. You can ask for a new one on the "
                        "sign-in page.", '<a class="go" href="/login?mode=forgot">Get a new link</a>', 400)


@app.get("/auth/reset")
def reset_password_page():
    """The address in a "forgot password" email. Opening it changes nothing."""
    if not (accounts_work() and use_supabase()):
        return redirect("/login?problem=unavailable", 303)
    token_hash = request.args.get("token_hash", "")
    if not auth.link_ok(token_hash, request.args.get("type", ""), ("recovery",)):
        return reset_failed()
    return reset_page(token_hash)


@app.post("/auth/reset")
def reset_password():
    if not from_our_pages():
        raise people.AccountError("That request came from another website.", 403)
    if not (accounts_work() and use_supabase()):
        return redirect("/login?problem=unavailable", 303)
    token_hash, password = request.form.get("token_hash", ""), request.form.get("password", "")
    if token_hash and not auth.link_ok(token_hash, "recovery", ("recovery",)):
        return reset_failed()
    if password != request.form.get("again", ""):
        return reset_page(token_hash, "The two passwords aren't the same. Please type them again.", 400)
    try:
        people.check_limit("reset", visitor_id(), 10, 900)
        problem = auth.new_password(token_hash, password)
    except people.AccountError as e:
        # (if the link was already used up, its session waits in a cookie: no link needed for another try)
        return reset_page("" if "reset" in g.get("auth_cookies", {}) else token_hash, str(e), e.status)
    if problem == "link":
        return reset_failed()
    if problem:
        return reset_page("", "That's your current password. Please choose a different one." if problem == "same"
                          else "That password is too easy to guess. Please choose a stronger one.", 400)
    session.clear()
    return confirm_page("Your password is changed", "You're signed out everywhere. Sign in with your new password.", sign_in_link("password"))


@app.post("/api/me/delete")
def delete_me():
    body = account_body()
    accounts_ready()
    person = require_person()
    people.check_limit("delete", visitor_id(), 10, 900)
    if use_supabase():
        auth.delete_account(body.get("password"))
    else:
        people.delete_person(person["id"], body.get("password"))
    session.clear()
    return jsonify(ok=True)


def require_person():
    accounts_ready()
    person = signed_in_person()
    if not person:
        raise people.AccountError("Please sign in first.", 401)
    return person


@app.get("/api/my/trips")
def my_trips():
    person = require_person()
    if use_supabase():
        found, versions = trips.list_trips(person["id"], auth.current_token())
        response = jsonify(trips=found, versions=versions)
    else:
        response = jsonify(trips=people.list_trips(person["id"]))
    response.headers["Cache-Control"] = "no-store"
    return response


@app.put("/api/my/trips/<trip_id>")
def save_my_trip(trip_id):
    body = account_body()
    person = require_person()
    if use_supabase():
        base = trips.parse_version(request.headers.get("X-Trip-Version"))
        return jsonify(ok=True, version=trips.save_trip(person["id"], trip_id, body, base, auth.current_token()))
    people.save_trip(person["id"], trip_id, body)
    return jsonify(ok=True)


@app.delete("/api/my/trips/<trip_id>")
def delete_my_trip(trip_id):
    account_body()
    person = require_person()
    if use_supabase():
        base = trips.parse_version(request.headers.get("X-Trip-Version"))
        trips.delete_trip(person["id"], trip_id, base, auth.current_token())
        return jsonify(ok=True)
    people.delete_trip(person["id"], trip_id)
    return jsonify(ok=True)


@app.get("/api/my/favorites")
def my_favorites():
    person = require_person()
    needs_new_accounts()
    response = jsonify(favorites=trips.list_favorites(person["id"], auth.current_token()))
    response.headers["Cache-Control"] = "no-store"
    return response


@app.put("/api/my/favorites/<place_id>")
def add_my_favorite(place_id):
    account_body()
    person = require_person()
    needs_new_accounts()
    trips.add_favorite(person["id"], place_id, auth.current_token())
    return jsonify(ok=True)


@app.delete("/api/my/favorites/<place_id>")
def remove_my_favorite(place_id):
    account_body()
    person = require_person()
    needs_new_accounts()
    trips.remove_favorite(person["id"], place_id, auth.current_token())
    return jsonify(ok=True)


@app.get("/data.js")
def data_js():
    """Hand the places from data.py to the website as JavaScript."""
    info = {city: city_info.get(city, {"country": "", "tips": []}) for city in places}
    script = (
        "// Generated by server.py from data.py. Edit data.py, not this.\n"
        f"const PLACES = {json.dumps(places, ensure_ascii=False, indent=2)};\n"
        f"const CITY_INFO = {json.dumps(info, ensure_ascii=False, indent=2)};\n"
    )
    return Response(script, mimetype="application/javascript")


@app.get("/<path:name>")
def site_file(name):
    if name in SITE_FILES:
        return send_from_directory(WEBSITE, name)
    # Unknown page addresses get the app's own "off the map" page; files stay private
    if "." not in name.rsplit("/", 1)[-1]:
        return app_shell(404)
    abort(404)


@app.post("/api/places")
def find_places():
    body = request.get_json(silent=True) or {}
    city = str(body.get("city", "")).strip()
    if not 1 <= len(city) <= 80:
        raise BadRequest("Please type a destination (up to 80 characters).")

    key = city.lower()
    result = _cache.get(key)
    if result is None:
        result = guide.find_city(city)

    # With the AI on, fill gaps (descriptions, rough prices, tips) once per place
    if ai.enabled() and not result.get("ai_checked"):
        try:
            ai.check_limits(visitor_id())
            ai.enrich(result)
            result["ai_checked"] = True
        except ai.AIError:
            pass   # the free results are still good; try the AI again another time

    save_to_cache({key, result["city"].lower()}, result)
    return jsonify(result)


@app.get("/api/rates")
def rates():
    return jsonify(nearby.live_rates())


@app.post("/api/nearby")
def near():
    body = request.get_json(silent=True) or {}
    try:
        lat, lon = float(body.get("lat")), float(body.get("lon"))
    except (TypeError, ValueError):
        raise BadRequest("Give a latitude and longitude.")
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        raise BadRequest("That point isn't on Earth.")
    city = str(body.get("city", "")).strip()[:80]
    code = str(body.get("code", "")).strip().upper()[:2]
    return jsonify(nearby.stays_and_food(lat, lon, city, code))


@app.get("/api/placeinfo")
def place_info():
    wikidata = str(request.args.get("wikidata", "")).strip()[:20]
    file = str(request.args.get("file", "")).strip()[:200]
    if not re.fullmatch(r"Q\d{1,12}", wikidata or "Q0") or (not wikidata and not file):
        raise BadRequest("Give a Wikidata ID or a Commons file name.")
    return jsonify(nearby.place_info(wikidata or None, file or None))


@app.get("/api/status")
def status():
    return jsonify(ai=ai.enabled())


def clean_areas(raw):
    """The places the browser sends for planning, checked and trimmed."""
    if not isinstance(raw, dict) or not raw:
        raise BadRequest("Load a destination first.")
    areas = {}
    for area, places_in_area in list(raw.items())[:12]:
        if not isinstance(places_in_area, list):
            continue
        cleaned = []
        for p in places_in_area[:20]:
            if not isinstance(p, dict) or not str(p.get("name", "")).strip():
                continue
            cost = p.get("cost", 0)
            cleaned.append({
                "name": str(p["name"]).strip()[:120],
                "type": str(p.get("type", "sightseeing"))[:20],
                "cost": cost if isinstance(cost, (int, float)) and 0 <= cost < 100000 else 0,
            })
        if cleaned:
            areas[str(area)[:120]] = cleaned
    if not areas:
        raise BadRequest("Load a destination first.")
    return areas


@app.post("/api/autoplan")
def autoplan():
    body = request.get_json(silent=True) or {}
    city = str(body.get("city", "")).strip()[:80]
    try:
        days = int(body.get("days"))
        budget = float(body.get("budget_per_person"))
    except (TypeError, ValueError):
        raise BadRequest("Days and budget must be numbers.")
    if not (city and 1 <= days <= 7 and budget >= 0):
        raise BadRequest("Pick a destination, 1 to 7 days, and a budget of $0 or more.")
    interests = [str(i)[:30] for i in body.get("interests", []) if str(i).strip()][:8]
    areas = clean_areas(body.get("areas"))
    ai.check_limits(visitor_id())
    return jsonify(ai.autoplan(city, areas, days, round(budget, 2), interests))


@app.post("/api/ask")
def ask():
    body = request.get_json(silent=True) or {}
    city = str(body.get("city", "")).strip()[:80]
    country = str(body.get("country", "")).strip()[:80]
    question = str(body.get("question", "")).strip()
    plan = str(body.get("plan", "")).strip()[:600]
    if not city:
        raise BadRequest("Load a destination first.")
    if not 3 <= len(question) <= 300:
        raise BadRequest("Please type a question (up to 300 characters).")
    ai.check_limits(visitor_id())
    return jsonify(answer=ai.ask(city, country, question, plan))


@app.post("/api/recommend")
def recommend():
    body = request.get_json(silent=True) or {}
    try:
        budget = int(body.get("budget"))
        days = int(body.get("days"))
    except (TypeError, ValueError):
        raise BadRequest("Budget and days must be whole numbers.")
    if not (0 <= budget <= 10_000_000 and 1 <= days <= 30):
        raise BadRequest("Use a budget of $0 or more and between 1 and 30 days.")
    return jsonify(cities=guide.suggest_cities(budget, days))


if __name__ == "__main__":
    url = f"http://localhost:{PORT}"
    print(f"Driftwise is running at {url}  (press Ctrl+C to stop)")
    print("AI features: " + ("on (NVIDIA key found)" if ai.enabled() else "off (no NVIDIA_API_KEY in .env)"))
    print("Reviews are kept in: " + reviews.storage_name())
    print("Visitor counting: " + ("on (GoatCounter)" if os.environ.get("GOATCOUNTER_CODE") else "off (no GOATCOUNTER_CODE)"))
    if "--open" in sys.argv:
        threading.Timer(1.5, lambda: webbrowser.open(url)).start()
    app.run(port=PORT)
