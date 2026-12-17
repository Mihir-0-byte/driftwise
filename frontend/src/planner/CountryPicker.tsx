import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, Loader2, MapPin, Search, X } from "lucide-react";
import { COUNTRIES, COUNTRY_REGIONS, type Country, type CountryRegion } from "../data/countries";
import { getLenis } from "../components/SmoothScroll";
import { citiesIn, fold, formatPop, type City } from "../services/cities";

/**
 * Browse all 195 countries: search by country or capital, or narrow by region.
 * Picking one plans the trip from its capital (you can change the city after).
 */
export default function CountryPicker({ onPick, onClose, initialCountry }: { onPick: (c: Country, city?: City) => void; onClose: () => void; initialCountry?: Country }) {
  const [country, setCountry] = useState<Country | null>(initialCountry ?? null);
  const [q, setQ] = useState("");
  const [region, setRegion] = useState<CountryRegion | "">("");
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    getLenis()?.stop();
    input.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => { getLenis()?.start(); window.removeEventListener("keydown", onKey); };
  }, [onClose]);

  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return COUNTRIES.filter((c) => (!region || c.region === region) && (!s || `${c.name} ${c.capital} ${c.code}`.toLowerCase().includes(s)));
  }, [q, region]);

  if (country) return createPortal(<CityStep country={country} onBack={() => setCountry(null)} onPick={(city) => onPick(country, city)} onClose={onClose} />, document.body);

  return createPortal(
    <motion.div className="fixed inset-0 z-[220] grid place-items-end sm:place-items-center sm:p-6" role="dialog" aria-modal="true" aria-label="Choose a country">
      <motion.button aria-label="Close" className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} />
      <motion.div
        data-lenis-prevent
        className="relative flex max-h-[88dvh] w-full flex-col overflow-hidden rounded-t-[1.75rem] bg-paper shadow-2xl ring-1 ring-line sm:max-w-4xl sm:rounded-[1.75rem]"
        initial={{ y: 60, opacity: 0, rotateX: 10 }}
        animate={{ y: 0, opacity: 1, rotateX: 0 }}
        exit={{ y: 40, opacity: 0 }}
        style={{ transformPerspective: 1400 }}
        transition={{ duration: 0.55, ease: [0.16, 1, 0.3, 1] }}
      >
        <div className="border-b border-line p-5 sm:p-7">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-3xl">Every country on Earth</h2>
              <p className="mt-1 text-sm text-mute">{COUNTRIES.length} countries. Pick one, then choose any of its cities.</p>
            </div>
            <button className="icon-btn -mr-2" onClick={onClose} aria-label="Close"><X size={20} /></button>
          </div>
          <label className="mt-5 flex items-center gap-2 rounded-full border-[1.5px] border-line bg-cloud px-4 focus-within:border-sky">
            <Search size={16} className="text-mute" aria-hidden="true" />
            <span className="sr-only">Search countries</span>
            <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search a country or capital" className="min-w-0 flex-1 bg-transparent py-2.5 outline-none placeholder:text-mute" />
          </label>
          <div className="-mx-1 mt-3 flex gap-1.5 overflow-x-auto px-1 py-1 [scrollbar-width:none]">
            <button className="chip" aria-pressed={!region} onClick={() => setRegion("")}>All</button>
            {COUNTRY_REGIONS.map((r) => (
              <button key={r} className="chip" aria-pressed={region === r} onClick={() => setRegion(region === r ? "" : r)}>{r}</button>
            ))}
          </div>
        </div>

        <div className="overflow-y-auto p-4 sm:p-6">
          <p className="mb-3 text-xs text-mute" aria-live="polite">{list.length} {list.length === 1 ? "country" : "countries"}</p>
          {list.length ? (
            <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              <AnimatePresence initial={false}>
                {list.map((c, i) => (
                  <motion.li
                    key={c.code}
                    layout
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0, transition: { delay: Math.min(i, 24) * 0.012 } }}
                    exit={{ opacity: 0, transition: { duration: 0.1 } }}
                  >
                    <button
                      type="button"
                      className="group flex w-full items-center gap-3 rounded-xl border border-line bg-cloud px-3 py-2.5 text-left transition hover:-translate-y-0.5 hover:border-sky"
                      onClick={() => { setCountry(c); setQ(""); }}
                    >
                      <span className="grid h-9 w-11 shrink-0 place-items-center rounded-lg bg-sky-soft text-xs font-bold tracking-wider text-sky-deep transition group-hover:bg-sky group-hover:text-white">
                        {c.code}
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate font-medium">{c.name}</span>
                        <span className="block truncate text-xs text-mute">{c.capital} · {c.region}</span>
                      </span>
                    </button>
                  </motion.li>
                ))}
              </AnimatePresence>
            </ul>
          ) : (
            <p className="py-16 text-center text-mute">No country matches “{q}”.</p>
          )}
        </div>
      </motion.div>
    </motion.div>,
    document.body
  );
}

