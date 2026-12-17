// Downloads each destination photo once and saves small, fast WebP copies in public/photos.
// Run: node scripts/photos.mjs   (needs src/data/photos.json; skips photos already done)
import fs from "node:fs";
import sharp from "sharp";

const UA = { "User-Agent": "DriftwisePhotoFinder/1.0 (travel planner project)" };
const list = JSON.parse(fs.readFileSync("src/data/photos.json", "utf8"));
const sizes = [640, 1280, 1920];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(url) {
  for (let i = 0; i < 6; i++) {
    const res = await fetch(url, { headers: UA });
    if (res.ok) return Buffer.from(await res.arrayBuffer());
    if (res.status !== 429) throw new Error(`${res.status} ${url}`);
    await wait(4000 * (i + 1));
  }
  throw new Error("still rate limited: " + url);
}

for (const [key, info] of Object.entries(list)) {
  if (fs.existsSync(`public/photos/${key}-1920.webp`)) continue;
  // Wikimedia serves standard widths only: try 1920, then 1280, then the original file
  const tries = [];
  if (info.src.includes("/thumb/")) {
    for (const w of [1920, 1280]) tries.push(info.src.replace(/\/\d+px-([^/]+)$/, `/${w}px-$1`));
    tries.push(info.src.replace("/thumb/", "/").replace(/\/\d+px-[^/]+$/, ""));
  } else tries.push(info.src);
  let buf = null;
  for (const url of tries) {
    try { buf = await get(url); break; } catch (e) { console.log("  skip", e.message.slice(0, 60)); await wait(800); }
  }
  if (!buf) { console.log("FAILED", key); continue; }
  for (const w of sizes) {
    await sharp(buf).rotate().resize({ width: w, withoutEnlargement: true }).webp({ quality: w > 1000 ? 72 : 70 }).toFile(`public/photos/${key}-${w}.webp`);
  }
  const meta = await sharp(buf).metadata();
  info.width = meta.width; info.height = meta.height;
  console.log("saved", key);
  await wait(1500);
}
fs.writeFileSync("src/data/photos.json", JSON.stringify(list, null, 1));
console.log("done");
