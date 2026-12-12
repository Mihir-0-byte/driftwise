# Driftwise: all the code

Every code file of the Driftwise website, in one place. The real files in the project folder are the ones that run; this is a copy for reading.

Not included: `website/countries.json` (a 58 KB data file listing every country and its states, made by `tools/build_countries.py`), `city_cache.json` (saved search results, made automatically), `README.md` (the instructions) and the `backup` folder (the design before the redesign).

## Contents

- `server.py` (318 lines): Runs the website: serves the pages and answers searches.
- `guide.py` (841 lines): Finds places anywhere (Wikivoyage, Wikipedia, OpenStreetMap) and turns prices into dollars.
- `ai.py` (262 lines): The optional AI features (NVIDIA API): better places, plan for me, ask.
- `reviews.py` (163 lines): Stores and checks reviews: Supabase online, reviews.json on your computer.
- `data.py` (54 lines): Your own places (Pune and Goa).
- `planner.py` (278 lines): The terminal version of the planner.
- `website/index.html` (295 lines): The web page.
- `website/script.js` (940 lines): The planner, budget optimizer and itinerary in the browser.
- `website/reviews.html` (121 lines): The reviews page.
- `website/reviews.js` (126 lines): Shows approved reviews and sends new ones.
- `website/privacy.html` (86 lines): The privacy page.
- `website/globe.js` (363 lines): The 3D point-cloud Earth.
- `website/styles.css` (2119 lines): How the page looks (the Hallmark Vantage theme).
- `tools/build_countries.py` (34 lines): Makes website/countries.json.
- `requirements.txt` (3 lines): Python packages the website needs.
- `render.yaml` (14 lines): Settings for running it online on Render.
- `start.bat` (22 lines): Double-click to run it on your computer.
- `.gitignore` (15 lines): Files git should ignore.
- `.env.example` (20 lines): Template for the private .env file that holds the AI key.

**6074 lines in total.**


## `server.py`

Runs the website: serves the pages and answers searches.

````python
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
````


## `guide.py`

Finds places anywhere (Wikivoyage, Wikipedia, OpenStreetMap) and turns prices into dollars.

````python
# guide.py
# Finds places for anywhere in the world, for free, using:
#   - Wikivoyage (https://en.wikivoyage.org), the free travel guide, for places,
#     activities, descriptions, prices and tips in cities and tourist areas.
#     Its text is shared under the CC BY-SA licence, so the website credits it.
#   - Wikipedia's "nearby" search, for notable sights within 10 km of any point
#     on Earth (temples, forts, waterfalls, lakes, museums, treks...). This
#     covers small towns and villages that Wikivoyage doesn't have.
#   - OpenStreetMap's Nominatim search, to find any place by name (down to
#     villages), its country, and restaurants near it.
# No account or API key is needed.
#
# The result has the same shape as data.py: area -> list of places with a
# name, a cost in US dollars and a type, plus an "about" sentence.

import difflib
import json
import math
import os
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

# Wikipedia and OpenStreetMap ask every app to say who it is. Online, Render
# provides the site's address in RENDER_EXTERNAL_URL, which we include.
USER_AGENT = "Driftwise-travel-planner/1.0 ({}; student project; uses Wikivoyage and OpenStreetMap)".format(
    os.environ.get("RENDER_EXTERNAL_URL", "running locally"))
WIKIVOYAGE_API = "https://en.wikivoyage.org/w/api.php"
WIKIPEDIA_API = "https://en.wikipedia.org/w/api.php"
NOMINATIM = "https://nominatim.openstreetmap.org/search"

# How much to show for each destination
MAX_AREAS = 8
SIGHTS_PER_AREA = 8      # sights and activities
MEALS_PER_AREA = 4
SHOPS_PER_AREA = 3
NEARBY_EXTRAS = 12       # extra sights from Wikipedia in "More to see nearby"
NEARBY_RADIUS_M = 10000  # the largest radius Wikipedia's nearby search allows


class GuideError(Exception):
    """Something went wrong that the user should hear about.
    `status` is the web error code the server sends back (404 = not found)."""

    def __init__(self, message, status=502):
        super().__init__(message)
        self.status = status


# ---------------------------------------------------------------------------
# 1. DOWNLOADING
# ---------------------------------------------------------------------------

_last_call = {}                   # when each website was last asked
_request_lock = threading.Lock()  # one request at a time, even if two searches overlap
MIN_GAP = {NOMINATIM: 1.1}        # OpenStreetMap asks for at most one request per second
DEFAULT_GAP = 0.3                 # a small pause for Wikivoyage and Wikipedia too
RETRIES = 3


def get_json(url, params):
    request = urllib.request.Request(url + "?" + urllib.parse.urlencode(params),
                                     headers={"User-Agent": USER_AGENT, "Accept-Language": "en"})
    for attempt in range(RETRIES):
        with _request_lock:
            wait = MIN_GAP.get(url, DEFAULT_GAP) - (time.time() - _last_call.get(url, 0))
            if wait > 0:
                time.sleep(wait)
            _last_call[url] = time.time()
        try:
            with urllib.request.urlopen(request, timeout=25) as response:
                return json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            if e.code == 429 and attempt < RETRIES - 1:
                # "Too many requests": wait as long as the server asks (up to 20 s), then try again
                wait = e.headers.get("Retry-After", "5")
                time.sleep(min(int(wait) if wait.isdigit() else 5, 20))
                continue
            if e.code == 429:
                raise GuideError("The travel guide is busy right now. Wait a minute and try again.", 429) from e
            raise GuideError(f"The travel guide returned an error ({e.code}). Try again shortly.") from e
        except OSError as e:
            raise GuideError("Couldn't reach the travel guide. Check your internet connection and try again.") from e


def fetch_pages(titles):
    """Fetch several Wikivoyage pages in ONE request.
    Returns {title asked for: (real title, wikitext)} for the pages that exist."""
    data = get_json(WIKIVOYAGE_API, {
        "action": "query", "prop": "revisions", "rvprop": "content", "rvslots": "main",
        "titles": "|".join(titles), "redirects": 1, "format": "json", "formatversion": 2,
    })
    query = data.get("query", {})
    # Follow how the wiki renamed each title (capital letters, redirects)
    renamed = {}
    for step in query.get("normalized", []) + query.get("redirects", []):
        renamed[step["from"]] = step["to"]
    texts = {}
    for page in query.get("pages", []):
        if not page.get("missing") and page.get("revisions"):
            texts[page["title"]] = page["revisions"][0]["slots"]["main"]["content"]
    result = {}
    for title in titles:
        real = title
        while real in renamed:
            real = renamed[real]
        if real in texts:
            result[title] = (real, texts[real])
    return result


def fetch_page(title):
    """Return (real title, wikitext) of one Wikivoyage page, or (None, None)."""
    return fetch_pages([title]).get(title, (None, None))


def search_title(query):
    """Find the Wikivoyage page for what the user typed, allowing for typos.
    Only accepts a result whose title contains what was typed (or the
    spelling suggestion), so "pariss" finds Paris rather than some other page."""
    data = get_json(WIKIVOYAGE_API, {"action": "query", "list": "search", "srsearch": query,
                                     "srlimit": 10, "srinfo": "suggestion", "format": "json", "formatversion": 2})
    found = data.get("query", {})
    # "Georgia, United States" should accept a page called "Georgia (U.S. state)"
    wanted = [query.strip().lower(), query.split(",")[0].strip().lower()]
    suggestion = found.get("searchinfo", {}).get("suggestion")
    # Only trust a spelling suggestion that is very close to what was typed
    # ("pariss" -> "paris" yes, "kasol" -> "karoo" no)
    if suggestion and difflib.SequenceMatcher(None, query.strip().lower(), suggestion.lower()).ratio() < 0.8:
        suggestion = None
    if suggestion:
        wanted.insert(0, suggestion.lower())
        title, _ = fetch_page(suggestion)
        if title:
            return title
    for hit in found.get("search", []):
        title = hit["title"]
        if "/" in title or "disambiguation" in title.lower():
            continue
        if any(word in title.lower() for word in wanted):
            return title
    return None


def geocode(place):
    """Find any place on Earth by name with OpenStreetMap.
    Returns {name, lat, lon, country, code} or None if nothing matches."""
    try:
        results = get_json(NOMINATIM, {"q": place, "format": "jsonv2", "limit": 1, "addressdetails": 1})
    except GuideError:
        return None
    if not results:
        return None
    found = results[0]
    address = found.get("address", {})
    return {
        "name": found.get("name") or place.strip().title(),
        "lat": float(found["lat"]),
        "lon": float(found["lon"]),
        "country": address.get("country", ""),
        "code": address.get("country_code", "").upper(),
    }


# Wikipedia pages near a point are kept only if their short description looks
# like something to visit, and skipped if it's a village, school, station...
VISIT_WORDS = re.compile(
    r"temple|mosque|church|cathedral|basilica|chapel|shrine|monastery|gurdwara|gompa|stupa|pagoda|synagogue|"
    r"museum|gallery|fort|fortress|castle|palace|citadel|monument|memorial|statue|ruin|archaeolog|tomb|mausoleum|"
    r"heritage|historic|landmark|park|garden|zoo|aquarium|sanctuary|reserve|wildlife|beach|lake|waterfall|falls|"
    r"spring|cave|island|hill|mountain|peak|pass|valley|glacier|trek|trail|viewpoint|lighthouse|tower|bridge|"
    r"square|plaza|market|bazaar|souk|stadium|theatre|theater|opera|amusement|theme park|ghat|stepwell|dam|"
    r"canal|harbour|harbor|pier|promenade|gate|wall|cemetery|observatory|planetarium|library|"
    r"tourist|attraction|scenic",
    re.I)
SKIP_WORDS = re.compile(
    # Places to live rather than visit ("Village in India", "District of Kerala")
    r"^(human settlement|village|town|city|municipality|district|historical region|region|constituency|census|"
    r"ward|suburb|neighbourhood|neighborhood|locality|area|state|province|country)\b|"
    # Things nobody puts in a holiday plan, wherever they appear
    r"railway|station|metro|airport|\bbus\b|school|college|university|hospital|company|bank|\broad\b|street|"
    r"highway|hotel|apartment|residential|office|politician|election|river in|tributary",
    re.I)


def wikipedia_nearby(lat, lon):
    """Notable places to visit within 10 km of a point, from Wikipedia."""
    if lat is None or lon is None:
        return []
    found = get_json(WIKIPEDIA_API, {"action": "query", "list": "geosearch", "gscoord": f"{lat}|{lon}",
                                     "gsradius": NEARBY_RADIUS_M, "gslimit": 100, "format": "json", "formatversion": 2})
    hits = found.get("query", {}).get("geosearch", [])
    if not hits:
        return []
    descriptions = {}
    for start in range(0, len(hits), 50):   # the API takes 50 pages at a time
        batch = hits[start:start + 50]
        data = get_json(WIKIPEDIA_API, {"action": "query", "pageids": "|".join(str(h["pageid"]) for h in batch),
                                        "prop": "description", "format": "json", "formatversion": 2})
        for page in data.get("query", {}).get("pages", []):
            descriptions[page["pageid"]] = page.get("description", "")

    sights = []
    for hit in hits:
        description = descriptions.get(hit["pageid"], "")
        if not VISIT_WORDS.search(description + " " + hit["title"]) or SKIP_WORDS.search(description):
            continue
        if re.search(r"\bhotel\b", hit["title"], re.I):
            continue   # no hotels in the plan
        sights.append({
            "name": hit["title"],
            "kind": "see",
            "type": "sightseeing",
            "price": "",
            "about": (description[:1].upper() + description[1:] + ".") if description else "",
            "lat": hit["lat"],
            "lon": hit["lon"],
            "fame": 2 - hit["dist"] / NEARBY_RADIUS_M,   # nearer places first
        })
    return sights


def search_near(word, lat, lon, limit=20):
    """OpenStreetMap places matching a word (like "waterfall") within about 10 km."""
    box = f"{lon - 0.06},{lat + 0.05},{lon + 0.06},{lat - 0.05}"
    try:
        return get_json(NOMINATIM, {"q": word, "format": "jsonv2", "limit": limit, "extratags": 1,
                                    "viewbox": box, "bounded": 1})
    except GuideError:
        return []


# What to look for on OpenStreetMap around places without a travel guide
OSM_SIGHT_WORDS = ["tourist attraction", "viewpoint", "waterfall", "temple", "church", "park"]
GENERIC_NAMES = {"temple", "church", "mosque", "gurudwara", "gurdwara", "mandir", "park", "garden",
                 "viewpoint", "waterfall", "falls", "shrine", "monastery", "playground"}


def osm_sights(lat, lon):
    """Attractions, viewpoints, waterfalls, temples and parks near a point, from OpenStreetMap."""
    if lat is None or lon is None:
        return []
    sights = []
    for word in OSM_SIGHT_WORDS:
        for found in search_near(word, lat, lon, limit=10):
            name = (found.get("name") or "").strip()
            if not name or re.search(r"\bhotel\b", name, re.I) or any(s["name"] == name for s in sights):
                continue
            label = found.get("type", "").replace("_", " ")
            # Skip map labels that aren't real names ("Falls 33m", "Gurudwara", "Park")
            if re.search(r"\d+\s*m$", name) or simple_name(name) in GENERIC_NAMES:
                continue
            label = "Place of worship" if label == "place of worship" else label.capitalize()
            sights.append({
                "name": name, "kind": "see", "type": "sightseeing", "price": "",
                "about": f"{label}." if label and label.lower() != "yes" else "",
                "lat": float(found["lat"]), "lon": float(found["lon"]),
                "fame": 1 + (1 if (found.get("extratags") or {}).get("wikidata") else 0),
            })
    return sights


def osm_food(lat, lon):
    """Named restaurants and cafés near a point, from OpenStreetMap."""
    if lat is None or lon is None:
        return []
    meals = []
    for word in ("restaurant", "cafe"):
        results = search_near(word, lat, lon)
        for found in results:
            name = (found.get("name") or "").strip()
            if not name or any(m["name"] == name for m in meals):
                continue
            cuisine = ((found.get("extratags") or {}).get("cuisine") or "").replace("_", " ").replace(";", ", ")
            about = f"{'Café' if word == 'cafe' else 'Restaurant'}" + (f" serving {cuisine} food." if cuisine else ".")
            meals.append({
                "name": name, "kind": "eat", "type": "food", "price": "", "about": about,
                "lat": float(found["lat"]), "lon": float(found["lon"]), "fame": 1 if cuisine else 0,
            })
    return meals


# ---------------------------------------------------------------------------
# 2. READING WIKIVOYAGE'S PAGE FORMAT ("wikitext")
# Listings look like:  {{see | name=Amber Fort | lat=26.98 | long=75.85 |
#                              price=₹100 for Indians | content=A huge fort... }}
# ---------------------------------------------------------------------------

LISTING_TYPES = {"see": "sightseeing", "do": "sightseeing", "eat": "food", "buy": "shopping"}

# "Do" listings that are dated events (a parade, a festival weekend) rather
# than something you can do on any day of your trip
EVENT_WORDS = re.compile(
    r"parade|festival|celebration|carnival|triathlon|marathon|fleet week|new year|fourth of july|"
    r"halloween|critical mass|bay to breakers|\bannual\b|every (year|month)|each (year|month)|"
    r"(first|second|third|fourth|last) (monday|tuesday|wednesday|thursday|friday|saturday|sunday|week)",
    re.I)


def find_templates(text, names):
    """Yield (name, inner text) for each {{name | ...}} template, handling nesting."""
    pattern = re.compile(r"\{\{\s*(" + "|".join(names) + r")\s*\|", re.I)
    for match in pattern.finditer(text):
        depth, i = 0, match.start()
        while i < len(text) - 1:
            pair = text[i:i + 2]
            if pair == "{{":
                depth += 1
                i += 2
            elif pair == "}}":
                depth -= 1
                i += 2
                if depth == 0:
                    yield match.group(1).lower(), text[match.end():i - 2]
                    break
            else:
                i += 1


def split_params(inner):
    """Split 'a=1 | b=[[x|y]] | c=2' on the | signs that aren't inside [[ ]] or {{ }}."""
    params, depth, current = {}, 0, ""
    for i, ch in enumerate(inner):
        two = inner[i:i + 2]
        if two in ("[[", "{{"):
            depth += 1
        elif two in ("]]", "}}"):
            depth -= 1
        if ch == "|" and depth == 0:
            parts = current.split("=", 1)
            if len(parts) == 2:
                params[parts[0].strip().lower()] = parts[1].strip()
            current = ""
        else:
            current += ch
    parts = current.split("=", 1)
    if len(parts) == 2:
        params[parts[0].strip().lower()] = parts[1].strip()
    return params


def clean(text):
    """Turn wikitext into plain text."""
    text = re.sub(r"<!--.*?-->", "", text, flags=re.S)
    text = re.sub(r"<ref[^>]*>.*?</ref>|<ref[^>]*/>", "", text, flags=re.S)
    text = re.sub(r"\[\[(?:File|Image):[^\]]*\]\]", "", text, flags=re.I)
    text = re.sub(r"\[\[(?:[^\]|]*\|)?([^\]]*)\]\]", r"\1", text)      # [[link|text]] -> text
    text = re.sub(r"\[https?://\S+\s+([^\]]*)\]", r"\1", text)          # [url text] -> text
    text = re.sub(r"\[https?://\S+\]", "", text)
    for _ in range(3):
        text = re.sub(r"\{\{[^{}]*\}\}", "", text)                       # remove templates
    text = re.sub(r"<[^>]+>", "", text)
    text = text.replace("'''", "").replace("''", "")
    return re.sub(r"\s+", " ", text).strip()


def first_sentence(text, limit=170):
    text = clean(text)
    match = re.match(r"(.+?[.!?])(\s|$)", text)
    sentence = match.group(1) if match else text
    if len(re.findall(r"[A-Za-z]{3,}", sentence)) < 3:
        return ""   # not a real description (some guides only have map numbers like "#5")
    if len(sentence) > limit:
        sentence = sentence[:limit].rsplit(" ", 1)[0] + "…"
    return sentence


def read_listings(wikitext):
    """All see/do/eat/buy listings on a page."""
    listings = []
    for kind, inner in find_templates(wikitext, ["see", "do", "eat", "buy", "listing"]):
        params = split_params(inner)
        if kind == "listing":
            kind = params.get("type", "").lower()
        if kind not in LISTING_TYPES:
            continue
        name = clean(params.get("name", ""))
        if not name or len(name) > 80:
            continue
        try:
            lat, lon = float(params.get("lat", "")), float(params.get("long", ""))
        except ValueError:
            lat = lon = None
        content = params.get("content", "")
        if kind == "do" and EVENT_WORDS.search(name + " " + clean(content)[:200]):
            continue
        fame =(3 if params.get("wikipedia") or params.get("wikidata") else 0) \
            + (1 if params.get("image") else 0) + min(len(content) / 250, 2) \
            + (0.5 if kind == "see" else 0)
        listings.append({
            "name": name,
            "kind": kind,  # see / do / eat / buy
            "type": LISTING_TYPES[kind],
            "price": clean(params.get("price", "")),
            "about": first_sentence(content),
            "lat": lat,
            "lon": lon,
            "fame": fame,
        })
    return listings


def section(wikitext, title):
    """The text of a == Section == (up to the next section of the same level)."""
    match = re.search(r"^==\s*" + re.escape(title) + r"\s*==\s*$(.*?)(?=^==[^=]|\Z)", wikitext, re.M | re.S | re.I)
    return match.group(1) if match else ""


def page_coordinates(wikitext):
    match = re.search(r"\{\{\s*geo\s*\|\s*(-?[\d.]+)\s*\|\s*(-?[\d.]+)", wikitext, re.I)
    return (float(match.group(1)), float(match.group(2))) if match else (None, None)


def read_tips(wikitext):
    """First sentence of a few practical sections, as 'Good to know' tips."""
    tips = []
    for heading, label in [("Get around", "Getting around"), ("Stay safe", "Staying safe"), ("Respect", "Respect")]:
        for line in section(wikitext, heading).splitlines():
            line = line.strip()
            if not line or line[0] in "=*{|:[<#" or line.startswith("[[File"):
                continue
            sentence = first_sentence(line, limit=200)
            if len(sentence) > 25:
                tips.append(f"{label}: {sentence}")
                break
    return tips


def linked_pages(text, prefix=None):
    """Page names linked with [[...]] in the text, in order, without repeats."""
    seen = []
    for target in re.findall(r"\[\[([^\]|#]+)", text):
        target = target.strip()
        if ":" in target or (prefix and not target.startswith(prefix + "/")):
            continue
        if target not in seen:
            seen.append(target)
    return seen


# ---------------------------------------------------------------------------
# 3. PRICES
# All costs are in US dollars. Use the guide's price when it gives one
# (converted to dollars with rough exchange rates), otherwise estimate from
# the type of place and how expensive the country is.
# ---------------------------------------------------------------------------

# Rough US dollars per unit of each currency. They drift over time; update
# them now and then.
DOLLARS_PER = {
    "USD": 1, "INR": 0.0118, "EUR": 1.12, "GBP": 1.29, "JPY": 0.0067, "CNY": 0.14, "THB": 0.029,
    "AED": 0.272, "SGD": 0.76, "MYR": 0.22, "IDR": 0.000062, "VND": 0.000039, "KRW": 0.00073,
    "HKD": 0.128, "AUD": 0.66, "CAD": 0.73, "NZD": 0.6, "CHF": 1.18, "TRY": 0.026, "LKR": 0.0033,
    "NPR": 0.0074, "PHP": 0.0176, "TWD": 0.031, "ZAR": 0.056, "EGP": 0.02, "MAD": 0.108,
    "CZK": 0.045, "HUF": 0.0028, "PLN": 0.26, "SEK": 0.098, "NOK": 0.094, "DKK": 0.15,
    "BRL": 0.18, "MXN": 0.053,
}

# Words and symbols used for each currency in Wikivoyage prices
CURRENCY_WORDS = [
    ("INR", r"₹|Rs\.?|INR|rupees?"), ("EUR", r"€|EUR|euros?"), ("GBP", r"£|GBP"),
    ("JPY", r"¥|JPY|yen"), ("THB", r"฿|THB|baht"), ("AED", r"AED|Dh|dirhams?"),
    ("SGD", r"S\$|SGD"), ("MYR", r"RM|MYR"), ("IDR", r"Rp\.?|IDR"), ("VND", r"₫|VND|dong"),
    ("KRW", r"₩|KRW|won"), ("HKD", r"HK\$|HKD"), ("AUD", r"A\$|AUD"), ("CAD", r"C\$|CAD"),
    ("NZD", r"NZ\$|NZD"), ("CHF", r"CHF"), ("TRY", r"₺|TL|TRY"), ("LKR", r"LKR"),
    ("NPR", r"NPR"), ("PHP", r"₱|PHP"), ("TWD", r"NT\$|TWD"), ("CNY", r"CNY|RMB|yuan"),
    ("ZAR", r"ZAR"), ("EGP", r"EGP|LE"), ("CZK", r"CZK|Kč"), ("HUF", r"HUF|Ft"),
    ("PLN", r"PLN|zł"), ("BRL", r"R\$|BRL"), ("MXN", r"MXN"), ("USD", r"US\$|USD|\$"),
]

# A bare "$" or "¥" means the local currency in these countries
LOCAL_CURRENCY = {"SG": "SGD", "AU": "AUD", "CA": "CAD", "NZ": "NZD", "HK": "HKD",
                  "TW": "TWD", "MX": "MXN", "CN": "CNY"}

