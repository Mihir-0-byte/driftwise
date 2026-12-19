import type { Activity, ActivityCategory, BudgetBreakdown, Destination, Expense, ExpenseCategory, Trip, TripDay } from "../types";
import { createStore, useStore } from "../lib/store";
import { addDays, addMinutes, dayCount, todayISO, uid } from "../lib/format";
import { readJSON, writeJSON } from "./storage";
import { convert, homeCurrency, roundFor } from "./money";

// ---------------------------------------------------------------------------
// Storage: every trip lives in localStorage under "trips"
// ---------------------------------------------------------------------------

const trips = createStore<Trip[]>(readJSON("trips", []), (v) => writeJSON("trips", v));
const activeId = createStore<string | null>(readJSON("activeTrip", null), (v) => writeJSON("activeTrip", v));

export const useTrips = () => useStore(trips);

// For account syncing (account.ts): read, replace and watch the whole list
export const getTrips = () => trips.get();
export const watchTrips = (listener: () => void) => trips.subscribe(listener);
export function replaceTrips(list: Trip[]) {
  trips.set(list);
  if (!list.some((t) => t.id === activeId.get())) activeId.set(list[0]?.id ?? null);
}
export const useActiveTripId = () => useStore(activeId);
export const getActiveTrip = () => activeId.get();
export const setActiveTrip = (id: string | null) => activeId.set(id);

/** Marks a change. Always later than the last one, even twice in a millisecond or after the clock moves back. */
function touch(t: Trip): Trip {
  const last = Date.parse(t.updatedAt) || 0;
  return { ...t, updatedAt: new Date(Math.max(Date.now(), last + 1)).toISOString() };
}

export function saveTrip(trip: Trip) {
  trips.set((list) => {
    const i = list.findIndex((t) => t.id === trip.id);
    const next = touch(i === -1 ? trip : { ...trip, sync: list[i].sync });
    return i === -1 ? [next, ...list] : list.map((t) => (t.id === trip.id ? next : t));
  });
}

export function updateTrip(id: string, change: (t: Trip) => Trip) {
  trips.set((list) => list.map((t) => (t.id === id ? touch({ ...change(t), sync: t.sync }) : t)));
}

/**
 * Something the planner adds by itself (like missing meals), not an edit by the
 * person. It's saved along with their next edit, but doesn't count as a change:
 * otherwise just opening a trip on two devices would look like a conflict.
 */
export function completeTrip(id: string, change: (t: Trip) => Trip) {
  trips.set((list) => list.map((t) => (t.id === id ? { ...change(t), updatedAt: t.updatedAt, sync: t.sync } : t)));
}

/** "Keep both": a second copy becomes an ordinary trip, without the explanation on it. */
export function keepCopy(id: string) {
  updateTrip(id, (t) => ({ ...t, copyOf: undefined, copyWhy: undefined }));
}

export function deleteTrip(id: string) {
  trips.set((list) => list.filter((t) => t.id !== id));
  if (activeId.get() === id) activeId.set(trips.get()[0]?.id ?? null);
}

export function duplicateTrip(id: string) {
  const original = trips.get().find((t) => t.id === id);
  if (!original) return null;
  const copy: Trip = {
    ...structuredClone(original),
    id: uid(),
    name: `${original.name} (copy)`,
    days: original.days.map((d) => ({ ...d, id: uid(), activities: d.activities.map((a) => ({ ...a, id: uid() })) })),
    expenses: original.expenses.map((e) => ({ ...e, id: uid() })),
    createdAt: new Date().toISOString(),
    saveId: undefined,
    copyOf: undefined,
    copyWhy: undefined,
    sync: undefined,
  };
  saveTrip(copy);
  return copy;
}

// ---------------------------------------------------------------------------
// Creating trips
// ---------------------------------------------------------------------------

export interface TripInput {
  name: string;
  destination: string;
  country: string;
  destinationId?: string;
  center?: { lat: number; lng: number };
  startDate: string;
  endDate: string;
  travellers: number;
  budget: number;
  currency: string;
  preferences: string[];
}

export function emptyDays(start: string, end: string, existing: TripDay[] = []): TripDay[] {
  const n = Math.min(dayCount(start, end), 30);
  return Array.from({ length: n }, (_, i) => existing[i] ?? { id: uid(), title: `Day ${i + 1}`, notes: "", activities: [] });
}

