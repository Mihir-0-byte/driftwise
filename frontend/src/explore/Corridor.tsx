import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Heart } from "lucide-react";
import Photo from "../components/Photo";
import { getLenis } from "../components/SmoothScroll";
import { transitionTo } from "../components/Transition";
import type { Destination } from "../types";
import { COUNTRIES } from "../data/countries";

const EASE = [0.16, 1, 0.3, 1] as const;
// a glow colour for each stop, cycling: the night sky changes tint as you travel
const GLOWS = ["#3443ff", "#ff7c36", "#16b3a3", "#a64bff", "#ffb03a", "#2f8bff", "#ff4f7a"];

interface Props {
  list: Destination[];
  active: string | null;
  favorites: string[];
  onHover: (id: string | null) => void;
  onOpen: (id: string, el: HTMLElement) => void;
  onSave: (id: string) => void;
  onReset: () => void;
  query: string;
}

/**
 * THE JOURNEY. Scrolling flies you forward through the night past every
 * destination: photos wait in the distance, swing toward you, and rush past
 * as the next one arrives. The one in front of you is named beside it.
 */
export default function Corridor({ list, active, favorites, onHover, onOpen, onSave, onReset, query }: Props) {
  const root = useRef<HTMLElement>(null);
  const cards = useRef<(HTMLButtonElement | null)[]>([]);
  const shades = useRef<(HTMLSpanElement | null)[]>([]);
  const stars = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const words = useRef<HTMLDivElement>(null);
  const [cur, setCur] = useState(0);
  const n = list.length;

  useEffect(() => {
    const el = root.current;
    if (!el || !n) return;
    let raf = 0, running = false, last = performance.now();
    let ts = 0, first = true; // eased position along the journey, in places (below 0 while arriving)
    let shown = -1;
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const r = el.getBoundingClientRect();
      const p = Math.min(1, Math.max(0, -r.top / Math.max(1, r.height - innerHeight)));
      // while the journey is still rising into view, the first photos fly in from the distance
      const enter = r.top > 0 ? -Math.min(2.2, (r.top / innerHeight) * 2.2) : 0;
      const t = p * Math.max(0, n - 1) + enter;
      ts = first ? t : ts + (t - ts) * (1 - Math.exp(-dt * 6));
      first = false;
      if (words.current) {
        const show = Math.max(0, Math.min(1, 1 + ts / 0.8));
        words.current.style.opacity = show.toFixed(3);
        words.current.style.transform = `translate3d(0, ${((1 - show) * 40).toFixed(1)}px, 0)`;
      }
      const wide = innerWidth >= 768;
      const depth = wide ? 950 : 700;
      const spread = wide ? Math.min(innerWidth * 0.21, 360) : innerWidth * 0.05;
      for (let i = 0; i < n; i++) {
        const c = cards.current[i];
        if (!c) continue;
        const pos = i - ts;
        if (pos < -0.9 || pos > 8) { c.style.visibility = "hidden"; continue; }
        c.style.visibility = "visible";
        const side = i % 2 ? 1 : -1;
        const passing = Math.min(0, pos); // < 0 once it's behind the front spot
        // photos travel down the left, so the words on the right are never covered
        const x = wide ? -spread * (1 - passing * 1.8) + side * spread * 0.12 : side * spread;
        const y = ((i % 3) - 1) * (wide ? 50 : 30) - passing * 60;
        const z = -pos * depth;
        const ry = wide ? 14 + Math.max(0, pos) * 3 - passing * 35 + side * 3 : -side * 8;
        const fade = Math.min(1, Math.max(0, 1 + passing * 2.2)) * Math.min(1, Math.max(0, 1 - (pos - 4) / 3)) * Math.min(1, Math.max(0, 1.4 + ts));
        c.style.transform = `translate(-50%, -50%) translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, ${z.toFixed(1)}px) rotateY(${ry.toFixed(2)}deg)`;
        c.style.opacity = fade.toFixed(3);
        c.style.zIndex = String(100 - i);
        c.style.pointerEvents = fade > 0.4 && pos < 2.5 ? "auto" : "none";
        const sh = shades.current[i];
        if (sh) sh.style.opacity = Math.min(0.75, Math.max(0, pos) * 0.22).toFixed(3);
      }
      if (stars.current) stars.current.style.transform = `translate3d(0, ${(-ts * 40) % 400}px, 0)`;
      if (bar.current) bar.current.style.transform = `scaleX(${n > 1 ? Math.max(0, ts) / (n - 1) : 1})`;
      const k = Math.max(0, Math.min(n - 1, Math.round(ts)));
      if (k !== shown) { shown = k; setCur(k); }
    };
    const start = () => { if (!running) { running = true; last = performance.now(); raf = requestAnimationFrame(frame); } };
    const stop = () => { running = false; cancelAnimationFrame(raf); };
    const io = new IntersectionObserver(([e]) => (e.isIntersecting ? start() : stop()), { rootMargin: "200px 0px" });
    io.observe(el);
    return () => { stop(); io.disconnect(); };
  }, [n, list]);

  const jump = (i: number) => {
    const el = root.current!;
    const y = el.getBoundingClientRect().top + scrollY + (n > 1 ? (i / (n - 1)) * (el.offsetHeight - innerHeight) : 0);
    const lenis = getLenis();
    if (lenis) lenis.scrollTo(y, { duration: 1.4 });
    else window.scrollTo({ top: y, behavior: "smooth" });
  };

  if (!n) {
    const ql = query.trim().toLowerCase();
    const country = ql.length > 1 ? COUNTRIES.find((c) => c.name.toLowerCase() === ql) ?? COUNTRIES.find((c) => c.name.toLowerCase().startsWith(ql) || c.capital.toLowerCase() === ql) : undefined;
    return (
      <section className="on-dark relative bg-[#070918] px-5 py-32 text-cloud md:px-10" data-tone="sky" aria-label="Destinations">
        <div className="mx-auto max-w-2xl rounded-[2rem] border border-white/15 px-6 py-20 text-center">
          <p className="display text-6xl">No match in the atlas.</p>
          <p className="mx-auto mt-3 max-w-md text-cloud/70">{country ? `${country.name} isn't one of our twenty yet, but you can plan a trip there, starting from ${country.capital}.` : query ? `“${query}” isn't one of the twenty, but the planner can find real places there.` : "Try fewer filters."}</p>
          <div className="mt-8 flex justify-center gap-3">
            {country ? (
              <button className="btn btn-sun" onClick={() => transitionTo(`/plan?country=${country.code}`)}><span className="relative">Plan a trip to {country.name}</span><ArrowUpRight size={16} className="relative" aria-hidden="true" /></button>
            ) : query && <button className="btn btn-sun" onClick={() => transitionTo(`/plan?q=${encodeURIComponent(query)}`)}><span className="relative">Plan {query}</span><ArrowUpRight size={16} className="relative" aria-hidden="true" /></button>}
            <button className="btn btn-glass" onClick={onReset}><span className="relative">Clear filters</span></button>
          </div>
        </div>
      </section>
    );
  }

  const d = list[Math.min(cur, n - 1)];
  const saved = favorites.includes(d.id);

  return (
    <section ref={root} className="relative" style={{ height: `${n * 80 + 70}vh` }} aria-label="Destinations">
      <div className="on-dark sticky top-0 h-[100svh] overflow-hidden bg-[#070918] text-cloud" data-tone="sky">
        {/* the night: drifting stars and a glow that changes colour at each stop */}
        <div
          className="pointer-events-none absolute inset-0 transition-[background] duration-[1400ms]"
          style={{ background: `radial-gradient(60% 55% at 30% 55%, ${GLOWS[cur % GLOWS.length]}38, transparent 70%), radial-gradient(80% 60% at 50% 120%, #1b2160, transparent 70%)` }}
          aria-hidden="true"
        />
        <div ref={stars} className="pointer-events-none absolute -inset-y-[400px] inset-x-0 opacity-70" aria-hidden="true"
          style={{ backgroundImage: "radial-gradient(1px 1px at 20px 30px, #fff, transparent), radial-gradient(1px 1px at 140px 90px, #cdd6ff, transparent), radial-gradient(1.5px 1.5px at 260px 200px, #fff, transparent), radial-gradient(1px 1px at 330px 330px, #ffe6c8, transparent), radial-gradient(1px 1px at 90px 260px, #fff, transparent)", backgroundSize: "400px 400px" }}
        />

        {/* the photos, in depth */}
        <div className="absolute inset-0 [perspective:1000px] [perspective-origin:50%_45%]">
          <div className="absolute left-1/2 top-[36%] [transform-style:preserve-3d] md:top-[52%]">
            {list.map((p, i) => (
              <button
                key={p.id}
                ref={(el) => { cards.current[i] = el; }}
                className="group absolute left-0 top-0 block aspect-[4/3] w-[min(72vw,560px)] overflow-hidden rounded-[1.4rem] shadow-[0_50px_90px_-30px_rgb(0_0_0/0.8)] ring-1 ring-white/10 will-change-transform md:w-[min(36vw,560px)]"
                style={{ visibility: "hidden" }}
                onClick={(e) => (i === cur ? onOpen(p.id, e.currentTarget) : jump(i))}
                onPointerEnter={() => onHover(p.id)}
                onPointerLeave={() => onHover(null)}
                aria-label={i === cur ? `Open ${p.name}` : `Go to ${p.name}`}
                tabIndex={Math.abs(i - cur) <= 1 ? 0 : -1}
              >
                <Photo id={p.id} alt={`${p.name}, ${p.country}`} eager={i < 3} sizes="(max-width: 768px) 72vw, 36vw" className={`h-full w-full transition-transform duration-[1.4s] ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:scale-[1.06] ${active === p.id ? "scale-[1.06]" : ""}`} />
                <span className="absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-transparent" />
                <span ref={(el) => { shades.current[i] = el; }} className="absolute inset-0 bg-[#070918]" />
                <span className="absolute bottom-4 left-5 text-left">
                  <span className="block text-xs text-cloud/70">{String(i + 1).padStart(2, "0")} · {p.country}</span>
                  <span className="display block text-3xl leading-none">{p.name}</span>
                </span>
              </button>
            ))}
          </div>
        </div>

        {/* the place in front of you */}
        <div ref={words} className="pointer-events-none absolute inset-y-0 right-0 z-[150] flex w-full items-end px-5 pb-20 will-change-[opacity,transform] md:w-[42%] md:items-center md:pb-0 md:pr-12">
          <AnimatePresence mode="wait">
            <motion.div
              key={d.id}
              className="pointer-events-auto max-w-md [perspective:700px]"
              initial="in" animate="on" exit="out"
              variants={{ in: {}, on: { transition: { staggerChildren: 0.06 } }, out: { transition: { staggerChildren: 0.02, staggerDirection: -1 } } }}
            >
              <motion.p className="text-sm font-semibold text-sun" variants={{ in: { opacity: 0, y: 16 }, on: { opacity: 1, y: 0, transition: { duration: 0.6, ease: EASE } }, out: { opacity: 0, y: -10, transition: { duration: 0.2 } } }}>
                {String(cur + 1).padStart(2, "0")} / {String(n).padStart(2, "0")} · {d.country}
              </motion.p>
              <h2 className="display mt-2 text-[clamp(3rem,6.5vw,6.5rem)] leading-[0.88]" aria-label={d.name}>
                {d.name.split(" ").map((w, wi) => (
                  <span key={wi} className="inline-block whitespace-nowrap">
                    {[...w].map((ch, k) => (
                      <motion.span key={k} aria-hidden="true" className="inline-block origin-bottom"
                        variants={{ in: { opacity: 0, rotateX: -90, y: "0.4em" }, on: { opacity: 1, rotateX: 0, y: 0, transition: { duration: 0.8, ease: EASE } }, out: { opacity: 0, rotateX: 70, y: "-0.3em", transition: { duration: 0.25 } } }}
                      >{ch}</motion.span>
                    ))}
                    {wi < d.name.split(" ").length - 1 && <span className="inline-block">&nbsp;</span>}
                  </span>
                ))}
              </h2>
              <motion.p className="mt-4 text-lg text-cloud/80" variants={{ in: { opacity: 0, y: 16 }, on: { opacity: 1, y: 0, transition: { duration: 0.7, ease: EASE } }, out: { opacity: 0, transition: { duration: 0.15 } } }}>
                {d.description}
              </motion.p>
              <motion.p className="mt-2 text-sm text-cloud/55" variants={{ in: { opacity: 0 }, on: { opacity: 1, transition: { duration: 0.7 } }, out: { opacity: 0, transition: { duration: 0.15 } } }}>
                {d.categories.slice(0, 3).join(" · ")} · from about ${d.dailyBudget}/day · best {d.bestTime.split(/[;,]/)[0].toLowerCase()}
              </motion.p>
              <motion.div className="mt-6 flex flex-wrap gap-2" variants={{ in: { opacity: 0, y: 12 }, on: { opacity: 1, y: 0, transition: { duration: 0.6, ease: EASE } }, out: { opacity: 0, transition: { duration: 0.15 } } }}>
                <button className="btn btn-sun btn-sm" onClick={() => { const c = cards.current[cur]; if (c) onOpen(d.id, c); }}>
                  <span className="relative">Open</span><ArrowUpRight size={14} className="relative" aria-hidden="true" />
                </button>
                <button className="btn btn-glass btn-sm" onClick={() => transitionTo(`/plan?from=${d.id}`)}><span className="relative">Plan it</span></button>
                <motion.button whileTap={{ scale: 0.8 }} className="icon-btn" onClick={() => onSave(d.id)} aria-pressed={saved} aria-label={saved ? `Unsave ${d.name}` : `Save ${d.name}`}>
                  <Heart size={18} className={saved ? "fill-sun text-sun" : ""} />
                </motion.button>
              </motion.div>
            </motion.div>
          </AnimatePresence>
        </div>

        {/* where you are on the journey */}
        <div className="absolute inset-x-5 bottom-6 z-[150] flex items-center gap-4 md:inset-x-12">
          <span className="text-xs tabular-nums text-cloud/60">{String(cur + 1).padStart(2, "0")}</span>
          <div className="relative h-px flex-1 bg-white/15">
            <div ref={bar} className="absolute inset-y-0 left-0 w-full origin-left bg-sun" style={{ transform: "scaleX(0)" }} />
            {list.map((p, i) => (
              <button
                key={p.id}
                className={`absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border transition ${i === cur ? "scale-125 border-sun bg-sun" : "border-white/40 bg-[#070918] hover:border-white"}`}
                style={{ left: `${n > 1 ? (i / (n - 1)) * 100 : 0}%` }}
                onClick={() => jump(i)}
                aria-label={`Go to ${p.name}`}
                title={p.name}
              />
            ))}
          </div>
          <span className="text-xs tabular-nums text-cloud/60">{String(n).padStart(2, "0")}</span>
        </div>
      </div>
    </section>
  );
}
