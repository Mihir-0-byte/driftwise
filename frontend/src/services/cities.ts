// Every city and town with 15,000+ people, in every country (GeoNames,
// CC BY 4.0). Loaded only when the planner needs it, then kept in memory.
import { COUNTRIES } from "../data/countries";

export interface City {
  name: string;
  /** ISO country code */
  code: string;
  country: string;
  lat: number;
  lng: number;
  /** population, in thousands */
  pop: number;
}

type Raw = Record<string, [string, number, number, number][]>;

let loading: Promise<Raw> | null = null;
export function loadCities() {
  loading ??= fetch("/data/cities.json").then((r) => {
    if (!r.ok) throw new Error("Couldn't load the city list.");
    return r.json() as Promise<Raw>;
  });
  loading.catch(() => { loading = null; });
  return loading;
}

const names = typeof Intl !== "undefined" && "DisplayNames" in Intl ? new Intl.DisplayNames(["en"], { type: "region" }) : null;
const OURS = new Map(COUNTRIES.map((c) => [c.code, c.name]));
/** English name for any country or territory code. */
export function countryName(code: string) {
  return OURS.get(code) ?? names?.of(code) ?? code;
}

// "São Paulo" matches "sao paulo"
export const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

const toCity = (code: string, r: [string, number, number, number]): City => ({ name: r[0], code, country: countryName(code), lat: r[1], lng: r[2], pop: r[3] });

/** A country's cities, biggest first. */
export async function citiesIn(code: string) {
  const raw = await loadCities();
  return (raw[code] ?? []).map((r) => toCity(code, r));
}

let index: { key: string; code: string; r: [string, number, number, number] }[] | null = null;
/** Cities whose name starts with (or, failing that, contains) what's typed; bigger cities first. */
export async function searchCities(q: string, limit = 6, code?: string) {
  const s = fold(q);
  if (s.length < 2) return [];
  const raw = await loadCities();
  if (!index) {
    index = [];
    for (const [c, list] of Object.entries(raw)) for (const r of list) index.push({ key: fold(r[0]), code: c, r });
  }
  const pool = code ? index.filter((x) => x.code === code) : index;
  const starts = pool.filter((x) => x.key.startsWith(s));
  const list = starts.length >= limit ? starts : [...starts, ...pool.filter((x) => !x.key.startsWith(s) && x.key.includes(s))];
  return list
    .sort((a, b) => Number(b.key === s) - Number(a.key === s) || b.r[3] - a.r[3])
    .slice(0, limit)
    .map((x) => toCity(x.code, x.r));
}

export const formatPop = (k: number) => (k >= 1000 ? `${(k / 1000).toFixed(k >= 10000 ? 0 : 1)}M people` : `${k}k people`);
