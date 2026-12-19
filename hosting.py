# hosting.py
# Where Driftwise is running, and what that allows:
#
#   - on your computer:  files can be written (people.db, reviews.json, city_cache.json)
#   - on Render:         a normal server, https
#   - on Vercel:         serverless functions with a READ-ONLY filesystem; only the
#                        temporary folder can be written, and it's wiped now and then
#
# Vercel sets VERCEL=1 and VERCEL_ENV to "production", "preview" or "development".
# Everything is read from the environment each time, so nothing here needs a restart.

import hashlib
import os
import tempfile
import urllib.parse
from pathlib import Path

# Which Supabase project is the test one, "driftwise-preview": the SHA-256 of its
# host name (xxxx.supabase.co). It's a fingerprint rather than the name because this
# code is public. It's fixed here, not a setting, so a wrong setting can't change it.
PREVIEW_DATABASE_HOST_SHA256 = "8eff7adbc577640f728108943fd3c0f7e13ca00211c9a6e1246c835f849f12c3"


def on_vercel():
    return os.environ.get("VERCEL", "").strip() == "1"


def on_render():
    return bool(os.environ.get("RENDER", "").strip())


def vercel_env():
    return os.environ.get("VERCEL_ENV", "").strip().lower()


def is_preview():
    """A Vercel preview deployment (any branch other than the production one)."""
    return on_vercel() and vercel_env() == "preview"


def read_only_disk():
    """True where the code's own folder can't be written (Vercel)."""
    return on_vercel()


def uses_https():
    """Served over https, so cookies can be marked Secure."""
    return on_render() or (on_vercel() and vercel_env() != "development")


def is_production():
    return on_render() or (on_vercel() and vercel_env() == "production")


def scratch_dir():
    """A folder that can always be written: the temporary folder on Vercel."""
    return Path(tempfile.gettempdir())


def _supabase_settings():
    url = os.environ.get("SUPABASE_URL", "").strip().rstrip("/")
    key = os.environ.get("SUPABASE_SECRET_KEY", "").strip()
    return (url, key) if url and key else (None, None)


def _is_preview_database(url):
    """Is this address the driftwise-preview project (however it's written)?"""
    try:
        host = (urllib.parse.urlsplit(url).hostname or "").rstrip(".")
    except ValueError:
        return False
    return hashlib.sha256(host.encode("utf-8")).hexdigest() == PREVIEW_DATABASE_HOST_SHA256


def _is_plain_https(url):
    """Just https://host: no http, port, path, user name or anything else."""
    try:
        return url == f"https://{urllib.parse.urlsplit(url).hostname}"
    except ValueError:
        return False


def database_problem():
    """Why the Supabase settings must not be used here, or None if they may be
    (or aren't set). The answer never contains the address or the key.

    Test sites and the real site must never share a database:
      - On Vercel, anything that isn't production may use a database only if
        PREVIEW_DATABASE is "on" AND the address is the driftwise-preview project.
      - Production (Render or Vercel) may never use the driftwise-preview project."""
    url, _ = _supabase_settings()
    if not url:
        return None
    if is_production():
        if _is_preview_database(url):
            return "the live site must not use the preview database"
        return None
    if on_vercel():
        if os.environ.get("PREVIEW_DATABASE", "").strip().lower() != "on":
            return "the database is turned off on preview deployments"
        if not (_is_preview_database(url) and _is_plain_https(url)):
            return "preview deployments may only use the preview database"
    return None


def supabase():
    """(url, secret key) for the Supabase database, or (None, None) if it isn't
    set up or must not be used here (see database_problem)."""
    if database_problem():
        return None, None
    return _supabase_settings()


def supabase_auth():
    """(url, publishable key) for Supabase Auth, or (None, None)."""
    url, secret = supabase()
    key = os.environ.get("SUPABASE_PUBLISHABLE_KEY", "").strip()
    if not url or not key.startswith("sb_publishable_") or secret.startswith("sb_publishable_"):
        return None, None      # (the prefixes catch the two keys being mixed up)
    return url, key


def account_mode():
    """Which account system this copy of the site uses:
      "supabase"  SUPABASE_PUBLISHABLE_KEY is set and everything is right: auth.py
      "off"       it's set, but something is missing or not allowed here. Accounts
                  are then unavailable, never quietly kept somewhere else
      "legacy"    it isn't set: the original accounts in people.py"""
    if not os.environ.get("SUPABASE_PUBLISHABLE_KEY", "").strip():
        return "legacy"
    return "supabase" if supabase_auth()[0] else "off"


def local_files_ok():
    """May accounts and reviews be kept in files next to the code? Not on a
    read-only disk, and not as a silent stand-in for a database that was refused."""
    return not read_only_disk() and not database_problem()


def site_address():
    """The public address, for the polite "who is asking" note sent to Wikipedia and OSM."""
    render = os.environ.get("RENDER_EXTERNAL_URL", "").strip()
    if render:
        return render
    vercel = os.environ.get("VERCEL_PROJECT_PRODUCTION_URL", "").strip()
    if vercel:
        return vercel if vercel.startswith("http") else f"https://{vercel}"
    return "running locally"
