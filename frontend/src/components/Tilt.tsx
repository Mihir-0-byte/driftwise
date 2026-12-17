import { useRef, type ReactNode } from "react";
import { isTouch } from "../lib/env";

/**
 * A card that tips toward the cursor in 3D, with a soft glare that follows it.
 * Pure CSS transforms set straight on the element: no re-renders while moving.
 */
export default function Tilt({ children, className = "", max = 9 }: { children: ReactNode; className?: string; max?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const move = (e: React.PointerEvent) => {
    const el = ref.current;
    if (!el || isTouch()) return;
    const r = el.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
    el.style.transition = "transform 120ms ease-out";
    el.style.transform = `perspective(1100px) rotateX(${((0.5 - y) * max).toFixed(2)}deg) rotateY(${((x - 0.5) * max).toFixed(2)}deg) translateZ(14px)`;
    el.style.setProperty("--gx", `${(x * 100).toFixed(1)}%`);
    el.style.setProperty("--gy", `${(y * 100).toFixed(1)}%`);
    el.style.setProperty("--go", "1");
  };
  const leave = () => {
    const el = ref.current;
    if (!el) return;
    el.style.transition = "transform 900ms cubic-bezier(0.16, 1, 0.3, 1)";
    el.style.transform = "perspective(1100px) rotateX(0deg) rotateY(0deg) translateZ(0)";
    el.style.setProperty("--go", "0");
  };
  return (
    <div ref={ref} className={`relative [transform-style:preserve-3d] will-change-transform ${className}`} onPointerMove={move} onPointerLeave={leave}>
      {children}
      <div
        className="pointer-events-none absolute inset-0 rounded-[inherit] mix-blend-soft-light transition-opacity duration-500"
        style={{ opacity: "var(--go, 0)", background: "radial-gradient(circle at var(--gx, 50%) var(--gy, 50%), rgb(255 255 255 / 0.55), transparent 55%)" }}
        aria-hidden="true"
      />
    </div>
  );
}
