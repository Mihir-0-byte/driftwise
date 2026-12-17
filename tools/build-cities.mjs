// Turns GeoNames' cities15000.txt (every city or town with 15,000+ people,
// CC BY 4.0, https://www.geonames.org) into frontend/public/data/cities.json:
//   { "JP": [["Tokyo", 35.69, 139.69, 8336], ...], ... }  (population in thousands, biggest first)
// Run from the driftwise folder:  node tools/build-cities.mjs <path to cities15000.txt>
import fs from "node:fs";

const src = process.argv[2];
const out = "frontend/public/data/cities.json";
const byCountry = {};
let n = 0;
for (const line of fs.readFileSync(src, "utf8").split("\n")) {
  const c = line.split("\t");
  if (c.length < 15) continue;
  const [name, lat, lng, code, pop] = [c[1], +c[4], +c[5], c[8], +c[14]];
  if (!code || !name) continue;
  (byCountry[code] ??= []).push([name, Math.round(lat * 100) / 100, Math.round(lng * 100) / 100, Math.round(pop / 1000)]);
  n++;
}
for (const list of Object.values(byCountry)) list.sort((a, b) => b[3] - a[3]);
fs.writeFileSync(out, JSON.stringify(byCountry));
console.log(`${n} cities in ${Object.keys(byCountry).length} countries and territories -> ${out} (${Math.round(fs.statSync(out).size / 1024)} KB)`);

// a gzip copy for the server to send (about a third of the size)
import zlib from "node:zlib";
fs.writeFileSync(out + ".gz", zlib.gzipSync(fs.readFileSync(out), { level: 9 }));
console.log(`gzip copy: ${Math.round(fs.statSync(out + ".gz").size / 1024)} KB`);
