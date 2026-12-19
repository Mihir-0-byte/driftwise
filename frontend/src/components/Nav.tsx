import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router";
import { ArrowUpRight, Check, CloudOff, Loader2, LogOut, Map as MapIcon, UserRound } from "lucide-react";
import { TLink } from "./Transition";
import Logo from "./Logo";
import Magnetic from "./Magnetic";
import { warmExplore } from "../explore/globe/textures";
import { signOut, usePerson, useSyncState } from "../services/account";
import type { SyncState } from "../services/sync";

const LINKS = [
  { to: "/", label: "Home" },
  { to: "/explore", label: "Explore" },
  { to: "/plan", label: "Planner" },
];

/**
 * The nav reads the section beneath it (data-tone="sky") and flips between
 * white-on-sky and ink-on-paper, so it always reads clearly.
 */
export default function Nav() {
  const { pathname } = useLocation();
  const person = usePerson();
  const [onSky, setOnSky] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    let raf = 0, lastY = scrollY;
    const check = () => {
      raf = 0;
      // Look underneath the nav itself
      const under = document.elementsFromPoint(innerWidth / 2, 40).find((el) => !el.closest("header"));
      setOnSky(!!under?.closest("[data-tone='sky']"));
      const y = scrollY;
      setHidden(y > lastY && y > 300);
      lastY = y;
    };
    const on = () => { if (!raf) raf = requestAnimationFrame(check); };
    check();
    addEventListener("scroll", on, { passive: true });
    const t = setTimeout(check, 1200);
    return () => { removeEventListener("scroll", on); cancelAnimationFrame(raf); clearTimeout(t); };
  }, [pathname]);

  const ink = open || onSky ? "text-cloud" : "text-ink";
  return (
    <>
      <motion.header
        className={`fixed inset-x-0 top-0 z-[150] transition-colors duration-500 ${ink}`}
        animate={{ y: hidden && !open ? "-100%" : "0%" }}
        transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
      >
        <div className="mx-auto flex max-w-[1600px] items-center justify-between gap-6 px-5 py-4 md:px-10">
          <TLink to="/" aria-label="Driftwise home"><Logo /></TLink>
          <nav aria-label="Main" className="hidden items-center gap-1 rounded-full p-1 md:flex" style={{ background: onSky ? "rgb(255 255 255 / 0.12)" : "rgb(13 15 31 / 0.05)" }}>
            {LINKS.map((l) => {
              const on = pathname === l.to;
              return (
                <TLink key={l.to} to={l.to} onPointerEnter={l.to === "/explore" ? warmExplore : undefined} className={`relative rounded-full px-4 py-2 text-sm font-semibold transition-colors ${on ? (onSky ? "text-sky" : "text-cloud") : ""}`} aria-current={on ? "page" : undefined}>
                  {on && <motion.span layoutId="nav-pill" className={`absolute inset-0 rounded-full ${onSky ? "bg-cloud" : "bg-sky"}`} transition={{ type: "spring", stiffness: 420, damping: 34 }} />}
                  <span className="relative">{l.label}</span>
                </TLink>
              );
            })}
          </nav>
          <div className="flex items-center gap-2">
            <Account onSky={onSky} />
            <Magnetic className="hidden sm:inline-block">
              <TLink to="/plan" className="btn btn-sun btn-sm"><span className="relative">Plan a trip</span><ArrowUpRight size={15} className="relative" aria-hidden="true" /></TLink>
            </Magnetic>
            <button className="relative grid h-11 w-11 place-items-center rounded-full md:hidden" style={{ background: "rgb(127 127 127 / 0.15)" }} aria-label={open ? "Close menu" : "Open menu"} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
              <span className={`absolute h-0.5 w-5 bg-current transition-transform duration-500 ${open ? "rotate-45" : "-translate-y-1"}`} />
              <span className={`absolute h-0.5 w-5 bg-current transition-transform duration-500 ${open ? "-rotate-45" : "translate-y-1"}`} />
            </button>
          </div>
        </div>
      </motion.header>
      <AnimatePresence>
        {open && (
          <motion.div className="fixed inset-0 z-[140] flex flex-col justify-end bg-sky px-6 pb-12 text-cloud md:hidden" initial={{ y: "-100%" }} animate={{ y: 0 }} exit={{ y: "-100%" }} transition={{ duration: 0.7, ease: [0.83, 0, 0.17, 1] }}>
            {LINKS.map((l, i) => (
              <div key={l.to} className="overflow-hidden border-b border-cloud/20">
                <motion.div initial={{ y: "100%" }} animate={{ y: 0 }} transition={{ delay: 0.3 + i * 0.07, duration: 0.8, ease: [0.16, 1, 0.3, 1] }}>
                  <TLink to={l.to} className="display block py-3 text-7xl">{l.label}</TLink>
                </motion.div>
              </div>
            ))}
            <MobileAccount />
            <p className="mt-8 text-sm text-sky-soft">Real places anywhere on Earth.{person ? "" : " Sign in to keep your trips on every device."}</p>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}

const STATUS: Record<SyncState, [typeof Check, string] | null> = {
  idle: null,
  saving: [Loader2, "Saving your trips…"],
  saved: [Check, "Trips saved to your account"],
  offline: [CloudOff, "Not saved yet: we'll keep trying"],
  problem: [CloudOff, "One of your trips couldn't be saved"],
};

/** Are the trips safely in the account? Nothing is shown when signed out. */
export function SyncStatus({ className = "" }: { className?: string }) {
  const sync = useSyncState();
  const status = STATUS[sync];
  if (!status) return null;
  const [Icon, text] = status;
  return (
    <p className={`flex items-center gap-1.5 ${className}`} role="status">
      <Icon size={13} className={`shrink-0 ${sync === "saving" ? "animate-spin" : ""}`} aria-hidden="true" /> {text}
    </p>
  );
}

/** Signed out: a "Sign in" link. Signed in: your initial, with a small menu. */
function Account({ onSky }: { onSky: boolean }) {
  const person = usePerson();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const { pathname } = useLocation();
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    addEventListener("pointerdown", away);
    addEventListener("keydown", esc);
    return () => { removeEventListener("pointerdown", away); removeEventListener("keydown", esc); };
  }, [open]);

  if (person === undefined) return null;   // still checking
  if (!person) {
    if (pathname === "/login") return null;
    return (
      <TLink to={`/login?mode=signin&next=${encodeURIComponent(pathname)}`} className="hidden rounded-full px-4 py-2 text-sm font-semibold transition-colors hover:bg-[rgb(127_127_127/0.15)] sm:inline-block">
        Sign in
      </TLink>
    );
  }
  return (
    <div ref={box} className="relative hidden sm:block">
      <button
        className={`grid h-10 w-10 place-items-center rounded-full text-sm font-bold ring-1 transition ${onSky ? "bg-cloud text-sky ring-white/30" : "bg-ink text-paper ring-black/10"}`}
        onClick={() => { setOpen((o) => !o); setError(""); }}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Account: ${person.name}`}
      >
        {person.name.slice(0, 1).toUpperCase()}
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            role="menu"
            className="absolute right-0 top-12 w-72 rounded-2xl border border-line bg-paper p-2 text-ink shadow-2xl"
            initial={{ opacity: 0, y: -6, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.97 }}
            transition={{ duration: 0.18 }}
          >
            <div className="px-3 pb-3 pt-2">
              <p className="truncate font-semibold">{person.name}</p>
              <p className="truncate text-sm text-mute">{person.email}</p>
              <SyncStatus className="mt-2 text-xs text-ink-2" />
            </div>
            <div className="border-t border-line pt-2">
              <TLink to="/plan" role="menuitem" className="flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-sm font-semibold hover:bg-cloud"><MapIcon size={16} aria-hidden="true" /> My trips</TLink>
              <TLink to="/login" role="menuitem" className="flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-sm font-semibold hover:bg-cloud"><UserRound size={16} aria-hidden="true" /> Account</TLink>
              <button role="menuitem" className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-sm font-semibold hover:bg-cloud" disabled={busy} onClick={() => { setBusy(true); setError(""); signOut().then(() => setOpen(false), (e) => setError((e as Error).message)).finally(() => setBusy(false)); }}>
                {busy ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <LogOut size={16} aria-hidden="true" />} {busy ? "Signing out…" : "Sign out"}
              </button>
              {error && <p className="px-3 pb-2 text-xs text-sun-deep" role="alert">{error}</p>}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function MobileAccount() {
  const person = usePerson();
  const [error, setError] = useState("");
  if (person === undefined) return null;
  return (
    <div className="mt-8 flex flex-wrap items-center justify-between gap-x-4 gap-y-3 text-sm">
      {person ? (
        <>
          <TLink to="/login" className="min-w-0 flex-1">
            <span className="block truncate underline underline-offset-4">{person.name}: your account</span>
            <SyncStatus className="mt-1 text-xs text-cloud/80" />
          </TLink>
          <button className="btn btn-sm border border-cloud/40" onClick={() => signOut().catch((e) => setError((e as Error).message))}><LogOut size={15} aria-hidden="true" /><span>Sign out</span></button>
        </>
      ) : (
        <TLink to="/login?mode=signin" className="btn btn-sm border border-cloud/40"><span>Sign in or create an account</span></TLink>
      )}
      {error && <p className="w-full text-xs" role="alert">{error}</p>}
    </div>
  );
}