# How expensive a country is compared with India (India = 1)
PRICE_LEVEL = {
    "IN": 1, "NP": 1, "BD": 1, "PK": 1, "LK": 1.2,
    "TH": 1.6, "VN": 1.4, "ID": 1.5, "KH": 1.5, "LA": 1.4, "MM": 1.4, "PH": 1.6, "EG": 1.5,
    "MA": 1.8, "TR": 2, "GE": 1.8, "AM": 1.8, "UZ": 1.6, "KE": 2, "TZ": 2,
    "MY": 2, "CN": 2.5, "MX": 2.5, "BR": 2.5, "PE": 2.2, "CO": 2.2, "AR": 2.5, "ZA": 2.5,
    "MV": 5, "AE": 4, "QA": 4, "OM": 3.5, "SA": 3.5, "JO": 3, "IL": 5.5,
    "KR": 3.5, "TW": 3, "JP": 4, "SG": 5, "HK": 4.5,
    "PT": 3.5, "GR": 3.5, "ES": 4, "IT": 4.5, "CZ": 3, "HU": 3, "PL": 3, "HR": 3.5,
    "FR": 5, "DE": 4.5, "NL": 5, "BE": 5, "AT": 4.5, "GB": 5.5, "IE": 5, "US": 5.5,
    "CA": 5, "AU": 5, "NZ": 5, "CH": 7, "NO": 6.5, "SE": 5.5, "DK": 6, "FI": 5, "IS": 7,
}
DEFAULT_PRICE_LEVEL = 3

# Typical spend for each type of place in a country at price level 1 (like
# India), in US dollars
BASE_COST = {"sightseeing": 2, "food": 5, "shopping": 10}


def round_cost(dollars):
    """Whole dollars; anything that isn't free costs at least $1."""
    if dollars <= 0:
        return 0
    return max(1, int(round(dollars)))


def parse_price(price, country_code):
    """Turn a price like '₹100 for Indians' or '€17' into US dollars, or None."""
    if not price:
        return None
    if re.match(r"\s*(free|no charge|no fee|gratis)\b", price, re.I):
        return 0
    for code, words in CURRENCY_WORDS:
        match = (re.search(r"(?:" + words + r")\s*([\d][\d,]*(?:\.\d+)?)", price, re.I)
                 or re.search(r"([\d][\d,]*(?:\.\d+)?)\s*(?:" + words + r")(?![a-z])", price, re.I))
        if not match:
            continue
        amount = float(match.group(1).replace(",", ""))
        if code in ("USD", "JPY") and country_code in LOCAL_CURRENCY and "US" not in match.group(0):
            code = LOCAL_CURRENCY[country_code]
        dollars = amount * DOLLARS_PER[code]
        return round_cost(dollars) if dollars < 600 else None   # bigger numbers are rarely an entry price
    return None


def estimate_cost(place_type, country_code):
    return round_cost(BASE_COST[place_type] * PRICE_LEVEL.get(country_code, DEFAULT_PRICE_LEVEL))


# ---------------------------------------------------------------------------
# 4. GROUPING PLACES INTO AREAS
# ---------------------------------------------------------------------------

def distance_km(a, b):
    lat1, lon1, lat2, lon2 = map(math.radians, (a["lat"], a["lon"], b["lat"], b["lon"]))
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    return 6371 * 2 * math.asin(math.sqrt(h))


def has_coords(place):
    return place["lat"] is not None and place["lon"] is not None


def pick_for_area(listings, country_code):
    """The best few sights, meals and shops from one area's listings.
    Restaurants far pricier than usual for the country (fine dining) are skipped."""
    def best(kind, count):
        chosen = [p for p in listings if p["type"] == kind]
        if kind == "food":
            limit = 3 * estimate_cost("food", country_code)
            chosen = [p for p in chosen if p["cost"] <= limit]
        # Real sights ("see") before activities ("do", e.g. spas and dive schools)
        chosen.sort(key=lambda p: (p["kind"] == "see", p["fame"]), reverse=True)
        return chosen[:count]
    return best("sightseeing", SIGHTS_PER_AREA) + best("food", MEALS_PER_AREA) + best("shopping", SHOPS_PER_AREA)


def add_costs(listings, country_code):
    """Give every listing a cost in dollars: the guide's price if it has one,
    otherwise an estimate. Shop prices in the guide are usually for single
    items, so shopping always uses the estimate."""
    for place in listings:
        cost = None if place["type"] == "shopping" else parse_price(place["price"], country_code)
        if place["type"] == "food" and cost == 0:
            cost = None   # a meal is never free, so a $0 here means the price wasn't usable
        place["cost"] = cost if cost is not None else estimate_cost(place["type"], country_code)
        place["estimated"] = cost is None   # True = a rough guess, which the AI may improve


def group_by_location(listings, city):
    """Split one page's listings into areas around its most famous sights."""
    sights = sorted([p for p in listings if p["type"] == "sightseeing" and has_coords(p)],
                    key=lambda p: p["fame"], reverse=True)
    centres = []
    for sight in sights:
        if all(distance_km(sight, c) > 2.5 for c in centres):
            centres.append(sight)
        if len(centres) == MAX_AREAS - 1:
            break
    if len(centres) < 2:
        return {f"Central {city}": listings}

    groups = {i: [] for i in range(len(centres))}
    loose = 0
    for place in listings:
        if has_coords(place):
            nearest = min(range(len(centres)), key=lambda i: distance_km(place, centres[i]))
        else:
            nearest = loose % len(centres)   # no location: spread them out evenly
            loose += 1
        groups[nearest].append(place)

    # Fold areas with only one sight into the nearest bigger area, so a day
    # in an area always has a couple of things to do
    big = [i for i in groups if sight_count(groups[i]) >= 2]
    if big:
        for i in list(groups):
            if i not in big:
                target = min(big, key=lambda b: distance_km(centres[i], centres[b]))
                groups[target].extend(groups.pop(i))

    def area_name(centre):
        if centre["name"].startswith("Explore "):
            return centre["name"][len("Explore "):]   # the destination itself
        return f"Around {centre['name']}"

    return {area_name(centres[i]): groups[i] for i in groups}


# ---------------------------------------------------------------------------
# 5. PUTTING IT TOGETHER
# ---------------------------------------------------------------------------

def sight_count(listings):
    return sum(1 for p in listings if p["type"] == "sightseeing")


def wikivoyage_areas(query):
    """Read the Wikivoyage guide for a destination.
    Returns (title, page text, raw areas, lat, lon), or None if there's no guide."""
    title, text = fetch_page(query)
    if text is None or re.search(r"\{\{\s*disamb", text, re.I):
        title = search_title(query)
        if title:
            title, text = fetch_page(title)
        elif "," in query:
            # "California, United States" -> try the page "California"
            title, text = fetch_page(query.split(",")[0].strip())
        if text is None or re.search(r"\{\{\s*disamb", text, re.I):
            return None

    listings = read_listings(text)
    lat, lon = page_coordinates(text)

    # Big cities keep their listings on district pages ("Paris/7th arrondissement"),
    # and regions on the pages of their towns ("Goa" -> "Panaji"). Use those as areas.
    raw_areas = {}
    districts = linked_pages(section(text, "Districts") or text, prefix=title)
    towns = linked_pages(section(text, "Cities") + section(text, "Other destinations"))
    if districts:
        # Districts holding the city's top sights first (the main page's
        # "See" and "Do" sections link to them)
        highlights = section(text, "See") + section(text, "Do")
        districts.sort(key=lambda page: -highlights.count("[[" + page))
        candidates = [(page, page.split("/", 1)[1]) for page in districts]
    elif sight_count(listings) < 6 and towns:
        # "Albany (Georgia)" -> area name "Albany"
        candidates = [(page, re.sub(r"\s*\([^)]*\)$", "", page)) for page in towns]
    else:
        candidates = []

    if candidates:
        candidates = candidates[:MAX_AREAS * 2]
        pages = fetch_pages([page for page, _ in candidates])
        for page, area_name in candidates:
            if page not in pages or len(raw_areas) == MAX_AREAS:
                continue
            sub_text = pages[page][1]
            sub_listings = read_listings(sub_text)
            if sight_count(sub_listings) >= 2:
                raw_areas[area_name] = sub_listings
            if lat is None:
                lat, lon = page_coordinates(sub_text)

    if not raw_areas and sight_count(listings):
        raw_areas = group_by_location(listings, title)
    return title, text, raw_areas, lat, lon


def simple_name(name):
    """For spotting the same place under slightly different names
    ("City Palace, Jaipur" and "The City Palace" both become "citypalace")."""
    name = re.split(r"[,(]", name)[0].lower()
    name = re.sub(r"^the\s+", "", name.strip())
    return re.sub(r"[^a-z0-9]", "", name)


def build_areas(raw_areas, code, used):
    """Choose the places to show in each area, giving each place a cost."""
    areas = {}
    for area_name, area_listings in raw_areas.items():
        add_costs(area_listings, code)
        places = []
        for place in pick_for_area([p for p in area_listings if simple_name(p["name"]) not in used], code):
            used.add(simple_name(place["name"]))
            places.append({"name": place["name"], "cost": place["cost"], "type": place["type"],
                           "about": place["about"], "estimated": place["estimated"]})
        if any(p["type"] == "sightseeing" for p in places):
            areas[area_name] = places
        if len(areas) == MAX_AREAS:
            break
    return areas


def find_city(query):
    """Build areas and places for any destination on Earth.
    1. Use the Wikivoyage guide when there is one (cities, tourist areas).
    2. Add notable sights within 10 km from Wikipedia ("More to see nearby").
    3. With no guide (small towns, villages), build everything from Wikipedia
       sights and OpenStreetMap restaurants around the place.
    Raises GuideError if nothing is found."""
    guide_result = wikivoyage_areas(query)
    if guide_result and not guide_result[2]:
        guide_result = None   # the guide page exists but lists nothing useful

    # "State, Country" is the most exact thing to look up on the map;
    # otherwise use the guide's spelling (which fixes typos like "pariss")
    place = geocode(query if "," in query or not guide_result else guide_result[0])
    if not place and guide_result:
        place = geocode(guide_result[0])
    if not guide_result and not place:
        raise GuideError(f"Couldn't find a place called \"{query}\". Check the spelling?", 404)

    if guide_result:
        title, text, raw_areas, lat, lon = guide_result
    else:
        title, text, raw_areas, lat, lon = place["name"], "", {}, None, None
    if place:
        lat, lon = place["lat"], place["lon"]
    code = place["code"] if place else ""

    try:
        nearby = wikipedia_nearby(lat, lon)
    except GuideError:
        nearby = []

    used = set()
    areas = build_areas(raw_areas, code, used)
    from_guide = bool(areas)

    if from_guide:
        # Extra sights near the centre that the guide didn't mention. If the
        # guide is short, also add attractions and restaurants from OpenStreetMap.
        candidates = list(nearby)
        if sum(len(places) for places in areas.values()) < 8:
            candidates += osm_sights(lat, lon) + osm_food(lat, lon)
        fresh = []
        for p in candidates:
            if simple_name(p["name"]) not in used:
                used.add(simple_name(p["name"]))
                fresh.append(p)
        extras = [p for p in fresh if p["type"] == "sightseeing"][:NEARBY_EXTRAS] \
            + [p for p in fresh if p["type"] == "food"][:MEALS_PER_AREA]
        if sight_count(extras) >= 2:
            add_costs(extras, code)
            areas["More to see nearby"] = [{"name": p["name"], "cost": p["cost"], "type": p["type"],
                                            "about": p["about"], "estimated": p["estimated"]} for p in extras]
    else:
        # No travel guide: build areas from what's around the place,
        # starting with the place itself
        explore = {"name": f"Explore {title}", "kind": "see", "type": "sightseeing", "price": "free",
                   "about": f"Walk around {title} and take in the local life.",
                   "lat": lat, "lon": lon, "fame": 5}
        listings = [explore] + nearby + osm_sights(lat, lon) + osm_food(lat, lon)
        areas = build_areas(group_by_location(listings, title), code, used)
        if not areas:
            raise GuideError(f"Couldn't find places to visit near {title} yet. Try a nearby bigger town.", 404)

    if from_guide:
        source = {"name": f"Wikivoyage: {title}" + (", Wikipedia and OpenStreetMap" if "More to see nearby" in areas else ""),
                  "url": "https://en.wikivoyage.org/wiki/" + urllib.parse.quote(title.replace(" ", "_"))}
    else:
        source = {"name": "Wikipedia and OpenStreetMap", "url": "https://en.wikipedia.org/wiki/Special:Nearby"}

    return {
        "city": title,
        "country": place["country"] if place else "",
        "lat": lat,
        "lon": lon,
        "areas": areas,
        "tips": read_tips(text) if text else [],
        "source": source,
    }


# ---------------------------------------------------------------------------
# 6. BUDGET IDEAS
# Popular destinations, so budget mode can suggest cities that aren't loaded
# yet. The per-day cost is an estimate (two places a day at that country's
# price level).
# ---------------------------------------------------------------------------

POPULAR = [
    ("Jaipur", "India", "IN", "Forts, palaces and colourful bazaars."),
    ("Varanasi", "India", "IN", "Ghats and evening aarti on the Ganges."),
    ("Udaipur", "India", "IN", "Lakes, palaces and rooftop views."),
    ("Hampi", "India", "IN", "Ruins of an ancient empire among boulders."),
    ("Mumbai", "India", "IN", "Street food, sea front and history."),
    ("Delhi", "India", "IN", "Mughal monuments and busy markets."),
    ("Rishikesh", "India", "IN", "Yoga, temples and the Ganges."),
    ("Kathmandu", "Nepal", "NP", "Temples, squares and mountain views."),
    ("Colombo", "Sri Lanka", "LK", "Colonial streets and seaside walks."),
    ("Hanoi", "Vietnam", "VN", "Old quarter streets and great food."),
    ("Bangkok", "Thailand", "TH", "Temples, markets and street food."),
    ("Bali", "Indonesia", "ID", "Temples, rice terraces and beaches."),
    ("Kuala Lumpur", "Malaysia", "MY", "Towers, food courts and caves."),
    ("Istanbul", "Turkey", "TR", "Mosques, bazaars and the Bosphorus."),
    ("Dubai", "United Arab Emirates", "AE", "Skyscrapers, souks and desert."),
    ("Singapore", "Singapore", "SG", "Gardens, hawker food and clean streets."),
    ("Seoul", "South Korea", "KR", "Palaces, markets and K-culture."),
    ("Tokyo", "Japan", "JP", "Temples, neon districts and food."),
    ("Lisbon", "Portugal", "PT", "Trams, hills and old quarters."),
    ("Rome", "Italy", "IT", "Ancient ruins and Vatican art."),
    ("Paris", "France", "FR", "Museums, cafés and landmarks."),
    ("London", "United Kingdom", "GB", "Free museums and royal sights."),
    ("New York City", "United States", "US", "Skyline, parks and museums."),
    ("Zurich", "Switzerland", "CH", "Lakes, old town and the Alps nearby."),
    ("Cairo", "Egypt", "EG", "Pyramids, bazaars and the Nile."),
    ("Marrakech", "Morocco", "MA", "Souks, palaces and gardens."),
    ("Cape Town", "South Africa", "ZA", "Table Mountain, beaches and penguins."),
    ("Nairobi", "Kenya", "KE", "Safaris on the city's doorstep."),
    ("Mexico City", "Mexico", "MX", "Aztec ruins, murals and street food."),
    ("Cancún", "Mexico", "MX", "Caribbean beaches and Mayan ruins."),
    ("Rio de Janeiro", "Brazil", "BR", "Beaches, Sugarloaf and Christ the Redeemer."),
    ("Buenos Aires", "Argentina", "AR", "Tango, cafés and grand avenues."),
    ("Cusco", "Peru", "PE", "Inca capital and the way to Machu Picchu."),
    ("Prague", "Czech Republic", "CZ", "Castle, bridges and old town squares."),
    ("Budapest", "Hungary", "HU", "Thermal baths and the Danube."),
    ("Athens", "Greece", "GR", "The Acropolis and ancient history."),
    ("Barcelona", "Spain", "ES", "Gaudí buildings, beaches and tapas."),
    ("Amsterdam", "Netherlands", "NL", "Canals, bikes and museums."),
    ("Kyoto", "Japan", "JP", "Temples, gardens and geisha streets."),
    ("Hong Kong", "China", "HK", "Harbour views, markets and dim sum."),
    ("Honolulu", "United States", "US", "Waikiki beach and Hawaiian culture."),
    ("Los Angeles", "United States", "US", "Hollywood, beaches and theme parks."),
    ("San Francisco", "United States", "US", "Golden Gate, cable cars and hills."),
    ("Las Vegas", "United States", "US", "Shows, the Strip and desert trips."),
    ("Vancouver", "Canada", "CA", "Mountains and ocean in one city."),
    ("Sydney", "Australia", "AU", "Opera House, harbour and beaches."),
    ("Queenstown", "New Zealand", "NZ", "Lakes, mountains and adventure sports."),
    ("Reykjavík", "Iceland", "IS", "Northern lights, geysers and waterfalls."),
]


def suggest_cities(budget_per_person, days):
    """Popular cities whose estimated spend fits, cheapest first."""
    per_day_base = BASE_COST["sightseeing"] + BASE_COST["food"]   # two places a day
    ideas = []
    for city, country, code, why in POPULAR:
        per_day = round_cost(per_day_base * PRICE_LEVEL.get(code, DEFAULT_PRICE_LEVEL))
        if per_day * days <= budget_per_person:
            ideas.append({"city": city, "country": country, "cost_per_day": per_day, "why": why})
    ideas.sort(key=lambda idea: idea["cost_per_day"])
    return ideas
````


## `ai.py`

The optional AI features (NVIDIA API): better places, plan for me, ask.

````python
# ai.py
# The optional AI features, using NVIDIA's hosted models (build.nvidia.com):
#   - better places: descriptions, price estimates and tips where the free
#     sources only had a rough guess or nothing
#   - plan for me: picks an area and places for each day, from the real
#     places the planner found, within the budget
#   - ask: short answers to travel questions about the place being planned
#
# It needs NVIDIA_API_KEY in the environment (put it in the .env file, or in
# Render's Environment settings online). Without a key, enabled() is False and
# the website hides these features; everything else keeps working.
#
# The key is never sent to the browser, never logged and never written to a file.

import json
import os
import threading
import time
import urllib.error
import urllib.request
from collections import defaultdict, deque

API_URL = "https://integrate.api.nvidia.com/v1/chat/completions"
MODEL = os.environ.get("NVIDIA_MODEL", "meta/llama-3.3-70b-instruct")

# The site is public, so limit how fast anyone can spend your credits
PER_VISITOR_PER_HOUR = int(os.environ.get("AI_PER_VISITOR_PER_HOUR", "20"))
PER_DAY_TOTAL = int(os.environ.get("AI_PER_DAY_TOTAL", "300"))


class AIError(Exception):
    """Something the visitor should hear about. `status` is the web error code."""

    def __init__(self, message, status=502):
        super().__init__(message)
        self.status = status


def enabled():
    return bool(os.environ.get("NVIDIA_API_KEY", "").strip())


# ---------------------------------------------------------------------------
# 1. LIMITS
# ---------------------------------------------------------------------------

_limit_lock = threading.Lock()
_visitor_calls = defaultdict(deque)   # visitor -> times of their recent calls
_day = {"date": "", "count": 0}


def check_limits(visitor):
    """Raise AIError if this visitor, or the whole site, has used its share."""
    now = time.time()
    today = time.strftime("%Y-%m-%d", time.gmtime(now))
    with _limit_lock:
        if _day["date"] != today:
            _day["date"], _day["count"] = today, 0
        if _day["count"] >= PER_DAY_TOTAL:
            raise AIError("The AI has reached today's limit for this site. It resets at midnight UTC.", 429)
        calls = _visitor_calls[visitor]
        while calls and now - calls[0] > 3600:
            calls.popleft()
        if len(calls) >= PER_VISITOR_PER_HOUR:
            raise AIError("You've used the AI a lot in the last hour. Please try again a bit later.", 429)
        calls.append(now)
        _day["count"] += 1


# ---------------------------------------------------------------------------
# 2. TALKING TO THE MODEL
# ---------------------------------------------------------------------------

def chat(system, user, max_tokens=1200, temperature=0.2):
    """Send one question to the model and return its text answer."""
    key = os.environ.get("NVIDIA_API_KEY", "").strip()
    if not key:
        raise AIError("The AI isn't set up on this site.", 503)
    body = json.dumps({
        "model": MODEL,
        "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
        "temperature": temperature,
        "top_p": 0.7,
        "max_tokens": max_tokens,
        "stream": False,
    }).encode("utf-8")
    request = urllib.request.Request(API_URL, data=body, method="POST", headers={
        "Authorization": f"Bearer {key}",
        "Content-Type": "application/json",
        "Accept": "application/json",
    })
    try:
        with urllib.request.urlopen(request, timeout=90) as response:
            if response.status == 202:
                raise AIError("The AI is still warming up. Please try again in a moment.", 503)
            data = json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        if e.code in (401, 403):
            raise AIError("The AI key was rejected. Check NVIDIA_API_KEY and restart the server.", 502) from e
        if e.code == 402:
            raise AIError("The AI account has run out of credits.", 502) from e
        if e.code == 429:
            raise AIError("The AI is busy right now. Please try again in a minute.", 429) from e
        raise AIError(f"The AI service returned an error ({e.code}). Please try again.", 502) from e
    except OSError as e:
        raise AIError("Couldn't reach the AI service. Please try again.", 502) from e
    try:
        return data["choices"][0]["message"]["content"] or ""
    except (KeyError, IndexError, TypeError) as e:
        raise AIError("The AI gave an empty answer. Please try again.", 502) from e


def find_json(text):
    """The model can't be forced into JSON, so take the first JSON object in its answer."""
    decoder = json.JSONDecoder()
    for start, ch in enumerate(text):
        if ch == "{":
            try:
                value, _ = decoder.raw_decode(text[start:])
                if isinstance(value, dict):
                    return value
            except ValueError:
                continue
    raise AIError("The AI's answer couldn't be read. Please try again.", 502)


def clean_text(value, limit):
    text = " ".join(str(value or "").split())
    return text[:limit].rstrip()


# ---------------------------------------------------------------------------
# 3. BETTER PLACES AND PRICES
# ---------------------------------------------------------------------------

# Most a single place should plausibly cost per person, in dollars
SANE_MAX = {"sightseeing": 300, "food": 150, "shopping": 300}

ENRICH_SYSTEM = (
    "You help a travel planner. You are given places in a destination. "
    "Reply with one JSON object only, no other text. "
    "Never invent a place; only describe the places given, by their exact name. "
    "If you don't know a place, leave it out."
)


