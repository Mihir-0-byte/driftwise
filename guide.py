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
                           "about": place["about"], "estimated": place["estimated"],
                           "lat": place.get("lat"), "lon": place.get("lon")})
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
                                            "about": p["about"], "estimated": p["estimated"],
                                            "lat": p.get("lat"), "lon": p.get("lon")} for p in extras]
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
