// Builds a day-by-day plan for ANY city from the real places Driftwise's
// server finds there (Wikivoyage, Wikipedia and OpenStreetMap). Runs in the
// browser, needs no AI, and only names places that really exist. When a
// small town runs out of listed places, the rest of the day gets simple,
// honest suggestions ("Lunch near the old town") rather than made-up venues,
// so no day is ever left blank.
import type { Activity, ActivityCategory, TripDay } from "../types";
import type { FoundCity, FoundPlace } from "./api";
import { emptyDays, fromUSD, type TripInput } from "./trips";
import { addMinutes, distanceKm, uid } from "../lib/format";

// places that serve a morning meal
const BREAKFAST = /caf[eé]|coffee|bakery|bakehouse|boulangerie|patisserie|pâtisserie|breakfast|brunch|tea ?house|tea room|kissaten|panader|konditor/i;

// Wikipedia's "nearby" list sometimes holds events rather than places
const EVENTS = /^(siege|battle|sack|fire|treaty|assassination|incident|massacre|bombing|attack|rebellion|uprising) (of|at|in)\b/i;

/** "Kinkaku-ji Temple" and "Kinkaku-ji" are the same place: compare a plain form of the name. */
const GENERIC = /\b(the|temple|shrine|taisha|jinja|museum|park|palace|castle|church|cathedral|basilica|mosque|market|garden|gardens|tower|bridge|square|of|de|la|le|del)\b/g;
function plain(name: string) {
  return name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").split(/[,(]/)[0].replace(GENERIC, "").replace(/[^a-z0-9]/g, "");
}

const CATEGORY: Record<string, ActivityCategory> = { sightseeing: "Sightseeing", food: "Food", shopping: "Shopping" };

/** Every trip style the form offers. */
export const INTERESTS = [
  "Food", "Culture", "Nature", "Adventure", "Relaxation", "Nightlife", "Shopping", "Family-friendly", "Slow travel",
  "History", "Art & museums", "Architecture", "Beaches", "Hiking", "Wildlife", "Photography", "Wellness & spa", "Street food", "Spiritual",
] as const;

// Words that hint at what a place is, matched to the traveller's interests
const INTEREST_WORDS: Record<string, RegExp> = {
  Food: /restaurant|cuisine|food|dish|café|cafe|bakery|market|dining|kitchen|eatery|tea|coffee/i,
  Culture: /museum|gallery|temple|church|cathedral|mosque|palace|castle|fort|monastery|shrine|old town|historic|heritage|theatre|opera|art|library|ruins|tomb/i,
  Nature: /park|garden|lake|river|beach|mountain|hill|forest|falls|waterfall|valley|bay|island|reserve|botanical|lagoon|cliff|view/i,
  Adventure: /trail|hike|trek|climb|kayak|dive|surf|canyon|peak|volcano|zip|cave|rafting|paraglid|bungee|safari/i,
  Relaxation: /spa|beach|garden|bath|onsen|hammam|lagoon|promenade|park|lake/i,
  Nightlife: /bar|club|pub|night|rooftop|brewery|jazz|live music|cocktail|lounge/i,
  Shopping: /market|bazaar|mall|souk|street|arcade|boutique|shop|emporium/i,
  "Family-friendly": /zoo|aquarium|park|museum|science|playground|beach|theme park|toy|children|kids/i,
  "Slow travel": /garden|café|cafe|walk|promenade|river|park|neighbourhood|quarter|tea/i,
  History: /histor|ancient|ruins|fort|fortress|castle|palace|tomb|war|memorial|archaeolog|heritage|citadel|medieval|roman|colonial/i,
  "Art & museums": /museum|gallery|art|exhibit|sculpture|modern|contemporary|collection|studio/i,
  Architecture: /cathedral|palace|tower|bridge|basilica|mosque|architect|building|dome|skyscraper|facade|gothic|baroque|art deco|station/i,
  Beaches: /beach|bay|coast|shore|sand|lagoon|cove|island|seaside|pier/i,
  Hiking: /trail|hike|trek|peak|summit|hill|ridge|mountain|walk|path|national park|gorge/i,
  Wildlife: /zoo|safari|wildlife|bird|sanctuary|reserve|aquarium|national park|elephant|turtle|whale|marine/i,
  Photography: /view|viewpoint|lookout|panoram|tower|bridge|sunset|sunrise|skyline|observ|terrace|square/i,
  "Wellness & spa": /spa|onsen|hammam|bath|thermal|massage|yoga|wellness|hot spring|sauna/i,
  "Street food": /market|street|stall|hawker|night market|food court|bazaar|snack/i,
  Spiritual: /temple|church|cathedral|mosque|monastery|shrine|stupa|pagoda|gurdwara|synagogue|ashram|abbey|chapel/i,
};