export function createTrip(input: TripInput, days?: TripDay[]): Trip {
  const now = new Date().toISOString();
  const trip: Trip = {
    id: uid(),
    ...input,
    days: days ?? emptyDays(input.startDate, input.endDate),
    expenses: [],
    createdAt: now,
    updatedAt: now,
  };
  saveTrip(trip);
  activeId.set(trip.id);
  return trip;
}

/** Changing dates keeps existing days and adds or trims at the end. */
export function editTripDetails(id: string, input: TripInput) {
  updateTrip(id, (t) => {
    // a new currency converts every amount; the budget too, unless it was retyped
    const moved = input.currency !== t.currency ? inCurrency(t, input.currency, input.budget === t.budget) : t;
    return { ...moved, ...input, budget: input.budget === t.budget ? moved.budget : input.budget, days: emptyDays(input.startDate, input.endDate, moved.days) };
  });
}

/** US dollars to the trip's currency, at today's rate (see services/money.ts). */
export function fromUSD(amount: number, currency: string) {
  return roundFor(convert(amount, "USD", currency), currency);
}

/** Every amount in the trip (budget, activities, expenses, stay) moved into another currency. */
function inCurrency(t: Trip, to: string, budget = true): Trip {
  const from = t.currency;
  if (from === to) return t;
  const c = (n: number) => roundFor(convert(n || 0, from, to), to);
  return {
    ...t,
    currency: to,
    budget: budget ? c(t.budget) : t.budget,
    days: t.days.map((d) => ({ ...d, activities: d.activities.map((a) => ({ ...a, cost: c(a.cost) })) })),
    expenses: t.expenses.map((e) => ({ ...e, amount: c(e.amount) })),
    stay: t.stay ? { ...t.stay, nightly: c(t.stay.nightly) } : t.stay,
  };
}

export function convertTrip(id: string, to: string) {
  updateTrip(id, (t) => inCurrency(t, to));
}

/** A starting itinerary from a sample destination: two attractions a day, real coordinates. */
export function suggestedDays(dest: Destination, start: string, end: string, travellers: number, currency: string): TripDay[] {
  const days = emptyDays(start, end);
  const pool = [...dest.attractions];
  days.forEach((day, i) => {
    day.title = i === 0 ? `Arrive in ${dest.name}` : i === days.length - 1 && days.length > 1 ? "Last look around" : `Exploring ${dest.name}`;
    let time = "09:30";
    for (let k = 0; k < 2 && pool.length; k++) {
      const a = pool.shift()!;
      day.activities.push({
        id: uid(),
        name: a.name,
        description: a.description,
        location: `${a.name}, ${dest.name}`,
        startTime: time,
        duration: a.duration,
        cost: fromUSD(a.cost * travellers, currency),
        category: a.category,
        notes: "",
        coords: { lat: a.lat, lng: a.lng },
      });
      time = addMinutes(time, a.duration + 90);
    }
  });
  return days;
}

export function blankTripInput(dest?: Destination): TripInput {
  const start = todayISO(30);
  const nights = dest ? parseInt(dest.duration, 10) || 4 : 4;
  const currency = homeCurrency();
  const budget = dest ? Math.round((dest.dailyBudget * 2 * nights) / 50) * 50 : 1500;
  return {
    name: dest ? `${dest.name} escape` : "",
    destination: dest?.name ?? "",
    country: dest?.country ?? "",
    destinationId: dest?.id,
    center: dest ? { lat: dest.lat, lng: dest.lng } : undefined,
    startDate: start,
    endDate: addDays(start, nights - 1),
    travellers: 2,
    budget: fromUSD(budget, currency),
    currency,
    preferences: [],
  };
}

// ---------------------------------------------------------------------------
// Editing days and activities
// ---------------------------------------------------------------------------

export function newActivity(category: ActivityCategory = "Sightseeing"): Activity {
  return { id: uid(), name: "", description: "", location: "", startTime: "10:00", duration: 60, cost: 0, category, notes: "" };
}

const sortByTime = (list: Activity[]) => [...list].sort((a, b) => a.startTime.localeCompare(b.startTime));

export function upsertActivity(tripId: string, dayId: string, activity: Activity) {
  updateTrip(tripId, (t) => ({
    ...t,
    days: t.days.map((d) => {
      if (d.id !== dayId) return d;
      const exists = d.activities.some((a) => a.id === activity.id);
      const list = exists ? d.activities.map((a) => (a.id === activity.id ? activity : a)) : [...d.activities, activity];
      return { ...d, activities: exists ? list : sortByTime(list) };
    }),
  }));
}

