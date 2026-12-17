# nearby.py
# Two extras for the planner:
#
#   live_rates()            -> today's exchange rates (base: US dollar)
#   stays_and_food(...)     -> hotels and restaurants near a point
#
# Rates come from ExchangeRate-API's free open endpoint (no key needed),
# fetched at most every 6 hours and kept in memory.
#
# Hotels and restaurants come from OpenStreetMap (searched through Nominatim):
# real, named places with their star rating, cuisine and website when known.
# When the city has a Wikivoyage guide, its "Sleep" and "Eat" write-ups are
# added: a short travel-writer review and a price range. Nothing is invented:
# places without a write-up just show what the map knows, plus links to read
# visitors' reviews on Google Maps.

import json
import math
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

import guide

RATES_URL = "https://open.er-api.com/v6/latest/USD"
_rates = {"at": 0, "data": None}
_rates_lock = threading.Lock()
RATES_EVERY = 6 * 3600


def live_rates():
    """{"base": "USD", "rates": {code: units per dollar}, "updated": text, "source": ...}"""
    with _rates_lock:
        if _rates["data"] and time.time() - _rates["at"] < RATES_EVERY:
            return _rates["data"]
        try:
            req = urllib.request.Request(RATES_URL, headers={"User-Agent": guide.USER_AGENT})
            with urllib.request.urlopen(req, timeout=15) as r:
                raw = json.loads(r.read().decode("utf-8"))
            if raw.get("result") != "success" or not isinstance(raw.get("rates"), dict):
                raise ValueError("bad answer")
            data = {
                "base": "USD",
                "rates": {k: float(v) for k, v in raw["rates"].items() if isinstance(v, (int, float)) and v > 0},
                "updated": raw.get("time_last_update_utc", ""),
                "source": {"name": "ExchangeRate-API", "url": "https://www.exchangerate-api.com"},
            }
            _rates.update(at=time.time(), data=data)
            return data
        except (OSError, ValueError, urllib.error.URLError) as e:
            if _rates["data"]:
                return _rates["data"]   # an older copy beats nothing
            raise guide.GuideError("Couldn't load today's exchange rates. Try again in a minute.") from e


# ---------------------------------------------------------------------------
# Hotels and restaurants
# ---------------------------------------------------------------------------

_near_cache = {}
_guide_cache = {}

STAY_KINDS = {"hotel": "Hotel", "guest_house": "Guest house", "hostel": "Hostel", "motel": "Motel",
              "apartment": "Apartments", "chalet": "Chalet"}
FOOD_KINDS = {"restaurant": "Restaurant", "cafe": "Café", "food_court": "Food court"}


def _dist(lat1, lon1, lat2, lon2):
    p1, p2 = math.radians(lat1), math.radians(lat2)
    h = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    return 6371 * 2 * math.asin(math.sqrt(h))


def _osm(lat, lon, km):
    """Named hotels and restaurants within about `km` of the point, from
    OpenStreetMap (searched through Nominatim, with their map tags)."""
    dlat = km / 111.0
    dlon = km / (111.0 * max(0.2, math.cos(math.radians(lat))))
    box = f"{lon - dlon},{lat + dlat},{lon + dlon},{lat - dlat}"
    out, seen = [], set()
    for word, group in (("hotel", "stay"), ("guest house", "stay"), ("hostel", "stay"),
                        ("restaurant", "food"), ("cafe", "food")):
        try:
            found = guide.get_json(guide.NOMINATIM, {"q": word, "format": "jsonv2", "limit": 40, "extratags": 1,
                                                     "viewbox": box, "bounded": 1})
        except guide.GuideError:
            continue
        for f in found:
            t = f.get("extratags") or {}
            name = (f.get("name") or "").strip()
            typ = f.get("type", "")
            ok = typ in STAY_KINDS if group == "stay" else typ in FOOD_KINDS
            if not name or not ok or name.lower() in seen or name.lower() in (word, typ):
                continue
            seen.add(name.lower())
            stars = None
            m = re.match(r"\s*(\d(?:\.\d)?)", t.get("stars", ""))
            if m and 0 < float(m.group(1)) <= 7:
                stars = float(m.group(1))
            out.append({
                "name": name,
                "group": group,
                "kind": STAY_KINDS.get(typ) if group == "stay" else FOOD_KINDS.get(typ, "Restaurant"),
                "lat": float(f["lat"]), "lon": float(f["lon"]),
                "stars": stars,
                "cuisine": t.get("cuisine", "").replace("_", " ").replace(";", ", "),
                "website": t.get("website") or t.get("contact:website") or "",
                "phone": t.get("phone") or t.get("contact:phone") or "",
                "hours": t.get("opening_hours", ""),
                "street": "",
                "wheelchair": t.get("wheelchair", ""),
                "known": bool(t.get("wikidata") or t.get("wikipedia") or t.get("brand:wikidata")),
                "wikidata": t.get("wikidata", ""),
                "image": _commons_file(t.get("wikimedia_commons", "") or t.get("image", "")),
            })
    return out