function score(p: FoundPlace, prefs: string[], theme?: string) {
  let s = p.coords ? 1 : 0;
  const text = `${p.name} ${p.about}`;
  for (const pref of prefs) if (INTEREST_WORDS[pref]?.test(text)) s += 3;
  if (theme && INTEREST_WORDS[theme]?.test(text)) s += 4;
  if (p.about) s += 0.5;
  return s;
}

type Kind = "sightseeing" | "food" | "shopping" | "evening" | "breakfast";
interface Slot { kind: Kind; time: string; minutes: number }

/** The shape of a day, depending on what the traveller likes. */
function slotsFor(prefs: string[], i: number): Slot[] {
  const slow = prefs.includes("Slow travel") || prefs.includes("Relaxation") || prefs.includes("Wellness & spa");
  const early = prefs.includes("Hiking") || prefs.includes("Photography");
  const s: Slot[] = [
    // every day starts with breakfast; early risers eat a little earlier
    { kind: "breakfast", time: early ? "07:30" : "08:15", minutes: 45 },
    { kind: "sightseeing", time: early ? "08:30" : "09:30", minutes: 120 },
    { kind: "food", time: "12:30", minutes: 75 },
    { kind: "sightseeing", time: "14:15", minutes: slow ? 150 : 120 },
  ];
  // a third sight on busier days, unless the trip is meant to be slow; otherwise a market
  if (!slow && i % 2 === 0) s.push({ kind: "sightseeing", time: "16:45", minutes: 75 });
  else s.push({ kind: "shopping", time: "17:00", minutes: 60 });
  s.push({ kind: "food", time: "19:30", minutes: 90 });
  if (prefs.includes("Nightlife")) s.push({ kind: "evening", time: "21:30", minutes: 120 });
  return s;
}

const toMin = (t: string) => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };
const overlaps = (a: { startTime: string; duration: number }, slot: Slot) => {
  const s1 = toMin(a.startTime), e1 = s1 + a.duration, s2 = toMin(slot.time), e2 = s2 + slot.minutes;
  return s1 < e2 && s2 < e1;
};

/** A simple suggestion for a slot when no more real places are listed. */
function filler(slot: Slot, where: string, city: string, prefs: string[], theme: string | undefined, mealUSD: number, n: number) {
  const has = (p: string) => prefs.includes(p) || theme === p;
  const near = where ? ` near ${where}` : ` in ${city}`;
  if (slot.kind === "breakfast") {
    return { name: `Breakfast${near}`, about: "Coffee and something local to start the day: bakeries and cafés open early.", cost: mealUSD * 0.45, cat: "Food" as const };
  }
  if (slot.kind === "food") {
    const lunch = toMin(slot.time) < 16 * 60;
    if (has("Street food")) return { name: lunch ? "Street-food lunch" : "Night-market dinner", about: `Graze on local snacks from stalls${near}. Busy stalls with a queue are usually the freshest.`, cost: mealUSD * 0.5, cat: "Food" as const };
    return {
      name: lunch ? `Lunch${near}` : `Dinner${near}`,
      about: "Try a local dish at a restaurant close by. “Stay and eat nearby” below lists real places, with reviews.",
      cost: mealUSD * (lunch ? 0.8 : 1.2), cat: "Food" as const,
    };
  }
  if (slot.kind === "shopping") return { name: `Browse a local market${near}`, about: "Look for local crafts, snacks and everyday things; a good way to see how people live here.", cost: mealUSD * 0.8, cat: "Shopping" as const };
  if (slot.kind === "evening") return { name: `Evening out${near}`, about: "Bars, live music or a late stroll: ask your hotel what's on tonight.", cost: mealUSD, cat: "Relaxation" as const };
  // sightseeing: rotate through ideas that suit the traveller
  const ideas = [
    has("Hiking") || has("Nature") || has("Adventure") ? { name: `Walk in a park or on a trail${near}`, about: "Fresh air and views: check the route and the weather before you set off.", cat: "Adventure" as const } : null,
    has("Wellness & spa") || has("Relaxation") ? { name: `Spa or massage${near}`, about: "Book ahead for a massage, bathhouse or hot spring.", cat: "Relaxation" as const, paid: 2 } : null,
    has("Photography") ? { name: `Golden-hour photo walk${near}`, about: "Go at the start or end of the day for the softest light and quieter streets.", cat: "Sightseeing" as const } : null,
    has("Spiritual") ? { name: `Visit a local place of worship${near}`, about: "Dress modestly, take your shoes off where asked, and keep your voice low.", cat: "Sightseeing" as const } : null,
    has("Beaches") ? { name: "Beach or waterside time", about: "Swim, read, or walk along the water: bring sunscreen and water.", cat: "Relaxation" as const } : null,
    has("Family-friendly") ? { name: `Playground or park break${near}`, about: "Time for the kids to run around between sights.", cat: "Relaxation" as const } : null,
    { name: `Wander around ${where || city}`, about: "No fixed plan: side streets, small shops, cafés and local life.", cat: "Sightseeing" as const },
    { name: `Café break${near}`, about: "Sit down, people-watch, and plan the rest of the day.", cat: "Food" as const, paid: 0.4 },
  ].filter(Boolean) as { name: string; about: string; cat: ActivityCategory; paid?: number }[];
  const pick = ideas[n % ideas.length];
  return { name: pick.name, about: pick.about, cost: mealUSD * (pick.paid ?? 0), cat: pick.cat };
}