def enrich(result):
    """Fill gaps in a place lookup (descriptions, rough prices, tips). Changes `result`
    in place. Real prices from the travel guide are never replaced."""
    city, country = result["city"], result.get("country", "")
    wanted = []
    for area, places in result["areas"].items():
        for place in places:
            needs_about = len(place.get("about", "")) < 25
            needs_price = place.get("estimated", False)
            if needs_about or needs_price:
                wanted.append((area, place))
    if not wanted and result.get("tips"):
        return result

    listing = "\n".join(f"- {p['name']} ({p['type']}, in {area})" for area, p in wanted[:40])
    prompt = (
        f"Destination: {city}, {country}.\n"
        f"Places:\n{listing}\n\n"
        "Return JSON like "
        '{"places": [{"name": "exact name", "about": "one sentence for a traveller, under 25 words", '
        '"cost_usd": typical spend per person in US dollars as a number (entry ticket for sightseeing, '
        'a typical meal for food, a modest spend for shopping), or null if unsure}], '
        '"tips": ["3 to 4 short practical tips for visiting this destination"]}'
    )
    data = find_json(chat(ENRICH_SYSTEM, prompt, max_tokens=2500))

    by_name = {p["name"].strip().lower(): (area, p) for area, p in wanted}
    for item in data.get("places", []) if isinstance(data.get("places"), list) else []:
        if not isinstance(item, dict):
            continue
        match = by_name.get(str(item.get("name", "")).strip().lower())
        if not match:
            continue   # a name the AI made up or changed: ignore it
        _, place = match
        about = clean_text(item.get("about"), 220)
        if about and len(place.get("about", "")) < 25:
            place["about"] = about
            place["ai"] = True
        cost = item.get("cost_usd")
        if place.get("estimated") and isinstance(cost, (int, float)) and 0 <= cost <= SANE_MAX.get(place["type"], 300):
            if not (place["type"] == "food" and cost == 0):
                place["cost"] = round(float(cost), 2) if cost < 10 else int(round(cost))
                place["ai"] = True
    tips = data.get("tips")
    if not result.get("tips") and isinstance(tips, list):
        result["tips"] = [clean_text(t, 220) for t in tips if clean_text(t, 220)][:4]
        result["tips_ai"] = True
    return result


# ---------------------------------------------------------------------------
# 4. PLAN FOR ME
# ---------------------------------------------------------------------------

PLAN_SYSTEM = (
    "You plan day-by-day trips. Use only the areas and places given, by their exact names. "
    "Reply with one JSON object only, no other text."
)


def autoplan(city, areas, days, budget_per_person, interests):
    """Choose an area and up to two places for each day. Returns
    {"days": [{"area": ..., "places": [...]}], "why": ...}, checked against `areas`."""
    lines = []
    for area, places in areas.items():
        options = "; ".join(f"{p['name']} ({p['type']}, ${p['cost']})" for p in places)
        lines.append(f"- {area}: {options}")
    prompt = (
        f"Destination: {city}. Days: {days}. Budget per person for all days: ${budget_per_person}.\n"
        f"Interests: {', '.join(interests) if interests else 'a good mix'}.\n"
        f"Areas and their places:\n" + "\n".join(lines) + "\n\n"
        "Rules: one area per day; up to 2 places per day, both from that day's area; never the same place twice; "
        "include at least one meal on most days; keep the total within the budget if possible; follow the interests.\n"
        'Return JSON like {"days": [{"area": "exact area name", "places": ["exact place name", "exact place name"]}], '
        '"why": "one or two sentences on why this plan suits the interests"} with exactly '
        f"{days} days."
    )
    data = find_json(chat(PLAN_SYSTEM, prompt, max_tokens=1500))

    used = set()
    plan = []
    for day in (data.get("days") or [])[:days]:
        if not isinstance(day, dict):
            continue
        area = str(day.get("area", "")).strip()
        if area not in areas:
            area = next(iter(areas))   # an area the AI made up: fall back to the first real one
        names = {p["name"]: p for p in areas[area]}
        picks = []
        for name in day.get("places") or []:
            name = str(name).strip()
            if name in names and name not in used and len(picks) < 2:
                picks.append(name)
                used.add(name)
        plan.append({"area": area, "places": picks})
    if not plan:
        raise AIError("The AI couldn't make a plan this time. Please try again.", 502)
    while len(plan) < days:
        plan.append({"area": next(iter(areas)), "places": []})
    return {"days": plan, "why": clean_text(data.get("why"), 300)}


# ---------------------------------------------------------------------------
# 5. ASK A QUESTION
# ---------------------------------------------------------------------------

def ask(city, country, question, plan_summary=""):
    """A short, plain-text answer to a travel question about the destination."""
    system = (
        f"You are a friendly, careful travel assistant for a trip to {city}, {country}. "
        "Answer travel questions about this destination in under 120 words, in plain text without markdown. "
        "If you're not sure of something (prices, opening times, visas, safety), say so and suggest checking an official source. "
        "If the question isn't about travel, politely say you can only help with planning this trip."
    )
    user = question if not plan_summary else f"My current plan: {plan_summary}\n\nQuestion: {question}"
    return clean_text(chat(system, user, max_tokens=400, temperature=0.4), 1200)
````


## `reviews.py`

Stores and checks reviews: Supabase online, reviews.json on your computer.

````python
# reviews.py
# Visitor reviews: a star rating, a short review, an optional name and place.
#
# Every review waits for your approval before it appears on the site, so spam
# or rude posts never show up under your name.
#
# Where reviews are kept:
#   - Online: in a free Supabase database, so they survive Render restarts.
#     Set SUPABASE_URL and SUPABASE_SECRET_KEY (see README.md). The secret key
#     stays on the server; it is never sent to the browser.
#   - Without those settings (e.g. testing on your computer): in reviews.json
#     next to this file. To approve one there, change "approved": false to true.
#     Render wipes this file whenever the site restarts, so use Supabase online.

import json
import os
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import defaultdict, deque
from pathlib import Path

LOCAL_FILE = Path(__file__).parent / "reviews.json"
TABLE = "reviews"
NEW_PER_VISITOR_PER_HOUR = 3


class ReviewError(Exception):
    """Something the visitor should hear about. `status` is the web error code."""

    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def _supabase():
    url = os.environ.get("SUPABASE_URL", "").strip().rstrip("/")
    key = os.environ.get("SUPABASE_SECRET_KEY", "").strip()
    return (url, key) if url and key else (None, None)


def storage_name():
    return "supabase" if _supabase()[0] else "local file"


# ---------------------------------------------------------------------------
# 1. CHECKING A NEW REVIEW
# ---------------------------------------------------------------------------

_limit_lock = threading.Lock()
_recent = defaultdict(deque)


def check_limit(visitor):
    now = time.time()
    with _limit_lock:
        times = _recent[visitor]
        while times and now - times[0] > 3600:
            times.popleft()
        if len(times) >= NEW_PER_VISITOR_PER_HOUR:
            raise ReviewError("Thanks for all the feedback! Please try again in an hour.", 429)
        times.append(now)


def clean(body):
    """Check a review sent from the page and return the fields to store."""
    if str(body.get("website", "")).strip():
        # A hidden field people never see; bots fill it in
        raise ReviewError("Your review couldn't be sent.")
    try:
        rating = int(body.get("rating"))
    except (TypeError, ValueError):
        raise ReviewError("Please choose a rating from 1 to 5 stars.")
    if not 1 <= rating <= 5:
        raise ReviewError("Please choose a rating from 1 to 5 stars.")
    text = " ".join(str(body.get("text", "")).split())
    if not 10 <= len(text) <= 600:
        raise ReviewError("Please write between 10 and 600 characters.")
    if text.lower().count("http") > 1:
        raise ReviewError("Please leave out links.")
    name = " ".join(str(body.get("name", "")).split())[:40]
    place = " ".join(str(body.get("place", "")).split())[:60]
    return {"name": name, "rating": rating, "text": text, "place": place, "approved": False}


# ---------------------------------------------------------------------------
# 2. STORING AND READING
# ---------------------------------------------------------------------------

def _request(method, url, key, body=None, extra_headers=None):
    headers = {"apikey": key, "Content-Type": "application/json", "Accept": "application/json"}
    if key.startswith("eyJ"):
        # A legacy service_role key is a JWT and is also sent as a bearer token;
        # the new sb_secret_ keys go only in the apikey header
        headers["Authorization"] = f"Bearer {key}"
    headers.update(extra_headers or {})
    data = json.dumps(body).encode("utf-8") if body is not None else None
    request = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            raw = response.read().decode("utf-8")
            return json.loads(raw) if raw.strip() else None
    except urllib.error.HTTPError as e:
        if e.code in (401, 403):
            raise ReviewError("Reviews aren't set up correctly on this site yet.", 503) from e
        raise ReviewError("Reviews are unavailable right now. Please try again later.", 503) from e
    except OSError as e:
        raise ReviewError("Reviews are unavailable right now. Please try again later.", 503) from e


_file_lock = threading.Lock()


def _read_local():
    try:
        return json.loads(LOCAL_FILE.read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError):
        return []


