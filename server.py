# server.py
# Driftwise backend: serves the website and finds places for any city.
#
#   GET  /data.js        -> the places from data.py, for the website
#   POST /api/places     {"city": "Tokyo"}            -> areas and places for any city
#   POST /api/recommend  {"budget": 300, "days": 2}   -> cities that fit a per-person budget ($)
#   GET  /countries.json -> every country with its states, for "Browse the world"
#   GET  /api/status     -> whether the optional AI features are switched on
#   POST /api/autoplan   -> AI: pick an area and places for each day
#   POST /api/ask        -> AI: answer a travel question about the destination
#   GET  /reviews        -> the reviews page;  GET /privacy -> the privacy page
#   GET  /api/reviews    -> approved reviews;  POST /api/reviews -> send a new one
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
# Online, a hosting service runs it with gunicorn instead (see render.yaml).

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

from flask import Flask, Response, abort, jsonify, request, send_from_directory  # noqa: E402

import re  # noqa: E402

import ai  # noqa: E402
import reviews  # noqa: E402
import guide  # noqa: E402
from data import city_info, places  # noqa: E402

WEBSITE = ROOT / "website"
CACHE_FILE = ROOT / "city_cache.json"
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
    except (FileNotFoundError, json.JSONDecodeError):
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
        CACHE_FILE.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


# ---------------------------------------------------------------------------
# 2. WEB SERVER
# ---------------------------------------------------------------------------

app = Flask(__name__, static_folder=None)
app.json.sort_keys = False   # keep areas in order (best first), not alphabetical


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
    """Who is asking, for the AI limits. Online, Render passes the visitor's
    address in X-Forwarded-For."""
    forwarded = request.headers.get("X-Forwarded-For", "")
    return forwarded.split(",")[0].strip() or request.remote_addr or "unknown"


@app.errorhandler(reviews.ReviewError)
def review_error(err):
    return jsonify(error=str(err)), err.status


def page(filename):
    """Send a page, with GoatCounter's counter added when GOATCOUNTER_CODE is set."""
    html = (WEBSITE / filename).read_text(encoding="utf-8")
    code = os.environ.get("GOATCOUNTER_CODE", "").strip().lower()
    if re.fullmatch(r"[a-z0-9][a-z0-9-]{1,49}", code):
        tag = (f'<script data-goatcounter="https://{code}.goatcounter.com/count" '
               'async src="https://gc.zgo.at/count.js"></script>')
        html = html.replace("<!-- analytics -->", tag, 1)
    return Response(html, mimetype="text/html")


@app.get("/")
@app.get("/index.html")
def home():
    return page("index.html")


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
    if name not in SITE_FILES:
        abort(404)
    return send_from_directory(WEBSITE, name)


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