/**
 * Fill every day of a trip. Each day centres on one area (so you're not
 * crossing town all day): sights, lunch, more sights or a market, dinner, and
 * a night out for nightlife lovers. Interests move matching places up the
 * list, and the middle days each get a theme from them.
 * Activities already in `base` are kept; only free time slots are filled.
 * Costs are per person in US dollars, turned into the trip's currency for the group.
 */
export function fillDays(base: TripDay[], input: TripInput, found?: FoundCity): TripDay[] {
  const days = base.map((d) => ({ ...d, activities: [...d.activities] }));
  const prefs = input.preferences;
  const city = found?.city || input.destination;
  const places = found?.places ?? [];

  // pools by area, bigger areas first, "More to see nearby" last
  const byArea = new Map<string, FoundPlace[]>();
  for (const p of places) {
    if (!byArea.has(p.area)) byArea.set(p.area, []);
    byArea.get(p.area)!.push(p);
  }
  const areas = [...byArea.keys()].sort((a, b) => {
    if (a === "More to see nearby") return 1;
    if (b === "More to see nearby") return -1;
    return byArea.get(b)!.length - byArea.get(a)!.length;
  });
  // what's already in the plan, by plain name and by position (sights within 250 m are the same visit)
  const usedNames: string[] = [];
  const usedSpots: { lat: number; lng: number }[] = [];
  const markUsed = (name: string, at?: { lat: number; lng: number }, sight = true) => {
    const k = plain(name);
    if (k) usedNames.push(k);
    if (at && sight) usedSpots.push(at);
  };
  for (const d of days) for (const a of d.activities) markUsed(a.name, a.coords, a.category !== "Food");
  const isUsed = (p: FoundPlace) => {
    const k = plain(p.name);
    if (k && usedNames.some((u) => u === k || (Math.min(u.length, k.length) >= 6 && (u.includes(k) || k.includes(u))))) return true;
    return p.type === "sightseeing" && !!p.coords && usedSpots.some((s) => distanceKm(s, p.coords!) < 0.25);
  };
  const take = (kind: Kind, area: string, theme?: string) => {
    const want = kind === "evening" || kind === "breakfast" ? "food" : kind;
    const ok = (p: FoundPlace) => p.type === want && !isUsed(p) && !EVENTS.test(p.name) && (kind !== "evening" || INTEREST_WORDS.Nightlife.test(`${p.name} ${p.about}`));
    const bonus = (p: FoundPlace) => (kind === "breakfast" && BREAKFAST.test(`${p.name} ${p.about}`) ? 10 : 0);
    const okFor = (p: FoundPlace) => ok(p) && (kind !== "breakfast" || BREAKFAST.test(`${p.name} ${p.about}`));
    const best = (list?: FoundPlace[]) => list?.filter(okFor).sort((a, b) => score(b, prefs, theme) + bonus(b) - score(a, prefs, theme) - bonus(a))[0];
    let p = best(byArea.get(area));
    if (!p) for (const a of areas) { p = best(byArea.get(a)); if (p) break; }
    if (p) markUsed(p.name, p.coords, p.type === "sightseeing");
    return p;
  };

  // a typical meal price for this city, from its restaurants (US dollars per person)
  const meals = places.filter((p) => p.type === "food" && p.cost > 0).map((p) => p.cost).sort((a, b) => a - b);
  const mealUSD = meals.length ? meals[Math.floor(meals.length / 2)] : 15;

  const themes = prefs.filter((p) => INTEREST_WORDS[p] && p !== "Slow travel");
  let fills = 0;

  days.forEach((day, i) => {
    const area = areas.length ? areas[i % areas.length] : "";
    const district = area && !/^(More to see|Explore|Around )/.test(area) ? area : "";
    const first = i === 0, last = i === days.length - 1 && days.length > 1;
    const theme = !first && !last && themes.length ? themes[(i - 1) % themes.length] : undefined;
    let slots = slotsFor(prefs, i);
    if (first) slots = slots.filter((s) => toMin(s.time) >= 12 * 60).map((s) => (s.time === "12:30" ? { ...s, time: "13:00" } : s)); // arrival
    if (last) slots = slots.filter((s) => toMin(s.time) < 17 * 60);                                                              // leaving later on

    for (const slot of slots) {
      if (day.activities.some((a) => overlaps(a, slot))) continue;
      const p = take(slot.kind, area, theme);
      if (p) {
        day.activities.push({
          id: uid(),
          name: p.name,
          description: p.about,
          location: `${p.name}${district ? `, ${district}` : ""}, ${city}`,
          startTime: slot.time,
          duration: slot.minutes,
          cost: fromUSD(p.cost * input.travellers, input.currency),
          category: slot.kind === "evening" ? "Relaxation" : CATEGORY[p.type] ?? "Sightseeing",
          notes: p.estimated && p.cost > 0 ? "Price is an estimate." : "",
          coords: p.coords,
        });
      } else {
        // nothing listed left: a plain suggestion, placed near the day's last real stop
        const lastStop = [...day.activities].reverse().find((a) => a.coords);
        const where = district || (lastStop ? lastStop.name : "");
        const f = filler(slot, where, city, prefs, theme, mealUSD, fills++);
        day.activities.push({
          id: uid(), name: f.name, description: f.about, location: where ? `${where}, ${city}` : city,
          startTime: slot.time, duration: slot.minutes, cost: fromUSD(Math.round(f.cost) * input.travellers, input.currency), category: f.cat,
          notes: f.cost ? "Price is a rough estimate." : "",
        });
      }
    }

    // keep the times in order and leave room for travel
    day.activities.sort((a, b) => a.startTime.localeCompare(b.startTime));
    for (let k = 1; k < day.activities.length; k++) {
      const prev = day.activities[k - 1];
      const earliest = addMinutes(prev.startTime, prev.duration + 20);
      if (day.activities[k].startTime < earliest) day.activities[k].startTime = earliest;
    }

    // name the day after its neighbourhood, its theme, or its main sight (unless already named)
    if (/^Day \d+$/.test(day.title) || /^(Exploring|Free day in) /.test(day.title)) {
      const mainSight = day.activities.find((x) => x.category === "Sightseeing" && x.coords)?.name;
      day.title = first ? `Arrive in ${city}` : last ? "Last look around"
        : district ? `${district}${theme ? `: ${theme.toLowerCase()}` : ""}`
        : theme ? `${theme} in ${city}` : mainSight ? `${mainSight} and around` : `Exploring ${city}`;
    }
    if (first && found?.tips[0] && !day.notes) day.notes = `Tip: ${found.tips[0]}`;
  });
  const group = Math.round(mealUSD * input.travellers);
  return days.map((d) => ensureMeals(d, { travellers: input.travellers, currency: input.currency, city, groupMeal: fromUSD(group, input.currency) }));
}