def add(review):
    url, key = _supabase()
    if url:
        _request("POST", f"{url}/rest/v1/{TABLE}", key, review, {"Prefer": "return=minimal"})
    else:
        with _file_lock:
            saved = _read_local()
            saved.append({**review, "created_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())})
            LOCAL_FILE.write_text(json.dumps(saved, ensure_ascii=False, indent=2), encoding="utf-8")
    _cache["time"] = 0   # (an unapproved review changes nothing shown, but keep it simple)


_cache = {"time": 0, "reviews": []}


def approved(limit=100):
    """The approved reviews, newest first. Cached for a minute."""
    if time.time() - _cache["time"] < 60:
        return _cache["reviews"]
    url, key = _supabase()
    if url:
        query = urllib.parse.urlencode({
            "select": "name,rating,text,place,created_at",
            "approved": "eq.true",
            "order": "created_at.desc",
            "limit": str(limit),
        })
        rows = _request("GET", f"{url}/rest/v1/{TABLE}?{query}", key) or []
    else:
        rows = [r for r in _read_local() if r.get("approved") is True]
        rows.sort(key=lambda r: r.get("created_at", ""), reverse=True)
        rows = rows[:limit]
    reviews = [{
        "name": str(r.get("name") or "")[:40],
        "rating": int(r.get("rating") or 0),
        "text": str(r.get("text") or "")[:600],
        "place": str(r.get("place") or "")[:60],
        "date": str(r.get("created_at") or "")[:10],
    } for r in rows if 1 <= int(r.get("rating") or 0) <= 5]
    _cache.update(time=time.time(), reviews=reviews)
    return reviews
````


## `data.py`

Your own places (Pune and Goa).

````python
# data.py
# My hand-built dataset of places.
# Both the terminal planner (planner.py) and the website (server.py) read
# this file, so this is the one place to add or change cities.
#
# Structure:  city -> area -> list of places
# Each place is a dictionary with a name, a cost in US dollars, and a type
# ("food", "shopping" or "sightseeing"). Places can also have an "about"
# sentence, which the website shows in the itinerary.
#
# IMPORTANT: the prices below are PLACEHOLDERS (converted from rupees at
# about ₹85 = $1). Replace them with prices you have checked yourself, and
# add more places you actually know.

places = {
    "Pune": {
        "FC Road": [
            {"name": "Vaishali breakfast", "cost": 4, "type": "food"},
            {"name": "FC Road street shopping", "cost": 12, "type": "shopping"},
        ],
        "Old Pune": [
            # Checked myself on 2026-10-26: Indians pay ₹20–25, foreigners ₹250.
            # The site prices everything in dollars for visitors from anywhere,
            # so the cost uses the foreigner price (₹250, about $3).
            {"name": "Shaniwar Wada", "cost": 3, "type": "sightseeing",
             "about": "Peshwa-era fort palace. Entry: ₹20–25 for Indian citizens, ₹250 (about $3) for foreign visitors."},
            {"name": "Kasba Peth street food", "cost": 2, "type": "food"},
        ],
        "Koregaon Park": [
            {"name": "German Bakery breakfast", "cost": 6, "type": "food"},
            {"name": "Osho Teerth Park walk", "cost": 0, "type": "sightseeing"},
        ],
    },
    "Goa": {
        "North Goa": [
            {"name": "Baga Beach day", "cost": 0, "type": "sightseeing"},
            {"name": "Beach shack lunch", "cost": 7, "type": "food"},
            {"name": "Anjuna flea market", "cost": 18, "type": "shopping"},
        ],
        "South Goa": [
            {"name": "Palolem Beach day", "cost": 0, "type": "sightseeing"},
            {"name": "Colva seafood lunch", "cost": 8, "type": "food"},
        ],
    },
}

# Extra details the website shows in the itinerary: the country, and
# optional "Good to know" tips. Every city in `places` should have an entry.
# If you add a new city, also add its map position in website/globe.js
# (CITY_COORDS) so it gets a pin on the globe.
city_info = {
    "Pune": {"country": "India", "tips": []},
    "Goa": {"country": "India", "tips": []},
}
````


## `planner.py`

The terminal version of the planner.

````python
# planner.py
# AI Travel Planner - terminal version
#
# Two ways to use it:
#   1. "I know where I'm going"  -> pick a city, then plan each day
#   2. "I only know my budget"   -> the planner recommends cities that fit
#                                   the budget, then you plan each day
#
# After the plan is built, the budget optimizer checks the total. If the trip
# is over budget, it suggests which NON-food items to cut so it fits.
#
# Run it with:  python planner.py

from data import places   # the dataset: city -> area -> list of places

# How many places we assume (and ask for) per day. It is used both when the
# user plans a day and when we estimate a trip cost, so the two always agree.
PLACES_PER_DAY = 2


# ---------------------------------------------------------------------------
# 1. BUDGET FUNCTIONS
# ---------------------------------------------------------------------------

def money(amount):
    """Show dollars nicely: 12 -> "$12", 0.3 -> "$0.30"."""
    amount = round(amount, 2)
    if amount == int(amount):
        return f"${int(amount)}"
    return f"${amount:.2f}"


def calculate_total(trip):
    """Add up the cost of every item in the trip."""
    total = 0
    for item in trip:
        total = total + item["cost"]
    return round(total, 2)   # round away tiny errors like 18.299999999


def check_budget(total, budget):
    """Return a message saying whether the total fits the budget."""
    if total <= budget:
        return f"Within budget! You have {money(budget - total)} left."
    else:
        return f"Over budget by {money(total - budget)}."


# ---------------------------------------------------------------------------
# 2. OPTIMIZER (the part that "reasons" about tradeoffs)
# ---------------------------------------------------------------------------

def choose_cut(trip, gap):
    """Pick the next item to cut when the trip is `gap` dollars over budget.
    Returns None if nothing sensible is left to cut.

    Rules:
    - Never cut meals (food).
    - Never cut free items: removing them saves nothing.
    - If one item costs at least the gap, cut the CHEAPEST such item, so being
      $1 over doesn't cost you a $12 activity.
    - Otherwise cut the most expensive item, and look again next time."""
    cuttable = []
    for item in trip:
        if item["type"] != "food" and item["cost"] > 0:
            cuttable.append(item)
    if not cuttable:
        return None

    # Items that would close the whole gap on their own
    closes_gap = []
    for item in cuttable:
        if item["cost"] >= gap:
            closes_gap.append(item)

    if closes_gap:
        cheapest = closes_gap[0]
        for item in closes_gap:
            if item["cost"] < cheapest["cost"]:
                cheapest = item
        return cheapest

    priciest = cuttable[0]
    for item in cuttable:
        if item["cost"] > priciest["cost"]:
            priciest = item
    return priciest


def optimize(trip, budget):
    """Keep cutting items until the trip fits the budget.
    Returns two lists: what is left, and what was cut."""
    remaining = trip.copy()      # work on a copy so the original trip is safe
    cut = []
    while calculate_total(remaining) > budget:
        # Round to cents: computers store 18.30 - 18 as 0.3000000000000007,
        # which would make a $0.30 item look too small to close the gap
        gap = round(calculate_total(remaining) - budget, 2)
        item = choose_cut(remaining, gap)
        if item is None:         # only meals and free items left
            break                # without this, the loop would never end
        remaining.remove(item)
        cut.append(item)
    return remaining, cut


# ---------------------------------------------------------------------------
# 3. RECOMMENDATION FUNCTIONS (budget-only mode)
# ---------------------------------------------------------------------------

def estimate_trip_cost(city, days):
    """Rough cost of a trip: the average price of a place in this city,
    times places per day, times number of days.

    It is only an estimate. It leaves out hotels and travel because the
    dataset does not contain them yet."""
    all_costs = []
    for area in places[city]:
        for place in places[city][area]:
            all_costs.append(place["cost"])
    average = sum(all_costs) / len(all_costs)
    return average * PLACES_PER_DAY * days


def get_cost(pair):
    """Helper for sorting: a pair is (city, cost), so the cost is item 1."""
    return pair[1]


def recommend_cities(budget, days):
    """Return a list of (city, estimated_cost) for every city whose
    estimate fits inside the budget, cheapest first."""
    fits = []
    for city in places:
        cost = estimate_trip_cost(city, days)
        if cost <= budget:
            fits.append((city, cost))
    fits.sort(key=get_cost)   # sort the list by each pair's estimated cost
    return fits


# ---------------------------------------------------------------------------
# 4. INPUT HELPERS (so typing a wrong value does not crash the program)
# ---------------------------------------------------------------------------

def ask_whole_number(prompt, minimum=1):
    """Keep asking until the user types a whole number >= minimum."""
    while True:
        text = input(prompt).strip()
        if text.isdigit() and int(text) >= minimum:
            return int(text)
        print(f"  Please type a whole number, {minimum} or more.")


def choose_index(prompt, labels):
    """Show a numbered menu of labels. Return the 0-based position of the
    one the user picked."""
    for number, label in enumerate(labels, start=1):
        print(f"{number}. {label}")
    while True:
        choice = ask_whole_number(prompt)
        if choice <= len(labels):
            return choice - 1            # menu starts at 1, lists start at 0
        print(f"  Please pick a number from 1 to {len(labels)}.")


# ---------------------------------------------------------------------------
# 5. BUILDING THE TRIP
# ---------------------------------------------------------------------------

def plan_trip(city, days):
    """For each day: pick an area, then pick places in that area.
    Returns the trip as a list of dictionaries."""
    trip = []
    for day in range(1, days + 1):
        print(f"\n--- Day {day} in {city}: pick an area ---")
        areas = list(places[city])
        area = areas[choose_index("Area number: ", areas)]

        # Leave out places already picked on an earlier day, so nothing
        # ends up in the trip twice.
        already_picked = []
        for item in trip:
            already_picked.append(item["name"])
        available = []
        for place in places[city][area]:
            if place["name"] not in already_picked:
                available.append(place)

        if not available:
            print(f"You've already picked every place in {area}. Day {day} is a free day.")
            continue

        how_many = min(PLACES_PER_DAY, len(available))
        for _ in range(how_many):
            print(f"\nPlaces in {area}:")
            labels = []
            for place in available:
                labels.append(f"{place['name']} ({money(place['cost'])}, {place['type']})")
            index = choose_index("Place number: ", labels)
            chosen = available.pop(index)   # pop removes it so it can't be picked twice today
            entry = chosen.copy()           # copy so we never change the dataset itself
            entry["day"] = day              # remember which day it belongs to
            trip.append(entry)
    return trip


def show_trip(city, trip):
    """Print the whole itinerary."""
    print(f"\nYour {city} trip:")
    for item in trip:
        print(f"Day {item['day']}: {item['name']} ({item['type']}) - {money(item['cost'])}")


def show_optimizer_result(trip, budget):
    """Run the optimizer and print what it would cut."""
    remaining, cut = optimize(trip, budget)
    if not cut:
        print("\nOnly meals and free places are left, so there's nothing sensible to cut.")
        return
    print("\nTo fit your budget, I'd cut:")
    for item in cut:
        print(f"- Day {item['day']}: {item['name']} ({money(item['cost'])})")
    new_total = calculate_total(remaining)
    print(f"New total: {money(new_total)}")
    if new_total <= budget:
        print("That fits your budget!")
    else:
        print(f"Still over by {money(new_total - budget)}. Only meals and free places are left.")


# ---------------------------------------------------------------------------
# 6. MAIN PROGRAM
# ---------------------------------------------------------------------------

def main():
    print("=== AI Travel Planner ===\n")
    modes = ["I know where I'm going", "I only know my budget"]
    mode = choose_index("Mode: ", modes)
    cities = list(places)

    if mode == 0:
        # Mode 1: the user already has a destination
        print("\nPick a destination:")
        city = cities[choose_index("City number: ", cities)]
        days = ask_whole_number("How many days? ")
        budget = ask_whole_number("What's your total budget in $? ")
    else:
        # Mode 2: the user only has a budget, so we recommend cities
        budget = ask_whole_number("What's your total budget in $? ")
        days = ask_whole_number("How many days? ")
        fits = recommend_cities(budget, days)
        if not fits:
            print("\nSorry, none of my cities fit that budget yet. Try a bigger "
                  "budget or fewer days.")
            return
        print("\nCities that fit your budget (rough estimates):")
        labels = []
        for city_name, cost in fits:
            labels.append(f"{city_name} (about {money(round(cost))})")
        city = fits[choose_index("City number: ", labels)][0]

    # From here on, both modes work the same way
    trip = plan_trip(city, days)
    show_trip(city, trip)

    total = calculate_total(trip)
    print(f"\nTotal cost: {money(total)}")
    print(check_budget(total, budget))

    if total > budget:
        show_optimizer_result(trip, budget)


# This line means: only run main() when this file is run directly, not when
# another file imports it. It is a standard Python habit.
if __name__ == "__main__":
    main()
````


## `website/index.html`

The web page.

````html
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Driftwise: Free Travel Planner for Anywhere</title>
  <meta name="description" content="Plan a trip to any city, town or village in the world. Build each day, stay within your budget, and get a printable itinerary. Free, no sign-up.">
  <!-- Link previews (WhatsApp, Instagram, Discord, X, LinkedIn) -->
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="Driftwise">
  <meta property="og:title" content="Driftwise: Free Travel Planner for Anywhere">
  <meta property="og:description" content="Plan any trip day by day, stay within your budget, and get a printable itinerary. Every country, free, no sign-up.">
  <meta property="og:url" content="https://driftwise-23r5.onrender.com/">
  <meta name="twitter:card" content="summary">
  <meta name="twitter:title" content="Driftwise: Free Travel Planner for Anywhere">
  <meta name="twitter:description" content="Plan any trip day by day, stay within your budget, and get a printable itinerary. Every country, free, no sign-up.">
  <meta name="theme-color" content="#0b1116">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Geologica:wght,CRSV,SHRP@200..500,0,0..100&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="styles.css">
  <!-- analytics -->
</head>
<body>
  <header class="nav" id="top">
    <div class="container nav-inner">
      <a href="#top" class="logo" aria-label="Driftwise home">
        <span class="logo-mark" aria-hidden="true"></span>Driftwise
      </a>
      <button class="nav-toggle" aria-label="Toggle menu" aria-expanded="false" aria-controls="nav-links">
        <span></span><span></span>
      </button>
      <nav class="nav-links" id="nav-links">
        <a href="#planner">Planner</a>
        <a href="#how">How it works</a>
        <a href="#features">Features</a>
        <a href="/reviews">Reviews</a>
        <a href="#faq">FAQ</a>
        <a href="#planner" class="btn btn-small btn-primary">Plan a trip</a>
      </nav>
    </div>
  </header>

  <main>
    <!-- Hero: Stage posture. The head on the left, the point-cloud Earth on the right -->
    <section class="hero container">
      <div class="hero-copy">
        <h1>Your whole trip, planned in seconds.</h1>
        <p class="lead">Pick a city or a budget, and plan each day within it.</p>
        <div class="hero-actions">
          <a href="#planner" class="btn btn-primary">Start planning</a>
          <a href="#how" class="btn btn-line">See how it works</a>
        </div>
        <dl class="hero-figures ticks">
          <div><dt>Countries</dt><dd class="num">249</dd></div>
          <div><dt>States and regions</dt><dd class="num">3,581</dd></div>
          <div><dt>To use, no sign-up</dt><dd class="num">$0</dd></div>
        </dl>
      </div>

      <figure class="hero-visual">
        <div class="globe-wrap">
          <div class="globe" id="globe" role="img" aria-label="A 3D point cloud of the Earth with Driftwise destinations marked"></div>
        </div>
        <div class="globe-chips" id="globe-chips">
          <button type="button" data-city="Pune">Pune</button>
          <button type="button" data-city="Goa">Goa</button>
          <button type="button" data-city="Paris">Paris</button>
          <button type="button" data-city="Tokyo">Tokyo</button>
          <button type="button" data-city="New York City">New York</button>
          <button type="button" data-city="Honolulu">Hawaii</button>
          <button type="button" data-city="Dubai">Dubai</button>
          <button type="button" data-city="London">London</button>
          <button type="button" data-city="Bali">Bali</button>
          <button type="button" data-city="Sydney">Sydney</button>
        </div>
        <figcaption class="globe-hint">Drag to turn the globe, pick a place, or search anywhere on Earth below.</figcaption>
      </figure>
    </section>

    <!-- Planner: the product, as a workbench -->
    <section class="section container" id="planner">
      <div class="section-head reveal">
        <h2>Plan your trip</h2>
        <p class="section-sub">Type any city, town or village, browse every country and state, or start from your budget. Then build each day and the planner keeps you on track.</p>
      </div>

      <div class="planner reveal">
        <form class="planner-form" id="planner-form" onsubmit="return false">
          <fieldset class="field">
            <legend>How do you want to plan?</legend>
            <div class="segmented">
              <label><input type="radio" name="mode" value="city" checked><span>I know where I'm going</span></label>
              <label><input type="radio" name="mode" value="budget"><span>I only know my budget</span></label>
            </div>
          </fieldset>

          <div class="field-row">
            <div class="field">
              <label for="days">Days</label>
              <input type="number" id="days" name="days" min="1" value="2" inputmode="numeric">
            </div>
            <div class="field">
              <label for="travellers">Travellers</label>
              <input type="number" id="travellers" name="travellers" min="1" max="20" value="1" inputmode="numeric">
            </div>
            <div class="field">
              <label for="budget" title="Spending money for the whole group, in US dollars: entry tickets, meals and shopping">Budget ($)</label>
              <input type="number" id="budget" name="budget" min="0" step="10" value="300" inputmode="numeric" aria-describedby="budget-note">
            </div>
          </div>
          <p class="hint budget-note" id="budget-note">The budget covers entry tickets, meals and shopping. Hotels and travel to the destination aren't included.</p>

          <div class="field" id="city-field">
            <label for="city-search">Destination</label>
            <div class="search-row">
              <input type="text" id="city-search" placeholder="Any city, town or village" autocomplete="off" maxlength="80">
              <button type="button" class="btn btn-primary btn-small" id="city-go">Find places</button>
            </div>
            <p class="hint status-line" id="city-status" role="status"></p>
            <div class="city-picks" id="city-picks" aria-label="Cities you've loaded"></div>

            <div class="browse">
              <p class="field-label">Or browse every country</p>
              <select id="browse-country" aria-label="Country">
                <option value="">Choose a country…</option>
              </select>
              <select id="browse-state" aria-label="State, province or region" disabled>
                <option value="">Whole country</option>
              </select>
              <button type="button" class="btn btn-line btn-small btn-block" id="browse-go" disabled>Plan this place</button>
            </div>
          </div>

          <fieldset class="field ai-plan" id="ai-plan" hidden>
            <legend>Plan my days with AI</legend>
            <div class="interest-picks" id="interest-picks">
              <label><input type="checkbox" name="interest" value="food"><span>Food</span></label>
              <label><input type="checkbox" name="interest" value="history"><span>History</span></label>
              <label><input type="checkbox" name="interest" value="nature"><span>Nature</span></label>
              <label><input type="checkbox" name="interest" value="culture"><span>Culture</span></label>
              <label><input type="checkbox" name="interest" value="shopping"><span>Shopping</span></label>
              <label><input type="checkbox" name="interest" value="nightlife"><span>Nightlife</span></label>
              <label><input type="checkbox" name="interest" value="beaches"><span>Beaches</span></label>
              <label><input type="checkbox" name="interest" value="adventure"><span>Adventure</span></label>
            </div>
            <button type="button" class="btn btn-primary btn-small btn-block" id="ai-plan-go">Plan my days with AI</button>
            <p class="hint status-line" id="ai-plan-status" role="status"></p>
          </fieldset>

          <div class="field" id="recommend-field" hidden>
            <p class="field-label">Cities that fit your budget</p>
            <div class="recs" id="recommendations"></div>
            <button type="button" class="btn btn-line btn-small btn-block suggest-btn" id="suggest-btn">Suggest cities worldwide</button>
            <p class="hint status-line" id="suggest-status" role="status"></p>
          </div>
        </form>

        <div class="planner-output">
          <div id="days-list"></div>
          <div class="summary ticks" id="summary" aria-live="polite"></div>
          <section class="ask ticks" id="ask" hidden>
            <h3 class="ask-title" id="ask-title">Ask about this place</h3>
            <div class="search-row">
              <label class="sr-only" for="ask-input">Your question</label>
              <input type="text" id="ask-input" maxlength="300" placeholder="Is July a good time to visit?" autocomplete="off">
              <button type="button" class="btn btn-line btn-small" id="ask-go">Ask</button>
            </div>
            <p class="ask-answer" id="ask-answer" role="status"></p>
            <p class="hint">Answers come from an AI and can be wrong. Check prices, visas and opening times with an official source.</p>
          </section>
          <article class="itinerary ticks" id="itinerary" hidden></article>
        </div>
      </div>
      <p class="planner-note">Places, descriptions and tips for searched destinations come from <a href="https://en.wikivoyage.org" target="_blank" rel="noopener">Wikivoyage</a> and <a href="https://en.wikipedia.org" target="_blank" rel="noopener">Wikipedia</a> (free under <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener">CC BY-SA</a>), and maps, villages and restaurants from <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors</a>. Prices are in US dollars, converted from local prices or estimated, so check them before you go.</p>
    </section>

    <!-- How it works: three steps set across, parted by hairlines -->
    <section class="section container" id="how">
      <div class="section-head reveal">
        <h2>Three steps from idea to itinerary</h2>
      </div>
      <ol class="steps reveal">
        <li class="step">
          <span class="step-num num">01</span>
          <h3>Pick a city or a budget</h3>
          <p>Know where you're going? Choose it. Only know what you can spend? Get the cities that fit.</p>
        </li>
        <li class="step">
          <span class="step-num num">02</span>
          <h3>Build each day</h3>
          <p>Choose an area for every day, then pick up to two places to visit there.</p>
        </li>
        <li class="step">
          <span class="step-num num">03</span>
          <h3>Stay on budget</h3>
          <p>Watch the total as you go. If you overspend, the planner suggests what to cut.</p>
        </li>
      </ol>
    </section>

    <!-- Features: a ruled ledger, the title on the left and the line on the right -->
    <section class="section container" id="features">
      <div class="section-head reveal">
        <h2>Everything a good trip needs, in one plan</h2>
      </div>
      <ul class="features reveal">
        <li class="feature">
          <h3>Day-by-day itineraries</h3>
          <p>Plan one area a day so you spend your time exploring, not stuck in traffic between neighbourhoods.</p>
        </li>
        <li class="feature">
          <h3>Budget-aware</h3>
          <p>Your total updates with every pick, with a live check against what you can spend.</p>
        </li>
        <li class="feature">
          <h3>Only know your budget?</h3>
          <p>Tell it how much you have and for how long, and it recommends the cities that fit.</p>
        </li>
        <li class="feature">
          <h3>Local favourites</h3>
          <p>A mix of the landmarks worth the queue and the neighbourhood spots that make a trip memorable.</p>
        </li>
        <li class="feature">
          <h3>Smart budget cuts</h3>
          <p>Over budget? It suggests the smallest cut that gets you back on track, and never touches your meals.</p>
        </li>
        <li class="feature">
          <h3>Take it with you</h3>
          <p>Copy the full plan in one click and drop it into your notes, a chat, or an email to your travel group.</p>
        </li>
      </ul>
    </section>

    <!-- FAQ -->
    <section class="section container" id="faq">
      <div class="faq-layout">
        <div class="section-head reveal">
          <h2>Questions, answered</h2>
        </div>
        <div class="faq reveal">
          <details>
            <summary>How does Driftwise build an itinerary?</summary>
            <p>You choose a city, or give a budget and it recommends cities that fit. You pick up to two places a day and it adds everything up. If you go over budget, it suggests what to cut, starting with extras and never your meals.</p>
          </details>
          <details>
            <summary>Can I change the plan as I go?</summary>
            <p>Yes. Swap the area or places on any day and the total and budget check update straight away.</p>
          </details>
          <details>
            <summary>Are the prices exact?</summary>
            <p>No. Costs are estimates to help you compare options. Always check current prices before you book.</p>
          </details>
          <details>
            <summary>Does Driftwise book flights and hotels?</summary>
            <p>Not yet. Today it focuses on planning what you do each day. Booking is on the roadmap.</p>
          </details>
        </div>
      </div>
    </section>

    <!-- Close: back to the planner -->
    <section class="close" id="start">
      <div class="container close-inner reveal">
        <h2>Where to next?</h2>
        <div>
          <p>Pick any place on Earth and plan your days in a couple of minutes. It's free.</p>
          <a href="#planner" class="btn btn-primary">Start planning</a>
          <p class="close-code">Curious how it works? <a href="https://github.com/Mihir-0-byte/driftwise" target="_blank" rel="noopener">See the code on GitHub</a></p>
        </div>
      </div>
    </section>
  </main>

  <footer class="footer">
    <div class="container footer-inner">
      <a href="#top" class="logo"><span class="logo-mark" aria-hidden="true"></span>Driftwise</a>
      <nav class="footer-links" aria-label="Footer">
        <a href="#features">Features</a>
        <a href="#planner">Planner</a>
        <a href="/reviews">Reviews</a>
        <a href="#faq">FAQ</a>
        <a href="/privacy">Privacy</a>
        <a href="https://github.com/Mihir-0-byte/driftwise" target="_blank" rel="noopener">GitHub</a>
      </nav>
      <p class="footer-copy">© <span id="year"></span> Driftwise. Visits are counted anonymously with GoatCounter.</p>
    </div>
  </footer>

  <script src="https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js"></script>
  <script src="data.js"></script>
  <script src="globe.js"></script>
  <script src="script.js"></script>
</body>
</html>
````


## `website/script.js`

The planner, budget optimizer and itinerary in the browser.

````javascript
document.documentElement.classList.add("js");

// How many places a day. Same rule as PLACES_PER_DAY in planner.py: it is used
// both when building a day and when estimating a trip, so the two agree.
const PLACES_PER_DAY = 2;
const MAX_DAYS = 7;

// All prices are in US dollars. Whole amounts show as "$12"; anything with
// cents (like a ₹25 ticket, about $0.30) shows as "$0.30" so it doesn't look free.
// Count an action in GoatCounter (if it's switched on and not blocked by an
// ad blocker), so the dashboard shows how people actually use the planner
function track(name) {
  try {
    if (window.goatcounter && window.goatcounter.count) window.goatcounter.count({ path: name, title: name, event: true });
  } catch (err) {
    // counting must never break the planner
  }
}

function money(n) {
  const cents = Math.round(n * 100) / 100;
  return Number.isInteger(cents)
    ? "$" + cents.toLocaleString("en-US")
    : "$" + cents.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
const dayText = (n) => `${n} day${n === 1 ? "" : "s"}`;

// ---------------------------------------------------------------------------
// Budget logic (ported from planner.py)
// ---------------------------------------------------------------------------

function calculateTotal(items) {
  const total = items.reduce((sum, item) => sum + item.cost, 0);
  return Math.round(total * 100) / 100;   // to cents, no 18.299999999
}

function checkBudget(total, budget) {
  return total <= budget
    ? `Within budget! You have ${money(budget - total)} left.`
    : `Over budget by ${money(total - budget)}.`;
}

// Choose the next item to cut. Meals and free places are never cut (cutting
// a free place saves nothing). If one item covers the whole overspend, cut
// the cheapest such item, so being $1 over doesn't cost a $12 activity.
// Otherwise cut the priciest item and look again.
function pickCut(items, gap) {
  const cuttable = items.filter((item) => item.type !== "food" && item.cost > 0);
  if (!cuttable.length) return null;
  const closesGap = cuttable.filter((item) => item.cost >= gap);
  if (closesGap.length) return closesGap.reduce((min, item) => (item.cost < min.cost ? item : min));
  return cuttable.reduce((max, item) => (item.cost > max.cost ? item : max));
}

function optimize(items, budget) {
  const remaining = items.slice();
  const cut = [];
  while (calculateTotal(remaining) > budget) {
    // Round to cents: computers store 18.30 - 18 as 0.3000000000000007,
    // which would make a $0.30 item look too small to close the gap
    const gap = Math.round((calculateTotal(remaining) - budget) * 100) / 100;
    const item = pickCut(remaining, gap);
    if (!item) break; // only meals and free places left
    remaining.splice(remaining.indexOf(item), 1);
    cut.push(item);
  }
  return { remaining, cut };
}

// Rough trip cost: average place price x places per day x days.
// Leaves out hotels and travel, which the dataset doesn't have yet.
function estimateTripCost(city, days) {
  const costs = Object.values(PLACES[city]).flat().map((place) => place.cost);
  const average = costs.reduce((a, b) => a + b, 0) / costs.length;
  return average * PLACES_PER_DAY * days;
}

function recommendCities(budget, days) {
  return Object.keys(PLACES)
    .map((city) => [city, estimateTripCost(city, days) * state.travellers])
    .filter(([, cost]) => cost <= budget)
    .sort((a, b) => a[1] - b[1]);
}

// ---------------------------------------------------------------------------
// Planner state
// ---------------------------------------------------------------------------

const state = {
  mode: "city", // "city" = I know where I'm going, "budget" = I only know my budget
  city: Object.keys(PLACES)[0],
  days: 2,
  travellers: 1, // place costs are per person; totals and the budget are for the whole group
  budget: 300,
  plan: [], // one entry per day: { area, picks: [place names] }
  suggestions: [], // city ideas for budget mode: { city, country, cost_per_day, why }
  busy: false, // true while waiting for the server
};
let fits = []; // loaded cities that fit the budget: [city, estimated cost]
const tripsCounted = new Set(); // destinations already counted as a planned trip this visit

const areasOf = (city) => Object.keys(PLACES[city]);

function resizePlan() {
  while (state.plan.length < state.days) state.plan.push({ area: areasOf(state.city)[0], picks: [] });
  state.plan.length = state.days;
}

function resetPlan() {
  state.plan = [];
  resizePlan();
}

function tripItems() {
  const items = [];
  state.plan.forEach((day, i) => {
    day.picks.forEach((name) => {
      const place = PLACES[state.city][day.area].find((p) => p.name === name);
      if (place) items.push({ ...place, day: i + 1, area: day.area });
    });
  });
  return items;
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

const modeInputs = document.querySelectorAll('input[name="mode"]');
const citySearch = document.getElementById("city-search");
const cityGo = document.getElementById("city-go");
const cityStatus = document.getElementById("city-status");
const cityPicks = document.getElementById("city-picks");
const suggestBtn = document.getElementById("suggest-btn");
const suggestStatus = document.getElementById("suggest-status");
const daysInput = document.getElementById("days");
const travellersInput = document.getElementById("travellers");
const budgetInput = document.getElementById("budget");
const itineraryEl = document.getElementById("itinerary");
const cityField = document.getElementById("city-field");
const recField = document.getElementById("recommend-field");
const recList = document.getElementById("recommendations");
const daysList = document.getElementById("days-list");
const summary = document.getElementById("summary");

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

daysInput.max = MAX_DAYS;

// ---------------------------------------------------------------------------
// Talking to the server (server.py)
// ---------------------------------------------------------------------------

// Ideas shown under the search box: [name to search, label]
const TRY_PLACES = [
  ["Paris", "Paris"], ["Tokyo", "Tokyo"], ["New York City", "New York"], ["Honolulu", "Hawaii"],
  ["Rio de Janeiro", "Rio"], ["Cape Town", "Cape Town"], ["Rome", "Rome"], ["Bangkok", "Bangkok"],
  ["Kasol", "Kasol"], ["Sydney", "Sydney"],
];

const findLoadedCity = (name) => Object.keys(PLACES).find((city) => city.toLowerCase() === name.trim().toLowerCase());

async function postJSON(url, body) {
  let response;
  try {
    response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  } catch {
    throw new Error("Can't reach the planner server. Start it with \"python server.py\" and open http://localhost:5000.");
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || "Can't reach the planner server. Start it with \"python server.py\" and open http://localhost:5000.");
  }
  return data;
}

function setBusy(busy) {
  state.busy = busy;
  [cityGo, suggestBtn, citySearch].forEach((control) => (control.disabled = busy));
  recList.querySelectorAll("input").forEach((input) => (input.disabled = busy));
}

function setStatus(node, text, isError) {
  node.textContent = text;
  node.classList.toggle("error", Boolean(isError));
}

// Get places for a city (from memory, or from the travel guide) and return its name.
async function loadCity(query, statusNode) {
  const known = findLoadedCity(query);
  if (known) return known;

  setBusy(true);
  setStatus(statusNode, `Finding places in ${query.trim()}… this can take up to 20 seconds the first time.`);
  try {
    const data = await postJSON("/api/places", { city: query });
    PLACES[data.city] = data.areas;
    const usedAI = Boolean(data.tips_ai) || Object.values(data.areas).flat().some((p) => p.ai);
    CITY_INFO[data.city] = { country: data.country, tips: data.tips || [], source: data.source, ai: usedAI };
    if (window.driftGlobe) window.driftGlobe.addCity(data.city, data.lat, data.lon);
    const count = Object.values(data.areas).flat().length;
    setStatus(statusNode, `Found ${count} places in ${data.city}, ${data.country}.`);
    track(`place-searched: ${data.city}`);
    return data.city;
  } catch (err) {
    setStatus(statusNode, err.message, true);
    return null;
  } finally {
    setBusy(false);
  }
}

function chooseCity(city) {
  if (state.city !== city) {
    state.city = city;
    resetPlan();
  }
  update();
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function recOption(value, name, cost, note) {
  const label = el("label", "rec");
  const input = el("input");
  input.type = "radio";
  input.name = "rec";
  input.value = value;
  input.checked = value === state.city;
  input.disabled = state.busy;
  const body = el("span", "rec-body");
  const text = el("span", "rec-text");
  text.append(el("span", "rec-name", name));
  if (note) text.append(el("span", "rec-note", note));
  body.append(text, el("span", "rec-cost", `about ${money(cost)}`));
  label.append(input, body);
  return label;
}

function renderControls() {
  const budgetMode = state.mode === "budget";
  cityField.hidden = budgetMode;
  recField.hidden = !budgetMode;

  // Places already loaded, then ideas from around the world to try
  cityPicks.replaceChildren();
  const addPick = (city, label, extraClass) => {
    const pick = el("button", "city-pick" + extraClass + (city === state.city ? " active" : ""), label);
    pick.type = "button";
    pick.dataset.city = city;
    pick.disabled = state.busy;
    cityPicks.append(pick);
  };
  Object.keys(PLACES).forEach((city) => addPick(city, city, ""));
  const ideas = TRY_PLACES.filter(([city]) => !findLoadedCity(city));
  if (ideas.length) {
    cityPicks.append(el("span", "picks-label", "Try:"));
    ideas.forEach(([city, label]) => addPick(city, label, " idea"));
  }

  if (!budgetMode) return;

  // Loaded cities that fit, plus suggested cities that haven't been loaded yet
  recList.replaceChildren();
  fits.forEach(([city, cost]) => recList.append(recOption(city, city, cost)));
  const groupCost = (s) => s.cost_per_day * state.days * state.travellers;
  state.suggestions
    .filter((s) => !findLoadedCity(s.city) && groupCost(s) <= state.budget)
    .forEach((s) => recList.append(recOption(s.city, `${s.city}, ${s.country}`, groupCost(s), s.why)));

  if (!recList.children.length) {
    recList.append(el("p", "hint", `No city you've loaded fits ${money(state.budget)} for ${dayText(state.days)}${state.travellers > 1 ? ` and ${state.travellers} travellers` : ""}. Ask for ideas below.`));
  } else {
    recList.append(el("p", "hint", "Estimates cover places and meals only, not hotels or travel."));
  }
}

function renderDays() {
  daysList.replaceChildren();

  const head = el("div", "plan-head");
  head.append(
    el("h3", "plan-title", `Your ${state.city} trip`),
    el("p", "hint", `Pick an area for each day, then up to ${PLACES_PER_DAY} places in it.`)
  );
  daysList.append(head);

  state.plan.forEach((day, d) => {
    const card = el("section", "day-card");
    const dayHead = el("div", "day-head");
    const select = el("select", "area-select");
    select.dataset.day = d;
    select.setAttribute("aria-label", `Area for day ${d + 1}`);
    areasOf(state.city).forEach((area) => select.append(new Option(area, area)));
    select.value = day.area;
    dayHead.append(
      el("h4", "day-title", `Day ${d + 1}`),
      select,
      el("span", "day-count", `${day.picks.length}/${PLACES_PER_DAY} picked`)
    );

    const grid = el("div", "place-grid");
    PLACES[state.city][day.area].forEach((place) => {
      const pickedHere = day.picks.includes(place.name);
      const otherDay = state.plan.findIndex((other, i) => i !== d && other.picks.includes(place.name));
      const dayFull = !pickedHere && day.picks.length >= PLACES_PER_DAY;

      const button = el("button", "place");
      button.type = "button";
      button.dataset.day = d;
      button.dataset.name = place.name;
      button.setAttribute("aria-pressed", String(pickedHere));
      button.disabled = otherDay >= 0 || dayFull;

      const meta = el("span", "place-meta");
      // "≈" marks a price that is an estimate (a rough guess or the AI's), not the guide's own
      const price = place.cost ? (place.estimated || place.ai ? "≈ " : "") + money(place.cost) : "Free";
      meta.append(el("span", `tag tag-${place.type}`, place.type), el("span", null, price));
      button.append(el("span", "place-name", place.name), meta);
      if (otherDay >= 0) button.append(el("span", "place-note", `Already on Day ${otherDay + 1}`));
      grid.append(button);
    });

    card.append(dayHead, grid);
    daysList.append(card);
  });
}

function renderSummary() {
  summary.replaceChildren();

  const items = tripItems();
  if (!items.length) {
    summary.append(el("p", "hint", "Pick places for each day to see your total and budget check."));
    return;
  }

  const t = state.travellers;
  const total = calculateTotal(items) * t;
  const over = total > state.budget;

  const top = el("div", "summary-top");
  const totalBox = el("div");
  totalBox.append(el("p", "summary-label", t > 1 ? `Trip total for ${t} travellers` : "Trip total"), el("p", "summary-total", money(total)));
  if (t > 1) totalBox.append(el("p", "hint", `${money(total / t)} per person`));
  const budgetBox = el("div", "summary-right");
  budgetBox.append(el("p", "summary-label", "Budget"), el("p", "summary-budget", money(state.budget)));
  top.append(totalBox, budgetBox);

  const bar = el("div", "bar" + (over ? " over" : ""));
  const fill = el("span");
  fill.style.width = `${state.budget > 0 ? Math.min(total / state.budget, 1) * 100 : 100}%`;
  bar.append(fill);

  summary.append(
    top,
    bar,
    el("p", "status " + (over ? "over" : "ok"), checkBudget(total, state.budget)),
    // Say plainly what the total leaves out, so "within budget" isn't misread
    el("p", "hint", `This total covers places and meals only. Hotels and travel to ${state.city} aren't included.`)
  );

  if (over) {
    // Costs are per person, so compare them with each person's share of the budget
    const { remaining, cut } = optimize(items, state.budget / t);
    const box = el("div", "optimizer");
    if (!cut.length) {
      box.append(el("p", null, "Only meals and free places are left, so there's nothing sensible to cut. Try a bigger budget or fewer days."));
    } else {
      const newTotal = calculateTotal(remaining) * t;
      box.append(el("p", "optimizer-title", "To fit your budget, I'd cut:"));
      const list = el("ul");
      cut.forEach((item) => list.append(el("li", null, `Day ${item.day}: ${item.name} (${money(item.cost * t)}${t > 1 ? " for the group" : ""})`)));
      box.append(list);
      box.append(
        el(
          "p",
          "optimizer-result",
          newTotal <= state.budget
            ? `New total ${money(newTotal)}. That fits your budget!`
            : `New total ${money(newTotal)}, still over by ${money(newTotal - state.budget)}. Only meals are left to cut.`
        )
      );
      const apply = el("button", "btn btn-primary btn-small", "Apply these cuts");
      apply.type = "button";
      apply.addEventListener("click", () => {
        cut.forEach((item) => {
          const day = state.plan[item.day - 1];
          day.picks = day.picks.filter((name) => name !== item.name);
        });
        update();
      });
      box.append(apply);
    }
    summary.append(box);
  }
}

// ---------------------------------------------------------------------------
// Travel-agency style itinerary
// One plain object holds the whole itinerary, and it is drawn on the page
// and turned into copyable text from that same object, so the two match.
// ---------------------------------------------------------------------------

function durationText(days) {
  if (days === 1) return "1 Day (day trip)";
  const nights = days - 1;
  return `${nights} Night${nights === 1 ? "" : "s"} / ${days} Days`;
}

const namesOf = (items) => items.map((item) => item.name).join(", ");

function buildItinerary(items) {
  const city = state.city;
  const info = CITY_INFO[city] || { country: "", tips: [] };
  const t = state.travellers;
  const perPerson = calculateTotal(items);
  const total = perPerson * t;

  const days = state.plan.map((day, i) => {
    const isFirst = i === 0;
    const isLast = i === state.days - 1 && state.days > 1;
    const picks = items.filter((item) => item.day === i + 1);
    // Arrival and departure are said in the day's own sentences (intro, outro)
    const title = day.area;

    let intro;
    if (!picks.length) intro = `Day at leisure. Explore ${day.area} at your own pace.`;
    else if (isFirst) intro = `Arrive in ${city} and head to ${day.area}.`;
    else intro = `Spend the day in ${day.area}.`;

    return { title: `Day ${i + 1}: ${title}`, intro, places: picks, outro: isLast ? `Later, depart from ${city}.` : "" };
  });

  // Sightseeing first, then everything else, up to five highlights
  const highlights = items
    .slice()
    .sort((a, b) => (a.type === "sightseeing" ? 0 : 1) - (b.type === "sightseeing" ? 0 : 1))
    .slice(0, 5)
    .map((item) => item.name);

  const inclusions = [];
  const tickets = items.filter((item) => item.type === "sightseeing" && item.cost > 0);
  const meals = items.filter((item) => item.type === "food");
  const shopping = items.filter((item) => item.type === "shopping");
  const free = items.filter((item) => item.type !== "food" && item.cost === 0);
  if (tickets.length) inclusions.push(`Entry tickets: ${namesOf(tickets)}`);
  if (meals.length) inclusions.push(`Meals: ${namesOf(meals)}`);
  if (shopping.length) inclusions.push(`Shopping allowance: ${namesOf(shopping)}`);
  if (free.length) inclusions.push(`Free visits: ${namesOf(free)}`);

  const exclusions = [
    "Hotel stay",
    `Travel to and from ${city}`,
    "Local transport between places",
    "Personal expenses and anything not listed under inclusions",
  ];

  const notes = [
    "Prices are per-person estimates in US dollars and can change. Check them before you go.",
    "Opening days and times vary. Check each place before you visit.",
  ];
  if (info.ai) notes.push("Some descriptions, prices and tips were written by AI and may be wrong.");

  return {
    title: `${city} Tour Package`,
    place: info.country ? `${city}, ${info.country}` : city,
    duration: durationText(state.days),
    travellers: `${t} traveller${t === 1 ? "" : "s"}`,
    prepared: new Date().toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" }),
    highlights,
    days,
    inclusions,
    exclusions,
    perPerson,
    total,
    budgetLine: checkBudget(total, state.budget),
    tips: info.tips || [],
    notes,
    source: info.source || null, // { name, url } for cities from the travel guide
  };
}

function itineraryAsText(trip) {
  const lines = [
    trip.title.toUpperCase(),
    `${trip.place} | ${trip.duration} | ${trip.travellers}`,
    `Prepared on ${trip.prepared}`,
    "",
    "HIGHLIGHTS",
    ...trip.highlights.map((h) => `- ${h}`),
    "",
    "DAY-WISE ITINERARY",
  ];
  trip.days.forEach((day) => {
    lines.push("", day.title, day.intro);
    day.places.forEach((p) => lines.push(`- ${p.name}${p.about ? `: ${p.about}` : ""}`));
    if (day.outro) lines.push(day.outro);
  });
  lines.push("", "INCLUSIONS", ...trip.inclusions.map((x) => `- ${x}`));
  lines.push("", "EXCLUSIONS", ...trip.exclusions.map((x) => `- ${x}`));
  lines.push("", "COST OF PLACES AND MEALS", `Per person: ${money(trip.perPerson)}`, `Total for ${trip.travellers}: ${money(trip.total)}`, trip.budgetLine, "Hotels and travel are not included.");
  if (trip.tips.length) lines.push("", "GOOD TO KNOW", ...trip.tips.map((x) => `- ${x}`));
  lines.push("", "PLEASE NOTE", ...trip.notes.map((x) => `- ${x}`));
  if (trip.source) lines.push("", `Places, descriptions and tips: ${trip.source.name} (${trip.source.url})`);
  return lines.join("\n");
}

function listSection(title, entries, className) {
  const section = el("section", "it-section");
  section.append(el("h4", "it-heading", title));
  const list = el("ul", className);
  entries.forEach((entry) => list.append(el("li", null, entry)));
  section.append(list);
  return section;
}

function renderItinerary() {
  const items = tripItems();
  itineraryEl.hidden = !items.length;
  itineraryEl.replaceChildren();
  if (!items.length) return;

  const trip = buildItinerary(items);

  const header = el("header", "it-header");
  const titleWrap = el("div");
  titleWrap.append(el("h3", "it-title", trip.title));
  const facts = el("ul", "it-facts");
  [trip.place, trip.duration, trip.travellers].forEach((fact) => facts.append(el("li", null, fact)));
  titleWrap.append(facts, el("p", "it-prepared", `Prepared on ${trip.prepared}`));

  const actions = el("div", "it-actions no-print");
  const copy = el("button", "copy-btn", "Copy");
  copy.type = "button";
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(itineraryAsText(trip));
      copy.textContent = "Copied";
      track("itinerary-copied");
    } catch {
      copy.textContent = "Copy failed";
    }
    setTimeout(() => (copy.textContent = "Copy"), 1800);
  });
  const print = el("button", "copy-btn", "Print / Save PDF");
  print.type = "button";
  print.addEventListener("click", () => {
    track("itinerary-printed");
    window.print();
  });
  actions.append(copy, print);
  header.append(titleWrap, actions);
  itineraryEl.append(header);

  itineraryEl.append(listSection("Highlights", trip.highlights, "it-highlights"));

  const daySection = el("section", "it-section");
  daySection.append(el("h4", "it-heading", "Day-wise itinerary"));
  trip.days.forEach((day) => {
    const block = el("div", "it-day");
    block.append(el("h5", "it-day-title", day.title), el("p", "it-day-intro", day.intro));
    if (day.places.length) {
      const list = el("ul", "it-places");
      day.places.forEach((place) => {
        const li = el("li");
        li.append(el("strong", null, place.name));
        if (place.about) li.append(` ${place.about}`);
        list.append(li);
      });
      block.append(list);
    }
    if (day.outro) block.append(el("p", "it-day-intro", day.outro));
    daySection.append(block);
  });
  itineraryEl.append(daySection);

  const incEx = el("div", "it-columns");
  incEx.append(listSection("Inclusions", trip.inclusions, "it-list it-inc"), listSection("Exclusions", trip.exclusions, "it-list it-exc"));
  itineraryEl.append(incEx);

  const cost = el("section", "it-section it-cost");
  cost.append(el("h4", "it-heading", "Cost of places and meals"));
  const table = el("dl", "it-cost-table");
  [
    ["Per person", money(trip.perPerson)],
    [`Total for ${trip.travellers}`, money(trip.total)],
  ].forEach(([label, value]) => table.append(el("dt", null, label), el("dd", null, value)));
  cost.append(table, el("p", "it-budget-line", trip.budgetLine), el("p", "hint", "Hotels and travel are not included."));
  itineraryEl.append(cost);

  if (trip.tips.length) itineraryEl.append(listSection("Good to know", trip.tips, "it-list"));
  itineraryEl.append(listSection("Please note", trip.notes, "it-list it-notes"));

  if (trip.source) {
    const credit = el("p", "it-source", "Places, descriptions and tips: ");
    const link = el("a", null, trip.source.name);
    link.href = trip.source.url;
    link.target = "_blank";
    link.rel = "noopener";
    credit.append(link);
    itineraryEl.append(credit);
  }
}

// Globe and hero chips follow the chosen city
const globeChipList = document.getElementById("globe-chips");
let globeCity = null;

function syncGlobe() {
  // Searched cities get a chip under the globe too
  Object.keys(PLACES).forEach((city) => {
    if ([...globeChipList.children].some((chip) => chip.dataset.city === city)) return;
    const chip = el("button", null, city);
    chip.type = "button";
    chip.dataset.city = city;
    globeChipList.append(chip);
  });
  globeChipList.querySelectorAll("button").forEach((chip) => {
    const active = chip.dataset.city === state.city;
    chip.classList.toggle("active", active);
    chip.setAttribute("aria-pressed", String(active));
  });
  if (globeCity !== state.city && window.driftGlobe) window.driftGlobe.focus(state.city);
  globeCity = state.city;
}

function update() {
  if (state.mode === "budget") fits = recommendCities(state.budget, state.days);
  renderControls();
  renderDays();
  renderSummary();
  renderItinerary();
  renderAsk();
  syncGlobe();
}

// ---------------------------------------------------------------------------
// The AI features (shown only when the server has an AI key)
// ---------------------------------------------------------------------------

const aiPlan = document.getElementById("ai-plan");
const aiPlanGo = document.getElementById("ai-plan-go");
const aiPlanStatus = document.getElementById("ai-plan-status");
const askBox = document.getElementById("ask");
const askTitle = document.getElementById("ask-title");
const askInput = document.getElementById("ask-input");
const askGo = document.getElementById("ask-go");
const askAnswer = document.getElementById("ask-answer");
let aiOn = false;
let askCity = null;

function renderAsk() {
  askBox.hidden = !aiOn;
  askTitle.textContent = `Ask about ${state.city}`;
  if (askCity !== state.city) {
    askAnswer.textContent = "";   // a new place: clear the last answer
    askCity = state.city;
  }
}

function planSummary() {
  return state.plan
    .map((day, i) => `Day ${i + 1} in ${day.area}: ${day.picks.join(", ") || "nothing yet"}`)
    .join("; ");
}

async function planWithAI() {
  if (state.busy) return;
  const interests = [...document.querySelectorAll('input[name="interest"]:checked')].map((box) => box.value);
  aiPlanGo.disabled = true;
  setStatus(aiPlanStatus, `Planning ${dayText(state.days)} in ${state.city}… this can take up to 30 seconds.`);
  try {
    const data = await postJSON("/api/autoplan", {
      city: state.city,
      days: state.days,
      budget_per_person: Math.floor((state.budget / state.travellers) * 100) / 100,
      interests,
      areas: PLACES[state.city],
    });
    state.plan = data.days.map((day) => {
      const known = (PLACES[state.city][day.area] || []).map((p) => p.name);
      return { area: day.area, picks: day.places.filter((name) => known.includes(name)).slice(0, PLACES_PER_DAY) };
    });
    resizePlan();
    update();
    setStatus(aiPlanStatus, data.why ? `Done. ${data.why}` : "Done. Change any day you like.");
    track("ai-plan-made");
  } catch (err) {
    setStatus(aiPlanStatus, err.message, true);
  } finally {
    aiPlanGo.disabled = false;
  }
}

async function askAI() {
  const question = askInput.value.trim();
  if (question.length < 3 || askGo.disabled) return;
  askGo.disabled = true;
  askAnswer.classList.remove("error");
  askAnswer.textContent = "Thinking…";
  try {
    const info = CITY_INFO[state.city] || {};
    const data = await postJSON("/api/ask", { city: state.city, country: info.country || "", question, plan: planSummary() });
    askAnswer.textContent = data.answer;
    track("ai-question-asked");
  } catch (err) {
    askAnswer.textContent = err.message;
    askAnswer.classList.add("error");
  } finally {
    askGo.disabled = false;
  }
}

aiPlanGo.addEventListener("click", planWithAI);
askGo.addEventListener("click", askAI);
askInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    askAI();
  }
});

