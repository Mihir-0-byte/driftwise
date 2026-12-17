// Talks to Driftwise's own Python server (server.py). These are the only
// network calls in the app; everything else runs in the browser.

export interface FoundPlace {
  name: string;
  area: string;
  type: "sightseeing" | "food" | "shopping" | string;
  /** Per person, US dollars */
  cost: number;
  about: string;
  /** True when the price is a rough guess rather than from a guide */
  estimated: boolean;
  /** Where it is, when the guide or map knows */
  coords?: { lat: number; lng: number };
}

export interface FoundCity {
  city: string;
  country: string;
  lat: number;
  lng: number;
  places: FoundPlace[];
  tips: string[];
}

async function post<T>(url: string, body: unknown, timeoutMs = 60_000): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Something went wrong. Please try again.");
    return data as T;
  } catch (e) {
    if ((e as Error).name === "AbortError") throw new Error("That took too long. Please try again.");
    if (e instanceof TypeError) throw new Error("Couldn't reach Driftwise's server. Check your connection.");
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

interface RawPlace { name: string; type: string; cost: number; about?: string; estimated?: boolean; lat?: number | null; lon?: number | null }

/** Real places for any city, town or village, from Wikivoyage, Wikipedia and OpenStreetMap. */
export async function findPlaces(query: string): Promise<FoundCity> {
  const raw = await post<{ city: string; country: string; lat: number; lon: number; areas: Record<string, RawPlace[]>; tips?: string[] }>(
    "/api/places",
    { city: query },
    90_000
  );
  const places: FoundPlace[] = [];
  const seen = new Set<string>();
  for (const [area, list] of Object.entries(raw.areas || {})) {
    for (const p of list) {
      const key = p.name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const coords = typeof p.lat === "number" && typeof p.lon === "number" ? { lat: p.lat, lng: p.lon } : undefined;
      places.push({ name: p.name, area, type: p.type, cost: Number(p.cost) || 0, about: p.about || "", estimated: !!p.estimated, coords });
    }
  }
  const tips = (raw.tips || []).map((t) => t.replace(/\|.*$/, "").replace(/\{\{|\}\}/g, "").trim()).filter(Boolean);
  return { city: raw.city, country: raw.country, lat: raw.lat, lng: raw.lon, places, tips };
}

export async function aiStatus(): Promise<boolean> {
  try {
    const res = await fetch("/api/status");
    return res.ok ? Boolean((await res.json()).ai) : false;
  } catch {
    return false;
  }
}

export async function askAI(city: string, country: string, question: string, plan: string) {
  const data = await post<{ answer: string }>("/api/ask", { city, country, question, plan }, 100_000);
  return data.answer;
}

/** Counts an action in GoatCounter when the site owner has switched it on. */
export function track(name: string) {
  const gc = (window as unknown as { goatcounter?: { count: (o: object) => void } }).goatcounter;
  try {
    gc?.count({ path: name.replace(/^\//, ""), title: name, event: true });
  } catch {
    /* counting must never break the app */
  }
}

export interface NearbyPlace {
  name: string;
  group: "stay" | "food";
  kind: string;
  lat: number;
  lon: number;
  /** official hotel star class, from OpenStreetMap */
  stars: number | null;
  cuisine: string;
  website: string;
  phone?: string;
  hours?: string;
  street: string;
  /** the travel guide's own short review, when it has one */
  review: string;
  /** the guide's price text, and the same in US dollars when it could be read */
  price: string;
  price_usd: number | null;
  /** distance from the point asked about */
  km: number | null;
  /** leads to a real photo: a Wikidata entry, or a Wikimedia Commons file name */
  wikidata?: string;
  image?: string;
}

export interface Nearby {
  stays: NearbyPlace[];
  food: NearbyPlace[];
  /** typical prices there (US dollars): a meal per person, a night for a double room */
  typical: { meal: number; night: number };
  source: string;
}

const nearbyCache = new Map<string, Promise<Nearby>>();
/** Hotels and restaurants near a point (OpenStreetMap, with Wikivoyage reviews). */
export function findNearby(lat: number, lng: number, city: string, code = ""): Promise<Nearby> {
  const key = `${lat.toFixed(3)},${lng.toFixed(3)},${city}`;
  if (!nearbyCache.has(key)) {
    const p = post<Nearby>("/api/nearby", { lat, lon: lng, city, code }, 90_000);
    p.catch(() => nearbyCache.delete(key));
    nearbyCache.set(key, p);
  }
  return nearbyCache.get(key)!;
}

export interface PlaceInfo {
  photo: { url: string; credit: string; license: string; page: string } | null;
  summary: string;
  wiki_url: string;
}

const infoCache = new Map<string, Promise<PlaceInfo>>();
/** A real photo (Wikimedia Commons, credited) and a short summary for a place. */
export function placeInfo(wikidata?: string, file?: string): Promise<PlaceInfo> {
  const q = new URLSearchParams();
  if (wikidata) q.set("wikidata", wikidata);
  if (file) q.set("file", file);
  const key = q.toString();
  if (!infoCache.has(key)) {
    const p = fetch(`/api/placeinfo?${key}`).then(async (r) => {
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "Couldn't load the details.");
      return d as PlaceInfo;
    });
    p.catch(() => infoCache.delete(key));
    infoCache.set(key, p);
  }
  return infoCache.get(key)!;
}
