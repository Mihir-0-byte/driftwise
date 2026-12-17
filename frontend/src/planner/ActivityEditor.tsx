import { useState } from "react";
import { MapPin, Trash2 } from "lucide-react";
import Modal from "./Modal";
import type { Activity } from "../types";
import { ACTIVITY_CATEGORIES, CATEGORY_STYLE } from "./categories";

interface Props {
  activity: Activity;
  currency: string;
  isNew: boolean;
  onSave: (a: Activity) => void;
  onDelete: () => void;
  onClose: () => void;
}

export default function ActivityEditor({ activity, currency, isNew, onSave, onDelete, onClose }: Props) {
  const [a, setA] = useState<Activity>(activity);
  const [error, setError] = useState("");
  const set = <K extends keyof Activity>(k: K, v: Activity[K]) => setA((x) => ({ ...x, [k]: v }));

  return (
    <Modal title={isNew ? "Add an activity" : "Edit activity"} onClose={onClose} wide>
      <form
        className="grid gap-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (!a.name.trim()) return setError("Give the activity a name.");
          if (a.cost < 0 || a.duration <= 0) return setError("Use a cost of 0 or more and a duration above 0.");
          onSave({ ...a, name: a.name.trim(), location: a.location.trim() });
        }}
      >
        <fieldset>
          <legend className="label">Type</legend>
          <div className="flex flex-wrap gap-1.5">
            {ACTIVITY_CATEGORIES.map((c) => {
              const S = CATEGORY_STYLE[c];
              const on = a.category === c;
              return (
                <button
                  type="button"
                  key={c}
                  className="chip"
                  aria-pressed={on}
                  style={on ? { background: S.color, borderColor: S.color } : undefined}
                  onClick={() => set("category", c)}
                >
                  <S.icon size={14} aria-hidden="true" /> {c}
                </button>
              );
            })}
          </div>
        </fieldset>

        <label>
          <span className="label">Name</span>
          <input className="field" value={a.name} onChange={(e) => set("name", e.target.value)} placeholder="e.g. Sunrise at Fushimi Inari" />
        </label>
        <label>
          <span className="label">Description</span>
          <textarea className="field" rows={2} value={a.description} onChange={(e) => set("description", e.target.value)} placeholder="What's the plan?" />
        </label>
        <label>
          <span className="label">Location</span>
          <input className="field" value={a.location} onChange={(e) => set("location", e.target.value)} placeholder="Address or place name" />
        </label>

        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
          <label>
            <span className="label">Start time</span>
            <input type="time" className="field" value={a.startTime} onChange={(e) => set("startTime", e.target.value || "09:00")} />
          </label>
          <label>
            <span className="label">Duration (minutes)</span>
            <input type="number" min={5} step={5} className="field" value={a.duration} onChange={(e) => set("duration", Number(e.target.value))} />
          </label>
          <label className="col-span-2 sm:col-span-1">
            <span className="label">Cost for the group ({currency})</span>
            <input type="number" min={0} step="any" className="field" value={a.cost} onChange={(e) => set("cost", Number(e.target.value))} />
          </label>
        </div>

        <label>
          <span className="label">Notes</span>
          <textarea className="field" rows={2} value={a.notes} onChange={(e) => set("notes", e.target.value)} placeholder="Tickets, opening hours, who's booking…" />
        </label>

        <p className="flex items-center gap-2 rounded-xl bg-paper px-4 py-3 text-sm text-ink/75">
          <MapPin size={16} className="shrink-0 text-sky" aria-hidden="true" />
          {a.coords
            ? <>On the map at {a.coords.lat.toFixed(4)}, {a.coords.lng.toFixed(4)}. <button type="button" className="underline" onClick={() => set("coords", undefined)}>Remove pin</button></>
            : "Not on the map yet. After saving, select it and click the map to place it."}
        </p>

        {error && <p className="text-sm text-sun-deep" role="alert">{error}</p>}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
          {!isNew ? (
            <button type="button" className="btn btn-line btn-sm" onClick={onDelete}>
              <Trash2 size={15} aria-hidden="true" /><span>Delete</span>
            </button>
          ) : <span />}
          <div className="flex gap-2">
            <button type="button" className="btn btn-line" onClick={onClose}><span>Cancel</span></button>
            <button type="submit" className="btn btn-sky"><span>{isNew ? "Add to day" : "Save changes"}</span></button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