fetch("/api/status")
  .then((response) => response.json())
  .then((data) => {
    aiOn = Boolean(data.ai);
    aiPlan.hidden = !aiOn;
    renderAsk();
  })
  .catch(() => {});

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

modeInputs.forEach((input) =>
  input.addEventListener("change", () => {
    state.mode = input.value;
    update();
  })
);

async function searchCity() {
  const query = citySearch.value.trim();
  if (!query || state.busy) return;
  const city = await loadCity(query, cityStatus);
  if (!city) return;
  citySearch.value = "";
  chooseCity(city);
}

cityGo.addEventListener("click", searchCity);
citySearch.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    searchCity();
  }
});

cityPicks.addEventListener("click", (event) => {
  const pick = event.target.closest(".city-pick");
  if (pick) openPlace(pick.dataset.city, false);
});

recList.addEventListener("change", async (event) => {
  if (event.target.name !== "rec") return;
  const city = await loadCity(event.target.value, suggestStatus);
  if (city) chooseCity(city);
  else update(); // put the selection back on the current city
});

suggestBtn.addEventListener("click", async () => {
  if (state.busy) return;
  setBusy(true);
  setStatus(suggestStatus, "Finding cities that fit your budget…");
  try {
    const perPerson = Math.floor(state.budget / state.travellers);
    const data = await postJSON("/api/recommend", { budget: perPerson, days: state.days });
    state.suggestions = data.cities;
    track("budget-ideas-shown");
    setStatus(
      suggestStatus,
      data.cities.length ? `${data.cities.length} ideas added. Pick one to load its places.` : "None of the popular cities fit that budget. Try a bigger budget or fewer days, or search any city above."
    );
  } catch (err) {
    setStatus(suggestStatus, err.message, true);
  } finally {
    setBusy(false);
    update();
  }
});

daysInput.addEventListener("input", () => {
  const days = Number(daysInput.value);
  if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS) return;
  state.days = days;
  resizePlan();
  update();
});
daysInput.addEventListener("blur", () => (daysInput.value = state.days));

travellersInput.addEventListener("input", () => {
  const travellers = Number(travellersInput.value);
  if (!Number.isInteger(travellers) || travellers < 1 || travellers > 20) return;
  state.travellers = travellers;
  update();
});
travellersInput.addEventListener("blur", () => (travellersInput.value = state.travellers));

budgetInput.addEventListener("input", () => {
  const budget = Number(budgetInput.value);
  if (budgetInput.value === "" || !Number.isFinite(budget) || budget < 0) return;
  state.budget = budget;
  update();
});
budgetInput.addEventListener("blur", () => (budgetInput.value = state.budget));

// Re-rendering replaces the day cards, so put focus back where it was.
function refocus(selector) {
  const target = daysList.querySelector(selector);
  if (target) target.focus();
}

daysList.addEventListener("click", (event) => {
  const button = event.target.closest(".place");
  if (!button || button.disabled) return;
  const d = Number(button.dataset.day);
  const name = button.dataset.name;
  const day = state.plan[d];
  day.picks = day.picks.includes(name) ? day.picks.filter((n) => n !== name) : day.picks.concat(name);
  // The first place picked for a destination counts as a trip being planned
  if (!tripsCounted.has(state.city) && tripItems().length) {
    tripsCounted.add(state.city);
    track(`trip-planned: ${state.city}`);
  }
  update();
  refocus(`.place[data-day="${d}"][data-name="${CSS.escape(name)}"]`);
});

daysList.addEventListener("change", (event) => {
  if (!event.target.matches(".area-select")) return;
  const d = Number(event.target.dataset.day);
  state.plan[d] = { area: event.target.value, picks: [] };
  update();
  refocus(`.area-select[data-day="${d}"]`);
});

// Open a place in the planner, fetching its places first if needed
async function openPlace(name, scrollToPlanner) {
  if (state.busy) return;
  state.mode = "city";
  document.querySelector('input[name="mode"][value="city"]').checked = true;
  update();
  if (scrollToPlanner) document.getElementById("planner").scrollIntoView({ behavior: "smooth" });
  const city = findLoadedCity(name) || (await loadCity(name, cityStatus));
  if (city) chooseCity(city);
}

globeChipList.addEventListener("click", (event) => {
  const chip = event.target.closest("button");
  if (chip) openPlace(chip.dataset.city, true);
});

// "Browse every country": every country and its states, provinces or regions
const browseCountry = document.getElementById("browse-country");
const browseState = document.getElementById("browse-state");
const browseGo = document.getElementById("browse-go");
let countries = [];

fetch("/countries.json")
  .then((response) => response.json())
  .then((list) => {
    countries = list;
    list.forEach((country) => browseCountry.append(new Option(country.name, country.code)));
  })
  .catch(() => {
    browseCountry.options[0].textContent = "Country list unavailable";
  });

browseCountry.addEventListener("change", () => {
  const country = countries.find((c) => c.code === browseCountry.value);
  browseState.replaceChildren(new Option(country ? "Whole country" : "Choose a country first", ""));
  if (country) country.states.forEach((state) => browseState.append(new Option(state, state)));
  browseState.disabled = !country || !country.states.length;
  browseGo.disabled = !country;
});

browseGo.addEventListener("click", () => {
  const country = countries.find((c) => c.code === browseCountry.value);
  if (!country) return;
  openPlace(browseState.value ? `${browseState.value}, ${country.name}` : country.name, false);
});

resetPlan();
update();

// Mobile nav
const navToggle = document.querySelector(".nav-toggle");
const navLinks = document.getElementById("nav-links");

navToggle.addEventListener("click", () => {
  const open = navLinks.classList.toggle("open");
  navToggle.setAttribute("aria-expanded", String(open));
});

navLinks.addEventListener("click", (event) => {
  if (event.target.closest("a")) {
    navLinks.classList.remove("open");
    navToggle.setAttribute("aria-expanded", "false");
  }
});

// Scroll reveal
const revealEls = document.querySelectorAll(".reveal");
if ("IntersectionObserver" in window) {
  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add("in");
          observer.unobserve(entry.target);
        }
      });
    },
    { threshold: 0.12 }
  );
  revealEls.forEach((node) => observer.observe(node));
} else {
  revealEls.forEach((node) => node.classList.add("in"));
}

document.getElementById("year").textContent = new Date().getFullYear();
````


## `website/reviews.html`

The reviews page.

````html
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Reviews: Driftwise</title>
  <meta name="description" content="What travellers say about Driftwise, the free travel planner, and a place to leave your own review.">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="Driftwise">
  <meta property="og:title" content="Driftwise reviews">
  <meta property="og:description" content="What travellers say about Driftwise, the free travel planner.">
  <meta name="theme-color" content="#0b1116">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Geologica:wght,CRSV,SHRP@200..500,0,0..100&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="styles.css">
  <!-- analytics -->
</head>
<body>
  <header class="nav" id="top">
    <div class="container nav-inner">
      <a href="/" class="logo" aria-label="Driftwise home">
        <span class="logo-mark" aria-hidden="true"></span>Driftwise
      </a>
      <button class="nav-toggle" aria-label="Toggle menu" aria-expanded="false" aria-controls="nav-links">
        <span></span><span></span>
      </button>
      <nav class="nav-links" id="nav-links">
        <a href="/#planner">Planner</a>
        <a href="/#how">How it works</a>
        <a href="/reviews" aria-current="page">Reviews</a>
        <a href="/#faq">FAQ</a>
        <a href="/#planner" class="btn btn-small btn-primary">Plan a trip</a>
      </nav>
    </div>
  </header>

  <main>
    <section class="section container reviews-section">
      <div class="reviews-layout">
        <div class="reviews-head">
          <h1>What travellers say</h1>
          <div class="reviews-score" id="reviews-score" hidden>
            <p class="num reviews-average" id="reviews-average"></p>
            <p class="reviews-count" id="reviews-count"></p>
          </div>
          <a href="#write" class="btn btn-line">Write a review</a>
        </div>

        <div class="reviews-list" id="reviews-list" aria-live="polite">
          <p class="hint">Loading reviews…</p>
        </div>
      </div>
    </section>

    <section class="section container" id="write">
      <div class="review-form-layout">
        <div class="section-head">
          <h2>Leave a review</h2>
          <p class="section-sub">Planned a trip with Driftwise? Say how it went. Reviews appear once they're approved, usually within a day.</p>
        </div>

        <form class="review-form" id="review-form" novalidate>
          <fieldset class="field">
            <legend>Your rating</legend>
            <div class="star-picks">
              <label><input type="radio" name="rating" value="1"><span>1 star</span></label>
              <label><input type="radio" name="rating" value="2"><span>2 stars</span></label>
              <label><input type="radio" name="rating" value="3"><span>3 stars</span></label>
              <label><input type="radio" name="rating" value="4"><span>4 stars</span></label>
              <label><input type="radio" name="rating" value="5"><span>5 stars</span></label>
            </div>
          </fieldset>

          <div class="field">
            <label for="review-text">Your review</label>
            <textarea id="review-text" name="text" rows="5" maxlength="600" placeholder="What did you plan, and what worked or didn't?"></textarea>
          </div>

          <div class="field-pair">
            <div class="field">
              <label for="review-name">Your name (optional)</label>
              <input type="text" id="review-name" name="name" maxlength="40" autocomplete="given-name">
            </div>
            <div class="field">
              <label for="review-place">Where you planned (optional)</label>
              <input type="text" id="review-place" name="place" maxlength="60" placeholder="Goa">
            </div>
          </div>

          <!-- Left empty by people; bots fill it in -->
          <div class="trap" aria-hidden="true">
            <label for="review-website">Leave this empty</label>
            <input type="text" id="review-website" name="website" tabindex="-1" autocomplete="off">
          </div>

          <button type="submit" class="btn btn-primary" id="review-send">Send review</button>
          <p class="hint status-line" id="review-status" role="status"></p>
          <p class="hint">Please don't include personal details like phone numbers. Reviews are public once approved. See <a href="/privacy">Privacy</a>.</p>
        </form>
      </div>
    </section>
  </main>

  <footer class="footer">
    <div class="container footer-inner">
      <a href="/" class="logo"><span class="logo-mark" aria-hidden="true"></span>Driftwise</a>
      <nav class="footer-links" aria-label="Footer">
        <a href="/#planner">Planner</a>
        <a href="/reviews">Reviews</a>
        <a href="/#faq">FAQ</a>
        <a href="/privacy">Privacy</a>
        <a href="https://github.com/Mihir-0-byte/driftwise" target="_blank" rel="noopener">GitHub</a>
      </nav>
      <p class="footer-copy">© <span id="year"></span> Driftwise. Visits are counted anonymously with GoatCounter.</p>
    </div>
  </footer>

  <script src="reviews.js"></script>
