import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useState } from "react";
import {
  ArrowUpRight, Baby, Bird, Building2, CalendarRange, Camera, Castle, Church, Coffee, Drama, Flower2, Footprints, Globe2, Loader2,
  MapPin, Martini, Minus, Mountain, Palette, Plus, ShoppingBag, Soup, Sun, TreePalm, Trees, Users, Utensils, Wallet, type LucideIcon,
} from "lucide-react";
import type { TripInput } from "../services/trips";
import { DESTINATIONS } from "../data/destinations";
import { dayCount, money } from "../lib/format";
import { findPlaces, type FoundCity } from "../services/api";
import { requireSignIn } from "../services/account";
import { readSession, writeSession } from "../services/storage";
import { COUNTRIES, type Country } from "../data/countries";
import CountryPicker from "./CountryPicker";
import { formatPop, searchCities, type City } from "../services/cities";
import { INTERESTS } from "../services/autoplan";

const VIBE_ICON: Record<string, LucideIcon> = {
  Food: Utensils, Culture: Drama, Nature: Trees, Adventure: Mountain, Relaxation: Sun, Nightlife: Martini, Shopping: ShoppingBag,
  "Family-friendly": Baby, "Slow travel": Coffee, History: Castle, "Art & museums": Palette, Architecture: Building2, Beaches: TreePalm,
  Hiking: Footprints, Wildlife: Bird, Photography: Camera, "Wellness & spa": Flower2, "Street food": Soup, Spiritual: Church,
};
import { convert, currencyList, currencyName, currencyOfCountry, loadRates, rateText, roundFor, useRates } from "../services/money";


/** What was typed before leaving to sign in with Google, once. */
export function takeDraft(): TripInput | null {
  try {
    const draft = JSON.parse(readSession("draft") ?? "null") as TripInput | null;
    writeSession("draft", null);
    return draft?.startDate ? draft : null;
  } catch {
    return null;
  }
}

interface Props {
  initial: TripInput;
  submitLabel: string;
  onSubmit: (input: TripInput, matchedSample: boolean, found?: FoundCity) => void;
  /** new trips: also look up the city's real places so a full plan can be built */
  buildPlan?: boolean;
  onCancel?: () => void;
  /** called as the details are typed (the welcome screen's globe follows the destination) */
  onDraft?: (draft: TripInput) => void;
}

/**
 * Trip details. Picking a sample destination gives map coordinates instantly;
 * any other place is looked up on Driftwise's server to find it on the map.
 */
