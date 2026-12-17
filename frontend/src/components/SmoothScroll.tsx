import { useEffect } from "react";
import { useLocation } from "react-router";
import Lenis from "lenis";
import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { isLowPower, prefersReducedMotion } from "../lib/env";

gsap.registerPlugin(ScrollTrigger);

let lenis: Lenis | null = null;
export const getLenis = () => lenis;

/** Smooth, weighted scrolling (Lenis) kept in step with GSAP ScrollTrigger. */
export default function SmoothScroll() {
  const { pathname, hash } = useLocation();

  useEffect(() => {
    // Native scrolling on weaker devices: it never competes with the 3D for time
    if (prefersReducedMotion() || isLowPower()) return;
    lenis = new Lenis({ duration: 1.15, easing: (t) => Math.min(1, 1.001 - Math.pow(2, -10 * t)) });
    lenis.on("scroll", ScrollTrigger.update);
    const tick = (time: number) => lenis?.raf(time * 1000);
    gsap.ticker.add(tick);
    gsap.ticker.lagSmoothing(0);
    return () => {
      gsap.ticker.remove(tick);
      lenis?.destroy();
      lenis = null;
    };
  }, []);

  // New page: start at the top, or at the #section asked for
  useEffect(() => {
    const go = () => {
      const target = hash ? document.querySelector(hash) : null;
      if (target) {
        if (lenis) lenis.scrollTo(target as HTMLElement, { offset: -20, duration: 1.4 });
        else target.scrollIntoView();
      } else if (lenis) lenis.scrollTo(0, { immediate: true });
      else window.scrollTo(0, 0);
      ScrollTrigger.refresh();
    };
    const t = setTimeout(go, hash ? 650 : 0);
    return () => clearTimeout(t);
  }, [pathname, hash]);

  return null;
}
