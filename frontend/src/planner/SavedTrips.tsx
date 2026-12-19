import { motion } from "motion/react";
import { ChevronLeft, Plus, Trash2 } from "lucide-react";
import type { Trip } from "../types";
import Photo from "../components/Photo";
import { budgetOf } from "../services/trips";
import { money, prettyDate } from "../lib/format";
import { usePerson, useTripProblems } from "../services/account";
import { SyncStatus } from "../components/Nav";

export default function SavedTrips({ trips, activeId, onOpen, onNew, onDelete, onHide }: { trips: Trip[]; activeId: string | null; onOpen: (id: string) => void; onNew: () => void; onDelete: (id: string) => void; onHide: () => void }) {
  const problems = useTripProblems();
  const person = usePerson();
  return (
    <nav aria-label="Saved trips" className="panel flex flex-col p-4 lg:h-[calc(100dvh-8rem)]">
      <div className="mb-3 flex items-center justify-between px-2">
        <h2 className="font-sans text-sm font-medium tracking-normal">Your trips <span className="text-mute">({trips.length})</span></h2>
        <button className="icon-btn" onClick={onHide} aria-label="Hide your trips" title="Hide"><ChevronLeft size={18} /></button>
      </div>
      <ul className="-mx-1 flex min-h-0 flex-1 gap-2 overflow-x-auto px-1 lg:flex-col lg:overflow-y-auto lg:overflow-x-hidden [scrollbar-width:thin]" data-lenis-prevent>
        {trips.map((t) => {
          const active = t.id === activeId;
          const b = budgetOf(t);
          const used = b.total > 0 ? Math.min(1, b.spent / b.total) : 0;
          const over = b.remaining < 0;
          return (
            <li key={t.id} className="group relative w-60 shrink-0 lg:w-auto">
              <button
                onClick={() => onOpen(t.id)}
                aria-current={active ? "true" : undefined}
                className={`relative block w-full overflow-hidden rounded-2xl text-left transition-colors ${active ? "" : "hover:bg-white/[0.05]"}`}
              >
                {active && <motion.span layoutId="trip-active" className="absolute inset-0 rounded-2xl bg-white/[0.08] ring-1 ring-sky/40" transition={{ type: "spring", stiffness: 400, damping: 34 }} />}
                {/* a strip of the place itself */}
                <span className="relative block h-20 overflow-hidden rounded-t-2xl bg-sky-soft">
                  {t.destinationId
                    ? <Photo id={t.destinationId} alt="" sizes="260px" className="h-full w-full" />
                    : <span className="display grid h-full place-items-center bg-[linear-gradient(135deg,#2a2a2f,#161618)] text-3xl text-white/80">{t.destination.slice(0, 1)}</span>}
                  <span className="absolute inset-0 bg-gradient-to-t from-black/55 to-transparent" />
                  <span className="absolute bottom-2 left-3 right-10 truncate text-sm font-semibold text-white">{t.name}</span>
                </span>
                <span className="relative block px-3 pb-3 pt-2.5">
                  {(t.copyWhy || problems[t.id]) && (
                    <span className="mb-1.5 flex flex-wrap gap-1 text-[0.7rem] font-semibold">
                      {t.copyWhy && <span className="rounded-full bg-ink px-2 py-0.5 text-paper">{t.copyWhy === "conflict" ? "Your version" : "Restored"}</span>}
                      {problems[t.id] && <span className="rounded-full bg-sun-deep px-2 py-0.5 text-white" title={problems[t.id]}>Not in your account</span>}
                    </span>
                  )}
                  <span className="block truncate text-xs text-mute">{prettyDate(t.startDate)} · {t.days.length} {t.days.length === 1 ? "day" : "days"} · {t.travellers} {t.travellers === 1 ? "person" : "people"}</span>
                  <span className="mt-2 flex items-center justify-between text-xs">
                    <span className="tabular-nums">{money(b.spent, t.currency)}</span>
                    <span className={`tabular-nums ${over ? "text-sun-deep" : "text-mute"}`}>{over ? "over budget" : `of ${money(b.total, t.currency)}`}</span>
                  </span>
                  <span className="mt-1.5 block h-1 overflow-hidden rounded-full bg-white/10">
                    <span className={`block h-full rounded-full ${over ? "bg-sun-deep" : "bg-sky"}`} style={{ width: `${used * 100}%` }} />
                  </span>
                </span>
              </button>
              <button
                onClick={() => onDelete(t.id)}
                className="absolute right-2 top-2 grid h-8 w-8 place-items-center rounded-lg bg-black/35 text-white/80 opacity-0 backdrop-blur-sm transition hover:bg-sun-deep hover:text-white focus-visible:opacity-100 group-hover:opacity-100"
                aria-label={`Delete ${t.name}`}
                title="Delete trip"
              >
                <Trash2 size={14} />
              </button>
            </li>
          );
        })}
      </ul>
      {person && <SyncStatus className="mt-3 px-2 text-xs text-mute" />}
      <button className="btn btn-sky mt-3 justify-center" onClick={onNew}><Plus size={16} aria-hidden="true" /><span>New trip</span></button>
    </nav>
  );
}
