import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { useGSAP } from "@gsap/react";
import { ArrowDown, ArrowRight } from "lucide-react";
import Magnetic from "../components/Magnetic";
import { TLink } from "../components/Transition";
import { getLenis } from "../components/SmoothScroll";
import { canUseWebGL, isLowPower, isTouch } from "../lib/env";
import { startReelGL, type ReelState } from "./ReelGL";
import { Ambient } from "./Ambient";

gsap.registerPlugin(ScrollTrigger, useGSAP);

// Clips from Mixkit (free licence), re-encoded to 1080p.
interface View { src: string; title: string; note: string }
const VIEWS: View[] = [
  { src: "window-hd", title: "Somewhere over the ocean", note: "Seat 23A, just after sunset" },
  { src: "alps-hd", title: "The Alps", note: "The Matterhorn, Switzerland" },
  { src: "coast-hd", title: "The coast road", note: "Cliffs, coves and a road that hugs them" },
  { src: "venice-hd", title: "Venice", note: "The Grand Canal after dark" },
  { src: "bay-hd", title: "A turquoise bay", note: "Somewhere to do absolutely nothing" },
];
const N = VIEWS.length;
// Scroll pacing, in timeline units (one unit = VH_PER_UNIT of scrolling)
const HOLD = 0.9; // resting on a place before the next cut
const CUT = 1.1; // the cut itself
const STEP = HOLD + CUT;
const TOTAL = HOLD + (N - 1) * STEP + 1.4;
const VH_PER_UNIT = 80;
const EASE = [0.16, 1, 0.3, 1] as const;

/** A full-screen looping clip. Loads one shot early, plays only while on screen. */
function Clip({ v, playing, ready, ref: outer }: { v: View; playing: boolean; ready: boolean; ref?: (el: HTMLVideoElement | null) => void }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if ((playing || ready) && !el.getAttribute("src")) { el.preload = "auto"; el.src = `/video/${v.src}.mp4`; }
    if (playing) el.play().catch(() => undefined);
    else el.pause();
  }, [playing, ready, v]);
  return <video ref={(el) => { ref.current = el; outer?.(el); }} className="h-full w-full object-cover" muted loop playsInline preload="none" crossOrigin="anonymous" />;
}

/** Headline whose letters flip up into place in 3D, word by word. */
function FlipTitle({ text, accent }: { text: string; accent: string }) {
  let i = 0;
  return (
    <>
      {text.split(" ").map((word, w) => {
        const isAccent = word.replace(/\W/g, "") === accent;
        return (
          <span key={w} className="inline-block whitespace-nowrap [perspective:600px]">
            {[...word].map((ch) => {
              const d = 0.25 + i++ * 0.035;
              return (
                <motion.span
                  key={i}
                  className={`inline-block origin-bottom ${isAccent && /\w/.test(ch) ? "italic text-[#c5ccff]" : ""}`}
                  initial={{ opacity: 0, rotateX: -100, y: "0.35em" }}
                  animate={{ opacity: 1, rotateX: 0, y: 0 }}
                  transition={{ duration: 1, ease: EASE, delay: d }}
                >
                  {ch}
                </motion.span>
              );
            })}
            {w < text.split(" ").length - 1 && " "}
          </span>
        );
      })}
    </>
  );
}

/**
 * THE REEL. One pinned scroll through five places, ending on the call to plan.
 *
 * The cuts are drawn by a shader (ReelGL): the outgoing clip drifts off and
 * leans into a soft lens while the next pours in through a flowing seam that
 * smears and splits the light. The cursor bends the glass, and the words float
 * at a different depth from the footage.
 */
