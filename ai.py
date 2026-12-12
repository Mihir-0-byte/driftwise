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
# NVIDIA retires models from time to time (Llama 3.3 70B was removed in late 2026).
# The site tries these in order and remembers the first one that answers.
# To pick a model yourself, set NVIDIA_MODEL in .env or in Render.
MODELS = [m for m in [
    os.environ.get("NVIDIA_MODEL", "").strip(),
    "mistralai/mistral-large-4-1t-a52b",
    "nvidia/nemotron-3.5-lightning-30b-a3b",
    "google/gemma-3-12b-it",
] if m]
_working_model = {"name": None}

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
    # Try the model that worked last time first, then the rest of the list
    order = [_working_model["name"]] if _working_model["name"] else []
    order += [m for m in MODELS if m not in order]
    for model in order:
        try:
            text = _ask_model(key, model, system, user, max_tokens, temperature)
        except _ModelGone:
            continue  # retired or unknown: try the next model
        _working_model["name"] = model
        return text
    raise AIError("The AI models this site uses are no longer available. Set NVIDIA_MODEL to a current one.", 502)


class _ModelGone(Exception):
    pass


def _ask_model(key, model, system, user, max_tokens, temperature):
    body = json.dumps({
        "model": model,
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
        if e.code in (404, 410):
            raise _ModelGone(model) from e
        raise AIError(f"The AI service returned an error ({e.code}). Please try again.", 502) from e
    except OSError as e:
        raise AIError("Couldn't reach the AI service. Please try again.", 502) from e
    try:
        text = data["choices"][0]["message"]["content"] or ""
    except (KeyError, IndexError, TypeError) as e:
        raise AIError("The AI gave an empty answer. Please try again.", 502) from e
    # Some models think out loud inside <think> tags first: keep only the answer
    if "</think>" in text:
        text = text.split("</think>", 1)[1]
    return text.strip()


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
