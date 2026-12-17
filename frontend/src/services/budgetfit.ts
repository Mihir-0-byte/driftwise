// "Replan to fit my budget": when a trip costs more than its budget, find the
// smallest set of swaps that brings it back under, while keeping what the
// traveller cares about. The order of sacrifice:
//   1. shopping stops (unless they love shopping)
//   (meals are never touched: breakfast, lunch and dinner stay as planned)
//   2. paid sights that don't match their interests -> a cheaper real sight, or a free walk
//   3. last: sights they DO love, but only for a cheaper place of the same kind
// Nothing they love is ever just deleted, and every swap is shown before it's applied.
import type { Activity, Trip, TripDay } from "../types";
import type { FoundCity, FoundPlace } from "./api";
import { budgetOf, fromUSD } from "./trips";
import { interestScore, samePlace } from "./autoplan";
import { distanceKm, uid } from "../lib/format";

export interface FitChange {
  dayIndex: number;
  before: Activity;
  /** null = removed */
  after: Activity | null;
  saves: number;
  why: string;
}

export interface FitResult {
  days: TripDay[];
  changes: FitChange[];
  saved: number;
  /** still over budget after every swap (0 when it fits) */
  stillOver: number;
}

interface Candidate extends FitChange { pain: number; usesPlace?: string }

export function fitToBudget(trip: Trip, found?: FoundCity): FitResult {
  const b = budgetOf(trip);
  const over = Math.max(0, -b.remaining);
  const prefs = trip.preferences;
  const n = trip.travellers;
  if (over <= 0) return { days: trip.days, changes: [], saved: 0, stillOver: 0 };

  const inPlan = trip.days.flatMap((d) => d.activities.map((a) => a.name));
  const taken = new Set<string>();
  const isFree = (p: FoundPlace) => !inPlan.some((x) => samePlace(x, p.name)) && !taken.has(p.name);
  const costOf = (p: FoundPlace) => fromUSD(p.cost * n, trip.currency);
  const near = (a: Activity, p: FoundPlace) => (a.coords && p.coords ? distanceKm(a.coords, p.coords) : 5);

  const swapTo = (a: Activity, p: FoundPlace): Activity => ({
    ...a, id: uid(), name: p.name, description: p.about, location: `${p.name}, ${trip.destination}`,
    cost: costOf(p), notes: p.estimated && p.cost > 0 ? "Price is an estimate." : "", coords: p.coords ?? a.coords,
  });
  const simple = (a: Activity, name: string, about: string, cost: number, category = a.category): Activity => ({
    ...a, id: uid(), name, description: about, cost, category, notes: cost ? "Price is a rough estimate." : "",
  });
  const where = (a: Activity) => {
    const part = a.location.split(",").slice(-2, -1)[0]?.trim();
    if (!part) return trip.destination;
    // "North" on its own reads oddly: say "North Kyoto"
    return /^(north|south|east|west|central|centre|center|downtown|midtown|uptown)\b/i.test(part) ? `${part} ${trip.destination}` : part;
  };

  const cands: Candidate[] = [];
  trip.days.forEach((day, di) => {
    for (const a of day.activities) {
      if (!a.cost) continue;
      const loves = interestScore(`${a.name} ${a.description}`, prefs) > 0;

      if (a.category === "Shopping" && !prefs.includes("Shopping")) {
        cands.push({ dayIndex: di, before: a, after: simple(a, `Window-shop around ${where(a)}`, "Browse without buying: the streets and markets are free to wander.", 0, "Sightseeing"), saves: a.cost, why: "Shopping isn't one of your interests", pain: 1 });
        continue;
      }

      // breakfast, lunch and dinner always stay exactly as planned
      if (a.category === "Food") continue;

      if (["Sightseeing", "Adventure", "Relaxation"].includes(a.category)) {
        const pool = (found?.places ?? []).filter((p) => p.type === "sightseeing" && isFree(p) && costOf(p) < a.cost);
        // a cheaper sight: same interests if they love this one, nearest first
        const fit = pool
          .filter((p) => !loves || interestScore(`${p.name} ${p.about}`, prefs) > 0)
          .sort((x, y) => interestScore(`${y.name} ${y.about}`, prefs) - interestScore(`${x.name} ${x.about}`, prefs) || near(a, x) - near(a, y))[0];
        if (fit) {
          cands.push({ dayIndex: di, before: a, after: swapTo(a, fit), saves: a.cost - costOf(fit), why: loves ? "Same kind of place, lower entry fee" : "A cheaper sight nearby", pain: loves ? 6 : 3, usesPlace: fit.name });
        } else if (!loves) {
          cands.push({ dayIndex: di, before: a, after: simple(a, `Wander around ${where(a)}`, "No ticket needed: side streets, viewpoints and local life.", 0, "Sightseeing"), saves: a.cost, why: "A free walk instead", pain: 3.5 });
        }
      }
    }
  });

  // gentlest first; among equals, the biggest saving
  cands.sort((x, y) => x.pain - y.pain || y.saves - x.saves);
  const chosen: Candidate[] = [];
  let saved = 0;
  for (const c of cands) {
    if (saved >= over) break;
    if (c.saves <= 0) continue;
    if (c.usesPlace) {
      if (taken.has(c.usesPlace)) continue;
      taken.add(c.usesPlace);
    }
    chosen.push(c);
    saved += c.saves;
  }

  const days = trip.days.map((d, di) => ({
    ...d,
    activities: d.activities.map((a) => chosen.find((c) => c.dayIndex === di && c.before.id === a.id)?.after ?? a),
  }));
  const round = (x: number) => Math.round(x * 100) / 100;
  return {
    days,
    changes: chosen.map(({ pain: _p, usesPlace: _u, ...c }) => c),
    saved: round(saved),
    stillOver: round(Math.max(0, over - saved)),
  };
}