def _guide_listings(city):
    """Wikivoyage "Sleep" and "Eat" listings for the city (main page and a
    few district pages), each with the guide's write-up and price."""
    key = city.lower()
    if key in _guide_cache:
        return _guide_cache[key]
    found = []
    try:
        title, text = guide.fetch_page(city)
        if text is None or re.search(r"\{\{\s*disamb", text, re.I):
            title = guide.search_title(city)
            title, text = guide.fetch_page(title) if title else (None, None)
        if text:
            texts = [text]
            districts = guide.linked_pages(guide.section(text, "Districts") or "", prefix=title)[:10]
            if districts:
                texts += [t for _, t in guide.fetch_pages(districts).values()]
            for page in texts:
                for kind, inner in guide.find_templates(page, ["sleep", "eat", "listing"]):
                    p = guide.split_params(inner)
                    if kind == "listing":
                        kind = p.get("type", "").lower()
                    if kind not in ("sleep", "eat"):
                        continue
                    name = guide.clean(p.get("name", ""))
                    if not name or len(name) > 80:
                        continue
                    try:
                        la, lo = float(p.get("lat", "")), float(p.get("long", ""))
                    except ValueError:
                        la = lo = None
                    content = guide.clean(p.get("content", ""))
                    review = content[:320].rsplit(" ", 1)[0] + "…" if len(content) > 320 else content
                    found.append({
                        "name": name, "group": "stay" if kind == "sleep" else "food",
                        "lat": la, "lon": lo, "review": review,
                        "price": guide.clean(p.get("price", ""))[:90],
                        "website": p.get("url", "").strip(),
                        "street": guide.clean(p.get("address", ""))[:90],
                        "hours": guide.clean(p.get("hours", ""))[:90],
                        "checkin": guide.clean(p.get("checkin", ""))[:20],
                        "wikidata": p.get("wikidata", "").strip(),
                        "image": _commons_file(p.get("image", "")),
                    })
    except guide.GuideError:
        pass
    _guide_cache[key] = found
    return found


def _same(a, b):
    sa, sb = guide.simple_name(a), guide.simple_name(b)
    return bool(sa) and (sa == sb or (len(sa) > 5 and (sa in sb or sb in sa)))


def stays_and_food(lat, lon, city="", code=""):
    """Up to 8 places to stay and 10 places to eat near (lat, lon), closest
    and best-described first. Each says how far it is in km."""
    ck = (round(lat, 3), round(lon, 3), city.lower())
    if ck in _near_cache:
        return _near_cache[ck]

    places = []
    for km in (1.2, 4):
        places = _osm(lat, lon, km)
        if sum(p["group"] == "stay" for p in places) >= 4 and sum(p["group"] == "food" for p in places) >= 6:
            break

    listings = _guide_listings(city) if city else []
    for g in listings:
        match = next((p for p in places if p["group"] == g["group"] and _same(p["name"], g["name"])), None)
        if match:
            match["review"] = g["review"]
            match["price"] = g["price"]
            match["website"] = match["website"] or g["website"]
            match["checkin"] = g.get("checkin", "")
            match["wikidata"] = match.get("wikidata") or g.get("wikidata", "")
            match["image"] = match.get("image") or g.get("image", "")
        elif g["lat"] is not None and _dist(lat, lon, g["lat"], g["lon"]) <= 4:
            places.append({**g, "kind": "Hotel" if g["group"] == "stay" else "Restaurant",
                           "stars": None, "cuisine": "", "phone": "", "wheelchair": "", "known": bool(g.get("wikidata"))})

    for p in places:
        p["km"] = round(_dist(lat, lon, p["lat"], p["lon"]), 2) if p.get("lat") is not None else None
        p.setdefault("review", "")
        p.setdefault("price", "")
        cost = guide.parse_price(p["price"], code) if p["price"] else None
        p["price_usd"] = cost
        # more is known about it, it's closer, it's in the guide: higher up
        p["_rank"] = (2.5 if p["review"] else 0) + (1 if p["known"] else 0) + (p["stars"] or 0) * 0.8 \
            + (0.6 if p["cuisine"] else 0) + (0.4 if p["website"] else 0) - (p["km"] or 3) * 0.9

    def best(group, count):
        chosen, seen = [], set()
        for p in sorted((p for p in places if p["group"] == group), key=lambda p: -p["_rank"]):
            k = guide.simple_name(p["name"])
            if k in seen:
                continue
            seen.add(k)
            chosen.append({k2: v for k2, v in p.items() if not k2.startswith("_")})
            if len(chosen) == count:
                break
        return chosen

    level = guide.PRICE_LEVEL.get(code, guide.DEFAULT_PRICE_LEVEL)
    result = {
        "stays": best("stay", 12),
        "food": best("food", 10),
        # typical prices when a place doesn't give one, US dollars
        "typical": {"meal": guide.estimate_cost("food", code), "night": guide.round_cost(30 * level)},
        "source": "OpenStreetMap contributors" + (" and Wikivoyage" if listings else ""),
    }
    _near_cache[ck] = result
    return result


