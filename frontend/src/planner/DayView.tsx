import { AnimatePresence, motion, Reorder, useDragControls } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { ArrowDownUp, Navigation, Clock, Footprints, GripVertical, Lightbulb, MapPin, Pencil, Plus, Trash2, X } from "lucide-react";
import type { Activity, Trip, TripDay } from "../types";
import { addDay, removeDay, reorderActivities, sortDayByTime, updateDay } from "../services/trips";
import { addDays, addMinutes, minutesToLabel, money, prettyDate, travelLeg } from "../lib/format";

const minutesBetween = (from: string, to: string) => {
  const [a, b] = from.split(":").map(Number), [c, d] = to.split(":").map(Number);
  return c * 60 + d - (a * 60 + b);
};
import { CATEGORY_STYLE } from "./categories";
import { isBreakfast, isLunch } from "../services/autoplan";

interface Props {
  trip: Trip;
  dayIndex: number;
  onDayChange: (i: number) => void;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onAdd: () => void;
  onEdit: (a: Activity) => void;
  onDelete: (a: Activity) => void;
}

export default function DayView({ trip, dayIndex, onDayChange, selectedId, onSelect, onAdd, onEdit, onDelete }: Props) {
  const day = trip.days[dayIndex];
  const [direction, setDirection] = useState(1);
  const go = (i: number) => {
    setDirection(i > dayIndex ? 1 : -1);
    onDayChange(i);
    onSelect(null);
  };
  const tabs = useRef<HTMLDivElement>(null);
  useEffect(() => {
    tabs.current?.querySelector<HTMLElement>(`[data-day="${dayIndex}"]`)?.scrollIntoView({ block: "nearest", inline: "center", behavior: "smooth" });
  }, [dayIndex]);

  if (!day) return null;
  const total = day.activities.reduce((s, a) => s + (a.cost || 0), 0);

  return (
    <section className="panel overflow-hidden" aria-label="Daily itinerary">
      {/* Day tabs */}
      <div className="flex items-center gap-2 border-b border-line p-3">
        <div ref={tabs} className="flex flex-1 gap-1 overflow-x-auto [scrollbar-width:none]" role="tablist" aria-label="Days">
          {trip.days.map((d, i) => (
            <button
              key={d.id}
              data-day={i}
              role="tab"
              aria-selected={i === dayIndex}
              onClick={() => go(i)}
              className={`relative shrink-0 rounded-xl px-4 py-2 text-left transition-colors ${i === dayIndex ? "text-cloud" : "text-ink hover:bg-paper"}`}
            >
              {i === dayIndex && <motion.span layoutId="day-tab" className="absolute inset-0 rounded-xl bg-sky" transition={{ type: "spring", stiffness: 420, damping: 36 }} />}
              <span className="relative block text-sm font-medium">Day {i + 1}</span>
              <span className={`relative block text-xs ${i === dayIndex ? "text-cloud/70" : "text-mute"}`}>
                {prettyDate(addDays(trip.startDate, i), { weekday: "short", day: "numeric", month: "short" })}
                {d.activities.length ? `, ${d.activities.length}` : ""}
              </span>
            </button>
          ))}
        </div>
        <button className="btn btn-line btn-sm shrink-0" onClick={() => { addDay(trip.id); setTimeout(() => go(trip.days.length), 50); }}>
          <Plus size={15} aria-hidden="true" /><span className="hidden sm:inline">Add day</span>
        </button>
      </div>

      <AnimatePresence mode="wait" custom={direction} initial={false}>
        <motion.div
          key={day.id}
          custom={direction}
          variants={{
            // days turn like pages in 3D
            enter: (d: number) => ({ opacity: 0, x: d * 60, rotateY: d * -28 }),
            center: { opacity: 1, x: 0, rotateY: 0 },
            exit: (d: number) => ({ opacity: 0, x: d * -60, rotateY: d * 28 }),
          }}
          initial="enter"
          animate="center"
          exit="exit"
          transition={{ duration: 0.6, ease: [0.16, 1, 0.3, 1] }}
          style={{ transformPerspective: 1400 }}
          className="p-5 md:p-7"
        >
          <DayHeader trip={trip} day={day} dayIndex={dayIndex} total={total} onRemoved={() => go(Math.max(0, dayIndex - 1))} />

          {day.activities.length === 0 ? (
            <div className="mt-6 rounded-2xl border border-dashed border-line px-6 py-12 text-center">
              <p className="display text-2xl">A blank day.</p>
              <p className="mt-2 text-sm text-ink/70">Add an activity, or pick real places from “Find places” below.</p>
              <button className="btn btn-sky btn-sm mt-6" onClick={onAdd}><Plus size={15} aria-hidden="true" /><span>Add activity</span></button>
            </div>
          ) : (
            <>
              <Reorder.Group
                axis="y"
                values={day.activities}
                onReorder={(list: Activity[]) => reorderActivities(trip.id, day.id, list)}
                className="relative mt-5"
              >
                {day.activities.map((a, k) => (
                  <ActivityRow
                    key={a.id}
                    a={a}
                    index={k}
                    prev={day.activities[k - 1]}
                    currency={trip.currency}
                    people={trip.travellers}
                    selected={selectedId === a.id}
                    onSelect={() => onSelect(selectedId === a.id ? null : a.id)}
                    onEdit={() => onEdit(a)}
                    onDelete={() => onDelete(a)}
                  />
                ))}
              </Reorder.Group>
              <div className="mt-4 flex items-center gap-2">
                <button className="flex flex-1 items-center justify-center gap-2 rounded-2xl border border-dashed border-line py-3 text-sm text-mute transition-colors hover:border-sky hover:text-sky" onClick={onAdd}>
                  <Plus size={15} aria-hidden="true" />Add a stop
                </button>
                <button className="icon-btn border border-line" onClick={() => sortDayByTime(trip.id, day.id)} aria-label="Sort by start time" title="Sort by start time"><ArrowDownUp size={15} /></button>
              </div>
            </>
          )}
        </motion.div>
      </AnimatePresence>
    </section>
  );
}

