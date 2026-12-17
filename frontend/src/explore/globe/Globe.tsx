import { motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { MousePointerClick } from "lucide-react";
import type { Destination } from "../../types";
import { isLowPower } from "../../lib/env";
import DotMap from "../DotMap";
import { GLOBE, createGlobe, rotationFor } from "./GlobeGL";
import { EarthSound } from "./EarthSound";
import { loadTexture, TEX } from "./textures";
import { COUNTRIES } from "../../data/countries";
import { transitionTo } from "../../components/Transition";

const EASE = [0.16, 1, 0.3, 1] as const;

interface Props {
  list: Destination[];
  all: Destination[];
  active: string | null;
  onHover: (id: string | null) => void;
  onPick: (id: string, el: HTMLElement) => void;
}

function hasWebGL2() {
  try { return !!document.createElement("canvas").getContext("webgl2"); } catch { return false; }
}

/**
 * THE ATLAS: the Earth at night, seen from space. City lights on the dark
 * side, a thin sunrise on the edge. It holds still until you turn it.
 * Each destination is a light you can pick.
 */
export default function Globe(props: Props) {
  const [ok, setOk] = useState(() => typeof window !== "undefined" && hasWebGL2());
  if (!ok) {
    return (
      <section className="relative bg-ink px-5 pb-10 pt-32 text-cloud md:px-10" data-tone="sky" aria-label="World map">
        <div className="mx-auto max-w-[1600px]">
          <h1 className="display text-[clamp(5rem,14vw,14rem)]">The atlas.</h1>
          <div className="mt-8"><DotMap {...props} /></div>
        </div>
      </section>
    );
  }
  return <NightGlobe {...props} onFail={() => setOk(false)} />;
}

function NightGlobe({ list, all, active, onHover, onPick, onFail }: Props & { onFail: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const dots = useRef<HTMLCanvasElement>(null);
  const capLabel = useRef<HTMLDivElement>(null);
  const pins = useRef<(HTMLButtonElement | null)[]>([]);
  const labels = useRef<(HTMLSpanElement | null)[]>([]);
  const shown = useRef(new Set<string>());
  const hover = useRef<string | null>(null);
  const [ready, setReady] = useState(false);
  const [sound, setSound] = useState(false);
  const audio = useRef<EarthSound | null>(null);
  const toggleSound = () => {
    if (!audio.current) audio.current = new EarthSound();
    const a = audio.current;
    if (a.playing) { a.stop(); setSound(false); } else { a.start(); setSound(true); }
  };
  // quiet when the tab is hidden; gone when leaving the page
  useEffect(() => {
    const vis = () => { const a = audio.current; if (a && document.hidden && a.playing) { a.stop(); setSound(false); } };
    document.addEventListener("visibilitychange", vis);
    return () => { document.removeEventListener("visibilitychange", vis); audio.current?.destroy(); audio.current = null; };
  }, []);
  const failRef = useRef(onFail);
  failRef.current = onFail;
  shown.current = new Set(list.map((d) => d.id));
  hover.current = active;

  useEffect(() => {
    const el = canvas.current!;
    let g: ReturnType<typeof createGlobe> = null;
    try { g = createGlobe(el, isLowPower() ? 1.25 : 1.75); } catch (e) { console.error(e); }
    if (!g) { failRef.current(); return; }
    const globe = g;

    // what faces us: Europe, Africa and Asia, like the classic night shot
    const view = { lng: 42, lat: 24 };
    const vel = { lng: 0, lat: 0 };
    // it turns slowly on its own (one revolution every ~100 s); touching it pauses that
    const SPIN = 3.6; // degrees per second
    let spin = 0, idleSince = 0;
    // cursor, for depth: the globe drifts a little against it
    const m = { x: 0, y: 0, tx: 0, ty: 0 };
    const section = el.parentElement!;
    const onMove = (e: PointerEvent) => {
      const r = section.getBoundingClientRect();
      m.tx = ((e.clientX - r.left) / r.width) * 2 - 1;
      m.ty = ((e.clientY - r.top) / r.height) * 2 - 1;
    };
    const onLeave = () => { m.tx = 0; m.ty = 0; };
    section.addEventListener("pointermove", onMove);
    section.addEventListener("pointerleave", onLeave);
    // arrival: the globe comes in from far away once its textures are loaded
    let intro = 0;
    let readyAmt = 0, loaded = 0, alive = true;
    // the lighter pictures first (usually already fetched while you were on Home),
    // then the sharp ones swapped in once the globe has arrived and is resting
    const show = (imgs: TexImageSource[]) => {
      if (!alive || loaded === 2) return;
      imgs.forEach((img, unit) => globe.setTexture(unit as 0 | 1, img));
      loaded = 2;
      setReady(true);
    };
    // the plain way, used if the preloaded pictures are slow or fail
    const plain = (url: string) => new Promise<HTMLImageElement>((res, rej) => {
      const img = new Image();
      img.decoding = "async";
      img.onload = () => res(img);
      img.onerror = rej;
      img.src = url;
    });
    Promise.all(TEX.quick.map(loadTexture)).then(show).catch(() => Promise.all(TEX.quick.map(plain)).then(show).catch(() => undefined));
    const rescue = setTimeout(() => { if (loaded < 2) Promise.all(TEX.quick.map(plain)).then(show).catch(() => undefined); }, 2500);
    let sharpAsked = false;
    const sharpen = () => {
      if (sharpAsked || innerWidth < 768) return;
      sharpAsked = true;
      Promise.all(TEX.sharp.map(loadTexture)).then((imgs) => {
        // upload one per frame so neither stalls the spin
        imgs.forEach((img, unit) => setTimeout(() => alive && requestAnimationFrame(() => alive && globe.setTexture(unit as 0 | 1, img)), unit * 120));
      }).catch(() => undefined);
    };

    // layout: globe to the right on wide screens, lower down on tall ones
    const layout = (): [number, number] => {
      const aspect = el.clientWidth / Math.max(1, el.clientHeight);
      const t = Math.tan(GLOBE.fov / 2) * GLOBE.dist; // layout is planned at the resting distance
      if (aspect > 1.2) return [Math.min(t * aspect * 0.4, 1.35), -0.08];
      return [0, -t * 0.42];
    };
    // the sun sits just behind the globe's upper-right edge, so it breaks over the limb
    const sunFor = (shift: [number, number], dist: number): [number, number, number] => {
      const c = [shift[0], shift[1], -dist];
      const l = Math.hypot(c[0], c[1], c[2]);
      const f = [c[0] / l, c[1] / l, c[2] / l];
      const ang = Math.asin(1 / l) + 0.012;
      // a direction perpendicular to f, pointing up and right on screen
      let px = 0.7, py = 0.7;
      const dot = px * f[0] + py * f[1];
      let pz = -dot / f[2];
      const pl = Math.hypot(px, py, pz);
      px /= pl; py /= pl; pz /= pl;
      return [f[0] * Math.cos(ang) + px * Math.sin(ang), f[1] * Math.cos(ang) + py * Math.sin(ang), f[2] * Math.cos(ang) + pz * Math.sin(ang)];
    };

    // turning it: drag, then it glides to a stop
    let dragging = false, lx = 0, ly = 0, lt = 0;
    const down = (e: PointerEvent) => {
      downX = e.clientX; downY = e.clientY;
      idleSince = performance.now();
      dragging = true; lx = e.clientX; ly = e.clientY; lt = performance.now();
      vel.lng = vel.lat = 0;
      el.setPointerCapture(e.pointerId);
    };
    // every capital is a small light; the nearest one under the pointer is "hovered"
    const capXY = new Float32Array(COUNTRIES.length * 3); // x, y, facing
    let capHover = -1, downX = 0, downY = 0;
    const pickCap = (cx: number, cy: number) => {
      const r = el.getBoundingClientRect();
      const x = cx - r.left, y = cy - r.top;
      let best = -1, bd = 14 * 14;
      for (let i = 0; i < COUNTRIES.length; i++) {
        if (capXY[i * 3 + 2] < 0.15) continue;
        const dx = capXY[i * 3] - x, dy = capXY[i * 3 + 1] - y, d = dx * dx + dy * dy;
        if (d < bd) { bd = d; best = i; }
      }
      return best;
    };
    const move = (e: PointerEvent) => {
      if (!dragging) {
        capHover = pickCap(e.clientX, e.clientY);
        el.style.cursor = capHover >= 0 ? "pointer" : "";
        return;
      }
      const now = performance.now();
      const k = 150 / el.clientHeight; // degrees per pixel: about a hemisphere per screen height
      const dl = -(e.clientX - lx) * k, dt = (e.clientY - ly) * k;
      view.lng += dl;
      view.lat = Math.max(-65, Math.min(65, view.lat + dt));
      const s = Math.max(1, now - lt) / 1000;
      vel.lng = dl / s; vel.lat = dt / s;
      lx = e.clientX; ly = e.clientY; lt = now;
    };
    const up = (e: PointerEvent) => {
      // a click (not a drag) on a capital: plan a trip there
      if (dragging && Math.hypot(e.clientX - downX, e.clientY - downY) < 5) {
        const hit = pickCap(e.clientX, e.clientY);
        if (hit >= 0) transitionTo(`/plan?country=${COUNTRIES[hit].code}`);
      }
      idleSince = performance.now(); dragging = false; if (performance.now() - lt > 80) vel.lng = vel.lat = 0; };
    const key = (e: KeyboardEvent) => {
      const step = { ArrowLeft: [-12, 0], ArrowRight: [12, 0], ArrowUp: [0, 10], ArrowDown: [0, -10] }[e.key];
      if (!step) return;
      e.preventDefault();
      vel.lng += step[0] * 4; vel.lat += step[1] * 4;
    };
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    el.addEventListener("keydown", key);

    let raf = 0, running = false, last = performance.now();
    const t0 = last;
    let frames = 0, slow = 0, fast = 0, away = 0;
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      // spin eases back in a few seconds after the last touch, and holds while a light is hovered
      const wantSpin = !dragging && !hover.current && capHover < 0 && now - idleSince > 2500 ? 1 : 0;
      spin += (wantSpin - spin) * (1 - Math.exp(-dt * 1.2));
      view.lng -= SPIN * spin * dt; // west to east, as the Earth really turns
      if (!dragging) {
        view.lng += vel.lng * dt;
        view.lat = Math.max(-65, Math.min(65, view.lat + vel.lat * dt));
        const damp = Math.pow(0.06, dt);
        vel.lng *= damp; vel.lat *= damp;
      }
      readyAmt += ((loaded === 2 ? 1 : 0) - readyAmt) * (1 - Math.exp(-dt * 2.5));
      if (loaded === 2) intro = Math.min(1, intro + dt / 1.7);
      if (intro >= 1 && !sharpAsked && now - t0 > 2500) sharpen();
      const ease = 1 - Math.pow(1 - intro, 4);
      m.x += (m.tx - m.x) * (1 - Math.exp(-dt * 3));
      m.y += (m.ty - m.y) * (1 - Math.exp(-dt * 3));
      // scrolling past: the globe sinks back and away
      const r = section.getBoundingClientRect();
      // (eased, so a mouse wheel's steps become one smooth glide)
      const awayNow = Math.max(0, Math.min(1, -r.top / Math.max(1, r.height)));
      away += (awayNow - away) * (1 - Math.exp(-dt * 9));
      section.style.setProperty("--away", away.toFixed(4));
      const dist = GLOBE.dist + (1 - ease) * 5 + away * 2.2;
      const base = layout();
      const shift: [number, number] = [base[0] - m.x * 0.1, base[1] + m.y * 0.07 + away * 0.6 - (1 - ease) * 0.4];
      // and the cursor tips it a few degrees, for depth
      const rot = rotationFor({ lng: view.lng + m.x * 6 - (1 - ease) * 40, lat: view.lat + m.y * 4 });
      globe.render({ rot, sun: sunFor(shift, dist), shift, time: (now - t0) / 1000, ready: readyAmt, dist });
      // the sound follows how fast the world is turning
      audio.current?.setSpin(Math.min(1, (Math.abs(vel.lng) + Math.abs(vel.lat)) / 160 + spin * 0.08));
      section.style.setProperty("--mx", m.x.toFixed(4));
      section.style.setProperty("--my", m.y.toFixed(4));

      // keep the frame rate up on modest graphics
      frames++;
      if (dt > 1 / 50) slow++;
      else if (dt < 1 / 110) fast++;
      if (frames >= 45) { if (slow > 15) globe.setQuality(-1); else if (fast > 40) globe.setQuality(1); frames = slow = fast = 0; }

      // capitals: soft warm points, brighter toward the middle of the disc
      const dc = dots.current;
      if (dc) {
        const q = Math.max(1, Math.min(devicePixelRatio || 1, 2));
        const W = el.clientWidth, H = el.clientHeight;
        if (dc.width !== Math.round(W * q) || dc.height !== Math.round(H * q)) { dc.width = Math.round(W * q); dc.height = Math.round(H * q); }
        const ctx = dc.getContext("2d")!;
        ctx.setTransform(q, 0, 0, q, 0, 0);
        ctx.clearRect(0, 0, W, H);
        for (let i = 0; i < COUNTRIES.length; i++) {
          const c = COUNTRIES[i];
          const p = globe.project(rot, shift, c.lat, c.lng, 1.002);
          capXY[i * 3] = p.x; capXY[i * 3 + 1] = p.y; capXY[i * 3 + 2] = p.facing * readyAmt;
          const a = Math.max(0, Math.min(1, (p.facing - 0.05) / 0.3)) * readyAmt;
          if (a <= 0.01) continue;
          const on = i === capHover;
          ctx.globalAlpha = a * (on ? 1 : 0.75);
          ctx.fillStyle = on ? "#ffffff" : "#bfe1ff";
          ctx.beginPath();
          ctx.arc(p.x, p.y, on ? 3.2 : 1.6, 0, Math.PI * 2);
          ctx.fill();
          if (on) {
            ctx.globalAlpha = a * 0.5;
            ctx.strokeStyle = "#bfe1ff";
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.arc(p.x, p.y, 8, 0, Math.PI * 2);
            ctx.stroke();
          }
        }
        ctx.globalAlpha = 1;
        const lab = capLabel.current;
        if (lab) {
          if (capHover >= 0 && capXY[capHover * 3 + 2] > 0.15) {
            const c = COUNTRIES[capHover];
            lab.style.opacity = "1";
            lab.style.transform = `translate3d(${capXY[capHover * 3].toFixed(1)}px, ${capXY[capHover * 3 + 1].toFixed(1)}px, 0)`;
            lab.firstElementChild!.textContent = c.name;
            lab.lastElementChild!.textContent = `${c.capital} · click to plan a trip`;
          } else lab.style.opacity = "0";
        }
      }

      all.forEach((d, i) => {
        const pin = pins.current[i];
        if (!pin) return;
        const p = globe.project(rot, shift, d.lat, d.lng, 1.004);
        const vis = Math.max(0, Math.min(1, (p.facing - 0.08) / 0.25)) * readyAmt;
        const dim = !shown.current.has(d.id);
        pin.style.transform = `translate3d(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px, 0) scale(${(0.55 + 0.45 * vis) * (dim ? 0.7 : 1)})`;
        pin.style.opacity = (vis * (dim ? 0.3 : 1)).toFixed(3);
        const live = vis > 0.3 && !dim;
        pin.style.pointerEvents = live ? "auto" : "none";
        pin.tabIndex = live ? 0 : -1;
        const lab = labels.current[i];
        if (lab) lab.style.opacity = hover.current === d.id && live ? "1" : "0";
      });
    };
    const start = () => { if (!running && !document.hidden) { running = true; last = performance.now(); raf = requestAnimationFrame(frame); } };
    const stop = () => { running = false; cancelAnimationFrame(raf); };
    const io = new IntersectionObserver(([e]) => (e.isIntersecting ? start() : stop()));
    io.observe(el);
    const vis = () => (document.hidden ? stop() : start());
    document.addEventListener("visibilitychange", vis);

    return () => {
      alive = false;
      clearTimeout(rescue);
      stop();
      io.disconnect();
      document.removeEventListener("visibilitychange", vis);
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      el.removeEventListener("keydown", key);
      section.removeEventListener("pointermove", onMove);
      section.removeEventListener("pointerleave", onLeave);
      globe.destroy();
    };
  }, [all]);

  return (
    <section className="relative h-[100svh] min-h-[620px] overflow-hidden bg-black text-cloud" data-tone="sky" aria-label="World map">
      <canvas
        ref={canvas}
        tabIndex={0}
        className="absolute inset-0 h-full w-full cursor-grab touch-pan-y outline-none active:cursor-grabbing"
        aria-label="The Earth at night. Drag, or use the arrow keys, to turn it."
      />

      {/* the night of the journey below rises over the globe as you scroll on */}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 z-[5] h-[45%] bg-gradient-to-b from-transparent to-[#070918]" style={{ opacity: "calc(0.55 + var(--away, 0) * 0.45)" }} aria-hidden="true" />
      <div className="pointer-events-none absolute inset-0 z-[5] bg-[#070918]" style={{ opacity: "calc(var(--away, 0) * 0.9 - 0.1)" }} aria-hidden="true" />

      {/* Capitals of all 195 countries: drawn on one layer */}
      <canvas ref={dots} className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true" />
      <div ref={capLabel} className="pointer-events-none absolute left-0 top-0 z-20 opacity-0 transition-opacity duration-200" aria-hidden="true">
        <div className="absolute bottom-3 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-white px-3 py-1 text-xs font-semibold text-[#0d0f1f] shadow-lg" />
        <div className="absolute left-1/2 top-3 -translate-x-1/2 whitespace-nowrap text-[11px] text-cloud/80" />
      </div>

      {/* Destinations: a light each */}
      {all.map((d, i) => (
        <button
          key={d.id}
          ref={(el) => { pins.current[i] = el; }}
          className="group absolute left-0 top-0 -ml-[7px] -mt-[7px] opacity-0 will-change-transform"
          style={{ transform: "translate3d(-100px,-100px,0)" }}
          onPointerEnter={() => onHover(d.id)}
          onPointerLeave={() => onHover(null)}
          onFocus={() => onHover(d.id)}
          onBlur={() => onHover(null)}
          onClick={(e) => onPick(d.id, e.currentTarget)}
          aria-label={`${d.name}, ${d.country}`}
          tabIndex={-1}
        >
          <span className={`block h-[14px] w-[14px] rounded-full border-2 transition-colors duration-300 ${active === d.id ? "border-white bg-[#ffd9a0] shadow-[0_0_18px_6px_rgb(255_200_120/0.7)]" : "border-[#ffe2b8]/90 bg-[#ffb259]/80 shadow-[0_0_12px_3px_rgb(255_180_90/0.45)]"}`} />
          <span
            ref={(el) => { labels.current[i] = el; }}
            className="pointer-events-none absolute bottom-5 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-cloud/95 px-3 py-1 text-xs font-semibold text-ink opacity-0 shadow-lg transition-opacity duration-300"
          >
            {d.name}
          </span>
        </button>
      ))}

      {/* Words */}
      <div className="pointer-events-none absolute inset-x-0 top-0 z-10 px-5 pt-28 md:px-10">
        <div style={{ transform: "translate3d(calc(var(--mx, 0) * 16px), calc(var(--my, 0) * 10px - var(--away, 0) * 140px), 0)", opacity: "calc(1 - var(--away, 0) * 1.6)" }}>
          <h1 className="display text-[clamp(4.5rem,12vw,12rem)] leading-[0.85] [perspective:700px]" aria-label="The atlas.">
            {[..."The atlas."].map((ch, i) => (
              <motion.span
                key={i}
                aria-hidden="true"
                className={`inline-block origin-bottom ${ch === " " ? "w-[0.25em]" : ""}`}
                initial={{ opacity: 0, rotateX: -95, y: "0.3em" }}
                animate={{ opacity: 1, rotateX: 0, y: 0 }}
                transition={{ duration: 1.1, ease: EASE, delay: 0.25 + i * 0.05 }}
              >
                {ch === " " ? "\u00a0" : ch}
              </motion.span>
            ))}
          </h1>
        <motion.p className="mt-5 max-w-sm text-lg text-cloud/75" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 1, delay: 0.8 }}>
          The world at night, every city lit. Twenty of those lights are places worth the flight.
        </motion.p>
        </div>
      </div>

      <motion.p
        className="pointer-events-none absolute bottom-10 left-5 z-10 flex items-center gap-2 text-sm text-cloud/70 md:left-10"
        initial={{ opacity: 0 }}
        animate={{ opacity: ready ? 1 : 0 }}
        transition={{ duration: 1, delay: 0.4 }}
      >
        <MousePointerClick size={16} aria-hidden="true" /> Drag to turn the world · the gold lights are our 20 places · the small ones are all 195 capitals
      </motion.p>
      <button
        type="button"
        onClick={toggleSound}
        aria-pressed={sound}
        className="absolute bottom-9 right-5 z-10 flex items-center gap-2.5 rounded-full bg-white/8 px-4 py-2.5 text-sm text-cloud ring-1 ring-white/15 backdrop-blur-md transition hover:bg-white/15 md:right-10"
      >
        <span className="flex h-3.5 items-end gap-[3px]" aria-hidden="true">
          {[0, 1, 2, 3].map((i) => (
            <span key={i} className="w-[2px] rounded-full bg-cloud" style={{ height: sound ? undefined : "3px", animation: sound ? `rl-eq 1.${4 + i}s ${i * 0.2}s ease-in-out infinite alternate` : "none" }} />
          ))}
        </span>
        {sound ? "Sound of the Earth: on" : "Hear the Earth turn"}
      </button>
      <p className="pointer-events-none absolute bottom-3 right-5 z-10 text-[10px] text-cloud/40 md:right-10">
        Imagery: NASA Earth Observatory (Blue Marble, Black Marble) · Sound: NASA Van Allen Probes (EMFISIS), Earth's chorus
      </p>
    </section>
  );
}
