import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { BedDouble, ChevronRight, CalendarDays, Coins, Layers, Loader2, MapPin, Search, Sparkles, Wand2 } from "lucide-react";
import type { Activity, Trip } from "../types";
import {
  blankTripInput, budgetOf, createTrip, deleteActivity, emptyDays, deleteTrip, duplicateTrip, editTripDetails, newActivity,
  setActiveTrip, suggestedDays, completeTrip, keepCopy, updateTrip, upsertActivity, useActiveTripId, useTrips, type TripInput,
} from "../services/trips";
import { findDestination } from "../data/destinations";
import { findCountry } from "../data/countries";
import { findPlaces, track, type FoundCity } from "../services/api";
import { fillDays, tripWithMeals } from "../services/autoplan";
import { usePerson } from "../services/account";
import { loadRates } from "../services/money";
import { readJSON, writeJSON } from "../services/storage";
import Photo from "../components/Photo";
import Tilt from "../components/Tilt";
import { DESTINATIONS } from "../data/destinations";
import MapView, { type MapMarker } from "../components/MapView";
import TripForm, { takeDraft } from "../planner/TripForm";
import TripOverview from "../planner/TripOverview";
import StayCard from "../planner/StayCard";
import DayView from "../planner/DayView";
import BudgetPanel from "../planner/BudgetPanel";
import PlaceFinder from "../planner/PlaceFinder";
import MoneyPanel from "../planner/MoneyPanel";
import NearbyPanel from "../planner/NearbyPanel";
import FitBudget from "../planner/FitBudget";
import TravelSky, { Reveal, ScrollMeter } from "../planner/TravelSky";
import SavedTrips from "../planner/SavedTrips";
import ActivityEditor from "../planner/ActivityEditor";
import Modal from "../planner/Modal";
import { CATEGORY_STYLE } from "../planner/categories";

// trips whose days were already filled from real places this visit (no need to offer it again)
const filled = new Set<string>();

type Section = "plan" | "stay" | "money" | "add";
const SECTIONS: { id: Section; label: string; icon: typeof CalendarDays }[] = [
  { id: "plan", label: "Itinerary", icon: CalendarDays },
  { id: "stay", label: "Stay & food", icon: BedDouble },
  { id: "money", label: "Budget & money", icon: Coins },
  { id: "add", label: "Find places", icon: Search },
];

type FormState = { mode: "new"; initial: TripInput } | { mode: "edit"; initial: TripInput } | null;

