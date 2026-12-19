import { AnimatePresence, motion } from "motion/react";
import { CheckCircle2, Info, TriangleAlert, X } from "lucide-react";
import { dismiss, useNotices } from "../services/notices";
import { TLink } from "./Transition";

const ICON = { good: CheckCircle2, info: Info, problem: TriangleAlert };

/** Short messages at the bottom of the page. Read out by screen readers as they arrive. */
export default function Notices() {
  const list = useNotices();
  return (
    <div className="pointer-events-none fixed inset-x-3 bottom-3 z-[210] flex flex-col items-center gap-2 sm:bottom-5" role="status" aria-live="polite">
      <AnimatePresence initial={false}>
        {list.map((n) => {
          const Icon = ICON[n.tone];
          const action = "shrink-0 text-sm font-semibold underline underline-offset-4";
          return (
            <motion.div
              key={n.id}
              layout
              className="pointer-events-auto flex w-full max-w-lg items-start gap-3 rounded-2xl border border-white/10 bg-[#161618] py-3 pl-4 pr-2 text-sm text-white shadow-2xl"
              initial={{ opacity: 0, y: 24, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 12, scale: 0.97 }}
              transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
            >
              <Icon size={18} className={`mt-1.5 shrink-0 ${n.tone === "problem" ? "text-[#ff9d7a]" : n.tone === "good" ? "text-[#7fd1a0]" : "text-white/70"}`} aria-hidden="true" />
              <p className="min-w-0 flex-1 py-1 leading-relaxed">
                {n.text}{" "}
                {n.action && (n.action.to
                  ? <TLink to={n.action.to} className={action} onClick={() => dismiss(n.id)}>{n.action.label}</TLink>
                  : <button className={action} onClick={() => { n.action!.run?.(); dismiss(n.id); }}>{n.action.label}</button>)}
              </p>
              <button className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-white/70 hover:bg-white/10 hover:text-white" onClick={() => dismiss(n.id)} aria-label="Close this message"><X size={16} /></button>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}
