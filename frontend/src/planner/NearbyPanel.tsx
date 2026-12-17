import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { BedDouble, Check, ExternalLink, Footprints, Info, Loader2, MapPin, Navigation, Star, Utensils } from "lucide-react";
import type { Activity, Trip } from "../types";
import { findNearby, placeInfo, type Nearby, type NearbyPlace, type PlaceInfo } from "../services/api";
import { fromUSD, setStay, upsertActivity } from "../services/trips";
import { isLunch } from "../services/autoplan";
import { distanceKm, money, travelLeg, uid } from "../lib/format";
import { COUNTRIES } from "../data/countries";

const EASE = [0.16, 1, 0.3, 1] as const;
type Pt = { lat: number; lng: number };
const mid = (pts: Pt[]) => ({ lat: pts.reduce((s, p) => s + p.lat, 0) / pts.length, lng: pts.reduce((s, p) => s + p.lng, 0) / pts.length });

/**
 * Hotels and restaurants that fit the plan.
 *  - Restaurants are found around the stops of the day you're looking at,
 *    and each one says which of that day's stops it's closest to.
 *  - Hotels are found around the middle of the whole trip, and say how far
 *    they are, on average, from all your stops. They're sorted by rating.
 * Hotels are ranked by their official star class (1 to 5, from
 * OpenStreetMap) where it's known; travel-guide reviews come from Wikivoyage.
 * Hovering a place shows its real photo (Wikimedia Commons) when there is
 * one, or a map of exactly where it is. Free data only: no keys, no costs.
 */