/** A full plan for a new trip from the city's real places. */
export function planFromPlaces(found: FoundCity, input: TripInput): TripDay[] {
  return fillDays(emptyDays(input.startDate, input.endDate), input, found);
}

/** How many places a found city has, for the "we planned N stops" message. */
export const stopsIn = (days: TripDay[]) => days.reduce((s, d) => s + d.activities.length, 0);

/** How well a place fits what the traveller likes (0 = not at all). */
export function interestScore(text: string, prefs: string[]) {
  return prefs.reduce((s, p) => s + (INTEREST_WORDS[p]?.test(text) ? 1 : 0), 0);
}

/** Same place under another spelling? */
export const samePlace = (a: string, b: string) => {
  const x = plain(a), y = plain(b);
  return !!x && !!y && (x === y || (Math.min(x.length, y.length) >= 6 && (x.includes(y) || y.includes(x))));
};

// ---------------------------------------------------------------------------
// Breakfast and lunch are part of every day, whatever else changes.
// ---------------------------------------------------------------------------

export const isBreakfast = (a: Activity) => a.category === "Food" && a.startTime < "11:00";
export const isLunch = (a: Activity) => a.category === "Food" && a.startTime >= "11:00" && a.startTime < "16:00";

const fromMin = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

/**
 * Make sure a day has a breakfast and a lunch. A missing one is placed in
 * the first free time that suits it (breakfast before the first stop, lunch
 * between 11:30 and 15:00); if lunch has no free time, the afternoon moves
 * along to make room. `groupMeal` is a typical meal for the whole group, in
 * the trip's currency.
 */
