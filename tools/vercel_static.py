# tools/vercel_static.py
# Vercel's build step (see vercel.json): puts the React site's files where
# Vercel's CDN serves them.
#
# Vercel serves the public/ folder from its CDN (fast, cached worldwide). The
# React build lives in site/ (made with `npm run build` in frontend/ and
# committed), so this copies its files across:
#
#   site/assets  site/photos  site/video  site/audio  site/data   ->  public/...
#
# site/index.html is NOT copied: Flask (server.py) keeps serving it, so the page
# still gets the visitor counter, the "always check for a newer version"
# header and proper 404 codes.
#
# public/ is made fresh on every deploy and is never committed (.gitignore).
# Uses only Python's standard library.
#
#   python3 tools/vercel_static.py              (what Vercel runs)
#   python tools/vercel_static.py --out SOME_DIR  (try it on your computer)

import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SITE = ROOT / "site"
FOLDERS = ["assets", "photos", "video", "audio", "data"]


def build(out):
    index = SITE / "index.html"
    if not index.is_file():
        sys.exit("vercel_static.py: site/index.html is missing. Run `npm run build` in frontend/ and commit site/.")
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)
    count = size = 0
    for name in FOLDERS:
        src = SITE / name
        if not src.is_dir():
            sys.exit(f"vercel_static.py: site/{name}/ is missing. Rebuild the frontend.")
        shutil.copytree(src, out / name)
        for f in (out / name).rglob("*"):
            if f.is_file():
                count += 1
                size += f.stat().st_size
    # every script and stylesheet the page asks for must be there
    html = index.read_text(encoding="utf-8")
    import re
    for ref in re.findall(r'(?:src|href)="/(assets/[^"]+)"', html):
        if not (out / ref).is_file():
            sys.exit(f"vercel_static.py: site/index.html needs /{ref}, which isn't in site/. Rebuild the frontend.")
    print(f"vercel_static.py: copied {count} files ({size / 1e6:.1f} MB) into {out}")


if __name__ == "__main__":
    args = sys.argv[1:]
    target = Path(args[args.index("--out") + 1]).resolve() if "--out" in args else ROOT / "public"
    build(target)
