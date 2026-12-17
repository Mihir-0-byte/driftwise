import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";
import { ArrowRight, Footprints, Loader2, ShoppingBag, Sparkles, Ticket, Utensils } from "lucide-react";
import type { Trip } from "../types";
import { budgetOf, updateTrip } from "../services/trips";
import { findPlaces, type FoundCity } from "../services/api";
import { fitToBudget, type FitChange, type FitResult } from "../services/budgetfit";
import { money } from "../lib/format";
import Modal from "./Modal";

const EASE = [0.16, 1, 0.3, 1] as const;

/** Shown only when the plan costs more than the budget. */
export default function FitBudget({ trip }: { trip: Trip }) {
  const b = budgetOf(trip);
  const [busy, setBusy] = useState(false);
  const [plan, setPlan] = useState<FitResult | null>(null);
  if (b.remaining >= 0 && !plan) return null;

  const replan = async () => {
    setBusy(true);
    let found: FoundCity | undefined;
    try { found = await findPlaces(trip.country ? `${trip.destination}, ${trip.country}` : trip.destination); } catch { /* cheaper meals and free walks still work */ }
    setPlan(fitToBudget(trip, found));
    setBusy(false);
  };
  const apply = () => {
    if (plan) updateTrip(trip.id, (t) => ({ ...t, days: plan.days }));
    setPlan(null);
  };

  return (
    <>
      {b.remaining < 0 && (
        <motion.div
          initial={{ opacity: 0, y: -8 }}
          animate={{ opacity: 1, y: 0 }}
          className="flex flex-wrap items-center justify-between gap-4 rounded-[1.6rem] panel border-l-2 !border-l-sun-deep p-4 backdrop-blur-md md:px-6"
        >
          <div className="flex items-center gap-3">
            <BalanceArt fits={false} small />
            <p className="font-medium">{money(-b.remaining, trip.currency)} over budget</p>
          </div>
          <button className="btn btn-sun" onClick={replan} disabled={busy}>
            {busy ? <Loader2 size={17} className="animate-spin" aria-hidden="true" /> : <Sparkles size={16} aria-hidden="true" />}
            <span>{busy ? "Finding savings…" : "Replan to fit my budget"}</span>
          </button>
        </motion.div>
      )}

      <AnimatePresence>
        {plan && (
          <Modal title="Fit the trip to your budget" onClose={() => setPlan(null)} bare>
            <FitSheet trip={trip} plan={plan} onApply={apply} onCancel={() => setPlan(null)} />
          </Modal>
        )}
      </AnimatePresence>
    </>
  );
}

const KIND: Record<string, { icon: typeof Utensils; tag: string; color: string }> = {
  shop: { icon: ShoppingBag, tag: "Free stroll", color: "#d19a1a" },
  meal: { icon: Utensils, tag: "Cheaper meal", color: "#ff7c36" },
  sight: { icon: Ticket, tag: "Cheaper sight", color: "#6f97b0" },
  walk: { icon: Footprints, tag: "Free walk", color: "#5fa6a0" },
  free: { icon: Ticket, tag: "Free entry", color: "#5fa6a0" },
};
const kindOf = (c: FitChange) =>
  c.before.category === "Shopping" ? KIND.shop : c.before.category === "Food" ? KIND.meal : c.after && c.after.cost === 0 ? (/^(Wander|Window-shop)/.test(c.after.name) ? KIND.walk : KIND.free) : KIND.sight;

function FitSheet({ trip, plan, onApply, onCancel }: { trip: Trip; plan: FitResult; onApply: () => void; onCancel: () => void }) {
  const fits = plan.stillOver <= 0 && plan.changes.length > 0;
  const before = budgetOf(trip);
  const after = before.spent - plan.saved;
  const max = Math.max(before.spent, before.total, 1);

  if (!plan.changes.length) {
    return (
      <div className="text-center">
        <div className="mx-auto w-44"><BalanceArt fits={false} /></div>
        <h2 className="display mt-4 text-3xl">Already lean</h2>
        <p className="mx-auto mt-2 max-w-xs text-sm text-mute">Every stop left is something you love. Try a cheaper stay or a slightly bigger budget.</p>
        <button className="btn btn-line mt-6" onClick={onCancel}><span>Got it</span></button>
      </div>
    );
  }

  return (
    <div>
      {/* the picture says it: the scale levels out */}
      <div className="mx-auto w-48"><BalanceArt fits={fits} /></div>
      <h2 className="display mt-3 text-center text-4xl">
        Save <span className="text-sky">{money(plan.saved, trip.currency)}</span>
      </h2>
      <p className="mt-1 text-center text-sm text-mute">{fits ? "Back within budget. Everything you love stays." : `Still ${money(plan.stillOver, trip.currency)} over`}</p>

      {/* before and after, as two bars against the budget line */}
      <div className="mt-6 space-y-2.5">
        {[{ label: "Now", value: before.spent, tone: "bg-sun-deep" }, { label: "After", value: after, tone: "bg-sky" }].map((r, i) => (
          <div key={r.label} className="flex items-center gap-3 text-xs">
            <span className="w-10 text-mute">{r.label}</span>
            <div className="relative h-2.5 flex-1 rounded-full bg-white/8">
              <motion.span className={`absolute inset-y-0 left-0 rounded-full ${r.tone}`} initial={{ width: 0 }} animate={{ width: `${(r.value / max) * 100}%` }} transition={{ duration: 1, delay: 0.2 + i * 0.25, ease: EASE }} />
              <span className="absolute -inset-y-1 w-0.5 rounded bg-ink/70" style={{ left: `${(before.total / max) * 100}%` }} title="Your budget" />
            </div>
            <span className="w-16 text-right tabular-nums">{money(Math.round(r.value), trip.currency)}</span>
          </div>
        ))}
      </div>

      {/* the swaps */}
      <ul className="mt-6 max-h-[38vh] space-y-2 overflow-y-auto pr-1">
        {plan.changes.map((c, i) => {
          const k = kindOf(c);
          return (
            <motion.li
              key={c.before.id}
              initial={{ opacity: 0, x: -12 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ delay: 0.3 + i * 0.05, ease: EASE, duration: 0.5 }}
              className="flex items-center gap-3 rounded-2xl bg-white/[0.04] p-3"
            >
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl" style={{ background: `${k.color}26`, color: k.color }}>
                <k.icon size={18} aria-hidden="true" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-1.5 truncate text-sm">
                  <span className="truncate text-mute line-through">{c.before.name}</span>
                  <ArrowRight size={12} className="shrink-0 text-mute" aria-hidden="true" />
                  <span className="truncate font-medium">{c.after?.name ?? "Removed"}</span>
                </p>
                <p className="text-[11px] text-mute">Day {c.dayIndex + 1} · {k.tag}</p>
              </div>
              <span className="shrink-0 rounded-full bg-sky/15 px-2.5 py-1 text-xs font-medium tabular-nums text-sky">−{money(c.saves, trip.currency)}</span>
            </motion.li>
          );
        })}
      </ul>

      <div className="mt-6 grid grid-cols-2 gap-2">
        <button className="btn btn-line justify-center" onClick={onCancel}><span>Keep my plan</span></button>
        <button className="btn btn-sun justify-center" onClick={onApply}><span>Apply</span></button>
      </div>
    </div>
  );
}

