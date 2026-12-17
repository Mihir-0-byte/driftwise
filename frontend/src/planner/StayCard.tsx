import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";
import { BedDouble, Pencil, Plus, Trash2 } from "lucide-react";
import type { Stay, Trip } from "../types";
import { nightsOf, setStay } from "../services/trips";
import { money } from "../lib/format";
import Modal from "./Modal";

/** Where the group is staying. The nightly rate flows into the budget as Accommodation. */
export default function StayCard({ trip }: { trip: Trip }) {
  const [editing, setEditing] = useState(false);
  const stay = trip.stay;
  const nights = nightsOf(trip);
  return (
    <section className="panel flex flex-wrap items-center gap-5 p-5 md:p-6" aria-label="Accommodation">
      <span className="grid h-14 w-14 shrink-0 place-items-center rounded-2xl bg-sky text-cloud"><BedDouble size={24} aria-hidden="true" /></span>
      {stay ? (
        <div className="min-w-0 flex-1">
          <p className="eyebrow">Staying at</p>
          <p className="display truncate text-3xl">{stay.name}</p>
          <p className="text-sm text-ink-2">
            {[stay.area, stay.checkIn && `check-in ${stay.checkIn}`].filter(Boolean).join(" · ")}
            {stay.nightly > 0 && ` · ${money(stay.nightly, trip.currency)} a night × ${nights} = ${money(stay.nightly * nights, trip.currency)}`}
          </p>
          {stay.notes && <p className="mt-1 text-sm text-mute">{stay.notes}</p>}
        </div>
      ) : (
        <div className="min-w-0 flex-1">
          <p className="eyebrow">Accommodation</p>
          <p className="text-ink-2">No stay added yet. Add where you're sleeping and the nightly cost goes into the budget.</p>
        </div>
      )}
      <div className="flex gap-1">
        <button className="btn btn-line btn-sm" onClick={() => setEditing(true)}>{stay ? <Pencil size={14} aria-hidden="true" /> : <Plus size={14} aria-hidden="true" />}<span>{stay ? "Edit" : "Add stay"}</span></button>
        {stay && <button className="icon-btn" onClick={() => setStay(trip.id, undefined)} aria-label="Remove stay"><Trash2 size={16} /></button>}
      </div>
      <AnimatePresence>{editing && <StayForm trip={trip} onClose={() => setEditing(false)} />}</AnimatePresence>
    </section>
  );
}

function StayForm({ trip, onClose }: { trip: Trip; onClose: () => void }) {
  const [v, setV] = useState<Stay>(trip.stay ?? { name: "", area: "", checkIn: "15:00", nightly: 0, notes: "" });
  const [error, setError] = useState("");
  return (
    <Modal title={trip.stay ? "Edit stay" : "Add a stay"} onClose={onClose}>
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!v.name.trim()) return setError("Name the hotel, guesthouse or flat.");
          if (!(v.nightly >= 0)) return setError("The nightly cost can't be negative.");
          setStay(trip.id, { ...v, name: v.name.trim(), area: v.area.trim(), notes: v.notes.trim() });
          onClose();
        }}
      >
        <label><span className="label">Name</span><input className="field" value={v.name} maxLength={80} onChange={(e) => setV({ ...v, name: e.target.value })} placeholder="e.g. Machiya guesthouse" /></label>
        <label><span className="label">Area or address</span><input className="field" value={v.area} maxLength={120} onChange={(e) => setV({ ...v, area: e.target.value })} placeholder="e.g. Gion, near Yasaka Shrine" /></label>
        <div className="grid grid-cols-2 gap-3">
          <label><span className="label">Check-in</span><input type="time" className="field" value={v.checkIn} onChange={(e) => setV({ ...v, checkIn: e.target.value })} /></label>
          <label><span className="label">Per night, whole group ({trip.currency})</span><input type="number" min={0} step="any" className="field" value={v.nightly} onChange={(e) => setV({ ...v, nightly: Number(e.target.value) })} /></label>
        </div>
        <label><span className="label">Notes</span><textarea className="field" rows={2} value={v.notes} maxLength={300} onChange={(e) => setV({ ...v, notes: e.target.value })} placeholder="Booking reference, door code, breakfast times…" /></label>
        <motion.p layout className="text-sm text-ink-2">{trip.days.length - 1} nights · {money((v.nightly || 0) * Math.max(0, trip.days.length - 1), trip.currency)} in total</motion.p>
        {error && <p className="text-sm text-sun-deep" role="alert">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn btn-line" onClick={onClose}><span>Cancel</span></button>
          <button type="submit" className="btn btn-sky"><span>Save stay</span></button>
        </div>
      </form>
    </Modal>
  );
}
