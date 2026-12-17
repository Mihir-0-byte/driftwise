import { AnimatePresence } from "motion/react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { Heart, Search, X } from "lucide-react";
import Corridor from "../explore/Corridor";
import Globe from "../explore/globe/Globe";
import Detail, { type FromRect } from "../explore/Detail";
import { ALL_CATEGORIES, ALL_REGIONS, DESTINATIONS, findDestination } from "../data/destinations";
import { toggleFavorite, useFavorites } from "../services/favorites";
import type { BudgetTier, DestinationCategory, Region } from "../types";

type Sort = "az" | "cheap" | "dear";

export default function Explore() {
  const [params, setParams] = useSearchParams();
  const favorites = useFavorites();
  const [query, setQuery] = useState("");
  const [cats, setCats] = useState<DestinationCategory[]>([]);
  const [region, setRegion] = useState<Region | "">("");
  const [tier, setTier] = useState<BudgetTier | "">("");
  const [favOnly, setFavOnly] = useState(false);
  const [sort, setSort] = useState<Sort>("az");
  const [active, setActive] = useState<string | null>(null);
  const [from, setFrom] = useState<FromRect | null>(null);
  const open = findDestination(params.get("d") ?? undefined);

  useEffect(() => { document.title = "Explore: Driftwise"; }, []);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = DESTINATIONS.filter((d) =>
      (!q || `${d.name} ${d.country} ${d.region} ${d.categories.join(" ")} ${d.description}`.toLowerCase().includes(q)) &&
      (!cats.length || cats.some((c) => d.categories.includes(c))) &&
      (!region || d.region === region) && (!tier || d.budgetTier === tier) && (!favOnly || favorites.includes(d.id))
    );
    if (sort === "az") list.sort((a, b) => a.name.localeCompare(b.name));
    if (sort === "cheap") list.sort((a, b) => a.dailyBudget - b.dailyBudget);
    if (sort === "dear") list.sort((a, b) => b.dailyBudget - a.dailyBudget);
    return list;
  }, [query, cats, region, tier, favOnly, sort, favorites]);
  const filtered = !!(query || cats.length || region || tier || favOnly);
  const reset = () => { setQuery(""); setCats([]); setRegion(""); setTier(""); setFavOnly(false); };

  const openDetail = useCallback((id: string, el?: HTMLElement) => {
    const r = el?.getBoundingClientRect();
    setFrom(r ? { top: r.top, left: r.left, width: r.width, height: r.height } : null);
    setParams((p) => { p.set("d", id); return p; }, { preventScrollReset: true });
  }, [setParams]);
  const closeDetail = useCallback(() => setParams((p) => { p.delete("d"); return p; }, { preventScrollReset: true }), [setParams]);

  return (
    <>
      {/* ATLAS: the Earth at night; each destination is a light */}
      <Globe list={results} all={DESTINATIONS} active={active} onHover={setActive} onPick={openDetail} />

      {/* Filters */}
      <section className="on-dark sticky top-0 z-[160] border-b border-white/10 bg-[#070918]/85 px-5 py-3 text-cloud backdrop-blur-md md:px-10" data-tone="sky" aria-label="Search and filters">
        <div className="mx-auto flex max-w-[1600px] flex-col gap-3 lg:flex-row lg:items-center">
          <label className="flex items-center gap-2 rounded-full border border-white/15 bg-white/5 px-4 focus-within:border-sun lg:w-80">
            <Search size={16} className="text-cloud/60" aria-hidden="true" />
            <span className="sr-only">Search destinations</span>
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search places, countries, moods" className="min-w-0 flex-1 bg-transparent py-2.5 outline-none placeholder:text-cloud/45" />
            {query && <button className="icon-btn h-7 w-7" onClick={() => setQuery("")} aria-label="Clear search"><X size={14} /></button>}
          </label>
          <div className="-mx-1 flex flex-1 gap-1.5 overflow-x-auto px-1 py-1 [scrollbar-width:none]">
            {ALL_CATEGORIES.map((c) => (
              <button key={c} className="chip" aria-pressed={cats.includes(c)} onClick={() => setCats((l) => (l.includes(c) ? l.filter((x) => x !== c) : [...l, c]))}>{c}</button>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <select className="field min-h-0 w-auto py-2 text-sm" value={region} onChange={(e) => setRegion(e.target.value as Region | "")} aria-label="Region"><option value="">All regions</option>{ALL_REGIONS.map((r) => <option key={r}>{r}</option>)}</select>
            <select className="field min-h-0 w-auto py-2 text-sm" value={tier} onChange={(e) => setTier(e.target.value as BudgetTier | "")} aria-label="Budget"><option value="">Any budget</option><option>Budget</option><option>Mid-range</option><option>Luxury</option></select>
            <select className="field min-h-0 w-auto py-2 text-sm" value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="Sort"><option value="az">A to Z</option><option value="cheap">Cheapest first</option><option value="dear">Priciest first</option></select>
            <button className="chip" aria-pressed={favOnly} onClick={() => setFavOnly((v) => !v)} aria-label="Favourites only"><Heart size={14} className={favOnly ? "fill-current" : ""} aria-hidden="true" />{favorites.length}</button>
            <span className="self-center whitespace-nowrap px-1 text-xs text-cloud/60" aria-live="polite">
              {results.length} of {DESTINATIONS.length}
              {filtered && <button className="ml-2 font-semibold text-sun underline underline-offset-4" onClick={reset}>Clear</button>}
            </span>
          </div>
        </div>
      </section>

      {/* The journey: fly past every destination */}
      <Corridor list={results} active={active} favorites={favorites} onHover={setActive} onOpen={openDetail} onSave={toggleFavorite} onReset={reset} query={query} />

      <AnimatePresence>{open && <Detail key={open.id} dest={open} from={from} onClose={closeDetail} />}</AnimatePresence>
    </>
  );
}