</body>
</html>
````


## `website/reviews.js`

Shows approved reviews and sends new ones.

````javascript
// reviews.js: the reviews page. Shows approved reviews and sends new ones.
document.documentElement.classList.add("js");

const list = document.getElementById("reviews-list");
const score = document.getElementById("reviews-score");
const average = document.getElementById("reviews-average");
const count = document.getElementById("reviews-count");
const form = document.getElementById("review-form");
const sendButton = document.getElementById("review-send");
const status = document.getElementById("review-status");

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// Count an action in GoatCounter, if it's switched on and not blocked
function track(name) {
  try {
    if (window.goatcounter && window.goatcounter.count) window.goatcounter.count({ path: name, title: name, event: true });
  } catch (err) {
    // counting must never break the page
  }
}

function stars(rating) {
  const box = el("p", "stars");
  box.setAttribute("aria-label", `${rating} out of 5 stars`);
  for (let i = 1; i <= 5; i++) {
    const star = el("span", i <= rating ? "star on" : "star", "★");
    star.setAttribute("aria-hidden", "true");
    box.append(star);
  }
  return box;
}

function formatDate(iso) {
  const date = new Date(iso + "T00:00:00Z");
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
}

async function loadReviews() {
  try {
    const response = await fetch("/api/reviews");
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Reviews couldn't be loaded.");
    list.replaceChildren();
    if (!data.reviews.length) {
      list.append(el("p", "reviews-empty", "No reviews yet. Plan a trip and be the first to say how it went."));
      return;
    }
    score.hidden = false;
    average.textContent = `${data.average.toFixed(1)} / 5`;
    count.textContent = `from ${data.count} review${data.count === 1 ? "" : "s"}`;
    data.reviews.forEach((review) => {
      const item = el("article", "review");
      item.append(stars(review.rating), el("p", "review-text", review.text));
      const by = el("p", "review-by");
      const who = review.name || "A traveller";
      by.textContent = review.place ? `${who}, planned ${review.place}` : who;
      const when = formatDate(review.date);
      if (when) {
        const time = el("time", "review-date", when);
        time.dateTime = review.date;
        item.append(by, time);
      } else {
        item.append(by);
      }
      list.append(item);
    });
  } catch (err) {
    list.replaceChildren(el("p", "hint", err.message || "Reviews couldn't be loaded. Please try again later."));
  }
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const rating = form.querySelector('input[name="rating"]:checked');
  const text = form.text.value.trim();
  status.classList.remove("error");
  if (!rating) return showError("Please choose a rating from 1 to 5 stars.");
  if (text.length < 10) return showError("Please write at least 10 characters.");

  sendButton.disabled = true;
  status.textContent = "Sending…";
  try {
    const response = await fetch("/api/reviews", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        rating: Number(rating.value),
        text,
        name: form.name.value.trim(),
        place: form.place.value.trim(),
        website: form.website.value,
      }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Your review couldn't be sent. Please try again.");
    form.reset();
    status.textContent = "Thank you! Your review will appear here once it's approved.";
    track("review-sent");
  } catch (err) {
    showError(err.message);
  } finally {
    sendButton.disabled = false;
  }
});

function showError(message) {
  status.textContent = message;
  status.classList.add("error");
}

// Mobile nav
const navToggle = document.querySelector(".nav-toggle");
const navLinks = document.getElementById("nav-links");
navToggle.addEventListener("click", () => {
  const open = navLinks.classList.toggle("open");
  navToggle.setAttribute("aria-expanded", String(open));
});

document.getElementById("year").textContent = new Date().getFullYear();
loadReviews();
````


## `website/privacy.html`

The privacy page.

````html
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Privacy: Driftwise</title>
  <meta name="description" content="What Driftwise collects, what it doesn't, and who else receives data when you use it.">
  <meta name="theme-color" content="#0b1116">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Geologica:wght,CRSV,SHRP@200..500,0,0..100&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="styles.css">
  <!-- analytics -->
</head>
<body>
  <header class="nav" id="top">
    <div class="container nav-inner">
      <a href="/" class="logo" aria-label="Driftwise home">
        <span class="logo-mark" aria-hidden="true"></span>Driftwise
      </a>
      <button class="nav-toggle" aria-label="Toggle menu" aria-expanded="false" aria-controls="nav-links">
        <span></span><span></span>
      </button>
      <nav class="nav-links" id="nav-links">
        <a href="/#planner">Planner</a>
        <a href="/#how">How it works</a>
        <a href="/reviews">Reviews</a>
        <a href="/#faq">FAQ</a>
        <a href="/#planner" class="btn btn-small btn-primary">Plan a trip</a>
      </nav>
    </div>
  </header>

  <main>
    <article class="section container prose">
      <h1>Privacy</h1>
      <p class="lead">Driftwise has no accounts, no ads, and sets no cookies of its own. It doesn't sell or share data for advertising.</p>
      <p class="hint">Last updated 12 December 2026.</p>

      <h2>Visit counts</h2>
      <p>We count visits with GoatCounter to see how many people use the site and which features they use, like how many trips are planned. GoatCounter keeps totals: the pages visited, the site a visitor came from, the browser, the country and the screen size. According to GoatCounter, it doesn't store IP addresses or anything that identifies a person.</p>

      <h2>Places you search</h2>
      <p>When you search a place, our server asks Wikivoyage, Wikipedia and OpenStreetMap for places there. They receive the place name, not who searched. The places found are saved so the next search for the same place is quicker; who searched is not saved.</p>

      <h2>The AI features</h2>
      <p>When you use "Plan my days with AI" or ask a question, the destination, your plan and your question are sent to NVIDIA's AI service to write the answer. Please don't type personal details into questions.</p>

      <h2>Reviews</h2>
      <p>A review keeps its rating, its text, and the name and place you choose to add. Reviews are stored in a Supabase database and shown publicly once approved. We may decline or remove any review. To have yours removed, <a href="https://github.com/Mihir-0-byte/driftwise/issues" target="_blank" rel="noopener">open an issue on GitHub</a> with the text of the review.</p>

      <h2>Limits that use your IP address</h2>
      <p>To stop the AI and the reviews being misused, the server remembers your IP address in its memory for up to an hour, to count how often it's used. It isn't written to a file, and it's forgotten when the server restarts.</p>

      <h2>Other services the page loads</h2>
      <p>Like most websites, using Driftwise means some services receive your IP address in the normal course of sending you files: Render, which hosts the site and keeps standard request logs; Google Fonts, for the typeface; cdnjs, for the 3D library; and jsDelivr, for the map of the Earth behind the globe. Each has its own privacy policy.</p>

      <h2>Questions</h2>
      <p>Ask anything about this page by <a href="https://github.com/Mihir-0-byte/driftwise/issues" target="_blank" rel="noopener">opening an issue on GitHub</a>.</p>
    </article>
  </main>

  <footer class="footer">
    <div class="container footer-inner">
      <a href="/" class="logo"><span class="logo-mark" aria-hidden="true"></span>Driftwise</a>
      <nav class="footer-links" aria-label="Footer">
        <a href="/#planner">Planner</a>
        <a href="/reviews">Reviews</a>
        <a href="/privacy" aria-current="page">Privacy</a>
        <a href="https://github.com/Mihir-0-byte/driftwise" target="_blank" rel="noopener">GitHub</a>
      </nav>
      <p class="footer-copy">© <span id="year"></span> Driftwise</p>
    </div>
  </footer>

  <script>
    document.getElementById("year").textContent = new Date().getFullYear();
    const toggle = document.querySelector(".nav-toggle");
    const links = document.getElementById("nav-links");
    toggle.addEventListener("click", () => {
      const open = links.classList.toggle("open");
      toggle.setAttribute("aria-expanded", String(open));
    });
  </script>
</body>
</html>
````


## `website/globe.js`

The 3D point-cloud Earth.

````javascript
// Interactive 3D globe for the hero, drawn as a point cloud of the Earth:
// tens of thousands of points sampled from a map of the planet, land bright
// and sea faint, with a sweep of light that passes through every few seconds.
// Destinations are lime points; the chosen one carries a callout with its
// real coordinates that follows it as the globe turns.
//
// Exposes window.driftGlobe.focus(cityKey) and window.driftGlobe.addCity(cityKey, lat, lon).
// If three.js or WebGL is unavailable, the CSS fallback in styles.css stays visible.
(function () {
  const mount = document.getElementById("globe");
  if (!mount || !window.THREE) return;

  const CITY_COORDS = {
    Pune: { lat: 18.52, lon: 73.86 },
    Goa: { lat: 15.3, lon: 74.12 },
    // Popular destinations shown as quick picks (their places load when clicked)
    Paris: { lat: 48.857, lon: 2.352 },
    Tokyo: { lat: 35.676, lon: 139.65 },
    "New York City": { lat: 40.713, lon: -74.006 },
    Honolulu: { lat: 21.307, lon: -157.858 },
    Dubai: { lat: 25.205, lon: 55.271 },
    London: { lat: 51.507, lon: -0.128 },
    Bali: { lat: -8.41, lon: 115.189 },
    Sydney: { lat: -33.869, lon: 151.209 },
    "Rio de Janeiro": { lat: -22.907, lon: -43.173 },
    "Cape Town": { lat: -33.925, lon: 18.424 },
    Rome: { lat: 41.903, lon: 12.496 },
    Bangkok: { lat: 13.756, lon: 100.502 },
  };
  // Only used to tell land from sea; the map itself is never shown.
  const EARTH_MAP = "https://cdn.jsdelivr.net/gh/mrdoob/three.js@r128/examples/textures/planets/earth_atmos_2048.jpg";

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  } catch (err) {
    return;
  }

  // Colours come from the design tokens in styles.css (--point-lo, --point-mid,
  // --point-hi, --color-accent), read back through a 1px canvas so the page's
  // palette lives in one place.
  function tokenColour(name) {
    const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    const pixel = document.createElement("canvas").getContext("2d");
    pixel.fillStyle = value || "gray";
    pixel.fillRect(0, 0, 1, 1);
    const [r, g, b] = pixel.getImageData(0, 0, 1, 1).data;
    return new THREE.Color(r / 255, g / 255, b / 255);
  }
  const COLOURS = {
    lo: tokenColour("--point-lo"),
    mid: tokenColour("--point-mid"),
    hi: tokenColour("--point-hi"),
    found: tokenColour("--color-accent"),
  };

  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  mount.appendChild(renderer.domElement);
  renderer.domElement.setAttribute("aria-hidden", "true");
  mount.classList.add("is-live");

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 100);
  camera.position.z = 3.6;

  const globe = new THREE.Group();
  scene.add(globe);

  function toVector(lat, lon, radius) {
    const phi = ((90 - lat) * Math.PI) / 180;
    const theta = ((lon + 180) * Math.PI) / 180;
    return new THREE.Vector3(
      -radius * Math.sin(phi) * Math.cos(theta),
      radius * Math.cos(phi),
      radius * Math.sin(phi) * Math.sin(theta)
    );
  }

  // ---------------------------------------------------------------------------
  // The point cloud
  // ---------------------------------------------------------------------------

  const small = window.matchMedia("(max-width: 720px)").matches;
  const CANDIDATES = small ? 60000 : 120000; // evenly spread over the sphere

  const pointMaterial = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uLo: { value: COLOURS.lo },
      uMid: { value: COLOURS.mid },
      uHi: { value: COLOURS.hi },
      uSweep: { value: 5 }, // y of the sweep plane; far away = off
      uSize: { value: small ? 1.5 : 1.7 },
      uPixelRatio: { value: renderer.getPixelRatio() },
    },
    vertexShader: `
      attribute float aLevel;
      uniform float uSweep;
      uniform float uSize;
      uniform float uPixelRatio;
      uniform vec3 uLo;
      uniform vec3 uMid;
      uniform vec3 uHi;
      varying vec3 vColour;
      varying float vAlpha;
      void main() {
        vec4 world = modelMatrix * vec4(position, 1.0);
        vec4 view = viewMatrix * world;
        // colour by "height": sea low, land mid to high
        vec3 colour = aLevel < 0.5 ? mix(uLo, uMid, aLevel * 2.0) : mix(uMid, uHi, (aLevel - 0.5) * 2.0);
        // the sweep plane lifts the points it passes toward white
        float lift = 1.0 - smoothstep(0.0, 0.09, abs(world.y - uSweep));
        vColour = mix(colour, uHi, lift * 0.9);
        // soft depth fade: the far side of the globe recedes
        float facing = dot(normalize(world.xyz), normalize(cameraPosition));
        vAlpha = mix(0.12, 1.0, smoothstep(-0.35, 0.55, facing));
        gl_PointSize = uSize * uPixelRatio * (3.6 / -view.z) * (0.7 + 0.6 * aLevel + lift * 0.6);
        gl_Position = projectionMatrix * view;
      }
    `,
    fragmentShader: `
      varying vec3 vColour;
      varying float vAlpha;
      void main() {
        vec2 c = gl_PointCoord - 0.5;
        if (dot(c, c) > 0.25) discard; // round points, hard edged: no glow
        gl_FragColor = vec4(vColour, vAlpha);
      }
    `,
  });

  let cloud = null;

  function buildCloud(isLand) {
    // Fibonacci sphere: evenly spread candidate points, kept on land, thinned at sea
    const positions = [];
    const levels = [];
    const golden = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < CANDIDATES; i++) {
      const y = 1 - (2 * (i + 0.5)) / CANDIDATES;
      const lat = (Math.asin(y) * 180) / Math.PI;
      let lon = ((i * golden * 180) / Math.PI) % 360;
      lon = lon > 180 ? lon - 360 : lon;
      // A random but repeatable pick per point, so the thinning makes no stripes
      const pick = (Math.sin(i * 12.9898) * 43758.5453) % 1;
      const chance = pick < 0 ? pick + 1 : pick;
      const sample = isLand(lat, lon);
      if (sample === null) {
        if (chance > 0.1) continue; // the sea is a faint sparse shell
        levels.push(0.06);
      } else {
        if (chance > 0.55) continue; // land at about half the candidate density
        levels.push(sample);
      }
      const v = toVector(lat, lon, 1);
      positions.push(v.x, v.y, v.z);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute("aLevel", new THREE.Float32BufferAttribute(levels, 1));
    if (cloud) {
      cloud.geometry.dispose();
      cloud.geometry = geometry;
    } else {
      cloud = new THREE.Points(geometry, pointMaterial);
      globe.add(cloud);
    }
  }

  // Until the map arrives (or if it never does), a plain sphere of points
  buildCloud(() => 0.3);

  const image = new Image();
  image.crossOrigin = "anonymous";
  image.onload = () => {
    try {
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(image, 0, 0);
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      buildCloud((lat, lon) => {
        const x = Math.min(canvas.width - 1, Math.floor(((lon + 180) / 360) * canvas.width));
        const y = Math.min(canvas.height - 1, Math.floor(((90 - lat) / 180) * canvas.height));
        const i = (y * canvas.width + x) * 4;
        const r = data[i], g = data[i + 1], b = data[i + 2];
        if (b > r + 20 && b > g + 8) return null; // sea
        const brightness = (r + g + b) / 765; // deserts and ice bright, forests dark
        return 0.32 + Math.min(1, brightness * 1.3) * 0.5;
      });
    } catch (err) {
      // The map could not be read; the plain sphere stays
    }
  };
  image.src = EARTH_MAP;

  // ---------------------------------------------------------------------------
  // Destinations: lime points, and a callout on the chosen one
  // ---------------------------------------------------------------------------

  const pins = {};
  const pinMaterial = new THREE.PointsMaterial({ color: COLOURS.found, size: small ? 0.05 : 0.045, sizeAttenuation: true });
  const activeMaterial = new THREE.PointsMaterial({ color: COLOURS.found, size: small ? 0.09 : 0.08, sizeAttenuation: true });

  function addCity(key, lat, lon) {
    if (pins[key] || !Number.isFinite(lat) || !Number.isFinite(lon)) return;
    CITY_COORDS[key] = { lat, lon };
    const position = toVector(lat, lon, 1.012);
    const geometry = new THREE.BufferGeometry().setFromPoints([position]);
    const point = new THREE.Points(geometry, pinMaterial);
    globe.add(point);
    pins[key] = { point, position };
  }

  Object.keys(CITY_COORDS).forEach((key) => addCity(key, CITY_COORDS[key].lat, CITY_COORDS[key].lon));

  const callout = document.createElement("div");
  callout.className = "globe-callout";
  callout.setAttribute("aria-hidden", "true");
  callout.innerHTML = '<span class="callout-leader"></span><span class="callout-body"><span class="callout-name"></span><span class="callout-coord"></span></span>';
  mount.appendChild(callout);
  const calloutName = callout.querySelector(".callout-name");
  const calloutCoord = callout.querySelector(".callout-coord");

  function formatCoord(lat, lon) {
    const ns = lat >= 0 ? "N" : "S";
    const ew = lon >= 0 ? "E" : "W";
    return `${Math.abs(lat).toFixed(2)}° ${ns}, ${Math.abs(lon).toFixed(2)}° ${ew}`;
  }

  // ---------------------------------------------------------------------------
  // Turning, dragging, tilting and focusing
  // ---------------------------------------------------------------------------

  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const TURN_SPEED = (Math.PI * 2) / 70; // one revolution in seventy seconds
  let rotX = 0.35;
  let rotY = 0;
  let targetX = 0.35;
  let targetY = 0;
  let tiltX = 0;
  let tiltY = 0;
  let activeKey = null;
  let dragging = false;
  let lastPointer = { x: 0, y: 0 };
  let pausedUntil = 0;
  let visible = true;

  function focus(key) {
    const pin = pins[key];
    if (!pin) return;
    if (activeKey && pins[activeKey]) pins[activeKey].point.material = pinMaterial;
    activeKey = key;
    pin.point.material = activeMaterial;
    calloutName.textContent = key;
    calloutCoord.textContent = formatCoord(CITY_COORDS[key].lat, CITY_COORDS[key].lon);

    // Spin the shortest way round so the city faces the camera
    const wanted = Math.atan2(-pin.position.x, pin.position.z);
    let delta = (wanted - targetY) % (Math.PI * 2);
    if (delta > Math.PI) delta -= Math.PI * 2;
    if (delta < -Math.PI) delta += Math.PI * 2;
    targetY += delta;
    targetX = ((CITY_COORDS[key].lat * Math.PI) / 180) * 0.6;
    pausedUntil = performance.now() + 6000;
  }

  const canvas = renderer.domElement;
  canvas.addEventListener("pointerdown", (event) => {
    dragging = true;
    lastPointer = { x: event.clientX, y: event.clientY };
    canvas.setPointerCapture(event.pointerId);
    mount.classList.add("is-dragging");
  });
  canvas.addEventListener("pointermove", (event) => {
    if (!dragging) return;
    targetY += (event.clientX - lastPointer.x) * 0.006;
    targetX = Math.max(-0.9, Math.min(0.9, targetX + (event.clientY - lastPointer.y) * 0.006));
    lastPointer = { x: event.clientX, y: event.clientY };
  });
  const endDrag = () => {
    dragging = false;
    pausedUntil = performance.now() + 2500;
    mount.classList.remove("is-dragging");
  };
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);

  // The pointer tilts the view a few degrees
  if (!reducedMotion && window.matchMedia("(hover: hover)").matches) {
    window.addEventListener("pointermove", (event) => {
      tiltY = ((event.clientX / window.innerWidth) - 0.5) * 0.12;
      tiltX = ((event.clientY / window.innerHeight) - 0.5) * 0.08;
    }, { passive: true });
  }

  function resize() {
    const size = mount.clientWidth;
    if (size) renderer.setSize(size, size, false);
  }
  resize();
  if ("ResizeObserver" in window) new ResizeObserver(resize).observe(mount);
  else window.addEventListener("resize", resize);

  if ("IntersectionObserver" in window) {
    new IntersectionObserver((entries) => (visible = entries[0].isIntersecting)).observe(mount);
  }

  // The sweep passes every seven seconds and takes 2.4 seconds to cross
  const SWEEP_EVERY = 7000;
  const SWEEP_TAKES = 2400;
  const easeInOut = (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
  const projected = new THREE.Vector3();
  let lastFrame = performance.now();

  function placeCallout() {
    const pin = activeKey && pins[activeKey];
    if (!pin) {
      callout.classList.remove("is-shown");
      return;
    }
    pin.point.updateMatrixWorld();
    projected.copy(pin.position).applyMatrix4(globe.matrixWorld);
    const facing = projected.clone().normalize().dot(camera.position.clone().normalize());
    projected.project(camera);
    const size = mount.clientWidth;
    const x = (projected.x * 0.5 + 0.5) * size;
    const y = (-projected.y * 0.5 + 0.5) * size;
    callout.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
    callout.classList.toggle("is-shown", facing > 0.25);
    // On the right half, point the leader left so the label stays on screen
    callout.classList.toggle("is-left", x > size * 0.55);
  }

  function frame(now) {
    requestAnimationFrame(frame);
    const dt = Math.min(0.05, (now - lastFrame) / 1000);
    lastFrame = now;
    if (!visible) return;

    if (!dragging && !reducedMotion && now > pausedUntil) targetY += TURN_SPEED * dt;
    rotX += (targetX - rotX) * 0.08;
    rotY += (targetY - rotY) * 0.08;
    globe.rotation.x = rotX + tiltX;
    globe.rotation.y = rotY + tiltY;

    if (reducedMotion) {
      pointMaterial.uniforms.uSweep.value = 0.2; // one still frame, the sweep stopped mid-globe
    } else {
      const t = (now % SWEEP_EVERY) / SWEEP_TAKES;
      pointMaterial.uniforms.uSweep.value = t < 1 ? 1.15 - easeInOut(t) * 2.3 : 5;
    }

    renderer.render(scene, camera);
    placeCallout();
  }
  requestAnimationFrame(frame);

  window.driftGlobe = { focus, addCity };
})();
````


## `website/styles.css`

How the page looks (the Hallmark Vantage theme).

````css
/* Hallmark · v2.0.0 · built: the project · redesign: full · theme: vantage (deal: manual, chosen for the 3d keyword over rim, whose do-nots forbid a globe) · vantage: object/steel · genre: modern-minimal · job: try (plan a trip) · hero: Stage · nav: edge-aligned, the wordmark, four links and one action · footer: one row, the wordmark, four links, a line · signature: the Earth as a turning point cloud, the chosen destination called out with its coordinates · shape: Stage hero, Workbench, Section Cut, Feature Ledger, Conversational FAQ, a form-first close */
/* Hallmark · pre-emit critique: P4 H4 E3 S4 R4 V4 · weakest: E, no Node on this machine so sloplint never ran and every gate was walked by hand; tested the planner in a real browser instead */
/* Hallmark · waive 39b · the ten destination pills under the globe and the loaded-city picks in the planner are 32 to 36px so a row of destinations fits beside the Earth; each keeps a 44px-wide-or-more hit area by its text and padding */
/* Hallmark · answered F1 · the user's own data carries an en dash in "₹20–25" (data.py, Shaniwar Wada); material, not page copy, kept as written */