function DayHeader({ trip, day, dayIndex, total, onRemoved }: { trip: Trip; day: TripDay; dayIndex: number; total: number; onRemoved: () => void }) {
  const [notesOpen, setNotesOpen] = useState(false);
  return (
    <div>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="map-label">
            {prettyDate(addDays(trip.startDate, dayIndex), { weekday: "short", day: "numeric", month: "short" })}
          </p>
          <label className="sr-only" htmlFor={`title-${day.id}`}>Day title</label>
          <input
            id={`title-${day.id}`}
            className="display mt-1 w-full truncate rounded-lg bg-transparent text-3xl outline-none transition-colors hover:bg-paper focus:bg-paper md:text-4xl"
            value={day.title}
            onChange={(e) => updateDay(trip.id, day.id, { title: e.target.value })}
          />
          <p className="mt-1 flex items-center gap-2 text-sm text-mute">
            <span>{day.activities.length} {day.activities.length === 1 ? "stop" : "stops"}</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{money(total, trip.currency)}</span>
            <button className={`ml-1 flex items-center gap-1 rounded-full px-2 py-0.5 text-xs transition-colors ${notesOpen ? "bg-sun/20 text-sun" : day.notes ? "bg-sun/10 text-sun" : "hover:text-ink"}`} onClick={() => setNotesOpen((o) => !o)} aria-expanded={notesOpen}>
              <Lightbulb size={12} aria-hidden="true" />{day.notes ? "Tip" : "Add note"}
            </button>
          </p>
        </div>
        {trip.days.length > 1 && (
          <button
            className="icon-btn hover:!text-sun-deep"
            aria-label="Remove this day"
            title="Remove this day"
            onClick={() => {
              if (day.activities.length === 0 || window.confirm(`Remove day ${dayIndex + 1} and its ${day.activities.length} activities?`)) {
                removeDay(trip.id, day.id);
                onRemoved();
              }
            }}
          >
            <Trash2 size={16} />
          </button>
        )}
      </div>
      <AnimatePresence initial={false}>
        {notesOpen && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
            <label className="sr-only" htmlFor={`notes-${day.id}`}>Notes for this day</label>
            <textarea
              id={`notes-${day.id}`}
              className="field mt-3 text-sm"
              rows={3}
              placeholder="Notes for this day: bookings, what to pack…"
              value={day.notes}
              onChange={(e) => updateDay(trip.id, day.id, { notes: e.target.value })}
            />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function ActivityRow({ a, index = 0, prev, currency, people = 1, selected, onSelect, onEdit, onDelete }: { a: Activity; index?: number; prev?: Activity; currency: string; people?: number; selected: boolean; onSelect: () => void; onEdit: () => void; onDelete: () => void }) {
  // the neighbourhood part of "Name, Area, City", without repeating the name
  const area = a.location.startsWith(a.name) ? a.location.slice(a.name.length).replace(/^,\s*/, "") : a.location;
  const estimate = /estimate/i.test(a.notes);
  const leg = prev?.coords && a.coords ? travelLeg(prev.coords, a.coords) : null;
  const gap = prev ? minutesBetween(addMinutes(prev.startTime, prev.duration), a.startTime) : null;
  const tight = leg && gap !== null && gap < leg.minutes;
  const controls = useDragControls();
  const S = CATEGORY_STYLE[a.category];
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (selected) ref.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [selected]);
  return (
    <Reorder.Item
      ref={ref}
      value={a}
      dragListener={false}
      dragControls={controls}
      layout="position"
      initial={{ opacity: 0, y: 36, scale: 0.97 }}
      whileInView={{ opacity: 1, y: 0, scale: 1, transition: { duration: 0.65, ease: [0.16, 1, 0.3, 1], delay: Math.min(index, 4) * 0.06 } }}
      viewport={{ once: true, amount: 0.3 }}
      whileDrag={{ scale: 1.02, zIndex: 5 }}
      className="group relative"
    >
      {/* how you get here from the last stop: a small pill on the line between them */}
      {prev && (
        <div className="flex h-8 items-center pl-[5.6rem]" aria-label={leg ? `${minutesToLabel(leg.minutes)} from the last stop` : undefined}>
          <span className="h-full w-px bg-line" aria-hidden="true" />
          {leg && (
            <span className={`ml-3 flex items-center gap-1 text-[11px] ${tight ? "text-sun-deep" : "text-mute"}`}>
              {leg.mode === "walk" ? <Footprints size={11} aria-hidden="true" /> : <Navigation size={11} aria-hidden="true" />}
              {minutesToLabel(leg.minutes)}{tight ? " · tight" : ""}
            </span>
          )}
        </div>
      )}
      <div className={`relative rounded-2xl border p-4 transition-colors ${selected ? "border-sky/60 bg-sky/10" : "border-white/5 bg-white/[0.06] hover:border-white/15 hover:bg-white/[0.09]"}`}>
        <button
          className="absolute left-1 top-1/2 grid h-10 w-5 -translate-y-1/2 cursor-grab touch-none place-items-center text-mute opacity-0 transition-opacity group-hover:opacity-100 active:cursor-grabbing"
          onPointerDown={(e) => controls.start(e)}
          aria-label={`Drag to reorder ${a.name}`}
        >
          <GripVertical size={14} />
        </button>
        <div className="flex gap-4">
          {/* when */}
          <div className="w-12 shrink-0 pt-0.5 text-right tabular-nums">
            <span className="block text-base font-semibold">{a.startTime}</span>
            <span className="block text-xs text-mute">{addMinutes(a.startTime, a.duration)}</span>
          </div>
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl border" style={{ background: `${S.color}1f`, borderColor: `${S.color}66`, color: S.color }} title={a.category}>
            <S.icon size={19} aria-hidden="true" />
          </span>
          {/* what */}
          <button className="min-w-0 flex-1 text-left" onClick={onSelect} aria-expanded={selected}>
            <span className="block truncate text-[1.05rem] font-medium leading-snug">{a.name}</span>
            {a.description && <span className={`mt-1 text-sm leading-relaxed text-ink-2 ${selected ? "block" : "line-clamp-2"}`}>{a.description}</span>}
            <span className="mt-3 flex flex-wrap gap-1.5 text-[11px] text-ink-2">
              <span className="flex items-center gap-1.5 rounded-full bg-white/[0.07] px-2.5 py-1"><span className="h-1.5 w-1.5 rounded-full" style={{ background: S.color }} />{a.category === "Food" ? mealOf(a.startTime) : a.category}</span>
              <span className="flex items-center gap-1 rounded-full bg-white/[0.07] px-2.5 py-1"><Clock size={11} aria-hidden="true" />{minutesToLabel(a.duration)}</span>
              {area && <span className="flex max-w-[14rem] items-center gap-1 truncate rounded-full bg-white/[0.07] px-2.5 py-1"><MapPin size={11} className={a.coords ? "text-sky" : ""} aria-hidden="true" /><span className="truncate">{area}</span></span>}
              {estimate && <span className="rounded-full bg-sun/15 px-2.5 py-1 text-sun">Estimated price</span>}
            </span>
          </button>
          {/* how much */}
          <div className="shrink-0 text-right">
            <span className={`block text-base font-semibold tabular-nums ${a.cost ? "" : "text-sky"}`}>{a.cost ? money(a.cost, currency) : "Free"}</span>
            {a.cost > 0 && people > 1 && <span className="block text-[11px] text-mute tabular-nums">{money(Math.round((a.cost / people) * 100) / 100, currency)} each</span>}
          </div>
        </div>
      </div>
      <AnimatePresence initial={false}>
        {selected && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.3 }} className="overflow-hidden">
            <div className="ml-[4.6rem] mt-2 space-y-2 border-l border-line pb-2 pl-4 text-sm">
              {a.location && <p className="flex items-center gap-1 text-xs text-mute"><MapPin size={12} className={a.coords ? "text-sky" : ""} aria-hidden="true" />{a.coords ? a.location : `${a.location} (not on map)`}</p>}
              {a.notes && !estimate && <p className="text-xs text-mute">{a.notes}</p>}
              <div className="flex gap-2 pt-1">
                <button className="btn btn-line btn-sm" onClick={onEdit}><Pencil size={13} aria-hidden="true" /><span>Edit</span></button>
                {/* breakfast and lunch are part of every day: they can be changed, not removed */}
                {isBreakfast(a) || isLunch(a)
                  ? <span className="self-center text-xs text-mute">Every day keeps its {isBreakfast(a) ? "breakfast" : "lunch"}: edit it to pick another place.</span>
                  : <button className="btn btn-line btn-sm hover:!text-sun-deep" onClick={onDelete} aria-label={`Delete ${a.name}`}><X size={14} aria-hidden="true" /><span>Remove</span></button>}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </Reorder.Item>
  );
}

/** Which meal a food stop is, from its time of day. */
function mealOf(time: string) {
  return time < "11:00" ? "Breakfast" : time < "16:00" ? "Lunch" : time < "18:00" ? "Snack" : "Dinner";
}
