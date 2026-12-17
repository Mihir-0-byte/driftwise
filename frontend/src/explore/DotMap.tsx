import { motion } from "motion/react";
import { useEffect, useRef } from "react";
import type { Destination } from "../types";

/**
 * The world as dots, drawn once onto a canvas (no animation loop).
 * Destinations sit on top as real buttons, so they're clickable and keyboard-reachable.
 */
export default function DotMap({ list, all, active, onHover, onPick }: { list: Destination[]; all: Destination[]; active: string | null; onHover: (id: string | null) => void; onPick: (id: string, el: HTMLElement) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const shown = new Set(list.map((d) => d.id));

  useEffect(() => {
    const c = canvas.current!;
    let points: Int16Array | null = null;
    const draw = () => {
      if (!points) return;
      const dpr = Math.min(devicePixelRatio || 1, 2);
      const w = c.clientWidth, h = c.clientHeight;
      c.width = w * dpr; c.height = h * dpr;
      const ctx = c.getContext("2d")!;
      ctx.scale(dpr, dpr);
      ctx.fillStyle = "rgba(255,255,255,0.55)";
      const r = Math.max(0.8, w / 900);
      for (let i = 0; i < points.length; i += 2) {
        const x = ((points[i + 1] / 100 + 180) / 360) * w;
        const y = ((90 - points[i] / 100) / 150) * h; // map spans 90N to 60S
        ctx.fillRect(x - r / 2, y - r / 2, r, r);
      }
    };
    fetch("/data/land.bin").then((r) => r.arrayBuffer()).then((b) => { points = new Int16Array(b); draw(); }).catch(() => undefined);
    const ro = new ResizeObserver(draw);
    ro.observe(c);
    return () => ro.disconnect();
  }, []);

  return (
    <div className="relative aspect-[2.4/1] w-full">
      <canvas ref={canvas} className="absolute inset-0 h-full w-full" aria-hidden="true" />
      {all.map((d, i) => {
        const on = active === d.id;
        const visible = shown.has(d.id);
        return (
          <motion.button
            key={d.id}
            className="group absolute -translate-x-1/2 -translate-y-1/2"
            style={{ left: `${((d.lng + 180) / 360) * 100}%`, top: `${((90 - d.lat) / 150) * 100}%`, zIndex: on ? 20 : 10 }}
            initial={{ scale: 0 }}
            animate={{ scale: visible ? 1 : 0.4, opacity: visible ? 1 : 0.25 }}
            transition={{ type: "spring", stiffness: 300, damping: 18, delay: 0.6 + i * 0.03 }}
            onPointerEnter={() => onHover(d.id)}
            onPointerLeave={() => onHover(null)}
            onFocus={() => onHover(d.id)}
            onBlur={() => onHover(null)}
            onClick={(e) => onPick(d.id, e.currentTarget)}
            aria-label={`${d.name}, ${d.country}`}
            tabIndex={visible ? 0 : -1}
          >
            <span className={`block h-3 w-3 rounded-full border-2 border-cloud transition-colors ${on ? "bg-sun" : "bg-sky"}`} />
            {on && <span className="absolute inset-0 animate-ping rounded-full bg-sun/60" />}
            <span className={`pointer-events-none absolute left-1/2 top-5 -translate-x-1/2 whitespace-nowrap rounded-full bg-cloud px-3 py-1 text-xs font-semibold text-ink shadow-lg transition-all duration-300 ${on ? "opacity-100" : "translate-y-1 opacity-0"}`}>
              {d.name}
            </span>
          </motion.button>
        );
      })}
    </div>
  );
}