export default function NearbyPanel({ trip, dayIndex }: { trip: Trip; dayIndex: number }) {
  const day = trip.days[dayIndex];
  const [tab, setTab] = useState<"stay" | "food">("stay");
  const [data, setData] = useState<Nearby | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Set<string>>(new Set());

  const dayStops = useMemo(() => (day?.activities.filter((a) => a.coords) ?? []) as (Activity & { coords: Pt })[], [day]);
  const tripStops = useMemo(() => trip.days.flatMap((d) => d.activities.filter((a) => a.coords)) as (Activity & { coords: Pt })[], [trip.days]);
  // where to look: the day's stops for food, the whole trip for a place to stay
  const centre = useMemo(() => {
    const pts = (tab === "food" ? dayStops : tripStops).map((a) => a.coords);
    if (pts.length) return mid(pts);
    return trip.center ?? null;
  }, [tab, dayStops, tripStops, trip.center]);
  const code = useMemo(() => COUNTRIES.find((c) => c.name.toLowerCase() === trip.country.toLowerCase())?.code ?? "", [trip.country]);
  const key = centre ? `${tab}:${centre.lat.toFixed(3)},${centre.lng.toFixed(3)}` : "";

  useEffect(() => {
    if (!centre) return;
    let live = true;
    setBusy(true);
    setError("");
    findNearby(centre.lat, centre.lng, trip.destination, code)
      .then((d) => { if (live) setData(d); })
      .catch((e: Error) => { if (live) setError(e.message); })
      .finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, trip.destination, code]);

  // each place, measured against the plan, then sorted
  const list = useMemo(() => {
    if (!data) return [];
    const raw = tab === "stay" ? data.stays : data.food;
    const rows = raw.map((p) => {
      const at = { lat: p.lat, lng: p.lon };
      const nearest = dayStops.map((s) => ({ s, km: distanceKm(at, s.coords) })).sort((a, b) => a.km - b.km)[0];
      const avg = tripStops.length ? tripStops.reduce((t, s) => t + distanceKm(at, s.coords), 0) / tripStops.length : null;
      return { p, nearest, avg };
    });
    const stars = (x: NearbyPlace) => x.stars ?? -1;
    const picked = (x: NearbyPlace) => (x.review ? 1 : 0);
    if (tab === "stay") {
      // highest official rating first; then the guide's picks; then closest to everything you'll do
      rows.sort((a, b) => stars(b.p) - stars(a.p) || picked(b.p) - picked(a.p) || (a.avg ?? 9) - (b.avg ?? 9));
    } else {
      // close to today's stops first (within a 15-minute walk), the guide's picks first among them
      const near = (x: typeof rows[number]) => ((x.nearest?.km ?? 9) < 1.2 ? 0 : 1);
      rows.sort((a, b) => near(a) - near(b) || picked(b.p) - picked(a.p) || (a.nearest?.km ?? 9) - (b.nearest?.km ?? 9));
    }
    return rows.slice(0, 10);
  }, [data, tab, dayStops, tripStops]);

  if (!day) return null;

  const mealCost = (p: NearbyPlace) => fromUSD((p.price_usd ?? data!.typical.meal) * trip.travellers, trip.currency);
  // a typical night there, scaled by the hotel's star class when it's known
  const nightCost = (p: NearbyPlace) => fromUSD(p.price_usd ?? data!.typical.night * (p.stars ? [0.6, 0.75, 1, 1.6, 2.6][Math.min(5, Math.max(1, Math.round(p.stars))) - 1] : 1) * Math.max(1, Math.ceil(trip.travellers / 2)), trip.currency);

  // a restaurant becomes the day's lunch or dinner (meals always stay in the plan)
  const setMeal = (p: NearbyPlace, which: "lunch" | "dinner") => {
    const current = day.activities.find((a) => (which === "lunch" ? isLunch(a) : a.category === "Food" && a.startTime >= "18:00"));
    upsertActivity(trip.id, day.id, {
      ...(current ?? { id: uid(), startTime: which === "lunch" ? "12:30" : "19:30", duration: which === "lunch" ? 75 : 90, category: "Food" as const }),
      name: p.name,
      description: p.review || [p.kind, p.cuisine && `serving ${p.cuisine}`].filter(Boolean).join(", "),
      location: p.street ? `${p.street}, ${trip.destination}` : `${p.name}, ${trip.destination}`,
      cost: mealCost(p),
      notes: p.price_usd ? "" : "Price is an estimate.",
      coords: { lat: p.lat, lng: p.lon },
    });
    setDone((s) => new Set(s).add(`${p.name}:${which}`));
  };
  const chooseStay = (p: NearbyPlace, avg: number | null) => {
    setStay(trip.id, {
      name: p.name,
      area: p.street || (avg != null ? `about ${avg.toFixed(1)} km from your stops` : trip.destination),
      checkIn: "15:00",
      nightly: nightCost(p),
      notes: [p.stars ? `${p.stars}-star hotel` : "", p.price_usd ? "Price from the travel guide; check when booking." : "Nightly price is an estimate; check when booking."].filter(Boolean).join(" · "),
    });
  };

  return (
    <section className="panel p-6 md:p-8" aria-labelledby="nearby-title">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 id="nearby-title" className="text-3xl">{tab === "stay" ? "Places to stay" : `Where to eat on day ${dayIndex + 1}`}</h2>
          <p className="mt-1 text-sm text-mute">
            {tab === "stay"
              ? `Close to everything in your ${trip.days.length}-day plan${list.some((x) => x.p.stars) ? ", highest rated first" : ""}.`
              : `Near ${dayStops.length ? `day ${dayIndex + 1}'s stops` : trip.destination}. Pick one for lunch or dinner.`}
          </p>
        </div>
        <div className="flex gap-1.5" role="tablist" aria-label="Show">
          <button role="tab" aria-selected={tab === "stay"} className="chip" aria-pressed={tab === "stay"} onClick={() => setTab("stay")}><BedDouble size={14} aria-hidden="true" />Hotels</button>
          <button role="tab" aria-selected={tab === "food"} className="chip" aria-pressed={tab === "food"} onClick={() => setTab("food")}><Utensils size={14} aria-hidden="true" />Restaurants</button>
        </div>
      </div>

      {!centre && <p className="mt-6 text-sm text-mute">This trip has no map position yet, so there's nothing to search around.</p>}
      {busy && !data && <p className="mt-8 flex items-center gap-2 text-sm text-mute"><Loader2 size={16} className="animate-spin" aria-hidden="true" />Looking around your plan…</p>}
      {error && !busy && <p className="mt-6 text-sm text-sun-deep" role="alert">{error}</p>}

      {data && (
        <>
          {busy && <p className="mt-4 flex items-center gap-2 text-xs text-mute"><Loader2 size={13} className="animate-spin" aria-hidden="true" />Updating…</p>}
          <AnimatePresence mode="wait">
            <motion.ul
              key={key}
              className="mt-6 grid gap-3 md:grid-cols-2"
              initial="hidden" animate="shown" exit={{ opacity: 0, transition: { duration: 0.15 } }}
              variants={{ hidden: {}, shown: { transition: { staggerChildren: 0.05 } } }}
            >
              {list.length === 0 && <li className="text-sm text-mute md:col-span-2">Nothing mapped close by. Try another day.</li>}
              {list.map(({ p, nearest, avg }, i) => (
                <PlaceCard
                  key={`${p.name}-${i}`}
                  p={p} trip={trip} rank={tab === "stay" && p.stars ? i + 1 : 0}
                  price={tab === "stay" ? `${p.price_usd ? "" : "≈ "}${money(nightCost(p), trip.currency)} a night` : `${p.price_usd ? "" : "≈ "}${money(mealCost(p), trip.currency)} for ${trip.travellers}`}
                  where={tab === "stay"
                    ? (avg != null ? `${avg.toFixed(1)} km from your stops on average` : null)
                    : (nearest ? `${legText(nearest.km)} from ${nearest.s.name}` : null)}
                >
                  {tab === "stay" ? (
                    <button className="btn btn-line btn-sm" onClick={() => chooseStay(p, avg)} disabled={trip.stay?.name === p.name}>
                      {trip.stay?.name === p.name ? <><Check size={14} aria-hidden="true" /><span>Your stay</span></> : <span>Stay here</span>}
                    </button>
                  ) : (
                    <>
                      {(["lunch", "dinner"] as const).map((m) => (
                        <button key={m} className="btn btn-line btn-sm" onClick={() => setMeal(p, m)}>
                          {done.has(`${p.name}:${m}`) ? <Check size={14} aria-hidden="true" /> : null}<span>{m === "lunch" ? "Lunch" : "Dinner"}</span>
                        </button>
                      ))}
                    </>
                  )}
                </PlaceCard>
              ))}
            </motion.ul>
          </AnimatePresence>
          <p className="mt-5 text-[11px] text-mute">
            Places: OpenStreetMap contributors. Reviews: Wikivoyage. Photos: Wikimedia Commons. Ratings are the hotel's official star class (out of 5), shown where it's known.
            Prices marked ≈ are typical for the area, not quotes.
          </p>
        </>
      )}
    </section>
  );
}

function legText(km: number) {
  const l = travelLeg({ lat: 0, lng: 0 }, { lat: km / 111, lng: 0 });
  return `${l.mode === "walk" ? `${l.minutes} min walk` : `${l.minutes} min ride`}`;
}

function Stars({ value, size = 12 }: { value: number; size?: number }) {
  return (
    <span className="flex items-center gap-0.5" aria-label={`${value.toFixed(1)} out of 5`}>
      {[0, 1, 2, 3, 4].map((i) => {
        const fill = Math.max(0, Math.min(1, value - i));
        return (
          <span key={i} className="relative inline-block" style={{ width: size, height: size }}>
            <Star size={size} className="absolute inset-0 text-white/25" aria-hidden="true" />
            <span className="absolute inset-0 overflow-hidden" style={{ width: `${fill * 100}%` }}>
              <Star size={size} className="fill-[#f5c451] text-[#f5c451]" aria-hidden="true" />
            </span>
          </span>
        );
      })}
    </span>
  );
}

function PlaceCard({ p, trip, rank, price, where, children }: { p: NearbyPlace; trip: Trip; rank: number; price: string; where: string | null; children: React.ReactNode }) {
  const ref = useRef<HTMLLIElement>(null);
  const [open, setOpen] = useState(false);
  const timer = useRef(0);
  const enter = () => { clearTimeout(timer.current); timer.current = window.setTimeout(() => setOpen(true), 320); };
  const leave = () => { clearTimeout(timer.current); timer.current = window.setTimeout(() => setOpen(false), 200); };
  const q = encodeURIComponent(`${p.name}, ${trip.destination}`);
  const maps = `https://www.google.com/maps/search/?api=1&query=${q}`;
  return (
    <motion.li
      ref={ref}
      onPointerEnter={(e) => e.pointerType === "mouse" && enter()}
      onPointerLeave={(e) => e.pointerType === "mouse" && leave()}
      variants={{ hidden: { opacity: 0, y: 18 }, shown: { opacity: 1, y: 0, transition: { duration: 0.55, ease: EASE } } }}
      className="flex flex-col rounded-2xl border border-white/10 bg-white/[0.04] p-4 transition-colors hover:border-white/25"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex items-center gap-2 font-medium">
            {rank > 0 && rank <= 3 && <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-white text-[10px] font-bold text-[#111113]">{rank}</span>}
            <span className="truncate">{p.name}</span>
          </p>
          <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-mute">
            {p.stars ? (
              <span className="flex items-center gap-1.5 text-ink" title="Official hotel star class">
                <b className="tabular-nums">{p.stars}/5</b><Stars value={p.stars} />
              </span>
            ) : null}
            {p.review && <span className="rounded-full bg-white/10 px-2 py-0.5 text-[10px] text-ink-2">Guide's pick</span>}
            <span>{p.kind}{p.cuisine ? ` · ${p.cuisine}` : ""}</span>
          </p>
        </div>
        <span className="shrink-0 text-right text-sm tabular-nums">{price}</span>
      </div>
      {where && (
        <p className="mt-3 flex items-center gap-1.5 text-xs text-ink-2">
          {where.includes("walk") ? <Footprints size={12} aria-hidden="true" /> : where.includes("ride") ? <Navigation size={12} aria-hidden="true" /> : <MapPin size={12} aria-hidden="true" />}{where}
        </p>
      )}
      {p.review && <p className="mt-2 line-clamp-2 text-sm text-ink-2">“{p.review}”</p>}
      <div className="mt-auto flex flex-wrap items-center gap-2 pt-4">
        <button className="flex items-center gap-1 text-xs text-ink-2 underline-offset-2 hover:text-ink hover:underline" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          <Info size={12} aria-hidden="true" />Details
        </button>
        <a className="flex items-center gap-1 text-xs text-ink-2 underline-offset-2 hover:text-ink hover:underline" href={maps} target="_blank" rel="noreferrer">Google Maps<ExternalLink size={11} aria-hidden="true" /></a>
        <span className="ml-auto flex gap-1.5">{children}</span>
      </div>
      {createPortal(
        <AnimatePresence>{open && <PlaceHover anchor={ref} p={p} maps={maps} tripadvisor={`https://www.tripadvisor.com/Search?q=${q}`} onEnter={() => clearTimeout(timer.current)} onLeave={leave} onClose={() => setOpen(false)} />}</AnimatePresence>,
        document.body
      )}
    </motion.li>
  );
}

/** The card that floats beside a place: its real photo (or exactly where it is), rating and the guide's review. */
function PlaceHover({ anchor, p, maps, tripadvisor, onEnter, onLeave, onClose }: { anchor: React.RefObject<HTMLLIElement | null>; p: NearbyPlace; maps: string; tripadvisor: string; onEnter: () => void; onLeave: () => void; onClose: () => void }) {
  const [info, setInfo] = useState<PlaceInfo | null>(null);
  const [loading, setLoading] = useState(!!(p.wikidata || p.image));
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const W = 360;

  useEffect(() => {
    if (!p.wikidata && !p.image) return;
    let live = true;
    placeInfo(p.wikidata || undefined, p.image || undefined)
      .then((x) => live && setInfo(x)).catch(() => undefined).finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [p.wikidata, p.image]);

  useEffect(() => {
    const place = () => {
      const r = anchor.current?.getBoundingClientRect();
      if (!r) return;
      const right = r.right + 12 + W < innerWidth;
      const left = right ? r.right + 12 : Math.max(8, r.left - 12 - W);
      const top = Math.max(12, Math.min(r.top - 20, innerHeight - 520));
      setPos(innerWidth < 640 ? { left: 8, top: Math.max(12, Math.min(r.bottom + 8, innerHeight - 520)) } : { left, top });
    };
    place();
    addEventListener("scroll", onClose, { passive: true, once: true });
    addEventListener("resize", place);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    addEventListener("keydown", esc);
    return () => { removeEventListener("resize", place); removeEventListener("keydown", esc); removeEventListener("scroll", onClose); };
  }, [anchor, onClose]);

  if (!pos) return null;
  return (
    <motion.div
      role="dialog"
      aria-label={`${p.name} details`}
      onPointerEnter={onEnter}
      onPointerLeave={onLeave}
      initial={{ opacity: 0, y: 10, scale: 0.97 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 6, scale: 0.98, transition: { duration: 0.15 } }}
      transition={{ duration: 0.3, ease: EASE }}
      className="fixed z-[260] max-h-[520px] overflow-y-auto rounded-2xl border border-white/15 bg-[#141416]/95 text-[#f4f4f5] shadow-[0_30px_60px_-20px_rgb(0_0_0/0.8)] backdrop-blur-xl"
      style={{ left: pos.left, top: pos.top, width: Math.min(W, innerWidth - 16) }}
      data-lenis-prevent
    >
      {/* the place itself: its photo, or the exact spot on the map */}
      <div className="relative h-44 overflow-hidden rounded-t-2xl bg-white/5">
        {info?.photo?.url ? (
          <>
            <motion.img src={info.photo.url} alt={p.name} className="h-full w-full object-cover" initial={{ scale: 1.08, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ duration: 0.6 }} />
            <a href={info.photo.page} target="_blank" rel="noreferrer" className="absolute bottom-1.5 right-2 max-w-[90%] truncate rounded bg-black/55 px-1.5 py-0.5 text-[10px] text-white/80 hover:underline">
              Photo: {info.photo.credit}{info.photo.license ? `, ${info.photo.license}` : ""}
            </a>
          </>
        ) : loading ? (
          <div className="grid h-full place-items-center"><Loader2 size={18} className="animate-spin text-white/60" aria-label="Loading photo" /></div>
        ) : (
          <SpotMap lat={p.lat} lng={p.lon} />
        )}
      </div>

      <div className="p-4">
        <p className="text-lg font-medium leading-snug">{p.name}</p>
        {p.stars ? (
          <p className="mt-1 flex items-center gap-2 text-sm"><b className="tabular-nums">{p.stars}/5</b><Stars value={p.stars} size={14} /><span className="text-white/55">official star class</span></p>
        ) : null}
        <p className="mt-1 text-xs text-white/55">{[p.kind, p.cuisine, p.street].filter(Boolean).join(" · ")}</p>
        {p.hours && <p className="mt-2 text-xs text-white/60">Open: {p.hours}</p>}

        {p.review ? (
          <blockquote className="mt-4 border-t border-white/10 pt-4 text-sm text-white/80">
            “{p.review}”
            <span className="mt-1 block text-[11px] text-white/45">Review by Wikivoyage's travel writers{p.price ? ` · ${p.price}` : ""}</span>
          </blockquote>
        ) : null}
        {info?.summary && (
          <p className="mt-4 border-t border-white/10 pt-4 text-sm text-white/75">
            {info.summary} {info.wiki_url && <a href={info.wiki_url} target="_blank" rel="noreferrer" className="text-white/50 underline">Wikipedia</a>}
          </p>
        )}
        {!p.review && !info?.summary && <p className="mt-4 border-t border-white/10 pt-4 text-sm text-white/60">No write-up yet. See what visitors say below.</p>}

        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-white/10 pt-3 text-xs">
          <a href={maps} target="_blank" rel="noreferrer" className="flex items-center gap-1 font-medium hover:underline">Reviews on Google Maps<ExternalLink size={11} aria-hidden="true" /></a>
          <a href={tripadvisor} target="_blank" rel="noreferrer" className="flex items-center gap-1 hover:underline">Tripadvisor<ExternalLink size={11} aria-hidden="true" /></a>
          {p.website && /^https?:\/\//.test(p.website) && <a href={p.website} target="_blank" rel="noreferrer" className="flex items-center gap-1 hover:underline">Website<ExternalLink size={11} aria-hidden="true" /></a>}
        </div>
      </div>
    </motion.div>
  );
}

/** Exactly where the place is: the OpenStreetMap tile around it, with a pin. */
function SpotMap({ lat, lng }: { lat: number; lng: number }) {
  const z = 17;
  const n = 2 ** z;
  const x = ((lng + 180) / 360) * n;
  const r = (lat * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n;
  const tx = Math.floor(x), ty = Math.floor(y);
  // a 3x3 patch of map tiles, shifted so the place sits in the middle
  const ox = (x - tx) * 256, oy = (y - ty) * 256;
  return (
    <div className="relative h-full w-full overflow-hidden">
      <div className="map-tiles absolute" style={{ left: `calc(50% - ${256 + ox}px)`, top: `calc(50% - ${256 + oy}px)`, width: 768, height: 768 }}>
        {[-1, 0, 1].flatMap((dx) => [-1, 0, 1].map((dy) => (
          <img key={`${dx},${dy}`} alt="" src={`https://tile.openstreetmap.org/${z}/${tx + dx}/${ty + dy}.png`}
            className="absolute h-64 w-64 max-w-none" style={{ left: (dx + 1) * 256, top: (dy + 1) * 256 }} />
        )))}
      </div>
      <span className="absolute left-1/2 top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-[#c98d4f] shadow-[0_0_0_6px_rgb(201_141_79/0.3)]" />
      <span className="absolute bottom-1.5 right-2 rounded bg-black/55 px-1.5 py-0.5 text-[10px] text-white/80">© OpenStreetMap</span>
    </div>
  );
}
