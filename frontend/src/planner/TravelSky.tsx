import { motion, useScroll, useSpring, useTransform } from "motion/react";
import { useEffect, useRef } from "react";

/**
 * The planner's background: a topographic map. Contour lines are traced
 * from a smooth random terrain (value noise, marching squares) onto one
 * canvas, so it's light to draw and different on every visit. Thin white
 * lines on near-black, every fourth one a little brighter, like a real
 * survey map. It drifts slowly as you scroll (parallax).
 */
export default function TravelSky() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const { scrollYProgress } = useScroll();
  const p = useSpring(scrollYProgress, { stiffness: 60, damping: 20, mass: 0.6 });
  const y = useTransform(p, [0, 1], ["0vh", "-22vh"]);

  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const seed = Math.random() * 1000;
    let t = 0;
    const draw = () => {
      const w = el.clientWidth, h = el.clientHeight;
      const dpr = Math.max(1, Math.min(devicePixelRatio || 1, 2));
      el.width = Math.round(w * dpr);
      el.height = Math.round(h * dpr);
      const ctx = el.getContext("2d");
      if (ctx) drawContours(ctx, w, h, dpr, seed);
    };
    draw();
    const onResize = () => { clearTimeout(t); t = window.setTimeout(draw, 200); };
    addEventListener("resize", onResize);
    return () => { removeEventListener("resize", onResize); clearTimeout(t); };
  }, []);

  return (
    <div className="pointer-events-none fixed inset-0 -z-10 overflow-hidden bg-[#0f0f10]" aria-hidden="true">
      <motion.canvas ref={canvas} style={{ y }} className="absolute inset-x-0 top-0 h-[125vh] w-full will-change-transform" />
      {/* a soft vignette so the edges stay quiet */}
      <div className="absolute inset-0 bg-[radial-gradient(120%_90%_at_50%_45%,transparent_45%,rgb(0_0_0/0.55))]" />
    </div>
  );
}

// --- smooth random terrain -------------------------------------------------
function hash(x: number, y: number, s: number) {
  const n = Math.sin(x * 127.1 + y * 311.7 + s * 74.7) * 43758.5453;
  return n - Math.floor(n);
}
function valueNoise(x: number, y: number, s: number) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash(xi, yi, s), b = hash(xi + 1, yi, s), c = hash(xi, yi + 1, s), d = hash(xi + 1, yi + 1, s);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function terrain(x: number, y: number, s: number) {
  return valueNoise(x, y, s) * 0.62 + valueNoise(x * 2.03, y * 2.03, s + 17) * 0.27 + valueNoise(x * 4.1, y * 4.1, s + 41) * 0.11;
}

/** Trace contour lines of the terrain with marching squares. */
function drawContours(ctx: CanvasRenderingContext2D, w: number, h: number, dpr: number, seed: number) {
  const cell = 6;                          // px between samples
  const cols = Math.ceil(w / cell) + 1, rows = Math.ceil(h / cell) + 1;
  const scale = 1 / 430;                   // size of the hills
  const f = new Float32Array(cols * rows);
  let lo = Infinity, hi = -Infinity;
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const v = terrain(i * cell * scale, j * cell * scale, seed);
    f[j * cols + i] = v;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  const levels = 18;
  for (let k = 1; k < levels; k++) {
    const iso = lo + ((hi - lo) * k) / levels;
    const major = k % 4 === 0;
    ctx.strokeStyle = major ? "rgba(255,255,255,0.6)" : "rgba(255,255,255,0.3)";
    ctx.lineWidth = major ? 1.3 : 0.9;
    ctx.beginPath();
    for (let j = 0; j < rows - 1; j++) for (let i = 0; i < cols - 1; i++) {
      const a = f[j * cols + i], b = f[j * cols + i + 1], c = f[(j + 1) * cols + i + 1], d = f[(j + 1) * cols + i];
      const idx = (a > iso ? 8 : 0) | (b > iso ? 4 : 0) | (c > iso ? 2 : 0) | (d > iso ? 1 : 0);
      if (idx === 0 || idx === 15) continue;
      const x = i * cell, y = j * cell;
      // where the line crosses each edge of the cell
      const top = (): [number, number] => [x + cell * ((iso - a) / (b - a)), y];
      const right = (): [number, number] => [x + cell, y + cell * ((iso - b) / (c - b))];
      const bottom = (): [number, number] => [x + cell * ((iso - d) / (c - d)), y + cell];
      const left = (): [number, number] => [x, y + cell * ((iso - a) / (d - a))];
      const seg = (p: [number, number], q: [number, number]) => { ctx.moveTo(p[0], p[1]); ctx.lineTo(q[0], q[1]); };
      switch (idx) {
        case 1: case 14: seg(left(), bottom()); break;
        case 2: case 13: seg(bottom(), right()); break;
        case 3: case 12: seg(left(), right()); break;
        case 4: case 11: seg(top(), right()); break;
        case 6: case 9: seg(top(), bottom()); break;
        case 7: case 8: seg(left(), top()); break;
        case 5: seg(left(), top()); seg(bottom(), right()); break;
        case 10: seg(top(), right()); seg(left(), bottom()); break;
      }
    }
    ctx.stroke();
  }
}

/** A thin bar under the menu that fills as you scroll down the page. */
export function ScrollMeter() {
  const { scrollYProgress } = useScroll();
  const x = useSpring(scrollYProgress, { stiffness: 140, damping: 26 });
  return (
    <motion.div
      style={{ scaleX: x }}
      className="fixed inset-x-0 top-0 z-[210] h-[3px] origin-left bg-white/80"
      aria-hidden="true"
    />
  );
}

/** Panels further down rise and tip into place as they scroll into view. */
export function Reveal({ children, className = "", delay = 0 }: { children: React.ReactNode; className?: string; delay?: number }) {
  return (
    <motion.div
      className={className}
      initial={{ opacity: 0, y: 60, rotateX: 10, scale: 0.98 }}
      whileInView={{ opacity: 1, y: 0, rotateX: 0, scale: 1 }}
      viewport={{ once: true, amount: 0.12 }}
      transition={{ duration: 0.9, delay, ease: [0.16, 1, 0.3, 1] }}
      style={{ transformPerspective: 1400, transformOrigin: "50% 0%" }}
    >
      {children}
    </motion.div>
  );
}
