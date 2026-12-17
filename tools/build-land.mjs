// Builds public/data/land.bin: the positions of Earth's land as lat/lng pairs,
// sampled on an even (Fibonacci) grid. Run once: npm run land
// Source: three.js example texture earth_specular_2048.jpg (MIT): water is bright, land is dark.
import fs from "node:fs";
import sharp from "sharp";

const URL = "https://raw.githubusercontent.com/mrdoob/three.js/dev/examples/textures/planets/earth_specular_2048.jpg";
const res = await fetch(URL, { headers: { "User-Agent": "NightFlightBuild/1.0" } });
if (!res.ok) throw new Error(`download failed: ${res.status}`);
const { data, info } = await sharp(Buffer.from(await res.arrayBuffer())).greyscale().raw().toBuffer({ resolveWithObject: true });

const N = 110000;
const golden = Math.PI * (3 - Math.sqrt(5));
const out = [];
for (let i = 0; i < N; i++) {
  const y = 1 - (i / (N - 1)) * 2;
  const lat = (Math.asin(y) * 180) / Math.PI;
  const lng = ((((i * golden * 180) / Math.PI) % 360) + 540) % 360 - 180;
  const px = Math.min(info.width - 1, Math.floor(((lng + 180) / 360) * info.width));
  const py = Math.min(info.height - 1, Math.floor(((90 - lat) / 180) * info.height));
  if (data[py * info.width + px] < 90 && lat > -60) out.push(Math.round(lat * 100), Math.round(lng * 100));
}
fs.mkdirSync("public/data", { recursive: true });
fs.writeFileSync("public/data/land.bin", Buffer.from(new Int16Array(out).buffer));
console.log(`${out.length / 2} land points, ${(out.length * 2 / 1024).toFixed(0)} KB`);
