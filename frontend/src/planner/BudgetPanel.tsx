import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import type { Expense, ExpenseCategory, Trip } from "../types";
import { budgetOf, deleteExpense, EXPENSE_CATEGORIES, upsertExpense } from "../services/trips";
import { money, uid } from "../lib/format";
import { EXPENSE_COLORS } from "./categories";
import Modal from "./Modal";

/** Budget by category: activity costs plus separate expenses such as flights and hotels. */
export default function BudgetPanel({ trip }: { trip: Trip }) {
  const b = budgetOf(trip);
  const [editing, setEditing] = useState<Expense | null>(null);
  const max = Math.max(b.total, b.spent, 1);
  const usedPct = Math.min(100, (b.spent / Math.max(b.total, 1)) * 100);

  return (
    <section className="panel p-6 md:p-8" aria-labelledby="budget-title">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 id="budget-title" className="text-3xl">Budget</h2>
          <p className="mt-1 text-sm text-mute">Updates as you add activities and expenses. Amounts are for the whole group.</p>
        </div>
        <button className="btn btn-line btn-sm" onClick={() => setEditing({ id: uid(), label: "", category: "Accommodation", amount: 0 })}>
          <Plus size={15} aria-hidden="true" /><span>Add expense</span>
        </button>
      </div>

      {/* One bar for the whole budget, split by category */}
      <div className="mt-8">
        <div className="flex items-baseline justify-between text-sm">
          <span>{money(b.spent, trip.currency)} planned</span>
          <span className={b.remaining < 0 ? "text-sun-deep" : "text-mute"}>
            {b.remaining < 0 ? `${money(-b.remaining, trip.currency)} over` : `${money(b.remaining, trip.currency)} left of ${money(b.total, trip.currency)}`}
          </span>
        </div>
        <div className="relative mt-3 flex h-4 overflow-hidden rounded-full bg-sky-soft/50" role="img" aria-label={`${Math.round(usedPct)}% of the budget planned`}>
          {EXPENSE_CATEGORIES.map((c) => (
            <motion.span
              key={c}
              className="h-full"
              style={{ background: EXPENSE_COLORS[c] }}
              initial={false}
              animate={{ width: `${(b.byCategory[c] / max) * 100}%` }}
              transition={{ duration: 1, ease: [0.16, 1, 0.3, 1] }}
            />
          ))}
          {b.spent > b.total && b.total > 0 && (
            <span className="absolute inset-y-0 w-0.5 bg-ink" style={{ left: `${(b.total / max) * 100}%` }} title="Budget limit" />
          )}
        </div>
      </div>

      <ul className="mt-8 grid gap-x-8 gap-y-4 sm:grid-cols-2">
        {EXPENSE_CATEGORIES.map((c) => {
          const share = b.spent ? b.byCategory[c] / b.spent : 0;
          return (
            <li key={c}>
              <div className="flex items-center justify-between text-sm">
                <span className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-full" style={{ background: EXPENSE_COLORS[c] }} />{c}</span>
                <span className="tabular-nums">{money(b.byCategory[c], trip.currency)}</span>
              </div>
              <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-sky-soft/50">
                <motion.div className="h-full rounded-full" style={{ background: EXPENSE_COLORS[c] }} initial={false} animate={{ width: `${share * 100}%` }} transition={{ duration: 0.9, ease: [0.16, 1, 0.3, 1] }} />
              </div>
            </li>
          );
        })}
      </ul>

      <div className="mt-8 border-t border-line pt-6">
        <h3 className="font-sans text-sm font-medium tracking-normal">Other expenses</h3>
        {trip.expenses.length === 0 ? (
          <p className="mt-2 text-sm text-mute">Flights, hotels or insurance that aren't a single activity go here.</p>
        ) : (
          <ul className="mt-3 divide-y divide-line">
            <AnimatePresence initial={false}>
              {trip.expenses.map((e) => (
                <motion.li key={e.id} layout initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} className="flex items-center gap-3 py-2.5">
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: EXPENSE_COLORS[e.category] }} />
                  <span className="min-w-0 flex-1 truncate">{e.label}<span className="ml-2 text-xs text-mute">{e.category}</span></span>
                  <span className="tabular-nums">{money(e.amount, trip.currency)}</span>
                  <button className="icon-btn" onClick={() => setEditing(e)} aria-label={`Edit ${e.label}`}><Pencil size={15} /></button>
                  <button className="icon-btn" onClick={() => deleteExpense(trip.id, e.id)} aria-label={`Delete ${e.label}`}><Trash2 size={15} /></button>
                </motion.li>
              ))}
            </AnimatePresence>
          </ul>
        )}
      </div>

      <AnimatePresence>
        {editing && (
          <ExpenseEditor
            expense={editing}
            currency={trip.currency}
            isNew={!trip.expenses.some((e) => e.id === editing.id)}
            onClose={() => setEditing(null)}
            onSave={(e) => { upsertExpense(trip.id, e); setEditing(null); }}
          />
        )}
      </AnimatePresence>
    </section>
  );
}

function ExpenseEditor({ expense, currency, isNew, onSave, onClose }: { expense: Expense; currency: string; isNew: boolean; onSave: (e: Expense) => void; onClose: () => void }) {
  const [e, setE] = useState(expense);
  const [error, setError] = useState("");
  return (
    <Modal title={isNew ? "Add an expense" : "Edit expense"} onClose={onClose}>
      <form
        className="grid gap-5"
        onSubmit={(ev) => {
          ev.preventDefault();
          if (!e.label.trim()) return setError("Describe the expense.");
          if (!(e.amount >= 0)) return setError("Use an amount of 0 or more.");
          onSave({ ...e, label: e.label.trim() });
        }}
      >
        <label>
          <span className="label">What is it?</span>
          <input className="field" value={e.label} onChange={(x) => setE({ ...e, label: x.target.value })} placeholder="e.g. Return flights" />
        </label>
        <div className="grid grid-cols-2 gap-4">
          <label>
            <span className="label">Category</span>
            <select className="field" value={e.category} onChange={(x) => setE({ ...e, category: x.target.value as ExpenseCategory })}>
              {EXPENSE_CATEGORIES.map((c) => <option key={c}>{c}</option>)}
            </select>
          </label>
          <label>
            <span className="label">Amount ({currency})</span>
            <input type="number" min={0} step="any" className="field" value={e.amount} onChange={(x) => setE({ ...e, amount: Number(x.target.value) })} />
          </label>
        </div>
        {error && <p className="text-sm text-sun-deep" role="alert">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn btn-line" onClick={onClose}><span>Cancel</span></button>
          <button type="submit" className="btn btn-sky"><span>{isNew ? "Add expense" : "Save"}</span></button>
        </div>
      </form>
    </Modal>
  );
}