export default function Planner() {
  const trips = useTrips();
  const activeId = useActiveTripId();
  const [params, setParams] = useSearchParams();
  const trip = trips.find((t) => t.id === activeId) ?? trips[0] ?? null;

  const signedIn = !!usePerson();
  const [form, setForm] = useState<FormState>(null);
  const [dayIndex, setDayIndex] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ activity: Activity; isNew: boolean } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [allDays, setAllDays] = useState(false);
  const [tripsOpen, setTripsOpen] = useState(() => readJSON("tripsOpen", true));
  const showTrips = (open: boolean) => { setTripsOpen(open); writeJSON("tripsOpen", open); };
  // one part of the trip at a time, so the page never shows everything at once
  const [section, setSection] = useState<Section>("plan");

  useEffect(() => { loadRates(); }, []);
  // breakfast and lunch are part of every day: older trips (and edited days) get them added
  useEffect(() => {
    for (const t of trips) {
      if (tripWithMeals(t) !== t) completeTrip(t.id, tripWithMeals);
    }
  }, [trips]);
  useEffect(() => {
    document.title = trip ? `${trip.name}: Driftwise planner` : "Plan a trip: Driftwise";
  }, [trip]);
  // the planner lives at night: swap the page to the dark palette while it's open
  useEffect(() => {
    document.documentElement.classList.add("night");
    return () => document.documentElement.classList.remove("night");
  }, []);

  // Arriving from Explore (?from=kyoto) or a search (?q=Hoi An): open the form prefilled
  useEffect(() => {
    const from = findDestination(params.get("from") ?? undefined);
    const q = params.get("q");
    // ?country=JP (from a capital's light on the globe): start from that capital
    const c = findCountry(params.get("country"));
    if (from) setForm({ mode: "new", initial: blankTripInput(from) });
    else if (c) setForm({ mode: "new", initial: { ...blankTripInput(), destination: c.capital, country: c.name, center: { lat: c.lat, lng: c.lng }, name: `${c.name} trip` } });
    else if (q) setForm({ mode: "new", initial: { ...blankTripInput(), destination: q, name: `${q} trip` } });
    if (from || q || c) setParams({}, { replace: true });
  }, [params, setParams]);

  // back from signing in with Google: the trip form as it was
  useEffect(() => {
    const draft = takeDraft();
    if (draft) setForm({ mode: "new", initial: draft });
  }, []);

  useEffect(() => {
    if (trip && dayIndex >= trip.days.length) setDayIndex(Math.max(0, trip.days.length - 1));
  }, [trip, dayIndex]);

  const day = trip?.days[dayIndex];

  const submitForm = useCallback(
    (input: TripInput, matchedSample: boolean, found?: FoundCity) => {
      // (the first-visit form isn't a dialog, so there may be no `form` here: that's a new trip too)
      if (form?.mode === "edit" && trip) {
        editTripDetails(trip.id, input);
      } else {
        const dest = matchedSample ? findDestination(input.destinationId) : undefined;
        // a built-in destination starts from our own picks; then every day is filled
        // from the city's real places (or simple suggestions when it has few)
        const base = dest ? suggestedDays(dest, input.startDate, input.endDate, input.travellers, input.currency) : emptyDays(input.startDate, input.endDate);
        const made = createTrip(input, fillDays(base, input, found));
        if (found) filled.add(made.id);
        setDayIndex(0);
        track(`trip-planned: ${input.destination}`);
      }
      setForm(null);
    },
    [form, trip]
  );

  const startSample = () => {
    const dest = findDestination("kyoto")!;
    const input = blankTripInput(dest);
    const days = fillDays(suggestedDays(dest, input.startDate, input.endDate, input.travellers, input.currency), input);
    days[0].notes = "This is a sample trip. Edit anything, or delete it when you're done.";
    createTrip({ ...input, name: "Kyoto sample trip" }, days);
    setDayIndex(0);
  };

  // Map: this day's activities (or every day's) that have a real position
  const markers: MapMarker[] = useMemo(() => {
    if (!trip) return [];
    const days = allDays ? trip.days.map((d, i) => [d, i] as const) : day ? [[day, dayIndex] as const] : [];
    return days.flatMap(([d, di]) =>
      d.activities
        .map((a, ai) => ({ a, ai }))
        .filter(({ a }) => a.coords)
        .map(({ a, ai }) => ({
          id: a.id,
          lat: a.coords!.lat,
          lng: a.coords!.lng,
          label: a.name,
          badge: allDays ? String(di + 1) : String(ai + 1),
          color: CATEGORY_STYLE[a.category].color,
          detail: `${allDays ? `Day ${di + 1}, ` : ""}${a.startTime}, ${a.category}`,
        }))
    );
  }, [trip, day, dayIndex, allDays]);

  const selected = day?.activities.find((a) => a.id === selectedId);

  // Clicking the map pins the selected activity there, if it has no position yet
  const onMapClick = useCallback(
    (lat: number, lng: number) => {
      if (trip && day && selected && !selected.coords) upsertActivity(trip.id, day.id, { ...selected, coords: { lat, lng } });
    },
    [trip, day, selected]
  );

  const onMarker = useCallback(
    (id: string) => {
      if (!trip) return;
      const di = trip.days.findIndex((d) => d.activities.some((a) => a.id === id));
      if (di >= 0 && di !== dayIndex) setDayIndex(di);
      setSelectedId(id);
    },
    [trip, dayIndex]
  );

  // ---------------------------------------------------------------- views
  if (!trip || (form && form.mode === "new" && !trips.length)) {
    return <><TravelSky /><ScrollMeter /><Welcome form={form} onSubmit={submitForm} onSample={startSample} /></>;
  }

  return (
    <div className="relative mx-auto max-w-[1500px] px-4 pb-24 pt-28 md:px-8" data-tone="sky">
      <TravelSky /><ScrollMeter />
      {/* "Your trips" folds away to the left; the plan takes the room */}
      <AnimatePresence>
        {!tripsOpen && (
          <motion.button
            initial={{ x: -60, opacity: 0 }} animate={{ x: 0, opacity: 1 }} exit={{ x: -60, opacity: 0 }}
            transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
            onClick={() => showTrips(true)}
            className="fixed left-0 top-1/2 z-[130] flex -translate-y-1/2 flex-col items-center gap-2 rounded-r-2xl border border-l-0 border-white/15 bg-[#161618]/75 px-2 py-4 text-ink-2 shadow-xl backdrop-blur-xl transition-colors hover:text-ink"
            aria-label="Show your trips" title="Show your trips"
          >
            <ChevronRight size={18} aria-hidden="true" />
            <span className="text-xs font-medium [writing-mode:vertical-rl]">Your trips ({trips.length})</span>
          </motion.button>
        )}
      </AnimatePresence>
      <div className={`grid transition-[grid-template-columns,column-gap] duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] ${tripsOpen ? "gap-6 lg:grid-cols-[17rem_minmax(0,1fr)]" : "gap-y-6 lg:grid-cols-[0rem_minmax(0,1fr)] lg:gap-x-0"}`}>
        <aside className={`min-w-0 lg:sticky lg:top-24 lg:self-start ${tripsOpen ? "" : "hidden lg:block lg:pointer-events-none lg:overflow-hidden"}`} aria-hidden={!tripsOpen}>
          <motion.div animate={{ opacity: tripsOpen ? 1 : 0, x: tripsOpen ? 0 : -40 }} transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }} className="w-[17rem] max-w-full lg:w-[17rem]">
            <SavedTrips trips={trips} activeId={trip.id} onOpen={(id) => { setActiveTrip(id); setDayIndex(0); setSelectedId(null); }} onNew={() => setForm({ mode: "new", initial: blankTripInput() })} onDelete={(id) => setConfirmDelete(id)} onHide={() => showTrips(false)} />
          </motion.div>
        </aside>

        <motion.div
          key={trip.id}
          initial="hidden"
          animate="shown"
          variants={{ hidden: {}, shown: { transition: { staggerChildren: 0.12 } } }}
          className="min-w-0 space-y-6 [perspective:1600px]"
        >
          {trip.copyWhy && <Rise><CopyNote trip={trip} other={trips.find((t) => t.id === trip.copyOf)} onDelete={() => setConfirmDelete(trip.id)} /></Rise>}
          <Rise><TripOverview
            trip={trip}
            onEdit={() => setForm({ mode: "edit", initial: { ...trip } })}
            onDuplicate={() => { const c = duplicateTrip(trip.id); if (c) setActiveTrip(c.id); }}
            onDelete={() => setConfirmDelete(trip.id)}
          /></Rise>
          {!filled.has(trip.id) && (trip.days.some((d) => !d.activities.length) || !trip.days.some((d) => d.activities.some((a) => a.coords))) && <Rise><FillPlan trip={trip} /></Rise>}
          <Rise><FitBudget trip={trip} /></Rise>

          {/* which part of the trip to look at */}
          <Rise className="sticky top-3 z-[120] flex justify-center">
            <div role="tablist" aria-label="Trip sections" className="flex gap-1 overflow-x-auto rounded-full border border-white/10 bg-[#161618]/75 p-1.5 shadow-[0_20px_40px_-20px_rgb(0_0_0/0.7)] backdrop-blur-xl [scrollbar-width:none]">
              {SECTIONS.map((x) => {
                const on = section === x.id;
                const over = x.id === "money" && budgetOf(trip).remaining < 0;
                return (
                  <button key={x.id} role="tab" aria-selected={on} onClick={() => setSection(x.id)}
                    className={`relative flex shrink-0 items-center gap-2 rounded-full px-4 py-2 text-sm font-medium transition-colors ${on ? "text-[#141416]" : "text-ink-2 hover:text-ink"}`}>
                    {on && <motion.span layoutId="section-pill" className="absolute inset-0 rounded-full bg-white" transition={{ type: "spring", stiffness: 420, damping: 36 }} />}
                    <x.icon size={15} className="relative" aria-hidden="true" />
                    <span className="relative">{x.label}</span>
                    {over && <span className="relative h-2 w-2 rounded-full bg-sun-deep" aria-label="over budget" />}
                  </button>
                );
              })}
            </div>
          </Rise>

          <AnimatePresence mode="wait">
            <motion.div
              key={section}
              initial={{ opacity: 0, y: 24, filter: "blur(6px)" }}
              animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
              exit={{ opacity: 0, y: -12, transition: { duration: 0.18 } }}
              transition={{ duration: 0.55, ease: [0.16, 1, 0.3, 1] }}
              className="space-y-6"
            >
              {section === "plan" && (
                <div className="grid gap-6 xl:grid-cols-[1.05fr_0.95fr]">
                  <DayView
                    trip={trip}
                    dayIndex={dayIndex}
                    onDayChange={setDayIndex}
                    selectedId={selectedId}
                    onSelect={setSelectedId}
                    onAdd={() => setEditing({ activity: newActivity(), isNew: true })}
                    onEdit={(a) => setEditing({ activity: a, isNew: false })}
                    onDelete={(a) => { if (day) deleteActivity(trip.id, day.id, a.id); if (selectedId === a.id) setSelectedId(null); }}
                  />
                  <div className="xl:sticky xl:top-24 xl:self-start">
                    <div className="panel overflow-hidden">
                      <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
                        <p className="text-sm">
                          {selected && !selected.coords ? (
                            <span className="flex items-center gap-2 text-sun-deep"><MapPin size={15} aria-hidden="true" />Click the map to place “{selected.name}”</span>
                          ) : (
                            <span className="text-mute">{markers.length ? `${markers.length} ${markers.length === 1 ? "place" : "places"} on the map` : "Activities with a location appear here"}</span>
                          )}
                        </p>
                        <button className="chip" aria-pressed={allDays} onClick={() => setAllDays((v) => !v)}>
                          <Layers size={14} aria-hidden="true" /> All days
                        </button>
                      </div>
                      {trip.center ? (
                        <MapView
                          center={trip.center}
                          markers={markers}
                          activeId={selectedId}
                          onSelect={onMarker}
                          onMapClick={onMapClick}
                          fitKey={`${trip.id}-${dayIndex}-${allDays}-${markers.length}`}
                          className={`h-[24rem] xl:h-[34rem] ${selected && !selected.coords ? "cursor-crosshair" : ""}`}
                        />
                      ) : (
                        <div className="grid h-72 place-items-center p-6 text-center text-sm text-mute">
                          This trip has no map position. Edit the trip and choose the destination again to find it.
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}
              {section === "stay" && (
                <>
                  <Reveal><StayCard trip={trip} /></Reveal>
                  <Reveal delay={0.1}><NearbyPanel trip={trip} dayIndex={dayIndex} /></Reveal>
                </>
              )}
              {section === "money" && (
                <div className="grid gap-6 xl:grid-cols-2">
                  <Reveal><BudgetPanel trip={trip} /></Reveal>
                  <Reveal delay={0.12}><MoneyPanel trip={trip} /></Reveal>
                </div>
              )}
              {section === "add" && <Reveal><PlaceFinder trip={trip} dayIndex={dayIndex} /></Reveal>}
            </motion.div>
          </AnimatePresence>
        </motion.div>
      </div>

      <AnimatePresence>
        {form && (
          <Modal title={form.mode === "edit" ? "Edit trip details" : "Plan a new trip"} onClose={() => setForm(null)} wide>
            <TripForm initial={form.initial} submitLabel={form.mode === "edit" ? "Save changes" : "Create trip"} onSubmit={submitForm} onCancel={() => setForm(null)} buildPlan={form.mode === "new"} />
          </Modal>
        )}
        {editing && day && (
          <ActivityEditor
            key={editing.activity.id}
            activity={editing.activity}
            currency={trip.currency}
            isNew={editing.isNew}
            onClose={() => setEditing(null)}
            onSave={(a) => { upsertActivity(trip.id, day.id, a); setSelectedId(a.id); setEditing(null); }}
            onDelete={() => { deleteActivity(trip.id, day.id, editing.activity.id); setEditing(null); }}
          />
        )}
        {confirmDelete && (() => {
          const gone = trips.find((t) => t.id === confirmDelete);
          if (!gone) return null;
          return (
            <Modal title="Delete this trip?" onClose={() => setConfirmDelete(null)}>
              <p className="text-ink/80">“{gone.name}” and all {gone.days.reduce((s, d) => s + d.activities.length, 0)} of its activities will be removed {signedIn ? "from your account, on every device" : "from this browser"}. This can't be undone.</p>
              <div className="mt-8 flex justify-end gap-2">
                <button className="btn btn-line" onClick={() => setConfirmDelete(null)}><span>Keep it</span></button>
                <button className="btn btn-sky !bg-sun-deep" onClick={() => { deleteTrip(gone.id); setConfirmDelete(null); if (gone.id === trip.id) setDayIndex(0); }}><span>Delete trip</span></button>
              </div>
            </Modal>
          );
        })()}
      </AnimatePresence>
    </div>
  );
}

/** On a second copy that was made so that nothing is lost: what happened, and what to do now. */
function CopyNote({ trip, other, onDelete }: { trip: Trip; other?: Trip; onDelete: () => void }) {
  return (
    <section className="panel p-5" aria-label="About this copy">
      <h2 className="font-sans text-base font-semibold tracking-normal">{trip.copyWhy === "conflict" ? "There are two versions of this trip" : "This trip was deleted on another device"}</h2>
      <p className="mt-1 text-sm text-ink-2">
        {trip.copyWhy === "conflict"
          ? `It was changed here and on another device at the same time, so both are kept. This one is yours.${other ? ` “${other.name}” is the other one.` : ""} Compare them, then delete the one you don't need.`
          : "You had changes here that weren't in your account yet, so they're kept in this copy. Keep it, or delete it if you don't need it."}
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        {other && <button className="btn btn-line btn-sm" onClick={() => setActiveTrip(other.id)}><span>See the other one</span></button>}
        <button className="btn btn-line btn-sm" onClick={() => keepCopy(trip.id)}><span>{other ? "Keep both" : "Keep it"}</span></button>
        <button className="btn btn-line btn-sm" onClick={onDelete}><span>Delete this one</span></button>
      </div>
    </section>
  );
}

/** For a trip with nothing planned yet: build the days from the city's real places. */
function FillPlan({ trip }: { trip: Trip }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const fill = async () => {
    setBusy(true);
    setError("");
    try {
      let found: FoundCity;
      try { found = await findPlaces(trip.country ? `${trip.destination}, ${trip.country}` : trip.destination); }
      catch { found = await findPlaces(trip.destination); }
      // keep what's planned; swap simple suggestions for real places and fill the gaps
      updateTrip(trip.id, (t) => {
        const kept = t.days.map((d) => ({ ...d, activities: d.activities.filter((a) => a.coords || !/^(Lunch|Dinner|Wander|Café break|Browse a local market|Evening out|Walk in a park|Spa or massage|Golden-hour|Visit a local place|Beach or waterside|Playground|Street-food|Night-market)/.test(a.name)) }));
        return { ...t, center: t.center ?? { lat: found.lat, lng: found.lng }, days: fillDays(kept, { ...t }, found) };
      });
      filled.add(trip.id);
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };
  return (
    <div className="panel flex flex-wrap items-center justify-between gap-4 p-5 md:p-6">
      <div className="max-w-xl">
        <p className="flex items-center gap-2 font-medium"><Wand2 size={17} className="text-sun" aria-hidden="true" /> Some days could use real places</p>
        <p className="mt-1 text-sm text-mute">
          {error || `Driftwise can fill every day with real sights, places to eat and shops in ${trip.destination}, from Wikivoyage, Wikipedia and OpenStreetMap. What you've planned stays; you can change anything after.`}
        </p>
      </div>
      <button className="btn btn-sun" onClick={fill} disabled={busy}>
        {busy ? <Loader2 size={17} className="animate-spin" aria-hidden="true" /> : <Wand2 size={17} aria-hidden="true" />}
        <span>{busy ? "Planning…" : "Fill every day for me"}</span>
      </button>
    </div>
  );
}

/** Panels rise and tip forward into place, one after another. */
function Rise({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return (
    <motion.div
      className={className}
      style={{ transformOrigin: "50% 0%" }}
      variants={{
        hidden: { opacity: 0, y: 50, rotateX: 14 },
        shown: { opacity: 1, y: 0, rotateX: 0, transition: { duration: 1, ease: [0.16, 1, 0.3, 1] } },
      }}
    >
      {children}
    </motion.div>
  );
}

/** The night behind the planner: a few stars and two slow glows. */
/** Letters that flip up into place. */
function FlipTitle({ text, className = "" }: { text: string; className?: string }) {
  let n = 0;
  return (
    <h1 className={`[perspective:700px] ${className}`} aria-label={text.replace("\n", " ")}>
      {text.split("\n").map((line, li) => (
        <span key={li} className="block">
          {line.split(" ").map((word, wi) => (
            <span key={wi} className="inline-block whitespace-nowrap">
              {[...word].map((ch) => {
                const i = n++;
                return (
                  <motion.span
                    key={i}
                    aria-hidden="true"
                    className="inline-block origin-bottom"
                    initial={{ opacity: 0, rotateX: -95, y: "0.35em" }}
                    animate={{ opacity: 1, rotateX: 0, y: 0 }}
                    transition={{ duration: 1, ease: [0.16, 1, 0.3, 1], delay: 0.3 + i * 0.04 }}
                  >
                    {ch}
                  </motion.span>
                );
              })}
              <span className="inline-block">&nbsp;</span>
            </span>
          ))}
        </span>
      ))}
    </h1>
  );
}

/** First visit: the trip form beside a photo that changes to wherever you type. */
function Welcome({ form, onSubmit, onSample }: { form: FormState; onSubmit: (i: TripInput, sample: boolean, found?: FoundCity) => void; onSample: () => void }) {
  const initial = form?.initial ?? blankTripInput();
  const dest = findDestination(initial.destinationId);
  const [typed, setTyped] = useState(initial.destination);
  const onDraft = useCallback((d: TripInput) => setTyped(d.destination), []);
  const focus = useMemo(() => {
    const q = typed.trim().toLowerCase();
    if (q.length < 2) return null;
    const hit = DESTINATIONS.find((d) => d.name.toLowerCase() === q) ?? DESTINATIONS.find((d) => `${d.name} ${d.country}`.toLowerCase().includes(q));
    return hit ?? null;
  }, [typed]);
  return (
    <section className="relative mx-auto grid max-w-[1400px] gap-10 px-6 pb-24 pt-32 md:px-10 lg:grid-cols-[1fr_1.05fr] lg:gap-16" data-tone="sky">
      <div>
        <motion.p className="eyebrow" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.2 }}>Trip planner</motion.p>
        <FlipTitle text={dest ? `Let's plan\n${dest.name}.` : "Where are\nyou going?"} className="display mt-4 text-[clamp(3.5rem,8vw,7.5rem)] leading-[0.9] text-ink" />
        <motion.p className="mt-6 max-w-md text-lg leading-relaxed text-ink/75" initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.9, duration: 0.8 }}>
          Type any destination on Earth. Pick dates, travellers and a budget, and you'll get a day-by-day plan with a map and a running budget.
        </motion.p>
        <motion.div className="mt-10 hidden lg:block" initial={{ opacity: 0, y: 40 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.8, duration: 1.1, ease: [0.16, 1, 0.3, 1] }}>
          <Tilt max={7} className="rounded-[1.75rem]">
            <div className="relative aspect-[5/4] overflow-hidden rounded-[1.75rem] shadow-[0_50px_90px_-40px_rgb(0_0_0/0.9)] ring-1 ring-white/10 [perspective:1200px]">
              <AnimatePresence initial={false}>
                <motion.div
                  key={focus?.id ?? dest?.id ?? "amalfi"}
                  className="absolute inset-0"
                  initial={{ opacity: 0, scale: 1.15, rotateY: -12 }}
                  animate={{ opacity: 1, scale: 1, rotateY: 0 }}
                  exit={{ opacity: 0, scale: 0.96 }}
                  transition={{ duration: 1.1, ease: [0.16, 1, 0.3, 1] }}
                >
                  <Photo id={focus?.id ?? dest?.id ?? "amalfi"} alt="" eager sizes="40vw" className="h-full w-full" />
                </motion.div>
              </AnimatePresence>
              <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-transparent" />
              <AnimatePresence mode="wait">
                <motion.p
                  key={focus?.id ?? "none"}
                  className="absolute bottom-5 left-6 text-cloud"
                  initial={{ opacity: 0, y: 14 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -8 }}
                  transition={{ duration: 0.5 }}
                >
                  <span className="block text-sm text-white/70">{focus ? focus.country : "Type a destination"}</span>
                  <span className="display block text-4xl text-white">{focus ? `Off to ${focus.name}.` : "Anywhere on Earth."}</span>
                </motion.p>
              </AnimatePresence>
            </div>
          </Tilt>
        </motion.div>
      </div>
      <motion.div initial={{ opacity: 0, y: 50, rotateX: 12 }} animate={{ opacity: 1, y: 0, rotateX: 0 }} style={{ transformPerspective: 1400, transformOrigin: "50% 0%" }} transition={{ delay: 0.6, duration: 1.1, ease: [0.16, 1, 0.3, 1] }} className="lg:pt-24">
        <div className="panel p-6 md:p-9">
          <TripForm key={initial.destination} initial={initial} submitLabel="Create my trip" onSubmit={onSubmit} onDraft={onDraft} buildPlan />
        </div>
        <button onClick={onSample} className="mt-5 flex items-center gap-2 text-sm text-mute underline-offset-4 hover:text-ink hover:underline">
          <Sparkles size={15} className="text-sun" aria-hidden="true" /> Just looking? Open a sample Kyoto trip.
        </button>
      </motion.div>
    </section>
  );
}

export type { Trip };
