import { motion } from "motion/react";
import { useEffect, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import { ArrowUpRight, Heart, X } from "lucide-react";
import Photo from "../components/Photo";
import MapView from "../components/MapView";
import { transitionTo } from "../components/Transition";
import { getLenis } from "../components/SmoothScroll";
import type { Destination } from "../types";
import { toggleFavorite, useFavorites } from "../services/favorites";
import { photoFor } from "../services/photos";
import { track } from "../services/api";
import { CATEGORY_STYLE } from "../planner/categories";

export interface FromRect { top: number; left: number; width: number; height: number }

/** The photo grows out of whatever you clicked until it fills the screen; the story rises over it. */
export default function Detail({ dest, from, onClose }: { dest: Destination; from: FromRect | null; onClose: () => void }) {
  const favs = useFavorites();
  const panel = useRef<HTMLDivElement>(null);
  const credit = photoFor(dest.id);

  useEffect(() => {
    getLenis()?.stop();
    document.documentElement.style.overflow = "hidden";
    panel.current?.focus();
    track(`destination-opened: ${dest.name}`);
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    addEventListener("keydown", key);
    return () => { getLenis()?.start(); document.documentElement.style.overflow = ""; removeEventListener("keydown", key); };
  }, [dest, onClose]);

  const start = from
    ? `inset(${from.top}px ${innerWidth - from.left - from.width}px ${innerHeight - from.top - from.height}px ${from.left}px round 24px)`
    : "inset(40% 35% 40% 35% round 24px)";
  const markers = useMemo(
    () => dest.attractions.map((a, i) => ({ id: a.name, lat: a.lat, lng: a.lng, label: a.name, badge: String(i + 1), color: CATEGORY_STYLE[a.category].color, detail: a.description })),
    [dest]
  );

  return createPortal(
    <div className="fixed inset-0 z-[200]" role="dialog" aria-modal="true" aria-label={dest.name}>
      <motion.div className="absolute inset-0" initial={{ clipPath: start }} animate={{ clipPath: "inset(0px 0px 0px 0px round 0px)" }} exit={{ clipPath: start, transition: { duration: 0.6, ease: [0.83, 0, 0.17, 1], delay: 0.1 } }} transition={{ duration: 0.85, ease: [0.83, 0, 0.17, 1] }}>
        <motion.div className="h-full w-full" initial={{ scale: 1.2 }} animate={{ scale: 1 }} transition={{ duration: 1.6, ease: [0.16, 1, 0.3, 1] }}>
          <Photo id={dest.id} alt="" eager sizes="100vw" className="h-full w-full" />
        </motion.div>
        <div className="absolute inset-0 bg-gradient-to-t from-ink/85 via-ink/20 to-ink/30" />
      </motion.div>

      <motion.div ref={panel} tabIndex={-1} data-lenis-prevent className="absolute inset-0 overflow-y-auto overscroll-contain outline-none" initial={{ opacity: 0 }} animate={{ opacity: 1, transition: { delay: 0.5 } }} exit={{ opacity: 0, transition: { duration: 0.2 } }}>
        <button onClick={onClose} className="fixed right-5 top-5 z-10 grid h-12 w-12 place-items-center rounded-full bg-cloud text-ink shadow-lg transition-transform duration-500 hover:rotate-90 md:right-10" aria-label="Close"><X size={20} /></button>
        <div className="flex min-h-[100svh] flex-col justify-end px-5 pb-12 text-cloud md:px-10">
          <p className="text-sm font-medium text-sky-soft">{dest.country} · {dest.region}</p>
          <h2 className="display line-mask mt-2 text-[clamp(5rem,15vw,15rem)]">
            <motion.span className="block" initial={{ y: "100%" }} animate={{ y: 0 }} transition={{ delay: 0.6, duration: 1, ease: [0.16, 1, 0.3, 1] }}>{dest.name}</motion.span>
          </h2>
          <motion.p className="mt-3 max-w-2xl text-2xl md:text-3xl" initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.85 }}>{dest.tagline}.</motion.p>
          <motion.div className="mt-8 flex flex-wrap gap-3" initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 1 }}>
            <button className="btn btn-sun" onClick={() => { onClose(); transitionTo(`/plan?from=${dest.id}`); }}><span className="relative">Plan this trip</span><ArrowUpRight size={18} className="relative" aria-hidden="true" /></button>
            <button className="btn btn-line" onClick={() => toggleFavorite(dest.id)} aria-pressed={favs.includes(dest.id)}>
              <Heart size={17} className={`relative ${favs.includes(dest.id) ? "fill-sun text-sun" : ""}`} aria-hidden="true" /><span className="relative">{favs.includes(dest.id) ? "Saved" : "Save"}</span>
            </button>
          </motion.div>
        </div>

        <div className="bg-paper px-5 py-20 text-ink md:px-10">
          <div className="mx-auto grid max-w-[1500px] gap-14 lg:grid-cols-[1fr_1.1fr]">
            <div>
              <p className="eyebrow">Overview</p>
              <p className="mt-4 text-2xl leading-relaxed">{dest.overview}</p>
              <dl className="mt-10 grid grid-cols-3 gap-px overflow-hidden rounded-2xl border-[1.5px] border-line bg-line">
                {[["Best time", dest.bestTime], ["Per day, estimate", `$${dest.dailyBudget} per person`], ["Stay", dest.duration]].map(([k, v]) => (
                  <div key={k} className="bg-cloud p-4"><dt className="text-xs text-mute">{k}</dt><dd className="mt-1 font-semibold leading-snug">{v}</dd></div>
                ))}
              </dl>
              <p className="eyebrow mt-12">Highlights</p>
              <ol className="mt-4 space-y-3">
                {dest.highlights.map((h, i) => (
                  <li key={h} className="flex items-baseline gap-4 border-b-[1.5px] border-line pb-3">
                    <span className="display text-3xl text-sun">{i + 1}</span>
                    <span className="display text-3xl">{h}</span>
                  </li>
                ))}
              </ol>
            </div>
            <div>
              <p className="eyebrow">Popular attractions</p>
              <MapView center={{ lat: dest.lat, lng: dest.lng }} markers={markers} fitKey={dest.id} className="mt-4 h-80 rounded-2xl border-[1.5px] border-line" />
              <ul className="mt-4 divide-y-[1.5px] divide-line">
                {dest.attractions.map((a, i) => (
                  <li key={a.name} className="grid grid-cols-[2rem_1fr_auto] gap-3 py-3">
                    <span className="display pt-0.5 text-2xl text-sky">{i + 1}</span>
                    <span><span className="block font-semibold">{a.name}</span><span className="text-sm text-ink-2">{a.description}</span></span>
                    <span className="text-sm text-mute">{a.cost ? `~$${a.cost}` : "Free"}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-3 text-xs text-mute">Prices are rough estimates per person. Check before you go.</p>
              {credit && <a href={credit.page} target="_blank" rel="noopener" className="mt-2 block text-xs text-mute underline underline-offset-2">{credit.credit}</a>}
            </div>
          </div>
        </div>
      </motion.div>
    </div>,
    document.body
  );
}