export function ensureMeals(day: TripDay, o: { travellers: number; currency: string; city: string; groupMeal: number }): TripDay {
  let list = [...day.activities].sort((a, b) => a.startTime.localeCompare(b.startTime));
  const hasB = list.some(isBreakfast), hasL = list.some(isLunch);
  if (hasB && hasL) return day;
  const busy = (start: number, len: number) => list.some((a) => {
    const s1 = toMin(a.startTime), e1 = s1 + a.duration;
    return s1 < start + len && start < e1;
  });
  const anchor = (before: number) => [...list].reverse().find((a) => a.coords && toMin(a.startTime) <= before) ?? list.find((a) => a.coords);
  const meal = (name: string, about: string, time: string, minutes: number, share: number, near?: Activity): Activity => ({
    id: uid(), name, description: about,
    location: near ? `${near.name}, ${o.city}` : o.city,
    startTime: time, duration: minutes, cost: Math.round(o.groupMeal * share * 100) / 100,
    category: "Food", notes: "Price is a rough estimate.", coords: near?.coords,
  });

  if (!hasB) {
    const first = list[0] ? toMin(list[0].startTime) : 9 * 60 + 30;
    const start = Math.max(6 * 60 + 30, Math.min(8 * 60 + 15, first - 60));
    const near = list.find((a) => a.coords);
    list.push(meal(`Breakfast${near ? ` near ${near.name}` : ` in ${o.city}`}`, "Coffee and something local to start the day: bakeries and cafés open early.", fromMin(start), 45, 0.45, near));
  }
  if (!hasL) {
    let start = -1;
    for (let t = 11 * 60 + 30; t <= 15 * 60; t += 15) if (!busy(t, 60)) { start = t; break; }
    if (start < 0) {
      // no gap: lunch at 12:30, and everything from then on moves later to make room
      start = 12 * 60 + 30;
      let clock = start + 75 + 15;
      list = list.map((a) => {
        const s1 = toMin(a.startTime);
        if (s1 + a.duration <= start) return a;
        const at = Math.max(s1, clock);
        clock = at + a.duration + 15;
        return { ...a, startTime: fromMin(Math.min(at, 23 * 60 + 30)) };
      });
    }
    const near = anchor(start);
    list.push(meal(`Lunch${near ? ` near ${near.name}` : ` in ${o.city}`}`, "A relaxed local lunch close to the morning's stops.", fromMin(start), busy(start, 75) ? 60 : 75, 0.8, near));
  }
  list.sort((a, b) => a.startTime.localeCompare(b.startTime));
  return { ...day, activities: list };
}

/** The same for a whole trip; returns the trip unchanged when nothing was missing. */
export function tripWithMeals<T extends { days: TripDay[]; travellers: number; currency: string; destination: string }>(trip: T): T {
  const prices = trip.days.flatMap((d) => d.activities).filter((a) => a.category === "Food" && a.cost > 0).map((a) => a.cost).sort((x, y) => x - y);
  const groupMeal = prices.length ? prices[Math.floor(prices.length / 2)] : fromUSD(15 * trip.travellers, trip.currency);
  let changed = false;
  const days = trip.days.map((d) => {
    const next = ensureMeals(d, { travellers: trip.travellers, currency: trip.currency, city: trip.destination, groupMeal });
    if (next !== d) changed = true;
    return next;
  });
  return changed ? { ...trip, days } : trip;
}