/** Step two: every city and town in the chosen country (15,000+ people), biggest first. */
function CityStep({ country, onBack, onPick, onClose }: { country: Country; onBack: () => void; onPick: (c?: City) => void; onClose: () => void }) {
  const [all, setAll] = useState<City[] | null>(null);
  const [error, setError] = useState("");
  const [q, setQ] = useState("");
  const [shown, setShown] = useState(90);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let live = true;
    citiesIn(country.code).then((c) => live && setAll(c)).catch((e) => live && setError((e as Error).message));
    input.current?.focus();
    return () => { live = false; };
  }, [country]);
  const list = useMemo(() => {
    const s = fold(q);
    return (all ?? []).filter((c) => !s || fold(c.name).includes(s));
  }, [all, q]);

  return (
    <motion.div className="fixed inset-0 z-[220] grid place-items-end sm:place-items-center sm:p-6" role="dialog" aria-modal="true" aria-label={`Choose a city in ${country.name}`}>
      <motion.button aria-label="Close" className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} initial={{ opacity: 0 }} animate={{ opacity: 1 }} />
      <motion.div
        data-lenis-prevent
        className="relative flex max-h-[88dvh] w-full flex-col overflow-hidden rounded-t-[1.75rem] bg-paper shadow-2xl ring-1 ring-line sm:max-w-4xl sm:rounded-[1.75rem]"
        initial={{ x: 60, opacity: 0, rotateY: -10 }}
        animate={{ x: 0, opacity: 1, rotateY: 0 }}
        style={{ transformPerspective: 1400 }}
        transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
      >
        <div className="border-b border-line p-5 sm:p-7">
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-start gap-3">
              <button className="icon-btn -ml-2 mt-0.5" onClick={onBack} aria-label="Back to all countries"><ArrowLeft size={19} /></button>
              <div>
                <h2 className="text-3xl">Cities in {country.name}</h2>
                <p className="mt-1 text-sm text-mute">
                  {all ? `${all.length} ${all.length === 1 ? "city or town" : "cities and towns"} with 15,000+ people, biggest first. Somewhere smaller? Type it in the destination box.` : "Loading the cities…"}
                </p>
              </div>
            </div>
            <button className="icon-btn -mr-2" onClick={onClose} aria-label="Close"><X size={20} /></button>
          </div>
          <div className="mt-5 flex flex-wrap items-center gap-3">
            <label className="flex min-w-[14rem] flex-1 items-center gap-2 rounded-full border-[1.5px] border-line bg-cloud px-4 focus-within:border-sky">
              <Search size={16} className="text-mute" aria-hidden="true" />
              <span className="sr-only">Search cities</span>
              <input ref={input} value={q} onChange={(e) => { setQ(e.target.value); setShown(90); }} placeholder={`Search cities in ${country.name}`} className="min-w-0 flex-1 bg-transparent py-2.5 outline-none placeholder:text-mute" />
            </label>
            <button className="chip" onClick={() => onPick()}><MapPin size={14} aria-hidden="true" /> Start from {country.capital}</button>
          </div>
        </div>
        <div className="overflow-y-auto p-4 sm:p-6">
          {error ? (
            <p className="py-16 text-center text-mute">{error}</p>
          ) : !all ? (
            <p className="flex items-center justify-center gap-2 py-16 text-mute"><Loader2 size={16} className="animate-spin" aria-hidden="true" /> Loading cities…</p>
          ) : list.length ? (
            <>
              <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {list.slice(0, shown).map((c, i) => (
                  <motion.li key={`${c.name}-${c.lat}-${c.lng}`} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0, transition: { delay: Math.min(i, 30) * 0.01 } }}>
                    <button type="button" className="flex w-full items-center justify-between gap-3 rounded-xl border border-line bg-cloud px-4 py-3 text-left transition hover:-translate-y-0.5 hover:border-sky" onClick={() => onPick(c)}>
                      <span className="min-w-0 truncate font-medium">{c.name}</span>
                      <span className="shrink-0 text-xs text-mute">{formatPop(c.pop)}</span>
                    </button>
                  </motion.li>
                ))}
              </ul>
              <p className="mt-6 text-center text-[11px] text-mute">City data: <a className="underline" href="https://www.geonames.org" target="_blank" rel="noreferrer">GeoNames</a>, CC BY 4.0</p>
              {list.length > shown && (
                <div className="mt-5 text-center">
                  <button className="btn btn-line btn-sm" onClick={() => setShown((n) => n + 150)}><span>Show more ({list.length - shown} left)</span></button>
                </div>
              )}
            </>
          ) : (
            <p className="py-16 text-center text-mute">No city in {country.name} matches “{q}”. Type it in the destination box instead: any place on Earth works.</p>
          )}
        </div>
      </motion.div>
    </motion.div>
  );
}
