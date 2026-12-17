# limits.py
# Rate limits ("at most N tries in M minutes") for sign-in, sign-up, reviews
# and the AI.
#
# On Vercel the site runs as several short-lived copies at once, so counts kept
# in memory aren't shared: a password guesser could get extra tries, and the
# daily AI limit (which protects your NVIDIA credits) could be passed. So when
# Supabase is set up, every counted action is written to a small table,
# "rate_events", which every copy reads (see README.md for the SQL).
#
# Privacy: the visitor's IP address is never stored. It's replaced by a
# scrambled code (an HMAC made with SECRET_KEY) that can't be turned back into
# the address, and old rows are deleted after two days.
#
# Without Supabase (your computer, preview deployments), or if Supabase can't
# be reached, the counts are kept in memory as before, so limits always apply.

import hashlib
import hmac
import json
import os
import random
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import defaultdict, deque

import hosting

TABLE = "rate_events"
KEEP_SECONDS = 2 * 24 * 3600

_lock = threading.Lock()
_memory = defaultdict(deque)          # (kind, who) -> times
_warned = {"done": False}


def _code_for(kind, who):
    """A scrambled, fixed-length code for this visitor (never the IP itself)."""
    secret = os.environ.get("SECRET_KEY", "") or "driftwise-rate-limits"
    return hmac.new(secret.encode(), f"{kind}|{who}".encode(), hashlib.sha256).hexdigest()[:40]


def _iso(t):
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(t))


def _parse_iso(text):
    text = str(text).replace("Z", "+00:00")
    try:
        from datetime import datetime
        return datetime.fromisoformat(text).timestamp()
    except ValueError:
        return time.time()


def _supabase_request(method, query, body=None, prefer=None):
    url, key = hosting.supabase()
    headers = {"apikey": key, "Content-Type": "application/json", "Accept": "application/json"}
    if key.startswith("eyJ"):
        headers["Authorization"] = f"Bearer {key}"
    if prefer:
        headers["Prefer"] = prefer
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(f"{url}/rest/v1/{TABLE}?{query}", data=data, method=method, headers=headers)
    with urllib.request.urlopen(req, timeout=8) as response:
        raw = response.read().decode("utf-8")
        return json.loads(raw) if raw.strip() else None


def _warn_once(err):
    if not _warned["done"]:
        _warned["done"] = True
        print(f"limits.py: shared rate limits unavailable ({type(err).__name__}); "
              "counting in memory instead. Is the rate_events table created?", file=sys.stderr)


# ---------------------------------------------------------------------------

def check(kind, who, most, seconds=None, since=None):
    """How many seconds to wait if (kind, who) has already used `most` tries in the
    last `seconds` (or since the time `since`); None if another try is allowed."""
    now = time.time()
    start = since if since is not None else now - seconds
    if hosting.supabase()[0]:
        try:
            query = urllib.parse.urlencode({
                "select": "at", "kind": f"eq.{kind}", "who": f"eq.{_code_for(kind, who)}",
                "at": f"gte.{_iso(start)}", "order": "at.asc", "limit": str(most),
            })
            rows = _supabase_request("GET", query) or []
            if len(rows) < most:
                return None
            oldest = _parse_iso(rows[0].get("at"))
            return max(1, round((oldest + (seconds or 0)) - now)) if seconds else max(1, round(86400 - (now - start)))
        except (urllib.error.URLError, OSError, ValueError) as err:
            _warn_once(err)   # fall through to memory, so a limit still applies
    with _lock:
        times = _memory[(kind, who)]
        while times and times[0] < start:
            times.popleft()
        if len(times) < most:
            return None
        return max(1, round((times[0] + (seconds or 0)) - now)) if seconds else max(1, round(86400 - (now - start)))


def record(kind, who):
    """Count one try for (kind, who)."""
    now = time.time()
    with _lock:
        _memory[(kind, who)].append(now)   # memory always counts too, as a fallback
        times = _memory[(kind, who)]
        while times and now - times[0] > KEEP_SECONDS:
            times.popleft()
    if hosting.supabase()[0]:
        try:
            _supabase_request("POST", "", {"kind": kind, "who": _code_for(kind, who)}, "return=minimal")
            if random.random() < 0.02:   # now and then, clear out rows older than two days
                _supabase_request("DELETE", urllib.parse.urlencode({"at": f"lt.{_iso(now - KEEP_SECONDS)}"}), prefer="return=minimal")
        except (urllib.error.URLError, OSError, ValueError) as err:
            _warn_once(err)


def start_of_today_utc():
    now = time.gmtime()
    return time.time() - (now.tm_hour * 3600 + now.tm_min * 60 + now.tm_sec)


def reset_memory():
    """Forget the in-memory counts (used by the tests to act like a fresh copy of the server)."""
    with _lock:
        _memory.clear()
