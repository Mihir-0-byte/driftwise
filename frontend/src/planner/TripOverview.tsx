import { animate, motion, useMotionValue, useScroll, useTransform } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { Cloud, CloudRain, CloudSun, Copy, FileDown, Pencil, Sun, Trash2 } from "lucide-react";
import { exportTripPDF } from "../services/exportPdf";
import type { Trip } from "../types";
import { budgetOf, progressOf } from "../services/trips";
import { sampleWeather } from "../services/weather";
import { money, prettyDate } from "../lib/format";
import Photo from "../components/Photo";

const WEATHER_ICON = { Sunny: Sun, "Partly cloudy": CloudSun, Cloudy: Cloud, Showers: CloudRain };

/** Counts smoothly to a new number whenever it changes. */
function Count({ value, currency }: { value: number; currency: string }) {
  const mv = useMotionValue(value);
  const text = useTransform(mv, (v) => money(Math.round(v * 100) / 100, currency));
  useEffect(() => {
    const c = animate(mv, value, { duration: 0.9, ease: [0.16, 1, 0.3, 1] });
    return () => c.stop();
  }, [value, mv]);
  return <motion.span>{text}</motion.span>;
}

interface Props {
  trip: Trip;
  onEdit: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}

export default function TripOverview({ trip, onEdit, onDuplicate, onDelete }: Props) {
  const b = budgetOf(trip);
  const progress = progressOf(trip);
  const over = b.remaining < 0;
  const [showWeather, setShowWeather] = useState(false);
  const hero = useRef<HTMLDivElement>(null);
  const { scrollYProgress } = useScroll({ target: hero, offset: ["start start", "end start"] });
  const photoY = useTransform(scrollYProgress, [0, 1], ["0%", "28%"]);
  const photoScale = useTransform(scrollYProgress, [0, 1], [1, 1.12]);
  const weather = trip.center ? sampleWeather(trip.center.lat, trip.startDate, trip.days.length) : [];

  return (
    <section className="panel overflow-hidden" aria-label="Trip overview">
      <div ref={hero} className="relative isolate overflow-hidden">
        {/* the destination itself, slowly settling behind the title */}
        {trip.destinationId && (
          <motion.div
            key={trip.destinationId}
            className="absolute inset-0 -z-10"
            initial={{ scale: 1.25, opacity: 0 }}
            animate={{ scale: 1.05, opacity: 1 }}
            transition={{ duration: 2.2, ease: [0.16, 1, 0.3, 1] }}
          >
            <motion.div className="absolute inset-0" style={{ y: photoY, scale: photoScale }}>
            <Photo id={trip.destinationId} alt="" eager sizes="(max-width: 1024px) 100vw, 70vw" className="h-full w-full" />
            </motion.div>
            <div className="absolute inset-0 bg-gradient-to-r from-[#141416] via-[#141416]/75 to-[#141416]/10" />
            <div className="absolute inset-0 bg-gradient-to-t from-[#18181b] via-transparent to-transparent" />
          </motion.div>
        )}
        <div className={`flex flex-wrap items-start justify-between gap-4 p-6 md:p-8 ${trip.destinationId ? "md:pb-14 md:pt-16" : ""}`}>
          <div className="min-w-0">
            <motion.p className="eyebrow" initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.2 }}>
              {trip.destination}{trip.country ? `, ${trip.country}` : ""}
              {/* where it is, written like a map's grid reference */}
              {trip.center && <span className="ml-3 opacity-70">{Math.abs(trip.center.lat).toFixed(2)}° {trip.center.lat >= 0 ? "N" : "S"} · {Math.abs(trip.center.lng).toFixed(2)}° {trip.center.lng >= 0 ? "E" : "W"}</span>}
            </motion.p>
            <h1 key={trip.id} className="mt-2 text-4xl text-ink [perspective:700px] md:text-7xl" aria-label={trip.name}>
              {trip.name.split(" ").map((w, wi) => (
                <span key={wi} className="inline-block whitespace-nowrap">
                  {[...w].map((ch, k) => (
                    <motion.span
                      key={k}
                      aria-hidden="true"
                      className="inline-block origin-bottom"
                      initial={{ opacity: 0, rotateX: -95, y: "0.3em" }}
                      animate={{ opacity: 1, rotateX: 0, y: 0 }}
                      transition={{ duration: 0.9, ease: [0.16, 1, 0.3, 1], delay: 0.25 + (wi * 5 + k) * 0.03 }}
                    >
                      {ch}
                    </motion.span>
                  ))}
                  <span className="inline-block">&nbsp;</span>
                </span>
              ))}
            </h1>
            <motion.p className="mt-3 text-ink/75" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.7 }}>
              {prettyDate(trip.startDate, { day: "numeric", month: "short", year: "numeric" })} to {prettyDate(trip.endDate, { day: "numeric", month: "short", year: "numeric" })}, {trip.days.length} {trip.days.length === 1 ? "day" : "days"}, {trip.travellers} {trip.travellers === 1 ? "traveller" : "travellers"}
            </motion.p>
            {trip.preferences.length > 0 && <p className="mt-1 text-sm text-mute">Into: {trip.preferences.join(", ")}</p>}
          </div>
          <div className="flex gap-1 rounded-full bg-black/25 p-1 backdrop-blur-md">
            <button className="flex items-center gap-1.5 rounded-full bg-sun px-3.5 text-sm font-semibold text-[#04212a] transition hover:brightness-110" onClick={() => exportTripPDF(trip)} title="Save the plan as a PDF"><FileDown size={16} aria-hidden="true" />Export PDF</button>
            <button className="icon-btn" onClick={onEdit} aria-label="Edit trip details" title="Edit trip details"><Pencil size={17} /></button>
            <button className="icon-btn" onClick={onDuplicate} aria-label="Duplicate trip" title="Duplicate trip"><Copy size={17} /></button>
            <button className="flex items-center gap-1.5 rounded-full px-3 text-sm font-medium transition-colors hover:bg-sun-deep/20 hover:text-sun-deep" onClick={onDelete} title="Delete trip"><Trash2 size={16} aria-hidden="true" />Delete trip</button>
          </div>
        </div>
      </div>

      <dl className="grid grid-cols-2 border-t border-line md:grid-cols-4">
        <Stat label="Total budget"><Count value={b.total} currency={trip.currency} /></Stat>
        <Stat label="Planned spending"><Count value={b.spent} currency={trip.currency} /></Stat>
        <Stat label={over ? "Over budget by" : "Remaining"} tone={over ? "text-sun-deep" : "text-sky"}>
          <Count value={Math.abs(b.remaining)} currency={trip.currency} />
        </Stat>
        <Stat label="Days planned">
          <span className="flex items-center gap-3">
            {Math.round(progress * 100)}%
            <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-sky-soft/60">
              <motion.span className="block h-full rounded-full bg-sky" animate={{ width: `${progress * 100}%` }} transition={{ duration: 0.9, ease: [0.16, 1, 0.3, 1] }} />
            </span>
          </span>
        </Stat>
      </dl>

      {weather.length > 0 && (
        <div className="border-t border-line px-6 py-3 md:px-8">
          <button className="flex items-center gap-2 text-xs text-mute hover:text-ink" onClick={() => setShowWeather((v) => !v)} aria-expanded={showWeather}>
            <CloudSun size={14} aria-hidden="true" /> {showWeather ? "Hide weather outlook" : "Show weather outlook"}
          </button>
          {showWeather && <>
          <p className="mb-3 mt-3 flex items-center gap-2 text-xs text-mute">
            <span className="rounded-full bg-sky-soft/60 px-2 py-0.5 font-medium text-ink">Sample data, not a forecast</span>
          </p>
          <ul className="flex gap-2 overflow-x-auto pb-1 [scrollbar-width:thin]">
            {weather.map((w, i) => {
              const Icon = WEATHER_ICON[w.condition];
              return (
                <motion.li
                  key={w.date}
                  initial={{ opacity: 0, y: 14, rotateY: -50 }}
                  animate={{ opacity: 1, y: 0, rotateY: 0 }}
                  transition={{ delay: 0.6 + i * 0.06, duration: 0.8, ease: [0.16, 1, 0.3, 1] }}
                  whileHover={{ y: -4, scale: 1.04 }}
                  style={{ transformPerspective: 600 }}
                  className="flex min-w-[5.5rem] flex-col items-center gap-1 rounded-xl bg-paper px-3 py-2.5 text-center ring-1 ring-line"
                >
                  <span className="text-xs text-mute">{prettyDate(w.date, { weekday: "short", day: "numeric" })}</span>
                  <Icon size={20} className="text-sky" aria-label={w.condition} />
                  <span className="text-sm tabular-nums">{w.high}° <span className="text-mute">{w.low}°</span></span>
                </motion.li>
              );
            })}
          </ul>
          </>}
        </div>
      )}
    </section>
  );
}

function Stat({ label, children, tone = "text-ink" }: { label: string; children: React.ReactNode; tone?: string }) {
  return (
    <div className="border-line p-5 even:border-l md:border-l md:p-6 md:first:border-l-0">
      <dt className="text-xs text-mute">{label}</dt>
      <dd className={`display mt-1 text-2xl md:text-3xl ${tone}`}>{children}</dd>
    </div>
  );
}
