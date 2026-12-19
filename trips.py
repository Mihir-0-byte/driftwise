# trips.py
# Each person's profile, saved trips and favourites, in the Supabase tables made by
# supabase/migrations (used with auth.py; the original accounts use people.py).
#
#   - Every request uses the signed-in person's OWN token, so the database's Row
#     Level Security decides what they can see and change. The secret key is never
#     used here, and has no rights on these tables.
#   - Every trip has a version number that goes up by one with each save. A save
#     names the version it started from, and the id of the save that made it (a
#     trip that was deleted and made again starts at version 1 again, so the
#     number alone isn't enough). If the trip has moved on since, nothing is
#     changed and the page gets the newer copy back, so a save can never silently
#     overwrite another one.

import json
import math
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

import auth
import hosting
import people

DOWN = "Your trips are unavailable right now. Please try again later."
# What Postgres and PostgREST say when the trip itself is the problem
BAD_TRIP = {"23514", "23502", "22P02", "22P05", "22021", "22003", "22007", "22008", "PGRST102"}


class _Refused(Exception):
    def __init__(self, code, message):
        super().__init__(code)
        self.code, self.message = code, message


def _request(method, table, query, token, body=None):
    url, key = hosting.supabase_auth()
    if not url or not token:
        raise people.AccountError(people.unavailable_message(), 503)
    headers = {"apikey": key, "Authorization": f"Bearer {token}", "Accept": "application/json",
               "Content-Type": "application/json", "Prefer": "return=representation"}
    data = json.dumps(body, allow_nan=False).encode("utf-8") if body is not None else None
    req = urllib.request.Request(f"{url}/rest/v1/{table}?{urllib.parse.urlencode(query)}", data=data, method=method, headers=headers)
    try:
        with auth.opener.open(req, timeout=15) as response:
            rows = json.loads(response.read().decode("utf-8") or "[]")
        if not isinstance(rows, list):
            raise ValueError("not a list")
        return rows
    except urllib.error.HTTPError as e:
        if e.code == 401:
            raise people.AccountError("Please sign in again.", 401) from None
        if not 400 <= e.code < 500:
            raise people.AccountError(DOWN, 503) from None
        try:
            answer = json.loads(e.read().decode("utf-8"))
            code, message = str(answer.get("code")), str(answer.get("message"))
        except (ValueError, AttributeError, OSError):
            code = message = "unknown"
        raise _Refused(code, message) from None
    except (OSError, ValueError):
        # (after a timeout the save may or may not have happened: the page tries
        # again, and its save id shows whether the first try worked)
        raise people.AccountError(DOWN, 503) from None


def _problem(refused, message="That trip can't be saved.", code="bad_trip"):
    """The error to show for a refusal that isn't about versions."""
    if refused.code in BAD_TRIP:
        return people.AccountError(message, 422, code)
    print(f"trips.py: the database refused: {re.sub(r'[^A-Za-z0-9]', '?', refused.code)[:20]}", file=sys.stderr)
    return people.AccountError(DOWN, 503)


# ---------------------------------------------------------------------------
# 1. PROFILES
# ---------------------------------------------------------------------------

def with_profile(person, token):
    """The person, with the name and home currency from their profile. Sign-in still
    works if it can't be read just now: then the name comes from Supabase Auth."""
    person = {**person, "currency": None}
    try:
        rows = _request("GET", "profiles", {"select": "display_name,home_currency", "id": f"eq.{person['id']}", "limit": "1"}, token)
    except (_Refused, people.AccountError):
        return person
    if not rows:
        print("trips.py: an account has no profile row. Is migration 0001 applied?", file=sys.stderr)
        return person
    return {**person, "name": str(rows[0].get("display_name") or "").strip() or person["name"], "currency": rows[0].get("home_currency")}


