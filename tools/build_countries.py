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
