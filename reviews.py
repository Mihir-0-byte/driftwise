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
#   - On Vercel the disk is read-only: reviews need Supabase there, and are
#     off on preview deployments unless the preview database is switched on
#     there (see hosting.py).

import json
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

import hosting
import limits

LOCAL_FILE = Path(__file__).parent / "reviews.json"
TABLE = "reviews"
NEW_PER_VISITOR_PER_HOUR = 3


class ReviewError(Exception):
    """Something the visitor should hear about. `status` is the web error code."""

    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def _supabase():
    return hosting.supabase()


def available():
    """Can reviews be stored here? Not on a read-only disk without Supabase."""
    return bool(_supabase()[0]) or hosting.local_files_ok()


def storage_name():
    return "supabase" if _supabase()[0] else "local file"


# ---------------------------------------------------------------------------
# 1. CHECKING A NEW REVIEW
# ---------------------------------------------------------------------------

def check_limit(visitor):
    if limits.check("review", visitor, NEW_PER_VISITOR_PER_HOUR, 3600):
        raise ReviewError("Thanks for all the feedback! Please try again in an hour.", 429)
    limits.record("review", visitor)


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
    if not available():
        raise ReviewError("Reviews can't be sent on this deployment.", 503)
    url, key = _supabase()
    if url:
        # The server's key isn't allowed to write "approved": the database itself
        # sets it to false, so no review can ever arrive already approved.
        row = {k: v for k, v in review.items() if k != "approved"}
        _request("POST", f"{url}/rest/v1/{TABLE}", key, row, {"Prefer": "return=minimal"})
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
    elif not available():
        rows = []   # (Vercel without Supabase, e.g. a preview: no reviews to show)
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
