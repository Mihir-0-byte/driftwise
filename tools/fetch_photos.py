"""Finds a free photo for each sample destination on Wikipedia and saves the links.
Run: python tools/fetch_photos.py   (writes frontend/src/data/photos.json)"""
import json, urllib.parse, urllib.request, time
from pathlib import Path

TITLES = {
    "kyoto": "Fushimi Inari-taisha", "lisbon": "Belém Tower", "banff": "Moraine Lake",
    "santorini": "Oia, Greece", "marrakech": "Jemaa el-Fnaa", "reykjavik": "Hallgrímskirkja",
    "cusco": "Machu Picchu", "queenstown": "Milford Sound", "cape-town": "Table Mountain",
    "hanoi": "Hoàn Kiếm Lake", "ubud": "Tanah Lot", "patagonia": "Torres del Paine National Park",
    "serengeti": "Serengeti National Park", "amalfi": "Positano", "new-york": "Brooklyn Bridge",
    "hampi": "Hampi", "luang-prabang": "Kuang Si Falls", "maldives": "Malé", "zermatt": "Matterhorn",
    "goa": "Palolem Beach",
}
UA = {"User-Agent": "DriftwisePhotoFinder/1.0 (travel planner project)"}
out = {}
for key, title in TITLES.items():
    url = "https://en.wikipedia.org/api/rest_v1/page/summary/" + urllib.parse.quote(title.replace(" ", "_"))
    try:
        d = json.load(urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=30))
    except Exception as e:
        print(key, "FAILED", e); continue
    img = d.get("originalimage") or d.get("thumbnail")
    thumb = (d.get("thumbnail") or {}).get("source", "")
    if not img:
        print(key, "no image"); continue
    src = img["source"]
    # Ask Wikimedia for a 1600px-wide copy when the original is bigger
    if "/thumb/" in thumb and img.get("width", 0) > 1600:
        base = thumb.rsplit("/", 1)[0]
        src = f"{base}/1600px-{base.rsplit('/', 1)[1]}"
    out[key] = {"src": src, "width": img.get("width"), "height": img.get("height"),
                "credit": f"Photo via Wikipedia: {d.get('title', title)}",
                "page": d.get("content_urls", {}).get("desktop", {}).get("page", "")}
    print(key, "->", src.rsplit("/", 1)[-1][:70])
    time.sleep(0.3)
Path("frontend/src/data").mkdir(parents=True, exist_ok=True)
Path("frontend/src/data/photos.json").write_text(json.dumps(out, indent=1, ensure_ascii=False), encoding="utf-8")
print(len(out), "photos saved")
