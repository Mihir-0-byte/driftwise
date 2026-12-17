import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState } from "react";
import { Check, Loader2, Plus, Search, Sparkles } from "lucide-react";
import type { ActivityCategory, Trip } from "../types";
import { aiStatus, askAI, findPlaces, track, type FoundCity } from "../services/api";
import { addMinutes, money, uid } from "../lib/format";
import { findDestination } from "../data/destinations";
import { fromUSD, upsertActivity } from "../services/trips";

const TYPE_TO_CATEGORY: Record<string, ActivityCategory> = { sightseeing: "Sightseeing", food: "Food", shopping: "Shopping" };
const cache = new Map<string, FoundCity>();

/**
 * Real places for the trip's destination, from Driftwise's server
 * (Wikivoyage, Wikipedia, OpenStreetMap). Prices are per person, in dollars.
 */
export default function PlaceFinder({ trip, dayIndex }: { trip: Trip; dayIndex: number }) {
  const [data, setData] = useState<FoundCity | null>(cache.get(trip.destination.toLowerCase()) ?? null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("");
  const [added, setAdded] = useState<string[]>([]);
  const sample = findDestination(trip.destinationId);
  const day = trip.days[dayIndex];

  useEffect(() => {
    setData(cache.get(trip.destination.toLowerCase()) ?? null);
    setError("");
  }, [trip.destination]);

  async function load() {
    setLoading(true);
    setError("");
    try {
      const found = await findPlaces(trip.destination);
      cache.set(trip.destination.toLowerCase(), found);
      setData(found);
      track(`place-searched: ${found.city}`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  function add(name: string, about: string, area: string, costPerPersonUSD: number, category: ActivityCategory, coords?: { lat: number; lng: number }, duration = 90) {
    if (!day) return;
    const last = day.activities[day.activities.length - 1];
    upsertActivity(trip.id, day.id, {
      id: uid(),
      name,
      description: about,
      location: area ? `${area}, ${trip.destination}` : trip.destination,
      startTime: last ? addMinutes(last.startTime, last.duration + 30) : "09:30",
      duration,
      cost: fromUSD(costPerPersonUSD * trip.travellers, trip.currency),
      category,
      notes: "",
      coords,
    });
    setAdded((x) => [...x, name]);
  }

  const list = (data?.places ?? []).filter((p) => !filter || `${p.name} ${p.area} ${p.type}`.toLowerCase().includes(filter.toLowerCase()));
  const converted = trip.currency !== "USD";

  return (
    <section className="panel p-6 md:p-8" aria-labelledby="finder-title">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 id="finder-title" className="text-3xl">Find places</h2>
          <p className="mt-1 max-w-xl text-sm text-mute">
            Add to day {dayIndex + 1}. {converted ? `Prices are converted from US dollars at approximate rates.` : "Prices are rough estimates per person, times your group."}
          </p>
        </div>
      </div>

      {sample && (
        <div className="mt-6">
          <h3 className="font-sans text-sm font-medium tracking-normal">Popular in {sample.name}</h3>
          <ul className="mt-3 flex flex-wrap gap-2">
            {sample.attractions.map((a) => {
              const done = added.includes(a.name) || trip.days.some((d) => d.activities.some((x) => x.name === a.name));
              return (
                <li key={a.name}>
                  <button className="chip" disabled={done} aria-pressed={done} onClick={() => add(a.name, a.description, "", a.cost, a.category, { lat: a.lat, lng: a.lng }, a.duration)}>
                    {done ? <Check size={14} aria-hidden="true" /> : <Plus size={14} aria-hidden="true" />} {a.name}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <div className="mt-6 border-t border-line pt-6">
        {!data ? (
          <div className="flex flex-wrap items-center gap-4">
            <button className="btn btn-sky btn-sm" onClick={load} disabled={loading}>
              {loading ? <Loader2 size={15} className="animate-spin" aria-hidden="true" /> : <Search size={15} aria-hidden="true" />}
              <span>{loading ? `Looking up ${trip.destination}…` : `Look up real places in ${trip.destination}`}</span>
            </button>
            <span className="text-xs text-mute">From Wikivoyage, Wikipedia and OpenStreetMap. The first lookup can take up to 20 seconds.</span>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-mute">{data.places.length} places found in {data.city}</p>
              <input className="field max-w-xs py-1.5" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter places" aria-label="Filter places" />
            </div>
            <ul className="mt-4 grid max-h-[26rem] gap-2 overflow-y-auto pr-1 sm:grid-cols-2" data-lenis-prevent>
              <AnimatePresence initial={false}>
                {list.slice(0, 60).map((p, i) => {
                  const done = added.includes(p.name);
                  return (
                    <motion.li
                      key={p.name}
                      layout
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0, transition: { delay: Math.min(i, 12) * 0.03 } }}
                      exit={{ opacity: 0 }}
                      className="flex items-start gap-3 rounded-xl bg-paper p-3"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="font-medium leading-snug">{p.name}</p>
                        <p className="text-xs text-mute">
                          {p.area}, {p.type}, {p.cost ? `${p.estimated ? "≈ " : ""}${money(fromUSD(p.cost, trip.currency), trip.currency)} pp` : "free"}
                        </p>
                        {p.about && <p className="mt-1 line-clamp-2 text-sm text-ink/70">{p.about}</p>}
                      </div>
                      <button
                        className="icon-btn shrink-0 bg-paper"
                        disabled={done}
                        onClick={() => add(p.name, p.about, p.area, p.cost, TYPE_TO_CATEGORY[p.type] ?? "Sightseeing")}
                        aria-label={done ? `${p.name} added` : `Add ${p.name} to day ${dayIndex + 1}`}
                      >
                        {done ? <Check size={16} className="text-sky" /> : <Plus size={16} />}
                      </button>
                    </motion.li>
                  );
                })}
              </AnimatePresence>
            </ul>
            <p className="mt-3 text-xs text-mute">These places have no exact map position. Select one in your day and click the map to pin it.</p>
          </>
        )}
        {error && <p className="mt-3 text-sm text-sun-deep" role="alert">{error}</p>}
      </div>

      <AskBox trip={trip} />
    </section>
  );
}

/** Ask the AI about the destination. Only shown when the site owner has switched the AI on. */
function AskBox({ trip }: { trip: Trip }) {
  const [on, setOn] = useState(false);
  const [q, setQ] = useState("");
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    aiStatus().then(setOn);
  }, []);
  if (!on) return null;
  const plan = trip.days.map((d, i) => `Day ${i + 1}: ${d.activities.map((a) => a.name).join(", ") || "free"}`).join("; ").slice(0, 580);

  return (
    <div className="mt-6 border-t border-line pt-6">
      <h3 className="flex items-center gap-2 font-sans text-sm font-medium tracking-normal"><Sparkles size={15} className="text-sun-deep" aria-hidden="true" />Ask about {trip.destination}</h3>
      <form
        className="mt-3 flex flex-wrap gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          if (q.trim().length < 3) return;
          setBusy(true); setError(""); setAnswer("");
          try {
            setAnswer(await askAI(trip.destination, trip.country, q.trim(), plan));
            track("ai-question-asked");
          } catch (err) {
            setError((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <input className="field min-w-0 flex-1" value={q} maxLength={300} onChange={(e) => setQ(e.target.value)} placeholder="e.g. Is it worth renting a scooter?" aria-label="Your question" />
        <button className="btn btn-sky" disabled={busy || q.trim().length < 3}>
          {busy && <Loader2 size={16} className="animate-spin" aria-hidden="true" />}<span>{busy ? "Thinking…" : "Ask"}</span>
        </button>
      </form>
      <AnimatePresence>
        {answer && (
          <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="mt-4 rounded-xl bg-paper p-4 text-sm leading-relaxed" aria-live="polite">
            {answer}
            <p className="mt-2 text-xs text-mute">Written by AI. Double-check anything important.</p>
          </motion.div>
        )}
      </AnimatePresence>
      {error && <p className="mt-3 text-sm text-sun-deep" role="alert">{error}</p>}
    </div>
  );
}