def edit_profile(person, body, token):
    """Change the name and/or home currency. Returns the person as they are now."""
    change = {}
    if "name" in body:
        change["display_name"] = people.clean_name(body["name"])
    if "currency" in body:
        if not isinstance(body["currency"], str) or not re.fullmatch(r"[A-Z]{3}", body["currency"], re.ASCII):
            raise people.AccountError("Please choose a currency from the list.")
        change["home_currency"] = body["currency"]
    if not change:
        raise people.AccountError("There's nothing to change.")
    try:
        rows = _request("PATCH", "profiles", {"id": f"eq.{person['id']}", "select": "display_name,home_currency"}, token, change)
    except _Refused as e:
        raise _problem(e, "Your profile couldn't be saved with that.", "bad_profile") from None
    if not rows:
        raise people.AccountError("Your profile couldn't be saved right now. Please try again later.", 503)
    return {**person, "name": rows[0]["display_name"], "currency": rows[0]["home_currency"]}


# ---------------------------------------------------------------------------
# 2. TRIPS
# ---------------------------------------------------------------------------

def _text(value, most):
    return " ".join(str(value).split())[:most] if isinstance(value, str) else ""


def _date(value):
    try:
        time.strptime(value, "%Y-%m-%d")
        return value if len(value) == 10 else None
    except (TypeError, ValueError):
        return None


def _number(value, low, high):
    ok = isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) and low <= value <= high
    return value if ok else None


def _row(trip):
    """The trip as the database keeps it: the whole plan, plus summary columns.
    A summary that doesn't fit its column is left out; the plan itself is kept exactly."""
    start, end = _date(trip.get("startDate")), _date(trip.get("endDate"))
    travellers = _number(trip.get("travellers"), 1, 99)
    currency = trip.get("currency")
    return {
        "name": _text(trip.get("name"), 120) or "Trip",
        "destination": _text(trip.get("destination"), 120),
        "country": _text(trip.get("country"), 80),
        "start_date": start,
        "end_date": end if not (start and end and end < start) else None,
        "travellers": int(travellers) if travellers is not None else None,
        "budget": _number(trip.get("budget"), 0, 999_999_999_999),
        "currency": currency if isinstance(currency, str) and re.fullmatch(r"[A-Z]{3}", currency) else None,
        "data": trip,
    }


def _mine(person_id, trip_id=None, base=None):
    # (Row Level Security already limits this to the person's own rows; naming
    # the owner as well means a mistake in either place still can't leak)
    query = {"user_id": f"eq.{person_id}"}
    if trip_id is not None:
        query["client_id"] = f"eq.{trip_id}"
    if base is not None:
        version, save_id = base
        query["version"] = f"eq.{version}"
        query["data->>saveId"] = f"eq.{save_id}" if save_id else "is.null"
    return query


def list_trips(person_id, token):
    """(trips, {trip id: version}), newest first."""
    try:
        rows = _request("GET", "trips", {"select": "client_id,version,data", **_mine(person_id),
                                         "order": "updated_at.desc", "limit": str(people.MAX_TRIPS)}, token)
        return [r["data"] for r in rows], {str(r["client_id"]): int(r["version"]) for r in rows}
    except _Refused as e:
        raise _problem(e) from None
    except (KeyError, TypeError, ValueError):
        raise people.AccountError(DOWN, 503) from None


def _current(person_id, trip_id, token):
    rows = _request("GET", "trips", {"select": "version,data", **_mine(person_id, trip_id), "limit": "1"}, token)
    return rows[0] if rows else None


def parse_version(text):
    """The X-Trip-Version header: "new" for a trip that was never saved (None), or
    what the page started from, "3/abc123": the version and its save id. It's
    required: without it we couldn't tell whether a save would overwrite someone else's."""
    if text == "new":
        return None
    found = re.fullmatch(r"(\d{1,9})/([A-Za-z0-9_-]{0,64})", text or "", re.ASCII)
    if found:
        return int(found[1]), found[2]
    raise people.AccountError("This page is out of date. Please reload it.", 428, "version_needed")


class Conflict(people.AccountError):
    """The trip has changed since. Carries the account's copy for the page."""

    def __init__(self, row):
        super().__init__("This trip was changed on another device.", 409, "conflict")
        self.extra = {"trip": row["data"], "version": row["version"]}