export default function Reel() {
  const root = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const videos = useRef<(HTMLVideoElement | null)[]>([]);
  const gls = useRef<ReelState>({ a: 0, b: 0, p: 0, end: 0, vel: 0, mx: 0, my: 0 });
  const jump = useRef<(k: number) => void>(() => undefined);
  const [shot, setShot] = useState(0); // 0..N-1 views, N = the end
  const [wiping, setWiping] = useState(0); // the clip coming in (plays during its cut)
  const [p, setP] = useState(0);
  const [gl, setGl] = useState(false);
  const [sound, setSound] = useState(false);
  const music = useRef<Ambient | null>(null);

  const toggleSound = () => {
    if (!music.current) music.current = new Ambient();
    const m = music.current;
    if (m.playing) { m.stop(); setSound(false); }
    else { m.setPlace(shot); m.start(); setSound(true); }
  };
  // each place has its own chord; stop the music when leaving the page or hiding the tab
  useEffect(() => { music.current?.setPlace(shot); }, [shot]);
  useEffect(() => {
    const vis = () => { const m = music.current; if (!m) return; if (document.hidden && m.playing) { m.stop(); setSound(false); } };
    document.addEventListener("visibilitychange", vis);
    return () => { document.removeEventListener("visibilitychange", vis); music.current?.destroy(); music.current = null; };
  }, []);

  // Pointer → smoothed --mx / --my in [-1, 1] on the stage, and into the shader
  useEffect(() => {
    const el = stage.current;
    if (!el || isTouch()) return;
    const m = { x: 0, y: 0 };
    const set = () => {
      el.style.setProperty("--mx", m.x.toFixed(4));
      el.style.setProperty("--my", m.y.toFixed(4));
      gls.current.mx = m.x;
      gls.current.my = m.y;
    };
    const toX = gsap.quickTo(m, "x", { duration: 1.1, ease: "power3.out", onUpdate: set });
    const toY = gsap.quickTo(m, "y", { duration: 1.1, ease: "power3.out", onUpdate: set });
    const move = (e: PointerEvent) => { toX((e.clientX / innerWidth) * 2 - 1); toY((e.clientY / innerHeight) * 2 - 1); };
    const leave = () => { toX(0); toY(0); };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerleave", leave);
    return () => { el.removeEventListener("pointermove", move); el.removeEventListener("pointerleave", leave); };
  }, []);

  // The shader, running only while the reel is on screen
  useEffect(() => {
    if (!canvas.current || !canUseWebGL()) return;
    let r: ReturnType<typeof startReelGL> = null;
    try {
      r = startReelGL(canvas.current, [...videos.current] as HTMLVideoElement[], gls.current, isLowPower() ? 1.25 : 1.75);
    } catch {
      r = null;
    }
    if (!r) return;
    setGl(true);
    const io = new IntersectionObserver(([e]) => (e.isIntersecting && !document.hidden ? r!.start() : r!.stop()));
    io.observe(canvas.current);
    const vis = () => (document.hidden ? r!.stop() : r!.start());
    document.addEventListener("visibilitychange", vis);
    // scroll speed fades back to zero
    const decay = () => { gls.current.vel *= 0.92; };
    gsap.ticker.add(decay);
    return () => { io.disconnect(); document.removeEventListener("visibilitychange", vis); gsap.ticker.remove(decay); r!.destroy(); setGl(false); };
  }, []);

  useGSAP(
    () => {
      const tl = gsap.timeline({ defaults: { ease: "none" } });
      const clock = { t: 0 };
      // Scroll is laid out as: rest on place 0, then for each next place a cut followed by a rest.
      const cutStart = (k: number) => HOLD + (k - 1) * STEP; // k = 1..N-1
      const restAt = (k: number) => (k === 0 ? 0 : cutStart(k) + CUT + HOLD * 0.5);
      const endAt = HOLD + (N - 1) * STEP;
      const total = endAt + 1.4;
      // which clips the shader blends, and which clip is "current" for captions/playback
      const sync = () => {
        const t = clock.t;
        const g = gls.current;
        let cur = 0, next = 0;
        g.p = 0;
        if (t >= HOLD) {
          const k = Math.min(N - 1, Math.floor((t - HOLD) / STEP) + 1);
          const local = t - cutStart(k);
          if (local < CUT) { g.a = k - 1; g.b = k; g.p = local / CUT; cur = g.p < 0.5 ? k - 1 : k; next = k; }
          else { g.a = g.b = k; cur = k; next = Math.min(N - 1, t > cutStart(k + 1) - 0.25 ? k + 1 : k); }
        } else {
          g.a = g.b = 0;
          next = t > HOLD - 0.25 ? 1 : 0;
        }
        g.end = gsap.utils.clamp(0, 1, (t - endAt) / 0.8);
        if (t >= endAt + 0.35) cur = N;
        if (music.current?.playing) music.current.setCut(Math.sin(Math.PI * g.p));
        setShot((s) => (s === cur ? s : cur));
        setWiping((s) => (s === next ? s : next));
      };
      tl.to(clock, { t: total, duration: total, onUpdate: sync }, 0);
      tl.to(".rl-intro", { opacity: 0, y: -40, duration: 0.5 }, HOLD * 0.35);
      tl.fromTo(".rl-end", { opacity: 0 }, { opacity: 1, duration: 0.6 }, endAt);
      sync();

      // Each place is a soft resting point: stop scrolling mid-cut and it eases on to the next place.
      const rests = [...VIEWS.map((_, k) => restAt(k)), total].map((t) => t / total);

      const st = ScrollTrigger.create({
        trigger: root.current,
        start: "top top",
        end: "bottom bottom",
        scrub: 0.8,
        animation: tl,
        snap: { snapTo: rests, directional: false, delay: 0.15, duration: { min: 0.35, max: 0.9 }, ease: "sine.inOut" },
        onUpdate: (self) => {
          setP(self.progress);
          gls.current.vel = Math.max(gls.current.vel, Math.min(1, Math.abs(self.getVelocity()) / 4000));
        },
      });

      // Jump straight to a place (progress ticks)
      jump.current = (k: number) => {
        const y = st.start + (restAt(k) / total) * (st.end - st.start);
        const lenis = getLenis();
        if (lenis) lenis.scrollTo(y, { duration: 1.6 });
        else window.scrollTo({ top: y, behavior: "smooth" });
      };
    },
    { scope: root }
  );

  const view = shot < N ? VIEWS[shot] : null;
  const atEnd = shot === N;
  const depth = (px: number, py: number): CSSProperties => ({
    transform: `translate3d(calc(var(--mx) * ${px}px), calc(var(--my) * ${py}px), 0)`,
  });

  return (
    <section ref={root} className="relative" style={{ height: `${Math.round(TOTAL * VH_PER_UNIT) + 100}vh` }} aria-label="Five places, one scroll">
      <div
        ref={stage}
        className="sticky top-0 h-[100svh] overflow-hidden bg-ink"
        data-tone="sky"
        style={{ "--mx": 0, "--my": 0 } as CSSProperties}
      >
        {/* The clips. The shader draws over them; without WebGL they simply crossfade. */}
        {VIEWS.map((v, k) => (
          <div key={k} className="absolute inset-0 transition-opacity duration-700" style={{ opacity: gl || k === Math.min(shot, N - 1) ? 1 : 0 }}>
            <Clip v={v} ref={(el) => { videos.current[k] = el; }} playing={shot === k || wiping === k || (atEnd && k === N - 1)} ready={k <= shot + 1} />
          </div>
        ))}
        <canvas ref={canvas} className="absolute inset-0 h-full w-full" style={{ opacity: gl ? 1 : 0 }} aria-hidden="true" />
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-ink/70 via-ink/5 to-ink/30" />

        {/* Opening words, floating in front */}
        <div className="rl-intro pointer-events-none absolute inset-x-0 top-0 z-10 px-6 pt-32 text-cloud md:px-12">
          <div style={depth(18, 12)}>
            <h1 className="display max-w-4xl text-[clamp(3.4rem,8vw,8.5rem)] leading-[0.92] drop-shadow-[0_2px_30px_rgb(0_0_0/0.35)]">
              <FlipTitle text="Every trip starts with a view." accent="view" />
            </h1>
            <motion.p className="mt-6 flex items-center gap-2 text-cloud/85" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 1.4 }}>
              <ArrowDown size={16} className="animate-bounce" aria-hidden="true" /> Scroll through five of them, or move your cursor around
            </motion.p>
          </div>
        </div>

        {/* Caption for the current place */}
        <div className="pointer-events-none absolute bottom-0 left-0 z-10 px-6 pb-10 text-cloud md:px-12" aria-live="polite">
          <div style={depth(12, 8)}>
            <AnimatePresence mode="wait">
              {view && shot > 0 && (
                <motion.div key={shot} className="[perspective:800px]" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: 0.12 } }}>
                  <motion.p className="text-sm tabular-nums text-cloud/75" initial={{ y: 12, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={{ duration: 0.5, ease: EASE }}>
                    {String(shot + 1).padStart(2, "0")} / {String(N).padStart(2, "0")}
                  </motion.p>
                  <motion.p
                    className="display origin-bottom text-[clamp(2.8rem,6.5vw,6rem)] leading-none drop-shadow-[0_2px_20px_rgb(0_0_0/0.35)]"
                    initial={{ rotateX: -80, y: 30, opacity: 0 }}
                    animate={{ rotateX: 0, y: 0, opacity: 1 }}
                    transition={{ duration: 0.8, ease: EASE, delay: 0.05 }}
                  >
                    {view.title}
                  </motion.p>
                  <motion.p className="mt-2 text-cloud/85" initial={{ y: 12, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={{ duration: 0.6, ease: EASE, delay: 0.15 }}>
                    {view.note}
                  </motion.p>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>

        {/* Sound: quiet generated music, off until asked for */}
        <button
          type="button"
          onClick={toggleSound}
          aria-pressed={sound}
          className="absolute bottom-8 right-6 z-30 flex items-center gap-2.5 rounded-full bg-ink/35 px-4 py-2.5 text-sm text-cloud ring-1 ring-cloud/20 backdrop-blur-md transition hover:bg-ink/55 md:right-12"
        >
          <span className="flex h-3.5 items-end gap-[3px]" aria-hidden="true">
            {[0, 1, 2, 3].map((i) => (
              <span
                key={i}
                className="w-[2px] rounded-full bg-cloud"
                style={{
                  height: sound ? undefined : "3px",
                  animation: sound ? `rl-eq 1.${2 + i}s ${i * 0.15}s ease-in-out infinite alternate` : "none",
                }}
              />
            ))}
          </span>
          {sound ? "Sound on" : "Sound off"}
        </button>

        {/* Progress: one tick per place, click to fly there */}
        <nav className="absolute right-4 top-1/2 z-10 hidden -translate-y-1/2 flex-col gap-1 md:flex" aria-label="Jump to a place">
          {VIEWS.map((v, k) => (
            <button key={k} type="button" onClick={() => jump.current(k)} className="group relative flex h-10 w-8 items-center justify-center" aria-label={`Go to ${v.title}`} aria-current={shot === k ? "true" : undefined}>
              <span className="pointer-events-none absolute right-9 whitespace-nowrap rounded-full bg-ink/60 px-3 py-1 text-xs text-cloud opacity-0 backdrop-blur-sm transition duration-300 group-hover:translate-x-0 group-hover:opacity-100 group-focus-visible:opacity-100 translate-x-2">
                {v.title}
              </span>
              <span className="h-8 w-[3px] overflow-hidden rounded-full bg-cloud/25 transition-[width] duration-300 group-hover:w-[5px]">
                <span className="block w-full rounded-full bg-cloud transition-[height] duration-300" style={{ height: shot >= k ? "100%" : "0%" }} />
              </span>
            </button>
          ))}
        </nav>
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-[3px] bg-cloud/15 md:hidden" aria-hidden="true">
          <div className="h-full bg-cloud" style={{ width: `${p * 100}%` }} />
        </div>

        {/* The end: plan it */}
        <div className="rl-end absolute inset-0 z-20 flex items-center bg-ink/45 opacity-0" style={{ pointerEvents: atEnd ? "auto" : "none" }}>
          <div className="max-w-2xl px-6 text-cloud md:px-14" style={depth(14, 10)}>
            <AnimatePresence>
              {atEnd && (
                <motion.div className="[perspective:900px]" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.4 }}>
                  <p className="text-sm text-sky-soft">Pick yours</p>
                  <motion.h2
                    className="display mt-3 origin-bottom text-[clamp(3.4rem,7vw,7rem)] leading-[0.95]"
                    initial={{ rotateX: -70, y: 40, opacity: 0 }}
                    animate={{ rotateX: 0, y: 0, opacity: 1 }}
                    transition={{ duration: 1, ease: EASE }}
                  >
                    Plan the <span className="italic text-[#c5ccff]">whole</span> journey.
                  </motion.h2>
                  <motion.p className="mt-5 max-w-md text-lg text-cloud/85" initial={{ y: 20, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={{ duration: 0.8, ease: EASE, delay: 0.15 }}>
                    Search anywhere on Earth, lay out each day on a live map, and keep the budget honest. Free, no sign-up.
                  </motion.p>
                  <motion.div className="mt-8 flex flex-wrap gap-3" initial={{ y: 20, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={{ duration: 0.8, ease: EASE, delay: 0.3 }}>
                    <Magnetic><TLink to="/plan" className="btn btn-sun min-h-14 px-8 text-base"><span>Start planning</span><ArrowRight size={18} aria-hidden="true" /></TLink></Magnetic>
                    <Magnetic><TLink to="/explore" className="btn btn-glass min-h-14 px-8 text-base"><span>Explore destinations</span></TLink></Magnetic>
                  </motion.div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>
      </div>
    </section>
  );
}
