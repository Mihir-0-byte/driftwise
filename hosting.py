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

import os
import tempfile
from pathlib import Path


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


def supabase():
    """(url, secret key) for the Supabase database, or (None, None).

    Preview deployments never use the database, even if its settings were
    added there by mistake: previews are for trying changes, and must not be
    able to read or change real accounts."""
    if is_preview():
        return None, None
    url = os.environ.get("SUPABASE_URL", "").strip().rstrip("/")
    key = os.environ.get("SUPABASE_SECRET_KEY", "").strip()
    return (url, key) if url and key else (None, None)


def site_address():
    """The public address, for the polite "who is asking" note sent to Wikipedia and OSM."""
    render = os.environ.get("RENDER_EXTERNAL_URL", "").strip()
    if render:
        return render
    vercel = os.environ.get("VERCEL_PROJECT_PRODUCTION_URL", "").strip()
    if vercel:
        return vercel if vercel.startswith("http") else f"https://{vercel}"
    return "running locally"