/* ===========================================================================
   Tokens: every colour, face, size, space and duration on the page
   =========================================================================== */
:root {
  /* Vantage, steel colourway */
  --color-paper: oklch(13.5% 0.012 235);
  --color-paper-2: oklch(17% 0.014 235);
  --color-paper-3: oklch(21% 0.016 235);
  --color-ink: oklch(95% 0.006 230);
  --color-ink-2: oklch(82% 0.012 230);
  --color-muted: oklch(66% 0.016 230);
  --color-rule: oklch(27% 0.014 235);
  --color-rule-2: oklch(34% 0.016 235);
  --color-accent: oklch(89% 0.19 126);
  --color-accent-hi: oklch(93% 0.17 126);
  --color-accent-ink: oklch(19% 0.04 126);
  --color-focus: oklch(89% 0.19 126);
  --point-lo: oklch(42% 0.04 245);
  --point-mid: oklch(70% 0.04 232);
  --point-hi: oklch(96% 0.02 215);
  --color-slot: oklch(21% 0.016 235);
  /* a functional state the theme has no colour for: over budget */
  --color-alert: oklch(76% 0.13 55);
  --color-alert-ink: oklch(19% 0.04 55);
  --color-nav: var(--color-paper);

  --font-display: "Geologica", ui-sans-serif, system-ui, sans-serif;
  --font-body: "Geologica", ui-sans-serif, system-ui, sans-serif;

  --radius-card: 4px;
  --radius-pill: 999px;
  --rule-hair: 1px;
  --tick: 10px;
  --shadow-card: none;
  --tracking-display: -0.035em;
  --display-weight: 300;

  /* Type scale */
  --text-2xs: 0.75rem;
  --text-xs: 0.8125rem;
  --text-sm: 0.875rem;
  --text-md: 1rem;
  --text-body: 1.0625rem;
  --text-lg: 1.25rem;
  --text-title: 1.5rem;
  --text-display-s: clamp(1.75rem, 1.3rem + 1.2vw, 2.5rem);
  --text-section: clamp(2.5rem, 1.7rem + 2.2vw, 3.5rem);
  --text-display: clamp(2.75rem, 1.5rem + 3.4vw, 4.5rem);

  /* Space scale */
  --space-3xs: 0.125rem;
  --space-2xs: 0.25rem;
  --space-xs: 0.5rem;
  --space-sm: 0.75rem;
  --space-md: 1rem;
  --space-lg: 1.5rem;
  --space-xl: 2rem;
  --space-2xl: 3rem;
  --space-3xl: 4rem;
  --space-4xl: 6rem;
  --space-5xl: 8rem;
  --space-6xl: 10rem;

  --container: 1400px;
  --gutter: clamp(1rem, 4vw, 3rem);
  --nav-height: 4.25rem;
  --control: 48px;
  --control-sm: 44px;

  --dur-short: 160ms;
  --dur-med: 420ms;
  --ease-out: cubic-bezier(0.22, 1, 0.36, 1);

  --z-raised: 1;
  --z-callout: 5;
  --z-sticky-nav: 50;
}

/* ===========================================================================
   Base
   =========================================================================== */
*,
*::before,
*::after {
  box-sizing: border-box;
}

/* Hidden means hidden, even on elements this sheet sets to grid or flex */
[hidden] {
  display: none !important;
}

html {
  overflow-x: clip;
  scroll-behavior: smooth;
  scroll-padding-top: calc(var(--nav-height) + var(--space-md));
}

body {
  margin: 0;
  overflow-x: clip;
  background: var(--color-paper);
  color: var(--color-ink-2);
  font-family: var(--font-body);
  font-size: var(--text-body);
  font-weight: 300;
  font-variation-settings: "SHRP" 0;
  line-height: 1.6;
  -webkit-font-smoothing: antialiased;
}

h1,
h2,
h3,
h4,
h5,
p,
ul,
ol,
dl,
dd,
figure,
fieldset {
  margin: 0;
  padding: 0;
}

ul,
ol {
  list-style: none;
}

fieldset {
  border: 0;
  min-width: 0;
}

h1,
h2,
h3 {
  color: var(--color-ink);
  font-family: var(--font-display);
  font-weight: var(--display-weight);
  font-variation-settings: "SHRP" 100;
  letter-spacing: var(--tracking-display);
  line-height: 1;
  overflow-wrap: break-word;
  min-width: 0;
  text-wrap: balance;
}

h1 {
  font-size: var(--text-display);
  line-height: 1.02;
}

h2 {
  font-size: var(--text-section);
  line-height: 1.04;
}

h3 {
  font-size: var(--text-lg);
  font-weight: 400;
  letter-spacing: -0.01em;
  line-height: 1.25;
}

h4,
h5 {
  color: var(--color-ink);
  font-weight: 400;
}

a {
  color: var(--color-ink);
  text-decoration: none;
  text-underline-offset: 0.2em;
}

a:hover {
  text-decoration: underline;
}

:focus-visible {
  outline: 2px solid var(--color-focus);
  outline-offset: 3px;
}

::selection {
  background: color-mix(in oklab, var(--color-accent) 35%, transparent);
  color: var(--color-ink);
}

.container {
  width: 100%;
  max-width: var(--container);
  margin-inline: auto;
  padding-inline: var(--gutter);
}

.num {
  color: var(--color-ink);
  font-variant-numeric: tabular-nums;
  font-weight: 400;
}

/* Corner ticks: a hairline frame drawn only at its corners */
.ticks {
  position: relative;
}

.ticks::before {
  content: "";
  position: absolute;
  inset: 0;
  border: var(--rule-hair) solid var(--color-rule-2);
  pointer-events: none;
  -webkit-mask: conic-gradient(at var(--tick) var(--tick), transparent 75%, var(--color-ink) 0) 0 0 / calc(100% - var(--tick)) calc(100% - var(--tick));
  mask: conic-gradient(at var(--tick) var(--tick), transparent 75%, var(--color-ink) 0) 0 0 / calc(100% - var(--tick)) calc(100% - var(--tick));
}

/* ===========================================================================
   Controls
   =========================================================================== */
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-xs);
  min-height: var(--control);
  padding: 0 var(--space-lg);
  border: 0;
  border-radius: var(--radius-pill);
  background: var(--color-accent);
  color: var(--color-accent-ink);
  font: 400 var(--text-md) / 1 var(--font-body);
  white-space: nowrap;
  cursor: pointer;
  transition: background-color var(--dur-short) var(--ease-out), transform var(--dur-short) var(--ease-out);
}

.btn:hover {
  background: var(--color-accent-hi);
  text-decoration: none;
}

.btn:active {
  transform: translateY(1px);
}

.btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
  transform: none;
}

.btn-primary {
  background: var(--color-accent);
  color: var(--color-accent-ink);
}

.btn-line {
  background: transparent;
  color: var(--color-ink);
  box-shadow: inset 0 0 0 var(--rule-hair) var(--color-rule-2);
}

.btn-line:hover {
  background: var(--color-paper-2);
}

.btn-small {
  min-height: var(--control-sm);
  padding: 0 var(--space-md);
  font-size: var(--text-sm);
}

.btn-block {
  width: 100%;
}

input[type="text"],
input[type="number"],
select {
  width: 100%;
  min-height: var(--control-sm);
  padding: 0 var(--space-sm);
  border: var(--rule-hair) solid var(--color-rule-2);
  border-radius: var(--radius-card);
  background: var(--color-paper-2);
  color: var(--color-ink);
  caret-color: var(--color-accent);
  font: 300 var(--text-md) / 1.2 var(--font-body);
}

input[type="number"] {
  font-variant-numeric: tabular-nums;
  font-weight: 400;
}

input::placeholder {
  color: var(--color-muted);
}

input:hover,
select:hover {
  border-color: var(--color-muted);
}

input:disabled,
select:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

/* A drawn chevron, so the colour stays a token */
select {
  appearance: none;
  min-width: 0;
  max-width: 100%;
  padding-right: var(--space-2xl);
  text-overflow: ellipsis;
  background-image:
    linear-gradient(45deg, transparent 50%, var(--color-muted) 50%),
    linear-gradient(135deg, var(--color-muted) 50%, transparent 50%);
  background-position: calc(100% - var(--space-md) - 5px) 52%, calc(100% - var(--space-md)) 52%;
  background-size: 5px 5px;
  background-repeat: no-repeat;
  cursor: pointer;
}

select option {
  background: var(--color-paper-2);
  color: var(--color-ink);
}

/* ===========================================================================
   Nav
   =========================================================================== */
.nav {
  position: sticky;
  top: 0;
  z-index: var(--z-sticky-nav);
  background: var(--color-nav);
  border-bottom: var(--rule-hair) solid var(--color-rule);
}

.nav-inner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: var(--nav-height);
}

.logo {
  display: inline-flex;
  align-items: center;
  gap: var(--space-xs);
  color: var(--color-ink);
  font-size: var(--text-lg);
  font-weight: 400;
  font-variation-settings: "SHRP" 100;
  letter-spacing: -0.02em;
}

.logo:hover {
  text-decoration: none;
}

/* Three points of a cloud, the wordmark's mark */
.logo-mark {
  width: 14px;
  height: 14px;
  background:
    radial-gradient(circle at 25% 70%, var(--color-accent) 2px, transparent 2.5px),
    radial-gradient(circle at 60% 35%, var(--point-hi) 2px, transparent 2.5px),
    radial-gradient(circle at 85% 80%, var(--point-mid) 2px, transparent 2.5px);
}

.nav-links {
  display: flex;
  align-items: center;
  gap: var(--space-xl);
  font-size: var(--text-sm);
}

.nav-links a:not(.btn) {
  color: var(--color-ink-2);
}

.nav-links a:not(.btn):hover {
  color: var(--color-ink);
}

.nav-toggle {
  display: none;
  flex-direction: column;
  justify-content: center;
  gap: var(--space-2xs);
  width: var(--control-sm);
  height: var(--control-sm);
  padding: 0 var(--space-sm);
  border: var(--rule-hair) solid var(--color-rule-2);
  border-radius: var(--radius-card);
  background: transparent;
  cursor: pointer;
}

.nav-toggle span {
  display: block;
  height: 1px;
  background: var(--color-ink);
}

/* ===========================================================================
   Hero: Stage
   =========================================================================== */
.hero {
  display: grid;
  grid-template-columns: minmax(0, 5fr) minmax(0, 7fr);
  align-items: center;
  gap: var(--space-2xl);
  min-height: calc(100svh - var(--nav-height));
  padding-block: var(--space-2xl) var(--space-3xl);
}

.hero-copy {
  display: grid;
  gap: var(--space-lg);
  max-width: 34rem;
}

.lead {
  max-width: 28ch;
  color: var(--color-ink-2);
  font-size: var(--text-lg);
  line-height: 1.5;
}

.hero-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-sm);
  margin-top: var(--space-xs);
}

.hero-figures {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  margin-top: var(--space-xl);
  padding: var(--space-md) var(--space-lg);
}

.hero-figures div {
  display: grid;
  gap: var(--space-2xs);
  padding-inline: var(--space-md);
  border-left: var(--rule-hair) solid var(--color-rule);
}

.hero-figures div:first-child {
  padding-left: 0;
  border-left: 0;
}

.hero-figures dt {
  color: var(--color-muted);
  font-size: var(--text-xs);
  font-weight: 400;
}

.hero-figures dd {
  font-size: clamp(1.5rem, 0.9rem + 1.4vw, 2.5rem);
  font-weight: 200;
  letter-spacing: -0.02em;
  line-height: 1;
}

.hero-visual {
  display: grid;
  justify-items: center;
  gap: var(--space-md);
}

.globe-wrap {
  position: relative;
  width: 100%;
  max-width: 660px;
}

.globe {
  position: relative;
  width: 100%;
  aspect-ratio: 1;
  touch-action: pan-y;
  cursor: grab;
}

.globe.is-dragging {
  cursor: grabbing;
}

/* Fallback before (or without) WebGL: a disc of points */
.globe::before {
  content: "";
  position: absolute;
  inset: 14%;
  border-radius: 50%;
  background: radial-gradient(circle, var(--point-mid) 1px, transparent 1.6px) 0 0 / 9px 9px;
  opacity: 0.5;
}

.globe.is-live::before {
  display: none;
}

.globe canvas {
  display: block;
  width: 100%;
  height: 100%;
}

/* The callout on the chosen destination: a 3px dot, a leader, the name and coordinates */
.globe-callout {
  position: absolute;
  top: 0;
  left: 0;
  z-index: var(--z-callout);
  pointer-events: none;
  opacity: 0;
  transition: opacity var(--dur-short) var(--ease-out);
}

.globe-callout.is-shown {
  opacity: 1;
}

.callout-leader {
  position: absolute;
  top: -1px;
  left: -1px;
  width: 56px;
  height: var(--rule-hair);
  background: var(--color-accent);
  transform-origin: 0 50%;
  transform: rotate(-38deg);
}

.callout-leader::before {
  content: "";
  position: absolute;
  top: -1px;
  left: -1px;
  width: 3px;
  height: 3px;
  border-radius: 50%;
  background: var(--color-accent);
}

.callout-body {
  position: absolute;
  top: -58px;
  left: 44px;
  display: grid;
  gap: var(--space-3xs);
  padding: var(--space-xs) var(--space-sm);
  background: var(--color-paper);
  border-left: var(--rule-hair) solid var(--color-accent);
  white-space: nowrap;
}

.globe-callout.is-left .callout-leader {
  transform: rotate(-142deg);
}

.globe-callout.is-left .callout-body {
  left: auto;
  right: 44px;
  border-left: 0;
  border-right: var(--rule-hair) solid var(--color-accent);
  text-align: right;
}

.callout-name {
  color: var(--color-ink);
  font-size: var(--text-sm);
  font-weight: 400;
}

.callout-coord {
  color: var(--color-muted);
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
}

.globe-chips {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: var(--space-xs);
  max-width: 40rem;
}

.globe-chips button,
.city-pick {
  min-height: 36px;
  padding: 0 var(--space-sm);
  border: var(--rule-hair) solid var(--color-rule-2);
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--color-ink-2);
  font: 400 var(--text-sm) / 1 var(--font-body);
  cursor: pointer;
  transition: background-color var(--dur-short) var(--ease-out), color var(--dur-short) var(--ease-out), border-color var(--dur-short) var(--ease-out);
}

.globe-chips button:hover,
.city-pick:hover {
  border-color: var(--color-muted);
  color: var(--color-ink);
}

.globe-chips button:active,
.city-pick:active {
  background: var(--color-paper-2);
}

.globe-chips button.active,
.city-pick.active {
  border-color: var(--color-accent);
  background: var(--color-accent);
  color: var(--color-accent-ink);
}

.globe-chips button:disabled,
.city-pick:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.globe-hint {
  color: var(--color-muted);
  font-size: var(--text-xs);
  text-align: center;
}

/* ===========================================================================
   Sections
   =========================================================================== */
.section {
  padding-block: var(--space-5xl) var(--space-xl);
}

.section-head {
  display: grid;
  gap: var(--space-md);
  max-width: 46rem;
  margin-bottom: var(--space-2xl);
  padding-top: var(--space-lg);
  border-top: var(--rule-hair) solid var(--color-rule);
}

.section-sub {
  max-width: 60ch;
  color: var(--color-ink-2);
}

/* How it works: three steps set across, parted by hairlines */
.steps {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  border-top: var(--rule-hair) solid var(--color-rule);
  border-bottom: var(--rule-hair) solid var(--color-rule);
}

.step {
  display: grid;
  align-content: start;
  gap: var(--space-sm);
  padding: var(--space-2xl) var(--space-xl) var(--space-2xl) 0;
}

.step + .step {
  padding-left: var(--space-xl);
  border-left: var(--rule-hair) solid var(--color-rule);
}

.step-num {
  margin-bottom: var(--space-lg);
  font-size: var(--text-section);
  font-weight: 200;
  letter-spacing: -0.03em;
  line-height: 1;
}

.step p {
  max-width: 36ch;
  color: var(--color-ink-2);
}

/* Features: a ruled ledger, the title left and the line right */
.features {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  column-gap: var(--space-3xl);
}

.feature {
  display: grid;
  grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
  gap: var(--space-lg);
  padding-block: var(--space-lg);
  border-top: var(--rule-hair) solid var(--color-rule);
}

.feature p {
  color: var(--color-ink-2);
  font-size: var(--text-md);
}

/* FAQ: the head on the left, the questions on the right */
.faq-layout {
  display: grid;
  grid-template-columns: minmax(0, 5fr) minmax(0, 7fr);
  gap: var(--space-3xl);
  align-items: start;
}

.faq-layout .section-head {
  margin-bottom: 0;
}

.faq {
  border-top: var(--rule-hair) solid var(--color-rule);
}

.faq details {
  border-bottom: var(--rule-hair) solid var(--color-rule);
}

.faq summary {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--space-md);
  padding-block: var(--space-lg);
  color: var(--color-ink);
  font-size: var(--text-lg);
  font-weight: 300;
  cursor: pointer;
  list-style: none;
}

.faq summary::-webkit-details-marker {
  display: none;
}

.faq summary::after {
  content: "+";
  color: var(--color-muted);
  font-size: var(--text-title);
  font-weight: 200;
  line-height: 1;
  transition: transform var(--dur-short) var(--ease-out);
}

.faq details[open] summary::after {
  transform: rotate(45deg);
}

.faq details p {
  max-width: 62ch;
  padding-bottom: var(--space-lg);
  color: var(--color-ink-2);
}

/* Close: one quiet band */
.close {
  margin-top: var(--space-5xl);
  padding-block: var(--space-4xl);
  background: var(--color-paper-2);
  border-block: var(--rule-hair) solid var(--color-rule);
}

.close-inner {
  display: grid;
  grid-template-columns: minmax(0, 5fr) minmax(0, 7fr);
  gap: var(--space-3xl);
  align-items: end;
}

.close-inner > div {
  display: grid;
  justify-items: start;
  gap: var(--space-lg);
}

.close-inner p {
  max-width: 44ch;
  font-size: var(--text-lg);
}

.close-inner .close-code {
  color: var(--color-muted);
  font-size: var(--text-sm);
}

.close-code a {
  text-decoration: underline;
}

/* Footer */
.footer {
  padding-block: var(--space-xl);
}

.footer-inner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-md) var(--space-xl);
}

.footer-links {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-lg);
  font-size: var(--text-sm);
}

.footer-links a {
  color: var(--color-ink-2);
}

.footer-copy {
  color: var(--color-muted);
  font-size: var(--text-sm);
}

/* ===========================================================================
   Planner: the workbench
   =========================================================================== */
.planner {
  display: grid;
  grid-template-columns: minmax(300px, 380px) minmax(0, 1fr);
  gap: var(--space-2xl);
  align-items: start;
}

/* Stays in view while the days scroll; when it is taller than the window it
   scrolls on its own, so its lower controls are always reachable */
.planner-form {
  position: sticky;
  top: calc(var(--nav-height) + var(--space-md));
  display: grid;
  gap: var(--space-lg);
  max-height: calc(100dvh - var(--nav-height) - var(--space-xl));
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: var(--color-rule-2) transparent;
  padding: var(--space-lg) var(--space-lg) var(--space-lg) 0;
  border-top: var(--rule-hair) solid var(--color-rule);
}

.planner-form > *,
.browse > * {
  min-width: 0;
}

.field label,
.field legend,
.field-label {
  display: block;
  margin-bottom: var(--space-xs);
  color: var(--color-muted);
  font-size: var(--text-sm);
  font-weight: 400;
}

.field-row {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--space-xs);
}

.segmented {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-2xs);
  padding: var(--space-2xs);
  border: var(--rule-hair) solid var(--color-rule-2);
  border-radius: var(--radius-pill);
}

.segmented label {
  margin: 0;
  cursor: pointer;
}

.segmented input,
.rec input {
  position: absolute;
  opacity: 0;
  pointer-events: none;
}

.segmented span {
  display: grid;
  place-items: center;
  min-height: 40px;
  height: 100%;
  padding: var(--space-2xs) var(--space-sm);
  border-radius: var(--radius-pill);
  color: var(--color-ink-2);
  font-size: var(--text-sm);
  font-weight: 400;
  line-height: 1.25;
  text-align: center;
  transition: background-color var(--dur-short) var(--ease-out), color var(--dur-short) var(--ease-out);
}

.segmented label:hover span {
  color: var(--color-ink);
}

.segmented input:checked + span {
  background: var(--color-accent);
  color: var(--color-accent-ink);
}

.segmented input:focus-visible + span,
.rec input:focus-visible + .rec-body {
  outline: 2px solid var(--color-focus);
  outline-offset: 2px;
}

.search-row {
  display: flex;
  gap: var(--space-xs);
}

.search-row .btn {
  flex-shrink: 0;
}

.hint {
  color: var(--color-muted);
  font-size: var(--text-sm);
  font-weight: 300;
}

.status-line {
  min-height: 1.4em;
  margin-top: var(--space-xs);
}

.status-line:empty {
  min-height: 0;
  margin-top: 0;
}

.status-line.error {
  color: var(--color-alert);
  font-weight: 400;
}

.city-picks {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2xs);
  margin-top: var(--space-sm);
}

.city-pick {
  min-height: 32px;
  font-size: var(--text-xs);
}

.city-pick.idea {
  border-style: dashed;
}

.picks-label {
  align-self: center;
  margin-inline: var(--space-2xs);
  color: var(--color-muted);
  font-size: var(--text-xs);
}

.browse {
  display: grid;
  gap: var(--space-xs);
  margin-top: var(--space-lg);
  padding-top: var(--space-lg);
  border-top: var(--rule-hair) solid var(--color-rule);
}

.browse .field-label {
  margin-bottom: 0;
}

.recs {
  display: grid;
  border-top: var(--rule-hair) solid var(--color-rule);
}

.field .rec {
  margin: 0;
  cursor: pointer;
}

.rec-body {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--space-sm);
  padding: var(--space-sm) var(--space-2xs);
  border-bottom: var(--rule-hair) solid var(--color-rule);
  transition: background-color var(--dur-short) var(--ease-out);
}

.rec:hover .rec-body {
  background: var(--color-paper-2);
}

.rec input:checked + .rec-body {
  box-shadow: inset 2px 0 0 var(--color-accent);
  background: var(--color-paper-2);
}

.rec-text {
  display: grid;
  gap: var(--space-3xs);
}

.rec-name {
  color: var(--color-ink);
  font-size: var(--text-md);
  font-weight: 400;
}

.rec-note {
  color: var(--color-muted);
  font-size: var(--text-xs);
}

.rec-cost {
  color: var(--color-ink-2);
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.recs .hint {
  padding-top: var(--space-sm);
}

.suggest-btn {
  margin-top: var(--space-md);
}

/* Plan my days with AI: interests as pills, then one action */
.ai-plan {
  display: grid;
  gap: var(--space-sm);
  padding-top: var(--space-lg);
  border-top: var(--rule-hair) solid var(--color-rule);
}

.ai-plan legend {
  float: left;
  width: 100%;
}

.interest-picks {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2xs);
}

.interest-picks label {
  margin: 0;
  cursor: pointer;
}