/**
 * A little balance scale: a suitcase on one pan, coins on the other. Tilted
 * when the trip outweighs the budget; it swings level when the swaps fit.
 */
function BalanceArt({ fits, small = false }: { fits: boolean; small?: boolean }) {
  const tilt = fits ? 0 : -11;
  return (
    <svg viewBox="0 0 200 150" className={small ? "h-11 w-14 shrink-0" : "w-full"} aria-hidden="true">
      {!small && <ellipse cx="100" cy="140" rx="70" ry="6" fill="rgb(0 0 0 / 0.25)" />}
      {/* stand */}
      <path d="M100 40 L100 132 M78 134 H122" stroke="#e4e4e7" strokeWidth="5" strokeLinecap="round" fill="none" />
      <circle cx="100" cy="38" r="6" fill="#d4d4d8" />
      <motion.g initial={{ rotate: fits ? -11 : 0 }} animate={{ rotate: tilt }} transition={{ type: "spring", stiffness: 60, damping: 7, delay: 0.35 }} style={{ originX: "100px", originY: "38px" }}>
        <line x1="30" y1="38" x2="170" y2="38" stroke="#e4e4e7" strokeWidth="5" strokeLinecap="round" />
        {/* left pan: the trip */}
        <motion.g animate={{ rotate: -tilt }} transition={{ type: "spring", stiffness: 60, damping: 7, delay: 0.35 }} style={{ originX: "30px", originY: "38px" }}>
          <path d="M30 38 L14 78 M30 38 L46 78" stroke="#e4e4e7" strokeWidth="2" opacity="0.6" />
          <path d="M8 78 H52 Q48 90 30 90 Q12 90 8 78 Z" fill="#3f3f46" />
          <rect x="16" y="56" width="28" height="22" rx="4" fill="#c98d4f" />
          <rect x="24" y="50" width="12" height="7" rx="2.5" fill="none" stroke="#c98d4f" strokeWidth="2.5" />
          <line x1="22" y1="56" x2="22" y2="78" stroke="#8a5e30" strokeWidth="2" />
          <line x1="38" y1="56" x2="38" y2="78" stroke="#8a5e30" strokeWidth="2" />
        </motion.g>
        {/* right pan: the budget */}
        <motion.g animate={{ rotate: -tilt }} transition={{ type: "spring", stiffness: 60, damping: 7, delay: 0.35 }} style={{ originX: "170px", originY: "38px" }}>
          <path d="M170 38 L154 78 M170 38 L186 78" stroke="#e4e4e7" strokeWidth="2" opacity="0.6" />
          <path d="M148 78 H192 Q188 90 170 90 Q152 90 148 78 Z" fill="#3f3f46" />
          {[0, 1, 2].map((i) => (
            <g key={i}>
              <ellipse cx={162 + (i % 2) * 14} cy={74 - Math.floor(i / 2) * 7 - (i === 2 ? 0 : 0)} rx="9" ry="3.5" fill="#d4d4d8" />
              <ellipse cx={162 + (i % 2) * 14} cy={71 - Math.floor(i / 2) * 7} rx="9" ry="3.5" fill="#f4f4f5" />
            </g>
          ))}
        </motion.g>
      </motion.g>
      {fits && !small && (
        <motion.g initial={{ opacity: 0, scale: 0.4 }} animate={{ opacity: 1, scale: 1 }} transition={{ delay: 1.1, duration: 0.5, ease: EASE }} style={{ originX: "100px", originY: "16px" }}>
          <circle cx="100" cy="14" r="11" fill="#f4f4f5" />
          <path d="M95 14 l4 4 l7 -8" stroke="#111113" strokeWidth="2.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        </motion.g>
      )}
    </svg>
  );
}