def save_trip(person_id, trip_id, trip, base, token):
    """Save a trip that started from `base` (see parse_version). Returns its new version."""
    if not people.TRIP_ID_RE.fullmatch(trip_id or "") or trip.get("id") != trip_id:
        raise people.AccountError("That trip can't be saved.", 422, "bad_trip")
    try:
        size = len(json.dumps(trip, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8"))
    except ValueError:      # (not-a-number, or broken text)
        raise people.AccountError("That trip can't be saved.", 422, "bad_trip") from None
    if size > people.MAX_TRIP_BYTES:
        raise people.AccountError("That trip is too big to save.", 413, "too_big")
    row, full = _row(trip), False
    try:
        if base:
            rows = _request("PATCH", "trips", {**_mine(person_id, trip_id, base), "select": "version"}, token, row)
        else:
            try:
                rows = _request("POST", "trips", {"select": "version"}, token, {"client_id": trip_id, **row})
            except _Refused as e:
                full = e.code == "P0001" and "limit" in e.message
                if e.code != "23505" and not full:
                    raise
                rows = []           # it exists already, or the account is full
        if rows:
            return int(rows[0]["version"])
        now = _current(person_id, trip_id, token)
    except _Refused as e:
        raise _problem(e) from None
    if now:
        # The same save arriving twice (a lost answer, a repeated request) isn't a conflict
        mine = trip.get("saveId")
        if isinstance(mine, str) and mine and isinstance(now["data"], dict) and now["data"].get("saveId") == mine:
            return int(now["version"])
        raise Conflict(now)
    if full:
        raise people.AccountError(f"You can keep up to {people.MAX_TRIPS} trips. Delete one to save another.", 422, "trip_limit")
    if base:
        raise people.AccountError("This trip was deleted on another device.", 410, "deleted")
    raise people.AccountError(DOWN, 503)    # (it was deleted at this very moment: the page tries again)


def delete_trip(person_id, trip_id, base, token):
    """Delete the version the person was looking at. If it was changed on another
    device since, it's kept. Deleting a trip that's already gone is fine."""
    if not people.TRIP_ID_RE.fullmatch(trip_id or ""):
        raise people.AccountError("That trip can't be found.", 404)
    try:
        if base and _request("DELETE", "trips", {**_mine(person_id, trip_id, base), "select": "version"}, token):
            return
        now = _current(person_id, trip_id, token)
    except _Refused as e:
        raise _problem(e) from None
    if now:
        raise Conflict(now)


# ---------------------------------------------------------------------------
# 3. FAVOURITES (the hearts in Explore)
# ---------------------------------------------------------------------------
# Adding one twice, or removing one that's gone, is fine: the page can safely
# repeat a request whose answer got lost.

def _place(place_id):
    if not re.fullmatch(r"[a-z0-9-]{1,64}", place_id or "", re.ASCII):
        raise people.AccountError("That place can't be saved.", 422, "bad_favorite")
    return f"eq.{place_id}"


def list_favorites(person_id, token):
    try:
        rows = _request("GET", "favorites", {"select": "destination_id", "user_id": f"eq.{person_id}",
                                             "order": "created_at.asc", "limit": "500"}, token)
        return [str(r["destination_id"]) for r in rows]
    except _Refused as e:
        raise _problem(e) from None
    except (KeyError, TypeError):
        raise people.AccountError(DOWN, 503) from None


def add_favorite(person_id, place_id, token):
    same = {"user_id": f"eq.{person_id}", "destination_id": _place(place_id), "select": "destination_id"}
    try:
        _request("POST", "favorites", {"select": "destination_id"}, token, {"destination_id": place_id})
    except _Refused as e:
        if e.code == "23505":
            return                  # it's there already
        if e.code == "P0001" and "limit" in e.message:
            if _request("GET", "favorites", same, token):
                return              # (a full account is told so even about one it already has)
            raise people.AccountError("You can save up to 500 places. Remove one to add another.", 422, "favorite_limit") from None
        raise _problem(e, "That place can't be saved.", "bad_favorite") from None


def remove_favorite(person_id, place_id, token):
    try:
        _request("DELETE", "favorites", {"user_id": f"eq.{person_id}", "destination_id": _place(place_id), "select": "destination_id"}, token)
    except _Refused as e:
        raise _problem(e) from None