export function deleteActivity(tripId: string, dayId: string, activityId: string) {
  updateTrip(tripId, (t) => ({
    ...t,
    days: t.days.map((d) => (d.id === dayId ? { ...d, activities: d.activities.filter((a) => a.id !== activityId) } : d)),
  }));
}

/** New order from drag-and-drop. Start times are re-flowed so the day reads top to bottom. */
export function reorderActivities(tripId: string, dayId: string, ordered: Activity[]) {
  updateTrip(tripId, (t) => ({
    ...t,
    days: t.days.map((d) => {
      if (d.id !== dayId) return d;
      let clock = ordered[0]?.startTime ?? "09:00";
      const reflowed = ordered.map((a, i) => {
        if (i === 0) return a;
        const prev = ordered[i - 1];
        const earliest = addMinutes(clock, prev.duration + 30);
        clock = a.startTime > earliest ? a.startTime : earliest;
        return { ...a, startTime: clock };
      });
      return { ...d, activities: reflowed };
    }),
  }));
}

export function sortDayByTime(tripId: string, dayId: string) {
  updateTrip(tripId, (t) => ({ ...t, days: t.days.map((d) => (d.id === dayId ? { ...d, activities: sortByTime(d.activities) } : d)) }));
}

export function updateDay(tripId: string, dayId: string, change: Partial<Pick<TripDay, "title" | "notes">>) {
  updateTrip(tripId, (t) => ({ ...t, days: t.days.map((d) => (d.id === dayId ? { ...d, ...change } : d)) }));
}

/** Adding a day also moves the return date one day later. */
export function addDay(tripId: string) {
  updateTrip(tripId, (t) => ({
    ...t,
    endDate: addDays(t.endDate, 1),
    days: [...t.days, { id: uid(), title: `Day ${t.days.length + 1}`, notes: "", activities: [] }],
  }));
}

export function removeDay(tripId: string, dayId: string) {
  updateTrip(tripId, (t) =>
    t.days.length <= 1 ? t : { ...t, endDate: addDays(t.endDate, -1), days: t.days.filter((d) => d.id !== dayId) }
  );
}

export function upsertExpense(tripId: string, expense: Expense) {
  updateTrip(tripId, (t) => {
    const exists = t.expenses.some((e) => e.id === expense.id);
    return { ...t, expenses: exists ? t.expenses.map((e) => (e.id === expense.id ? expense : e)) : [...t.expenses, expense] };
  });
}

export function deleteExpense(tripId: string, expenseId: string) {
  updateTrip(tripId, (t) => ({ ...t, expenses: t.expenses.filter((e) => e.id !== expenseId) }));
}

// ---------------------------------------------------------------------------
// Budget maths
// ---------------------------------------------------------------------------

export const EXPENSE_CATEGORIES: ExpenseCategory[] = ["Accommodation", "Transportation", "Food", "Activities", "Shopping", "Other"];

const ACTIVITY_TO_EXPENSE: Record<ActivityCategory, ExpenseCategory> = {
  Accommodation: "Accommodation",
  Transport: "Transportation",
  Food: "Food",
  Shopping: "Shopping",
  Sightseeing: "Activities",
  Adventure: "Activities",
  Relaxation: "Activities",
};

export const nightsOf = (trip: Trip) => Math.max(0, trip.days.length - 1);

export function setStay(tripId: string, stay: Trip["stay"]) {
  updateTrip(tripId, (t) => ({ ...t, stay }));
}

export function budgetOf(trip: Trip): BudgetBreakdown {
  const byCategory = Object.fromEntries(EXPENSE_CATEGORIES.map((c) => [c, 0])) as Record<ExpenseCategory, number>;
  for (const day of trip.days) for (const a of day.activities) byCategory[ACTIVITY_TO_EXPENSE[a.category]] += a.cost || 0;
  for (const e of trip.expenses) byCategory[e.category] += e.amount || 0;
  if (trip.stay) byCategory.Accommodation += (trip.stay.nightly || 0) * nightsOf(trip);
  const round = (n: number) => Math.round(n * 100) / 100;
  for (const c of EXPENSE_CATEGORIES) byCategory[c] = round(byCategory[c]);
  const spent = round(Object.values(byCategory).reduce((s, n) => s + n, 0));
  return { total: trip.budget, spent, remaining: round(trip.budget - spent), byCategory };
}

/** How complete the plan is: share of days that have at least one activity. */
export function progressOf(trip: Trip) {
  if (!trip.days.length) return 0;
  return trip.days.filter((d) => d.activities.length > 0).length / trip.days.length;
}
