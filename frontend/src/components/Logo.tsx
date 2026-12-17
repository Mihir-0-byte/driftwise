/** The Driftwise mark: a contour line drifting across a disc. */
export default function Logo({ light = false }: { light?: boolean }) {
  return (
    <span className={`flex items-center gap-2.5 ${light ? "text-ivory" : "text-forest"}`}>
      <svg width="28" height="28" viewBox="0 0 32 32" aria-hidden="true">
        <circle cx="16" cy="16" r="15" fill="currentColor" />
        <path d="M6 18.5c3.5-5.5 7.5 2.5 12-1.5s5.5-3 8-2.5" stroke={light ? "#1f3a2e" : "#e9dcc0"} strokeWidth="2.2" fill="none" strokeLinecap="round" />
        <path d="M8 23c3-2.5 6 1 9-1s4-1.5 6-1" stroke={light ? "#1f3a2e" : "#e9dcc0"} strokeOpacity="0.55" strokeWidth="1.4" fill="none" strokeLinecap="round" />
      </svg>
      <span className="display text-[1.35rem] font-[420] tracking-[-0.03em]">Driftwise</span>
    </span>
  );
}