# ---------------------------------------------------------------------------
# A real photo of one place: from Wikimedia Commons (free to use, credited),
# found through its Wikidata entry or the file named on the map or in the guide.
# ---------------------------------------------------------------------------

WIKIDATA_API = "https://www.wikidata.org/w/api.php"
COMMONS_API = "https://commons.wikimedia.org/w/api.php"
_info_cache = {}


def _commons_file(value):
    """'File:Kinkaku-ji.jpg', a Commons URL or a bare name -> 'Kinkaku-ji.jpg' (or '')."""
    value = (value or "").strip()
    if not value:
        return ""
    if "commons.wikimedia.org" in value or value.lower().startswith("file:"):
        name = value.rsplit("/", 1)[-1].split(":", 1)[-1]
        return urllib.parse.unquote(name).replace("_", " ")[:200]
    if "/" in value or not re.search(r"\.(jpe?g|png|webp|tiff?)$", value, re.I):
        return ""   # a link somewhere else, or not a picture
    return value[:200]


def place_info(wikidata=None, file=None):
    """{photo: {url, credit, license, page} | None, summary, wiki_url}"""
    ck = (wikidata, file)
    if ck in _info_cache:
        return _info_cache[ck]
    summary, wiki_url = "", ""
    try:
        if wikidata:
            data = guide.get_json(WIKIDATA_API, {"action": "wbgetentities", "ids": wikidata, "props": "claims|sitelinks|descriptions",
                                                 "languages": "en", "sitefilter": "enwiki", "format": "json"})
            ent = data.get("entities", {}).get(wikidata, {})
            if not file:
                for claim in ent.get("claims", {}).get("P18", []):
                    v = claim.get("mainsnak", {}).get("datavalue", {}).get("value")
                    if v:
                        file = v
                        break
            title = ent.get("sitelinks", {}).get("enwiki", {}).get("title")
            if title:
                wiki_url = "https://en.wikipedia.org/wiki/" + urllib.parse.quote(title.replace(" ", "_"))
                ex = guide.get_json(guide.WIKIPEDIA_API, {"action": "query", "prop": "extracts", "exintro": 1, "explaintext": 1,
                                                          "exsentences": 3, "titles": title, "format": "json", "formatversion": 2})
                pages = ex.get("query", {}).get("pages", [])
                summary = (pages[0].get("extract") or "").strip() if pages else ""
            if not summary:
                summary = ent.get("descriptions", {}).get("en", {}).get("value", "")
        photo = None
        if file:
            data = guide.get_json(COMMONS_API, {"action": "query", "titles": "File:" + file, "prop": "imageinfo",
                                                "iiprop": "url|extmetadata", "iiurlwidth": 900, "format": "json", "formatversion": 2})
            pages = data.get("query", {}).get("pages", [])
            info = (pages[0].get("imageinfo") or [None])[0] if pages else None
            if info:
                meta = info.get("extmetadata", {})
                artist = guide.clean(re.sub(r"<[^>]+>", "", meta.get("Artist", {}).get("value", "")))[:80]
                photo = {
                    "url": info.get("thumburl") or info.get("url"),
                    "credit": artist or "Wikimedia Commons",
                    "license": meta.get("LicenseShortName", {}).get("value", ""),
                    "page": info.get("descriptionurl", ""),
                }
    except guide.GuideError:
        photo = None
    result = {"photo": photo, "summary": summary[:600], "wiki_url": wiki_url}
    _info_cache[ck] = result
    return result