export default function TripForm({ initial, submitLabel, onSubmit, onCancel, onDraft, buildPlan = false }: Props) {
  const [v, setV] = useState<TripInput>(initial);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState<false | true | Country>(false);
  // a country picked from the list: plan from its capital, already placed on the map
  const pickCountry = (c: Country, city?: City) => {
    if (city) pickCity(city);
    else setV((x) => ({ ...x, destination: c.capital, country: c.name, destinationId: undefined, center: { lat: c.lat, lng: c.lng } }));
    setPicking(false);
  };
  // any city or town on Earth with 15,000+ people, placed on the map straight away
  const pickCity = (c: City) =>
    setV((x) => ({ ...x, destination: c.name, country: c.country, destinationId: undefined, center: { lat: c.lat, lng: c.lng } }));
  const [cityHits, setCityHits] = useState<City[]>([]);
  useEffect(() => {
    const q = v.destination.trim();
    if (q.length < 2 || v.center) { setCityHits([]); return; }
    let live = true;
    const t = setTimeout(() => searchCities(q, 6).then((r) => live && setCityHits(r)).catch(() => undefined), 120);
    return () => { live = false; clearTimeout(t); };
  }, [v.destination, v.center]);
  const set = <K extends keyof TripInput>(k: K, val: TripInput[K]) => setV((x) => ({ ...x, [k]: val }));
  const rates = useRates();
  useEffect(() => { loadRates(); }, []);
  const currencies = useMemo(() => currencyList(rates.rates), [rates]);
  // the destination's own money, for the hint under the budget
  const localCur = useMemo(() => {
    const c = COUNTRIES.find((x) => x.name.toLowerCase() === v.country.trim().toLowerCase());
    if (c) return currencyOfCountry(c.code);
    const d = DESTINATIONS.find((x) => x.name.toLowerCase() === v.destination.trim().toLowerCase());
    return d ? currencyOfCountry(COUNTRIES.find((x) => x.name === d.country)?.code) : undefined;
  }, [v.country, v.destination]);
  useEffect(() => { onDraft?.(v); }, [v, onDraft]);

  const suggestions = useMemo(() => {
    const q = v.destination.trim().toLowerCase();
    if (!q || DESTINATIONS.some((d) => d.name.toLowerCase() === q)) return [];
    return DESTINATIONS.filter((d) => `${d.name} ${d.country}`.toLowerCase().includes(q)).slice(0, 4);
  }, [v.destination]);
  // countries matching what's typed (by country or capital name)
  const countryHits = useMemo(() => {
    const q = v.destination.trim().toLowerCase();
    if (q.length < 2 || v.center) return [];
    return COUNTRIES.filter((c) => c.name.toLowerCase().startsWith(q)).slice(0, 2);
  }, [v.destination, v.center]);

  const days = dayCount(v.startDate, v.endDate);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (!v.destination.trim()) return setError("Where are you going?");
    if (v.endDate < v.startDate) return setError("The return date is before the departure date.");
    if (days > 30) return setError("Trips can be up to 30 days long.");
    if (v.travellers < 1 || v.budget < 0) return setError("Use at least 1 traveller and a budget of 0 or more.");
    // anyone can fill in the form; making the itinerary needs an account (what they typed stays put)
    if (buildPlan) {
      writeSession("draft", JSON.stringify(v));       // (signing in with Google leaves this page)
      const ok = await requireSignIn(`Sign in to plan ${v.destination.trim().split(",")[0]}`);
      writeSession("draft", null);
      if (!ok) return;
    }

    const sample = DESTINATIONS.find((d) => d.name.toLowerCase() === v.destination.trim().toLowerCase());
    // no name field: a new trip is called after where it goes; an edited one keeps its name unless the place changed
    const place = v.destination.trim();
    const keepName = v.name.trim() && place.toLowerCase() === initial.destination.trim().toLowerCase();
    let input: TripInput = { ...v, destination: place, name: keepName ? v.name.trim() : `${place.split(",")[0]} trip` };
    if (sample) {
      input = { ...input, destination: sample.name, country: sample.country, destinationId: sample.id, center: { lat: sample.lat, lng: sample.lng } };
      if (buildPlan) {
        // our own picks come first; the city's other real places fill the remaining days
        setBusy(true);
        let found: FoundCity | undefined;
        try { found = await findPlaces(`${sample.name}, ${sample.country}`); } catch { /* the plan still fills every day */ }
        setBusy(false);
        return onSubmit(input, true, found);
      }
    } else if (!input.center || buildPlan) {
      // any other city on Earth: find it, and its real sights, food and shops
      setBusy(true);
      let found: FoundCity | undefined;
      const tries = input.country && !input.destination.includes(",") ? [`${input.destination}, ${input.country}`, input.destination] : [input.destination];
      let lastErr: Error | null = null;
      for (const q of tries) {
        try { found = await findPlaces(q); break; } catch (err) { lastErr = err as Error; }
      }
      setBusy(false);
      if (found) {
        input = { ...input, destination: found.city, country: found.country || input.country, destinationId: undefined, center: input.center ?? { lat: found.lat, lng: found.lng } };
        return onSubmit(input, false, found);
      }
      if (!input.center) return setError(`${lastErr?.message ?? "Couldn't find that place."} You can also pick a country from the list.`);
      // we know where it is but found no places: still make the trip, with empty days
    }
    onSubmit(input, !!sample);
  }

  const nights = Math.max(0, days - 1);
  const shiftDays = (n: number) => {
    // move the return date, keeping the trip at least one day long
    const d = new Date(v.endDate + "T00:00:00");
    d.setDate(d.getDate() + n);
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    if (iso >= v.startDate) set("endDate", iso);
  };

  return (
    <form onSubmit={submit} className="grid gap-5">
      <AnimatePresence>{picking && <CountryPicker onPick={pickCountry} onClose={() => setPicking(false)} initialCountry={typeof picking === "object" ? picking : undefined} />}</AnimatePresence>

      {/* WHERE */}
      <div className="relative">
        <label className="group flex items-center gap-3 rounded-2xl border border-line bg-paper/60 px-4 py-3 transition focus-within:border-sky focus-within:shadow-[0_0_0_4px_rgb(47_212_196/0.15)]">
          <MapPin size={20} className="shrink-0 text-sky" aria-hidden="true" />
          <span className="sr-only">Destination</span>
          <input
            className="min-w-0 flex-1 bg-transparent text-lg outline-none placeholder:text-mute"
            value={v.destination}
            onChange={(e) => setV((x) => ({ ...x, destination: e.target.value, center: undefined, destinationId: undefined }))}
            placeholder="Where to? Any city, town or village"
            autoComplete="off"
          />
          {v.center && v.country && <span className="hidden shrink-0 rounded-full bg-sky-soft px-2.5 py-1 text-xs text-sky-deep sm:block">{v.country}</span>}
        </label>
        {(suggestions.length > 0 || countryHits.length > 0 || cityHits.length > 0) && (
          <motion.ul initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} className="absolute inset-x-0 top-full z-20 mt-2 overflow-hidden rounded-2xl border border-line bg-paper shadow-2xl">
            {suggestions.map((d) => (
              <li key={d.id}>
                <button type="button" className="flex w-full items-center justify-between px-4 py-3 text-left text-sm hover:bg-cloud"
                  onClick={() => setV((x) => ({ ...x, destination: d.name, country: d.country, destinationId: d.id, center: { lat: d.lat, lng: d.lng } }))}>
                  <span><strong className="font-medium">{d.name}</strong>, {d.country}</span>
                  <span className="rounded-full bg-sun/15 px-2 py-0.5 text-[11px] text-sun">Our pick</span>
                </button>
              </li>
            ))}
            {countryHits.map((c) => (
              <li key={c.code}>
                <button type="button" className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left text-sm hover:bg-cloud" onClick={() => setPicking(c)}>
                  <span><strong className="font-medium">{c.name}</strong> · see its cities</span>
                  <Globe2 size={15} className="text-mute" aria-hidden="true" />
                </button>
              </li>
            ))}
            {cityHits.filter((c) => !suggestions.some((d) => d.name === c.name && d.country === c.country)).map((c) => (
              <li key={`${c.code}-${c.name}-${c.lat}`}>
                <button type="button" className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left text-sm hover:bg-cloud" onClick={() => pickCity(c)}>
                  <span><strong className="font-medium">{c.name}</strong>, {c.country}</span>
                  <span className="whitespace-nowrap text-xs text-mute">{formatPop(c.pop)}</span>
                </button>
              </li>
            ))}
          </motion.ul>
        )}
        <button type="button" onClick={() => setPicking(true)} className="mt-2 flex items-center gap-1.5 px-1 text-sm text-mute hover:text-sky">
          <Globe2 size={14} aria-hidden="true" /> or browse by country
        </button>
      </div>

      {/* WHEN · WHO · HOW MUCH */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="rounded-2xl border border-line bg-paper/60 p-4 sm:col-span-2">
          <p className="flex items-center justify-between text-xs text-mute">
            <span className="flex items-center gap-1.5"><CalendarRange size={14} aria-hidden="true" /> When</span>
            <span className="rounded-full bg-sky-soft px-2.5 py-0.5 font-medium text-sky-deep">{days} {days === 1 ? "day" : "days"}{nights ? ` · ${nights} ${nights === 1 ? "night" : "nights"}` : ""}</span>
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <input type="date" aria-label="Departure" className="field min-w-0 flex-1 basis-full py-2 sm:basis-0" value={v.startDate} onChange={(e) => { const s0 = e.target.value; setV((x) => ({ ...x, startDate: s0, endDate: x.endDate < s0 ? s0 : x.endDate })); }} />
            <span className="hidden text-mute sm:inline" aria-hidden="true">→</span>
            <input type="date" aria-label="Return" className="field min-w-0 flex-1 basis-full py-2 sm:basis-0" value={v.endDate} min={v.startDate} onChange={(e) => set("endDate", e.target.value)} />
            <span className="flex gap-1">
              <button type="button" className="icon-btn h-9 w-9 border border-line" onClick={() => shiftDays(-1)} aria-label="One day shorter"><Minus size={15} /></button>
              <button type="button" className="icon-btn h-9 w-9 border border-line" onClick={() => shiftDays(1)} aria-label="One day longer"><Plus size={15} /></button>
            </span>
          </div>
        </div>

        <div className="rounded-2xl border border-line bg-paper/60 p-4">
          <p className="flex items-center gap-1.5 text-xs text-mute"><Users size={14} aria-hidden="true" /> Travellers</p>
          <div className="mt-2 flex items-center justify-between">
            <button type="button" className="icon-btn h-10 w-10 border border-line" onClick={() => set("travellers", Math.max(1, v.travellers - 1))} aria-label="Fewer travellers"><Minus size={16} /></button>
            <motion.span key={v.travellers} initial={{ y: -8, opacity: 0 }} animate={{ y: 0, opacity: 1 }} className="display text-4xl tabular-nums" aria-live="polite">{v.travellers}</motion.span>
            <button type="button" className="icon-btn h-10 w-10 border border-line" onClick={() => set("travellers", Math.min(30, v.travellers + 1))} aria-label="More travellers"><Plus size={16} /></button>
          </div>
        </div>

        <div className="rounded-2xl border border-line bg-paper/60 p-4">
          <p className="flex items-center gap-1.5 text-xs text-mute"><Wallet size={14} aria-hidden="true" /> Total budget</p>
          <div className="mt-2 flex items-center gap-2">
            <input type="number" min={0} step={50} aria-label="Total budget" className="min-w-0 flex-1 bg-transparent text-3xl tabular-nums outline-none display" value={v.budget} onChange={(e) => set("budget", Number(e.target.value))} />
            <select aria-label="Currency" className="field w-auto py-2 text-sm" value={v.currency} onChange={(e) => set("currency", e.target.value)}>
              {currencies.map((c) => <option key={c} value={c} title={currencyName(c)}>{c}</option>)}
            </select>
          </div>
          {localCur && localCur !== v.currency && (
            <p className="mt-2 text-xs text-mute">
              ≈ {money(roundFor(convert(v.budget, v.currency, localCur), localCur), localCur)} there ·{" "}
              <button type="button" className="font-medium text-sky hover:underline" onClick={() => setV((x) => ({ ...x, currency: localCur, budget: roundFor(convert(x.budget, x.currency, localCur), localCur) }))}>use {localCur}</button>
              <span className="sr-only"> ({rateText(v.currency, localCur)})</span>
            </p>
          )}
        </div>
      </div>

      {/* VIBE */}
      <fieldset>
        <legend className="mb-2 px-1 text-sm font-medium">What's your vibe? <span className="font-normal text-mute">Pick a few</span></legend>
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-5">
          {INTERESTS.map((p) => {
            const on = v.preferences.includes(p);
            const Icon = VIBE_ICON[p];
            return (
              <motion.button
                type="button"
                key={p}
                whileTap={{ scale: 0.94 }}
                aria-pressed={on}
                onClick={() => setV((x) => ({ ...x, preferences: x.preferences.includes(p) ? x.preferences.filter((y) => y !== p) : [...x.preferences, p] }))}
                className={`flex flex-col items-center gap-1.5 rounded-2xl border px-2 py-3 text-center text-xs transition-colors ${on ? "border-sky bg-sky/15 text-ink" : "border-line text-ink-2 hover:border-sky/50 hover:text-ink"}`}
              >
                <Icon size={20} className={on ? "text-sky" : "text-mute"} aria-hidden="true" />
                <span className="leading-tight">{p}</span>
              </motion.button>
            );
          })}
        </div>
      </fieldset>

      {error && <p className="text-sm text-sun-deep" role="alert">{error}</p>}

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        {onCancel && <button type="button" className="btn btn-line" onClick={onCancel}><span>Cancel</span></button>}
        <button type="submit" className="btn btn-sun justify-center sm:min-w-[14rem]" disabled={busy}>
          {busy ? <Loader2 size={18} className="animate-spin" aria-hidden="true" /> : null}
          <span>{busy ? `Planning ${v.destination}…` : submitLabel}</span>
          {!busy && <ArrowUpRight size={18} aria-hidden="true" />}
        </button>
      </div>
    </form>
  );
}
