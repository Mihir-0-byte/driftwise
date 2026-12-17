// Makes the Explore globe's textures from NASA originals. Run from the frontend folder:
//   node ../tools/build-globe-textures.mjs <folder with the NASA originals>
// Day: NASA Earth Observatory, Blue Marble Next Generation (topography & bathymetry).
// Night: NASA Earth Observatory, Black Marble 2012 (Earth at Night).
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(path.resolve("package.json"));
const sharp = require("sharp");
sharp.cache(false);

const src = process.argv[2];
const out = path.resolve("public/data");
const OPTS = { limitInputPixels: false };

for (const w of [4096, 2048]) {
  await sharp(path.join(src, "world-topo-bathy-21600.jpg"), OPTS)
    .resize(w, w / 2, { kernel: "lanczos3" })
    .jpeg({ quality: 86, mozjpeg: true })
    .toFile(path.join(out, `globe-day-${w}.jpg`));
  await sharp(path.join(src, "blackmarble-2012-3km.jpg"), OPTS)
    .resize(w, w / 2, { kernel: "lanczos3" })
    .jpeg({ quality: 88, mozjpeg: true })
    .toFile(path.join(out, `globe-night-${w}.jpg`));
  console.log("globe textures", w);
}
