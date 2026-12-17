import { animate } from "motion";
import { useEffect, useRef, type MouseEvent, type ReactNode } from "react";
import { Link, useLocation, useNavigate, type LinkProps } from "react-router";
import { prefersReducedMotion } from "../lib/env";

/**
 * Between pages the window blind comes down: a sky-blue shade slides over
 * the screen with the next page's name on it, the route changes behind it,
 * then the shade lifts away.
 */
type Go = (to: string, from?: { x: number; y: number }) => void;
let goImpl: Go | null = null;
export const transitionTo: Go = (to, from) => (goImpl ? goImpl(to, from) : undefined);

const NAMES: Record<string, string> = { "/": "Home", "/explore": "Explore", "/plan": "Planner" };

export function TransitionLayer() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const blind = useRef<HTMLDivElement>(null);
  const word = useRef<HTMLSpanElement>(null);
  const busy = useRef(false);
  const here = useRef(pathname);
  here.current = pathname;

  useEffect(() => {
    goImpl = async (to, from) => {
      const path = to.split(/[?#]/)[0];
      if (busy.current) return;
      if (path === here.current || prefersReducedMotion()) return navigate(to);
      busy.current = true;
      const b = blind.current!, w = word.current!;
      const x = from?.x ?? innerWidth / 2, y = from?.y ?? innerHeight / 2;
      w.textContent = NAMES[path] ?? "Driftwise";
      b.style.display = "flex";
      b.style.opacity = "1";
      b.style.filter = "none";
      await Promise.all([
        animate(b, { clipPath: [`circle(0% at ${x}px ${y}px)`, `circle(150% at ${x}px ${y}px)`] }, { duration: 0.75, ease: [0.65, 0, 0.35, 1] }),
        animate(w, { y: ["40%", "0%"], opacity: [0, 1], filter: ["blur(10px)", "blur(0px)"] }, { duration: 0.7, delay: 0.25, ease: [0.16, 1, 0.3, 1] }),
      ]);
      navigate(to);
      window.scrollTo(0, 0);
      await new Promise((r) => setTimeout(r, 220));
      await animate(b, { opacity: [1, 0], transform: ["translateY(0) scale(1)", "translateY(-3%) scale(1.02)"] }, { duration: 0.7, ease: [0.16, 1, 0.3, 1] });
      b.style.display = "none";
      b.style.transform = "";
      busy.current = false;
    };
    return () => { goImpl = null; };
  }, [navigate]);

  return (
    <div ref={blind} className="fixed inset-0 z-[300] hidden flex-col items-center justify-center bg-paper text-ink" aria-hidden="true">
      <span className="text-sm text-mute">Now arriving</span>
      <span ref={word} className="display mt-2 block text-[clamp(4rem,12vw,10rem)] italic text-sky" />
    </div>
  );
}

export function TLink({ to, children, onClick, ...rest }: LinkProps & { to: string; children: ReactNode }) {
  return (
    <Link
      to={to}
      {...rest}
      onClick={(e: MouseEvent<HTMLAnchorElement>) => {
        onClick?.(e);
        if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        transitionTo(to, { x: e.clientX, y: e.clientY });
      }}
    >
      {children}
    </Link>
  );
}