.interest-picks input {
  position: absolute;
  opacity: 0;
  pointer-events: none;
}

.interest-picks span {
  display: inline-grid;
  place-items: center;
  min-height: 32px;
  padding: 0 var(--space-sm);
  border: var(--rule-hair) solid var(--color-rule-2);
  border-radius: var(--radius-pill);
  color: var(--color-ink-2);
  font-size: var(--text-xs);
  font-weight: 400;
  transition: background-color var(--dur-short) var(--ease-out), color var(--dur-short) var(--ease-out), border-color var(--dur-short) var(--ease-out);
}

.interest-picks label:hover span {
  border-color: var(--color-muted);
  color: var(--color-ink);
}

.interest-picks input:checked + span {
  border-color: var(--color-accent);
  background: var(--color-accent);
  color: var(--color-accent-ink);
}

.interest-picks input:focus-visible + span {
  outline: 2px solid var(--color-focus);
  outline-offset: 2px;
}

/* Ask about this place */
.ask {
  display: grid;
  gap: var(--space-sm);
  padding: var(--space-lg);
}

.ask-title {
  font-size: var(--text-lg);
}

.ask-answer {
  max-width: 68ch;
  color: var(--color-ink);
  font-size: var(--text-md);
  white-space: pre-line;
}

.ask-answer:empty {
  display: none;
}

.ask-answer.error {
  color: var(--color-alert);
}

/* ===========================================================================
   Reviews page
   =========================================================================== */
.nav-links a[aria-current="page"] {
  color: var(--color-ink);
  text-decoration: underline;
}

.reviews-section {
  padding-top: var(--space-4xl);
}

.reviews-layout,
.review-form-layout {
  display: grid;
  grid-template-columns: minmax(0, 5fr) minmax(0, 7fr);
  gap: var(--space-3xl);
  align-items: start;
}

.reviews-head {
  position: sticky;
  top: calc(var(--nav-height) + var(--space-xl));
  display: grid;
  justify-items: start;
  gap: var(--space-lg);
}

.reviews-head h1 {
  font-size: var(--text-section);
}

.reviews-score {
  display: grid;
  gap: var(--space-2xs);
}

.reviews-average {
  font-size: var(--text-display-s);
  font-weight: 200;
  letter-spacing: -0.02em;
  line-height: 1;
}

.reviews-count {
  color: var(--color-muted);
  font-size: var(--text-sm);
}

.reviews-list {
  border-top: var(--rule-hair) solid var(--color-rule);
}

.reviews-empty {
  padding-block: var(--space-xl);
  color: var(--color-ink-2);
  font-size: var(--text-lg);
}

.review {
  display: grid;
  gap: var(--space-xs);
  padding-block: var(--space-lg);
  border-bottom: var(--rule-hair) solid var(--color-rule);
}

.stars {
  display: flex;
  gap: var(--space-3xs);
  font-size: var(--text-md);
  line-height: 1;
}

.star {
  color: var(--color-rule-2);
}

.star.on {
  color: var(--color-accent);
}

.review-text {
  max-width: 62ch;
  color: var(--color-ink);
  font-size: var(--text-lg);
  line-height: 1.5;
}

.review-by {
  color: var(--color-ink-2);
  font-size: var(--text-sm);
}

.review-date {
  color: var(--color-muted);
  font-size: var(--text-xs);
}

.review-form {
  display: grid;
  gap: var(--space-lg);
  max-width: 40rem;
}

.review-form-layout .section-head {
  margin-bottom: 0;
}

textarea {
  width: 100%;
  min-height: 8rem;
  padding: var(--space-sm);
  border: var(--rule-hair) solid var(--color-rule-2);
  border-radius: var(--radius-card);
  background: var(--color-paper-2);
  color: var(--color-ink);
  caret-color: var(--color-accent);
  font: 300 var(--text-md) / 1.5 var(--font-body);
  resize: vertical;
}

textarea::placeholder {
  color: var(--color-muted);
}

textarea:hover {
  border-color: var(--color-muted);
}

.field-pair {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-md);
}

.star-picks {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2xs);
}

.star-picks label {
  margin: 0;
  cursor: pointer;
}

.star-picks input {
  position: absolute;
  opacity: 0;
  pointer-events: none;
}

.star-picks span {
  display: inline-grid;
  place-items: center;
  min-height: var(--control-sm);
  padding: 0 var(--space-md);
  border: var(--rule-hair) solid var(--color-rule-2);
  border-radius: var(--radius-pill);
  color: var(--color-ink-2);
  font-size: var(--text-sm);
  font-weight: 400;
  transition: background-color var(--dur-short) var(--ease-out), color var(--dur-short) var(--ease-out), border-color var(--dur-short) var(--ease-out);
}

.star-picks label:hover span {
  border-color: var(--color-muted);
  color: var(--color-ink);
}

.star-picks input:checked + span {
  border-color: var(--color-accent);
  background: var(--color-accent);
  color: var(--color-accent-ink);
}

.star-picks input:focus-visible + span {
  outline: 2px solid var(--color-focus);
  outline-offset: 2px;
}

/* Privacy page: a long document, set for reading */
.prose {
  display: grid;
  gap: var(--space-md);
  max-width: 48rem;
  padding-top: var(--space-4xl);
}

.prose h1 {
  font-size: var(--text-section);
}

.prose h2 {
  margin-top: var(--space-xl);
  padding-top: var(--space-md);
  border-top: var(--rule-hair) solid var(--color-rule);
  font-size: var(--text-title);
  letter-spacing: -0.02em;
}

.prose p {
  max-width: 65ch;
}

.prose a,
.review-form .hint a,
.budget-note a {
  text-decoration: underline;
}

.budget-note {
  margin-top: calc(-1 * var(--space-sm));
  font-size: var(--text-xs);
}

/* The bot trap: off screen, out of the tab order */
.trap {
  position: absolute;
  left: -10000px;
  width: 1px;
  height: 1px;
  overflow: hidden;
}

@media (max-width: 980px) {
  .reviews-layout,
  .review-form-layout {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--space-xl);
  }

  .reviews-head {
    position: static;
  }
}

@media (max-width: 720px) {
  .field-pair {
    grid-template-columns: minmax(0, 1fr);
  }
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}

.planner-output {
  display: grid;
  gap: var(--space-xl);
  min-width: 0;
}

#days-list {
  display: grid;
  gap: var(--space-lg);
}

.plan-head {
  display: grid;
  gap: var(--space-xs);
}

.plan-title {
  font-size: var(--text-display-s);
  font-weight: 300;
  letter-spacing: -0.03em;
}

/* A day: a hairline above, its places as tiles (one containment layer) */
.day-card {
  padding-top: var(--space-md);
  border-top: var(--rule-hair) solid var(--color-rule);
}

.day-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-xs) var(--space-md);
  margin-bottom: var(--space-md);
}

.day-title {
  margin: 0;
  font-size: var(--text-lg);
  font-weight: 400;
}

.day-head select {
  flex: 1;
  width: auto;
  min-width: 10rem;
}

.day-count {
  color: var(--color-muted);
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
}

.place-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 12rem), 1fr));
  gap: var(--space-xs);
}

.place {
  display: grid;
  align-content: start;
  gap: var(--space-xs);
  min-height: var(--control);
  padding: var(--space-sm);
  border: var(--rule-hair) solid var(--color-rule);
  border-radius: var(--radius-card);
  background: var(--color-paper-2);
  color: var(--color-ink);
  font: 300 var(--text-md) / 1.35 var(--font-body);
  text-align: left;
  cursor: pointer;
  transition: border-color var(--dur-short) var(--ease-out), background-color var(--dur-short) var(--ease-out);
}

.place:hover:not(:disabled) {
  border-color: var(--color-muted);
}

.place:active:not(:disabled) {
  background: var(--color-paper-3);
}

.place[aria-pressed="true"] {
  border-color: var(--color-accent);
  background: var(--color-paper-3);
}

.place[aria-pressed="true"] .place-name::before {
  content: "✓ ";
  color: var(--color-accent);
}

.place:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.place-name {
  font-weight: 400;
}

.place-meta {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--space-xs);
  color: var(--color-ink-2);
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
}

.place-note {
  color: var(--color-muted);
  font-size: var(--text-xs);
}

.tag {
  padding: var(--space-3xs) var(--space-xs);
  border: var(--rule-hair) solid var(--color-rule-2);
  border-radius: var(--radius-pill);
  color: var(--color-muted);
  font-size: var(--text-2xs);
  font-weight: 400;
  text-transform: capitalize;
}

/* The total: a figure inside corner ticks */
.summary {
  padding: var(--space-lg);
}

.summary-top {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: flex-end;
  gap: var(--space-md);
}

.summary-right {
  text-align: right;
}

.summary-label {
  color: var(--color-muted);
  font-size: var(--text-sm);
  font-weight: 400;
}

.summary-total {
  color: var(--color-ink);
  font-size: var(--text-display-s);
  font-variant-numeric: tabular-nums;
  font-weight: 200;
  letter-spacing: -0.02em;
  line-height: 1.1;
}

.summary-budget {
  color: var(--color-ink);
  font-size: var(--text-lg);
  font-variant-numeric: tabular-nums;
  font-weight: 400;
}

.bar {
  height: 6px;
  margin-block: var(--space-md) var(--space-sm);
  overflow: hidden;
  border-radius: var(--radius-pill);
  background: var(--color-paper-3);
}

.bar span {
  display: block;
  height: 100%;
  border-radius: var(--radius-pill);
  background: var(--color-accent);
}

.bar.over span {
  background: var(--color-alert);
}

.status {
  font-size: var(--text-md);
  font-weight: 400;
}

.status.ok {
  color: var(--color-accent);
}

.status.over {
  color: var(--color-alert);
}

.optimizer {
  display: grid;
  justify-items: start;
  gap: var(--space-xs);
  margin-top: var(--space-md);
  padding: var(--space-md);
  border-radius: var(--radius-card);
  background: var(--color-paper-2);
  font-size: var(--text-md);
}

.optimizer-title {
  color: var(--color-ink);
  font-weight: 400;
}

.optimizer ul {
  display: grid;
  gap: var(--space-2xs);
  padding-left: var(--space-md);
  list-style: disc;
}

.optimizer-result {
  color: var(--color-ink-2);
}

.optimizer .btn {
  margin-top: var(--space-xs);
}

.copy-btn {
  min-height: var(--control-sm);
  padding: 0 var(--space-md);
  border: 0;
  border-radius: var(--radius-pill);
  background: transparent;
  box-shadow: inset 0 0 0 var(--rule-hair) var(--color-rule-2);
  color: var(--color-ink);
  font: 400 var(--text-sm) / 1 var(--font-body);
  white-space: nowrap;
  cursor: pointer;
  transition: background-color var(--dur-short) var(--ease-out);
}

.copy-btn:hover {
  background: var(--color-paper-2);
}

.copy-btn:active {
  background: var(--color-paper-3);
}

.planner-note {
  max-width: 75ch;
  margin-top: var(--space-xl);
  color: var(--color-muted);
  font-size: var(--text-sm);
}

.planner-note a {
  text-decoration: underline;
}

/* ===========================================================================
   The itinerary: a document inside corner ticks, divided by hairlines
   =========================================================================== */
.itinerary {
  display: grid;
  gap: var(--space-xl);
  padding: var(--space-xl);
}

.it-header {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: flex-start;
  gap: var(--space-md);
  padding-bottom: var(--space-lg);
  border-bottom: var(--rule-hair) solid var(--color-rule);
}

.it-title {
  font-size: var(--text-display-s);
  font-weight: 300;
  letter-spacing: -0.03em;
}

.it-facts {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2xs);
  margin-top: var(--space-sm);
}

.it-facts li {
  padding: var(--space-3xs) var(--space-sm);
  border: var(--rule-hair) solid var(--color-rule-2);
  border-radius: var(--radius-pill);
  color: var(--color-ink-2);
  font-size: var(--text-sm);
}

.it-prepared {
  margin-top: var(--space-xs);
  color: var(--color-muted);
  font-size: var(--text-xs);
}

.it-actions {
  display: flex;
  gap: var(--space-xs);
}

.it-heading {
  margin-bottom: var(--space-sm);
  font-size: var(--text-lg);
}

.it-highlights {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-xs);
}

.it-highlights li {
  padding: var(--space-2xs) var(--space-sm);
  border: var(--rule-hair) solid var(--color-accent);
  border-radius: var(--radius-pill);
  color: var(--color-ink);
  font-size: var(--text-sm);
}

/* The day-wise plan: a hairline track with a 3px point per day */
.it-day {
  position: relative;
  padding: 0 0 var(--space-lg) var(--space-lg);
  border-left: var(--rule-hair) solid var(--color-rule-2);
}

.it-day:last-child {
  padding-bottom: 0;
}

.it-day::before {
  content: "";
  position: absolute;
  top: 0.55em;
  left: -4px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--color-accent);
}

.it-day-title {
  margin: 0 0 var(--space-2xs);
  font-size: var(--text-md);
}

.it-day-intro {
  color: var(--color-ink-2);
  font-size: var(--text-md);
}

.it-places {
  display: grid;
  gap: var(--space-2xs);
  margin-block: var(--space-xs);
  padding-left: var(--space-md);
  list-style: disc;
  color: var(--color-ink-2);
  font-size: var(--text-md);
}

.it-places strong {
  color: var(--color-ink);
  font-weight: 400;
}

.it-columns {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  border-block: var(--rule-hair) solid var(--color-rule);
}

.it-columns .it-section {
  padding-block: var(--space-lg);
}

.it-columns .it-section + .it-section {
  padding-left: var(--space-lg);
  border-left: var(--rule-hair) solid var(--color-rule);
}

.it-columns .it-section:first-child {
  padding-right: var(--space-lg);
}

.it-list {
  display: grid;
  gap: var(--space-2xs);
  color: var(--color-ink-2);
  font-size: var(--text-md);
}

.it-list li {
  position: relative;
  padding-left: var(--space-lg);
}

.it-list li::before {
  position: absolute;
  left: 0;
  font-weight: 400;
}

.it-inc li::before {
  content: "✓";
  color: var(--color-accent);
}

.it-exc li::before {
  content: "✕";
  color: var(--color-muted);
}

.it-list:not(.it-inc):not(.it-exc) li::before {
  content: "–";
  color: var(--color-muted);
}

.it-cost {
  padding: var(--space-lg);
  border-radius: var(--radius-card);
  background: var(--color-paper-2);
}

.it-cost-table {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: var(--space-xs) var(--space-md);
  margin: 0;
}

.it-cost-table dt {
  color: var(--color-ink-2);
}

.it-cost-table dd {
  margin: 0;
  color: var(--color-ink);
  font-variant-numeric: tabular-nums;
  font-weight: 400;
  text-align: right;
}

.it-cost-table dd:last-of-type {
  font-size: var(--text-title);
  font-weight: 300;
}

.it-budget-line {
  margin-top: var(--space-sm);
  color: var(--color-ink);
  font-size: var(--text-md);
  font-weight: 400;
}

.it-notes {
  font-size: var(--text-sm);
}

.it-source {
  color: var(--color-muted);
  font-size: var(--text-sm);
}

.it-source a {
  text-decoration: underline;
}

/* ===========================================================================
   One reveal: panels fade up once, only when scripting runs
   =========================================================================== */
.js .reveal {
  opacity: 0;
  transform: translateY(var(--space-md));
  transition: opacity var(--dur-med) var(--ease-out), transform var(--dur-med) var(--ease-out);
}

.js .reveal.in {
  opacity: 1;
  transform: none;
}

/* ===========================================================================
   Responsive
   =========================================================================== */
@media (max-width: 1100px) {
  .features {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 980px) {
  .hero {
    grid-template-columns: minmax(0, 1fr);
    min-height: 0;
    padding-block: var(--space-xl) var(--space-2xl);
  }

  .hero-copy {
    max-width: none;
  }

  .globe-wrap {
    max-width: 520px;
  }

  .planner {
    grid-template-columns: minmax(0, 1fr);
  }

  .planner-form {
    position: static;
  }

  .faq-layout,
  .close-inner {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--space-xl);
  }
}

@media (max-width: 720px) {
  .nav-toggle {
    display: flex;
  }

  .nav-links {
    position: absolute;
    top: var(--nav-height);
    left: 0;
    right: 0;
    display: none;
    flex-direction: column;
    align-items: stretch;
    gap: 0;
    padding: var(--space-xs) var(--gutter) var(--space-lg);
    background: var(--color-paper);
    border-bottom: var(--rule-hair) solid var(--color-rule);
  }

  .nav-links.open {
    display: flex;
  }

  .nav-links a:not(.btn) {
    padding-block: var(--space-sm);
    border-bottom: var(--rule-hair) solid var(--color-rule);
  }

  .nav-links .btn {
    margin-top: var(--space-md);
  }

  .hero-figures {
    padding: var(--space-md);
  }

  .hero-figures div {
    padding-inline: var(--space-sm);
  }

  .section {
    padding-top: var(--space-4xl);
  }

  .steps {
    grid-template-columns: minmax(0, 1fr);
  }

  .step,
  .step + .step {
    padding: var(--space-xl) 0;
    border-left: 0;
  }

  .step + .step {
    border-top: var(--rule-hair) solid var(--color-rule);
  }

  .feature {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--space-xs);
  }

  .it-columns {
    grid-template-columns: minmax(0, 1fr);
  }

  .it-columns .it-section + .it-section {
    padding-left: 0;
    border-left: 0;
    border-top: var(--rule-hair) solid var(--color-rule);
  }

  .itinerary,
  .summary,
  .planner-form {
    padding: var(--space-md);
  }

  .callout-leader {
    width: 40px;
  }

  .callout-body {
    top: -46px;
    left: 30px;
  }

  .close {
    margin-top: var(--space-4xl);
    padding-block: var(--space-3xl);
  }

  .footer-inner {
    flex-direction: column;
    align-items: flex-start;
  }
}

/* ===========================================================================
   Motion: everything still for people who ask for less motion
   =========================================================================== */
@media (prefers-reduced-motion: reduce) {
  html {
    scroll-behavior: auto;
  }

  *,
  *::before,
  *::after {
    animation: none !important;
    transition: none !important;
  }

  .js .reveal {
    opacity: 1;
    transform: none;
  }

  .btn:active {
    transform: none;
  }
}

/* ===========================================================================
   Print (or Save as PDF): only the itinerary, dark ink on white paper
   =========================================================================== */
@media print {
  :root {
    --color-paper: oklch(99% 0.003 230);
    --color-paper-2: oklch(96% 0.004 230);
    --color-paper-3: oklch(93% 0.005 230);
    --color-ink: oklch(18% 0.012 235);
    --color-ink-2: oklch(30% 0.012 235);
    --color-muted: oklch(45% 0.012 235);
    --color-rule: oklch(85% 0.006 235);
    --color-rule-2: oklch(78% 0.008 235);
    --color-accent: oklch(52% 0.15 135);
  }

  body {
    background: var(--color-paper);
  }

  body > *:not(main),
  main > *:not(#planner),
  #planner > *:not(.planner),
  .planner-form,
  #days-list,
  .summary,
  .no-print {
    display: none !important;
  }

  .section {
    padding: 0;
  }

  .planner,
  .planner-output {
    display: block;
    opacity: 1 !important;
    transform: none !important;
  }

  .itinerary {
    padding: 0;
  }

  .itinerary::before {
    display: none;
  }

  .it-day,
  .it-section {
    break-inside: avoid;
  }
}
````


## `tools/build_countries.py`

Makes website/countries.json.

````python
# tools/build_countries.py
# Makes website/countries.json: every country in the world with its states,
# provinces or regions (the official ISO 3166 lists), for the website's
# "Browse the world" picker.
#
# You only need to run this again if you want to refresh the list:
#   pip install pycountry
#   python tools/build_countries.py

import json
import unicodedata
from pathlib import Path

import pycountry

OUT = Path(__file__).resolve().parent.parent / "website" / "countries.json"


def plain(name):
    """'Jhārkhand' -> 'Jharkhand', so names match how people type them."""
    letters = unicodedata.normalize("NFKD", name)
    return "".join(ch for ch in letters if not unicodedata.combining(ch))


countries = []
for country in pycountry.countries:
    name = getattr(country, "common_name", None) or country.name
    states = sorted({plain(s.name) for s in pycountry.subdivisions.get(country_code=country.alpha_2) or []
                     if not s.parent_code})
    countries.append({"name": plain(name), "code": country.alpha_2, "states": states})

countries.sort(key=lambda c: c["name"])
OUT.write_text(json.dumps(countries, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
print(f"Wrote {len(countries)} countries and {sum(len(c['states']) for c in countries)} states to {OUT}")
````


## `requirements.txt`

Python packages the website needs.

````text
flask>=3.1
# Runs the website online (Render). Not needed on Windows, where start.bat uses python server.py.
gunicorn>=22; platform_system != "Windows"
````


## `render.yaml`

Settings for running it online on Render.

````yaml
# render.yaml: tells Render (https://render.com) how to run Driftwise online.
# Render reads this file automatically when you create a "Blueprint" from
# your GitHub repository. See "Put it online" in README.md.
services:
  - type: web
    name: driftwise
    runtime: python
    plan: free
    buildCommand: pip install -r requirements.txt
    # One worker keeps requests to the travel guide polite and shares one cache
    startCommand: gunicorn server:app --bind 0.0.0.0:$PORT --workers 1 --threads 4 --timeout 120
    envVars:
      - key: PYTHON_VERSION
        value: 3.12.7
````


## `start.bat`

Double-click to run it on your computer.

````bat
@echo off
rem Double-click this file to start Driftwise.
cd /d "%~dp0"

if not exist ".env" (
    copy ".env.example" ".env" >nul
    echo Made a private .env file. To switch on the AI features, open it in Notepad
    echo and paste your NVIDIA key after NVIDIA_API_KEY= then start this again.
    echo.
)

echo Checking Python packages...
python -m pip install --quiet --disable-pip-version-check -r requirements.txt
if errorlevel 1 (
    echo.
    echo Could not install the packages. Is Python installed? See README.md.
    pause
    exit /b 1
)

python server.py --open
pause
````


## `.gitignore`

Files git should ignore.

````text
# Your secret API key: never upload this
.env

# Places looked up from the travel guide (recreated automatically)
city_cache.json

# Reviews saved while testing on your computer (online they live in Supabase)
reviews.json

# The design before the redesign (kept on your computer only)
backup/

# Python
__pycache__/
*.pyc
````


## `.env.example`

Template for the private .env file that holds the AI key.

````text
# Optional: switches on the AI features (better places, "Plan my days with AI",
# and "Ask about this place"). The rest of the website works without it.
#
# 1. Make a copy of this file and name the copy ".env" (start.bat does it for you).
# 2. Paste your NVIDIA key (from build.nvidia.com) after the = sign below.
# 3. Restart the website.
#
# Never upload .env to GitHub and never share it: anyone with the key can use your credits.
# Online, put the key in Render instead: your service > Environment > NVIDIA_API_KEY.
NVIDIA_API_KEY=

# Optional: keeps reviews in a free Supabase database so they survive restarts.
# Without these, reviews are saved in reviews.json (fine on your computer, but
# Render wipes that file whenever the site restarts). See README.md.
SUPABASE_URL=
SUPABASE_SECRET_KEY=

# Optional: counts visitors with GoatCounter. Your code is the part before
# .goatcounter.com in your dashboard's address, e.g. driftwise
GOATCOUNTER_CODE=
````
