document.documentElement.classList.add("js");

// How many places a day. Same rule as PLACES_PER_DAY in planner.py: it is used
// both when building a day and when estimating a trip, so the two agree.
const PLACES_PER_DAY = 2;
const MAX_DAYS = 7;

// All prices are in US dollars. Whole amounts show as "$12"; anything with
// cents (like a ₹25 ticket, about $0.30) shows as "$0.30" so it doesn't look free.
// Count an action in GoatCounter (if it's switched on and not blocked by an
// ad blocker), so the dashboard shows how people actually use the planner
function track(name) {
  try {
    if (window.goatcounter && window.goatcounter.count) window.goatcounter.count({ path: name, title: name, event: true });
  } catch (err) {
    // counting must never break the planner
  }
}

function money(n) {
  const cents = Math.round(n * 100) / 100;
  return Number.isInteger(cents)
    ? "$" + cents.toLocaleString("en-US")
    : "$" + cents.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
const dayText = (n) => `${n} day${n === 1 ? "" : "s"}`;

// ---------------------------------------------------------------------------
// Budget logic (ported from planner.py)
// ---------------------------------------------------------------------------

function calculateTotal(items) {
  const total = items.reduce((sum, item) => sum + item.cost, 0);
  return Math.round(total * 100) / 100;   // to cents, no 18.299999999
}

function checkBudget(total, budget) {
  return total <= budget
    ? `Within budget! You have ${money(budget - total)} left.`
    : `Over budget by ${money(total - budget)}.`;
}

// Choose the next item to cut. Meals and free places are never cut (cutting
// a free place saves nothing). If one item covers the whole overspend, cut
// the cheapest such item, so being $1 over doesn't cost a $12 activity.
// Otherwise cut the priciest item and look again.
function pickCut(items, gap) {
  const cuttable = items.filter((item) => item.type !== "food" && item.cost > 0);
  if (!cuttable.length) return null;
  const closesGap = cuttable.filter((item) => item.cost >= gap);
  if (closesGap.length) return closesGap.reduce((min, item) => (item.cost < min.cost ? item : min));
  return cuttable.reduce((max, item) => (item.cost > max.cost ? item : max));
}

function optimize(items, budget) {
  const remaining = items.slice();
  const cut = [];
  while (calculateTotal(remaining) > budget) {
    // Round to cents: computers store 18.30 - 18 as 0.3000000000000007,
    // which would make a $0.30 item look too small to close the gap
    const gap = Math.round((calculateTotal(remaining) - budget) * 100) / 100;
    const item = pickCut(remaining, gap);
    if (!item) break; // only meals and free places left
    remaining.splice(remaining.indexOf(item), 1);
    cut.push(item);
  }
  return { remaining, cut };
}

// Rough trip cost: average place price x places per day x days.
// Leaves out hotels and travel, which the dataset doesn't have yet.
function estimateTripCost(city, days) {
  const costs = Object.values(PLACES[city]).flat().map((place) => place.cost);
  const average = costs.reduce((a, b) => a + b, 0) / costs.length;
  return average * PLACES_PER_DAY * days;
}

function recommendCities(budget, days) {
  return Object.keys(PLACES)
    .map((city) => [city, estimateTripCost(city, days) * state.travellers])
    .filter(([, cost]) => cost <= budget)
    .sort((a, b) => a[1] - b[1]);
}

// ---------------------------------------------------------------------------
// Planner state
// ---------------------------------------------------------------------------

const state = {
  mode: "city", // "city" = I know where I'm going, "budget" = I only know my budget
  city: Object.keys(PLACES)[0],
  days: 2,
  travellers: 1, // place costs are per person; totals and the budget are for the whole group
  budget: 300,
  plan: [], // one entry per day: { area, picks: [place names] }
  suggestions: [], // city ideas for budget mode: { city, country, cost_per_day, why }
  busy: false, // true while waiting for the server
};
let fits = []; // loaded cities that fit the budget: [city, estimated cost]
const tripsCounted = new Set(); // destinations already counted as a planned trip this visit

const areasOf = (city) => Object.keys(PLACES[city]);

function resizePlan() {
  while (state.plan.length < state.days) state.plan.push({ area: areasOf(state.city)[0], picks: [] });
  state.plan.length = state.days;
}

function resetPlan() {
  state.plan = [];
  resizePlan();
}

function tripItems() {
  const items = [];
  state.plan.forEach((day, i) => {
    day.picks.forEach((name) => {
      const place = PLACES[state.city][day.area].find((p) => p.name === name);
      if (place) items.push({ ...place, day: i + 1, area: day.area });
    });
  });
  return items;
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

const modeInputs = document.querySelectorAll('input[name="mode"]');
const citySearch = document.getElementById("city-search");
const cityGo = document.getElementById("city-go");
const cityStatus = document.getElementById("city-status");
const cityPicks = document.getElementById("city-picks");
const suggestBtn = document.getElementById("suggest-btn");
const suggestStatus = document.getElementById("suggest-status");
const daysInput = document.getElementById("days");
const travellersInput = document.getElementById("travellers");
const budgetInput = document.getElementById("budget");
const itineraryEl = document.getElementById("itinerary");
const cityField = document.getElementById("city-field");
const recField = document.getElementById("recommend-field");
const recList = document.getElementById("recommendations");
const daysList = document.getElementById("days-list");
const summary = document.getElementById("summary");

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

daysInput.max = MAX_DAYS;

// ---------------------------------------------------------------------------
// Talking to the server (server.py)
// ---------------------------------------------------------------------------

// Ideas shown under the search box: [name to search, label]
const TRY_PLACES = [
  ["Paris", "Paris"], ["Tokyo", "Tokyo"], ["New York City", "New York"], ["Honolulu", "Hawaii"],
  ["Rio de Janeiro", "Rio"], ["Cape Town", "Cape Town"], ["Rome", "Rome"], ["Bangkok", "Bangkok"],
  ["Kasol", "Kasol"], ["Sydney", "Sydney"],
];

const findLoadedCity = (name) => Object.keys(PLACES).find((city) => city.toLowerCase() === name.trim().toLowerCase());

async function postJSON(url, body) {
  let response;
  try {
    response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  } catch {
    throw new Error("Can't reach the planner server. Start it with \"python server.py\" and open http://localhost:5000.");
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || "Can't reach the planner server. Start it with \"python server.py\" and open http://localhost:5000.");
  }
  return data;
}

function setBusy(busy) {
  state.busy = busy;
  [cityGo, suggestBtn, citySearch].forEach((control) => (control.disabled = busy));
  recList.querySelectorAll("input").forEach((input) => (input.disabled = busy));
}

function setStatus(node, text, isError) {
  node.textContent = text;
  node.classList.toggle("error", Boolean(isError));
}

// Get places for a city (from memory, or from the travel guide) and return its name.
async function loadCity(query, statusNode) {
  const known = findLoadedCity(query);
  if (known) return known;

  setBusy(true);
  setStatus(statusNode, `Finding places in ${query.trim()}… this can take up to 20 seconds the first time.`);
  try {
    const data = await postJSON("/api/places", { city: query });
    PLACES[data.city] = data.areas;
    const usedAI = Boolean(data.tips_ai) || Object.values(data.areas).flat().some((p) => p.ai);
    CITY_INFO[data.city] = { country: data.country, tips: data.tips || [], source: data.source, ai: usedAI };
    if (window.driftGlobe) window.driftGlobe.addCity(data.city, data.lat, data.lon);
    const count = Object.values(data.areas).flat().length;
    setStatus(statusNode, `Found ${count} places in ${data.city}, ${data.country}.`);
    track(`place-searched: ${data.city}`);
    return data.city;
  } catch (err) {
    setStatus(statusNode, err.message, true);
    return null;
  } finally {
    setBusy(false);
  }
}

function chooseCity(city) {
  if (state.city !== city) {
    state.city = city;
    resetPlan();
  }
  update();
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function recOption(value, name, cost, note) {
  const label = el("label", "rec");
  const input = el("input");
  input.type = "radio";
  input.name = "rec";
  input.value = value;
  input.checked = value === state.city;
  input.disabled = state.busy;
  const body = el("span", "rec-body");
  const text = el("span", "rec-text");
  text.append(el("span", "rec-name", name));
  if (note) text.append(el("span", "rec-note", note));
  body.append(text, el("span", "rec-cost", `about ${money(cost)}`));
  label.append(input, body);
  return label;
}

function renderControls() {
  const budgetMode = state.mode === "budget";
  cityField.hidden = budgetMode;
  recField.hidden = !budgetMode;

  // Places already loaded, then ideas from around the world to try
  cityPicks.replaceChildren();
  const addPick = (city, label, extraClass) => {
    const pick = el("button", "city-pick" + extraClass + (city === state.city ? " active" : ""), label);
    pick.type = "button";
    pick.dataset.city = city;
    pick.disabled = state.busy;
    cityPicks.append(pick);
  };
  Object.keys(PLACES).forEach((city) => addPick(city, city, ""));
  const ideas = TRY_PLACES.filter(([city]) => !findLoadedCity(city));
  if (ideas.length) {
    cityPicks.append(el("span", "picks-label", "Try:"));
    ideas.forEach(([city, label]) => addPick(city, label, " idea"));
  }

  if (!budgetMode) return;

  // Loaded cities that fit, plus suggested cities that haven't been loaded yet
  recList.replaceChildren();
  fits.forEach(([city, cost]) => recList.append(recOption(city, city, cost)));
  const groupCost = (s) => s.cost_per_day * state.days * state.travellers;
  state.suggestions
    .filter((s) => !findLoadedCity(s.city) && groupCost(s) <= state.budget)
    .forEach((s) => recList.append(recOption(s.city, `${s.city}, ${s.country}`, groupCost(s), s.why)));

  if (!recList.children.length) {
    recList.append(el("p", "hint", `No city you've loaded fits ${money(state.budget)} for ${dayText(state.days)}${state.travellers > 1 ? ` and ${state.travellers} travellers` : ""}. Ask for ideas below.`));
  } else {
    recList.append(el("p", "hint", "Estimates cover places and meals only, not hotels or travel."));
  }
}

function renderDays() {
  daysList.replaceChildren();

  const head = el("div", "plan-head");
  head.append(
    el("h3", "plan-title", `Your ${state.city} trip`),
    el("p", "hint", `Pick an area for each day, then up to ${PLACES_PER_DAY} places in it.`)
  );
  daysList.append(head);

  state.plan.forEach((day, d) => {
    const card = el("section", "day-card");
    const dayHead = el("div", "day-head");
    const select = el("select", "area-select");
    select.dataset.day = d;
    select.setAttribute("aria-label", `Area for day ${d + 1}`);
    areasOf(state.city).forEach((area) => select.append(new Option(area, area)));
    select.value = day.area;
    dayHead.append(
      el("h4", "day-title", `Day ${d + 1}`),
      select,
      el("span", "day-count", `${day.picks.length}/${PLACES_PER_DAY} picked`)
    );

    const grid = el("div", "place-grid");
    PLACES[state.city][day.area].forEach((place) => {
      const pickedHere = day.picks.includes(place.name);
      const otherDay = state.plan.findIndex((other, i) => i !== d && other.picks.includes(place.name));
      const dayFull = !pickedHere && day.picks.length >= PLACES_PER_DAY;

      const button = el("button", "place");
      button.type = "button";
      button.dataset.day = d;
      button.dataset.name = place.name;
      button.setAttribute("aria-pressed", String(pickedHere));
      button.disabled = otherDay >= 0 || dayFull;

      const meta = el("span", "place-meta");
      // "≈" marks a price that is an estimate (a rough guess or the AI's), not the guide's own
      const price = place.cost ? (place.estimated || place.ai ? "≈ " : "") + money(place.cost) : "Free";
      meta.append(el("span", `tag tag-${place.type}`, place.type), el("span", null, price));
      button.append(el("span", "place-name", place.name), meta);
      if (otherDay >= 0) button.append(el("span", "place-note", `Already on Day ${otherDay + 1}`));
      grid.append(button);
    });

    card.append(dayHead, grid);
    daysList.append(card);
  });
}

function renderSummary() {
  summary.replaceChildren();

  const items = tripItems();
  if (!items.length) {
    summary.append(el("p", "hint", "Pick places for each day to see your total and budget check."));
    return;
  }

  const t = state.travellers;
  const total = calculateTotal(items) * t;
  const over = total > state.budget;

  const top = el("div", "summary-top");
  const totalBox = el("div");
  totalBox.append(el("p", "summary-label", t > 1 ? `Trip total for ${t} travellers` : "Trip total"), el("p", "summary-total", money(total)));
  if (t > 1) totalBox.append(el("p", "hint", `${money(total / t)} per person`));
  const budgetBox = el("div", "summary-right");
  budgetBox.append(el("p", "summary-label", "Budget"), el("p", "summary-budget", money(state.budget)));
  top.append(totalBox, budgetBox);

  const bar = el("div", "bar" + (over ? " over" : ""));
  const fill = el("span");
  fill.style.width = `${state.budget > 0 ? Math.min(total / state.budget, 1) * 100 : 100}%`;
  bar.append(fill);

  summary.append(
    top,
    bar,
    el("p", "status " + (over ? "over" : "ok"), checkBudget(total, state.budget)),
    // Say plainly what the total leaves out, so "within budget" isn't misread
    el("p", "hint", `This total covers places and meals only. Hotels and travel to ${state.city} aren't included.`)
  );

  if (over) {
    // Costs are per person, so compare them with each person's share of the budget
    const { remaining, cut } = optimize(items, state.budget / t);
    const box = el("div", "optimizer");
    if (!cut.length) {
      box.append(el("p", null, "Only meals and free places are left, so there's nothing sensible to cut. Try a bigger budget or fewer days."));
    } else {
      const newTotal = calculateTotal(remaining) * t;
      box.append(el("p", "optimizer-title", "To fit your budget, I'd cut:"));
      const list = el("ul");
      cut.forEach((item) => list.append(el("li", null, `Day ${item.day}: ${item.name} (${money(item.cost * t)}${t > 1 ? " for the group" : ""})`)));
      box.append(list);
      box.append(
        el(
          "p",
          "optimizer-result",
          newTotal <= state.budget
            ? `New total ${money(newTotal)}. That fits your budget!`
            : `New total ${money(newTotal)}, still over by ${money(newTotal - state.budget)}. Only meals are left to cut.`
        )
      );
      const apply = el("button", "btn btn-primary btn-small", "Apply these cuts");
      apply.type = "button";
      apply.addEventListener("click", () => {
        cut.forEach((item) => {
          const day = state.plan[item.day - 1];
          day.picks = day.picks.filter((name) => name !== item.name);
        });
        update();
      });
      box.append(apply);
    }
    summary.append(box);
  }
}

// ---------------------------------------------------------------------------
// Travel-agency style itinerary
// One plain object holds the whole itinerary, and it is drawn on the page
// and turned into copyable text from that same object, so the two match.
// ---------------------------------------------------------------------------

function durationText(days) {
  if (days === 1) return "1 Day (day trip)";
  const nights = days - 1;
  return `${nights} Night${nights === 1 ? "" : "s"} / ${days} Days`;
}

const namesOf = (items) => items.map((item) => item.name).join(", ");

function buildItinerary(items) {
  const city = state.city;
  const info = CITY_INFO[city] || { country: "", tips: [] };
  const t = state.travellers;
  const perPerson = calculateTotal(items);
  const total = perPerson * t;

  const days = state.plan.map((day, i) => {
    const isFirst = i === 0;
    const isLast = i === state.days - 1 && state.days > 1;
    const picks = items.filter((item) => item.day === i + 1);
    // Arrival and departure are said in the day's own sentences (intro, outro)
    const title = day.area;

    let intro;
    if (!picks.length) intro = `Day at leisure. Explore ${day.area} at your own pace.`;
    else if (isFirst) intro = `Arrive in ${city} and head to ${day.area}.`;
    else intro = `Spend the day in ${day.area}.`;

    return { title: `Day ${i + 1}: ${title}`, intro, places: picks, outro: isLast ? `Later, depart from ${city}.` : "" };
  });

  // Sightseeing first, then everything else, up to five highlights
  const highlights = items
    .slice()
    .sort((a, b) => (a.type === "sightseeing" ? 0 : 1) - (b.type === "sightseeing" ? 0 : 1))
    .slice(0, 5)
    .map((item) => item.name);

  const inclusions = [];
  const tickets = items.filter((item) => item.type === "sightseeing" && item.cost > 0);
  const meals = items.filter((item) => item.type === "food");
  const shopping = items.filter((item) => item.type === "shopping");
  const free = items.filter((item) => item.type !== "food" && item.cost === 0);
  if (tickets.length) inclusions.push(`Entry tickets: ${namesOf(tickets)}`);
  if (meals.length) inclusions.push(`Meals: ${namesOf(meals)}`);
  if (shopping.length) inclusions.push(`Shopping allowance: ${namesOf(shopping)}`);
  if (free.length) inclusions.push(`Free visits: ${namesOf(free)}`);

  const exclusions = [
    "Hotel stay",
    `Travel to and from ${city}`,
    "Local transport between places",
    "Personal expenses and anything not listed under inclusions",
  ];

  const notes = [
    "Prices are per-person estimates in US dollars and can change. Check them before you go.",
    "Opening days and times vary. Check each place before you visit.",
  ];
  if (info.ai) notes.push("Some descriptions, prices and tips were written by AI and may be wrong.");

  return {
    title: `${city} Tour Package`,
    place: info.country ? `${city}, ${info.country}` : city,
    duration: durationText(state.days),
    travellers: `${t} traveller${t === 1 ? "" : "s"}`,
    prepared: new Date().toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" }),
    highlights,
    days,
    inclusions,
    exclusions,
    perPerson,
    total,
    budgetLine: checkBudget(total, state.budget),
    tips: info.tips || [],
    notes,
    source: info.source || null, // { name, url } for cities from the travel guide
  };
}

function itineraryAsText(trip) {
  const lines = [
    trip.title.toUpperCase(),
    `${trip.place} | ${trip.duration} | ${trip.travellers}`,
    `Prepared on ${trip.prepared}`,
    "",
    "HIGHLIGHTS",
    ...trip.highlights.map((h) => `- ${h}`),
    "",
    "DAY-WISE ITINERARY",
  ];
  trip.days.forEach((day) => {
    lines.push("", day.title, day.intro);
    day.places.forEach((p) => lines.push(`- ${p.name}${p.about ? `: ${p.about}` : ""}`));
    if (day.outro) lines.push(day.outro);
  });
  lines.push("", "INCLUSIONS", ...trip.inclusions.map((x) => `- ${x}`));
  lines.push("", "EXCLUSIONS", ...trip.exclusions.map((x) => `- ${x}`));
  lines.push("", "COST OF PLACES AND MEALS", `Per person: ${money(trip.perPerson)}`, `Total for ${trip.travellers}: ${money(trip.total)}`, trip.budgetLine, "Hotels and travel are not included.");
  if (trip.tips.length) lines.push("", "GOOD TO KNOW", ...trip.tips.map((x) => `- ${x}`));
  lines.push("", "PLEASE NOTE", ...trip.notes.map((x) => `- ${x}`));
  if (trip.source) lines.push("", `Places, descriptions and tips: ${trip.source.name} (${trip.source.url})`);
  return lines.join("\n");
}

function listSection(title, entries, className) {
  const section = el("section", "it-section");
  section.append(el("h4", "it-heading", title));
  const list = el("ul", className);
  entries.forEach((entry) => list.append(el("li", null, entry)));
  section.append(list);
  return section;
}

function renderItinerary() {
  const items = tripItems();
  itineraryEl.hidden = !items.length;
  itineraryEl.replaceChildren();
  if (!items.length) return;

  const trip = buildItinerary(items);

  const header = el("header", "it-header");
  const titleWrap = el("div");
  titleWrap.append(el("h3", "it-title", trip.title));
  const facts = el("ul", "it-facts");
  [trip.place, trip.duration, trip.travellers].forEach((fact) => facts.append(el("li", null, fact)));
  titleWrap.append(facts, el("p", "it-prepared", `Prepared on ${trip.prepared}`));

  const actions = el("div", "it-actions no-print");
  const copy = el("button", "copy-btn", "Copy");
  copy.type = "button";
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(itineraryAsText(trip));
      copy.textContent = "Copied";
      track("itinerary-copied");
    } catch {
      copy.textContent = "Copy failed";
    }
    setTimeout(() => (copy.textContent = "Copy"), 1800);
  });
  const print = el("button", "copy-btn", "Print / Save PDF");
  print.type = "button";
  print.addEventListener("click", () => {
    track("itinerary-printed");
    window.print();
  });
  actions.append(copy, print);
  header.append(titleWrap, actions);
  itineraryEl.append(header);

  itineraryEl.append(listSection("Highlights", trip.highlights, "it-highlights"));

  const daySection = el("section", "it-section");
  daySection.append(el("h4", "it-heading", "Day-wise itinerary"));
  trip.days.forEach((day) => {
    const block = el("div", "it-day");
    block.append(el("h5", "it-day-title", day.title), el("p", "it-day-intro", day.intro));
    if (day.places.length) {
      const list = el("ul", "it-places");
      day.places.forEach((place) => {
        const li = el("li");
        li.append(el("strong", null, place.name));
        if (place.about) li.append(` ${place.about}`);
        list.append(li);
      });
      block.append(list);
    }
    if (day.outro) block.append(el("p", "it-day-intro", day.outro));
    daySection.append(block);
  });
  itineraryEl.append(daySection);

  const incEx = el("div", "it-columns");
  incEx.append(listSection("Inclusions", trip.inclusions, "it-list it-inc"), listSection("Exclusions", trip.exclusions, "it-list it-exc"));
  itineraryEl.append(incEx);

  const cost = el("section", "it-section it-cost");
  cost.append(el("h4", "it-heading", "Cost of places and meals"));
  const table = el("dl", "it-cost-table");
  [
    ["Per person", money(trip.perPerson)],
    [`Total for ${trip.travellers}`, money(trip.total)],
  ].forEach(([label, value]) => table.append(el("dt", null, label), el("dd", null, value)));
  cost.append(table, el("p", "it-budget-line", trip.budgetLine), el("p", "hint", "Hotels and travel are not included."));
  itineraryEl.append(cost);

  if (trip.tips.length) itineraryEl.append(listSection("Good to know", trip.tips, "it-list"));
  itineraryEl.append(listSection("Please note", trip.notes, "it-list it-notes"));

  if (trip.source) {
    const credit = el("p", "it-source", "Places, descriptions and tips: ");
    const link = el("a", null, trip.source.name);
    link.href = trip.source.url;
    link.target = "_blank";
    link.rel = "noopener";
    credit.append(link);
    itineraryEl.append(credit);
  }
}

// Globe and hero chips follow the chosen city
const globeChipList = document.getElementById("globe-chips");
let globeCity = null;

function syncGlobe() {
  // Searched cities get a chip under the globe too
  Object.keys(PLACES).forEach((city) => {
    if ([...globeChipList.children].some((chip) => chip.dataset.city === city)) return;
    const chip = el("button", null, city);
    chip.type = "button";
    chip.dataset.city = city;
    globeChipList.append(chip);
  });
  globeChipList.querySelectorAll("button").forEach((chip) => {
    const active = chip.dataset.city === state.city;
    chip.classList.toggle("active", active);
    chip.setAttribute("aria-pressed", String(active));
  });
  if (globeCity !== state.city && window.driftGlobe) window.driftGlobe.focus(state.city);
  globeCity = state.city;
}

function update() {
  if (state.mode === "budget") fits = recommendCities(state.budget, state.days);
  renderControls();
  renderDays();
  renderSummary();
  renderItinerary();
  renderAsk();
  syncGlobe();
}

// ---------------------------------------------------------------------------
// The AI features (shown only when the server has an AI key)
// ---------------------------------------------------------------------------

const aiPlan = document.getElementById("ai-plan");
const aiPlanGo = document.getElementById("ai-plan-go");
const aiPlanStatus = document.getElementById("ai-plan-status");
const askBox = document.getElementById("ask");
const askTitle = document.getElementById("ask-title");
const askInput = document.getElementById("ask-input");
const askGo = document.getElementById("ask-go");
const askAnswer = document.getElementById("ask-answer");
let aiOn = false;
let askCity = null;

function renderAsk() {
  askBox.hidden = !aiOn;
  askTitle.textContent = `Ask about ${state.city}`;
  if (askCity !== state.city) {
    askAnswer.textContent = "";   // a new place: clear the last answer
    askCity = state.city;
  }
}

function planSummary() {
  return state.plan
    .map((day, i) => `Day ${i + 1} in ${day.area}: ${day.picks.join(", ") || "nothing yet"}`)
    .join("; ");
}

async function planWithAI() {
  if (state.busy) return;
  const interests = [...document.querySelectorAll('input[name="interest"]:checked')].map((box) => box.value);
  aiPlanGo.disabled = true;
  setStatus(aiPlanStatus, `Planning ${dayText(state.days)} in ${state.city}… this can take up to 30 seconds.`);
  try {
    const data = await postJSON("/api/autoplan", {
      city: state.city,
      days: state.days,
      budget_per_person: Math.floor((state.budget / state.travellers) * 100) / 100,
      interests,
      areas: PLACES[state.city],
    });
    state.plan = data.days.map((day) => {
      const known = (PLACES[state.city][day.area] || []).map((p) => p.name);
      return { area: day.area, picks: day.places.filter((name) => known.includes(name)).slice(0, PLACES_PER_DAY) };
    });
    resizePlan();
    update();
    setStatus(aiPlanStatus, data.why ? `Done. ${data.why}` : "Done. Change any day you like.");
    track("ai-plan-made");
  } catch (err) {
    setStatus(aiPlanStatus, err.message, true);
  } finally {
    aiPlanGo.disabled = false;
  }
}

async function askAI() {
  const question = askInput.value.trim();
  if (question.length < 3 || askGo.disabled) return;
  askGo.disabled = true;
  askAnswer.classList.remove("error");
  askAnswer.textContent = "Thinking…";
  try {
    const info = CITY_INFO[state.city] || {};
    const data = await postJSON("/api/ask", { city: state.city, country: info.country || "", question, plan: planSummary() });
    askAnswer.textContent = data.answer;
    track("ai-question-asked");
  } catch (err) {
    askAnswer.textContent = err.message;
    askAnswer.classList.add("error");
  } finally {
    askGo.disabled = false;
  }
}

aiPlanGo.addEventListener("click", planWithAI);
askGo.addEventListener("click", askAI);
askInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    askAI();
  }
});

fetch("/api/status")
  .then((response) => response.json())
  .then((data) => {
    aiOn = Boolean(data.ai);
    aiPlan.hidden = !aiOn;
    renderAsk();
  })
  .catch(() => {});

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

modeInputs.forEach((input) =>
  input.addEventListener("change", () => {
    state.mode = input.value;
    update();
  })
);

async function searchCity() {
  const query = citySearch.value.trim();
  if (!query || state.busy) return;
  const city = await loadCity(query, cityStatus);
  if (!city) return;
  citySearch.value = "";
  chooseCity(city);
}

cityGo.addEventListener("click", searchCity);
citySearch.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    searchCity();
  }
});

cityPicks.addEventListener("click", (event) => {
  const pick = event.target.closest(".city-pick");
  if (pick) openPlace(pick.dataset.city, false);
});

recList.addEventListener("change", async (event) => {
  if (event.target.name !== "rec") return;
  const city = await loadCity(event.target.value, suggestStatus);
  if (city) chooseCity(city);
  else update(); // put the selection back on the current city
});

suggestBtn.addEventListener("click", async () => {
  if (state.busy) return;
  setBusy(true);
  setStatus(suggestStatus, "Finding cities that fit your budget…");
  try {
    const perPerson = Math.floor(state.budget / state.travellers);
    const data = await postJSON("/api/recommend", { budget: perPerson, days: state.days });
    state.suggestions = data.cities;
    track("budget-ideas-shown");
    setStatus(
      suggestStatus,
      data.cities.length ? `${data.cities.length} ideas added. Pick one to load its places.` : "None of the popular cities fit that budget. Try a bigger budget or fewer days, or search any city above."
    );
  } catch (err) {
    setStatus(suggestStatus, err.message, true);
  } finally {
    setBusy(false);
    update();
  }
});

daysInput.addEventListener("input", () => {
  const days = Number(daysInput.value);
  if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS) return;
  state.days = days;
  resizePlan();
  update();
});
daysInput.addEventListener("blur", () => (daysInput.value = state.days));

travellersInput.addEventListener("input", () => {
  const travellers = Number(travellersInput.value);
  if (!Number.isInteger(travellers) || travellers < 1 || travellers > 20) return;
  state.travellers = travellers;
  update();
});
travellersInput.addEventListener("blur", () => (travellersInput.value = state.travellers));

budgetInput.addEventListener("input", () => {
  const budget = Number(budgetInput.value);
  if (budgetInput.value === "" || !Number.isFinite(budget) || budget < 0) return;
  state.budget = budget;
  update();
});
budgetInput.addEventListener("blur", () => (budgetInput.value = state.budget));

// Re-rendering replaces the day cards, so put focus back where it was.
function refocus(selector) {
  const target = daysList.querySelector(selector);
  if (target) target.focus();
}

daysList.addEventListener("click", (event) => {
  const button = event.target.closest(".place");
  if (!button || button.disabled) return;
  const d = Number(button.dataset.day);
  const name = button.dataset.name;
  const day = state.plan[d];
  day.picks = day.picks.includes(name) ? day.picks.filter((n) => n !== name) : day.picks.concat(name);
  // The first place picked for a destination counts as a trip being planned
  if (!tripsCounted.has(state.city) && tripItems().length) {
    tripsCounted.add(state.city);
    track(`trip-planned: ${state.city}`);
  }
  update();
  refocus(`.place[data-day="${d}"][data-name="${CSS.escape(name)}"]`);
});

daysList.addEventListener("change", (event) => {
  if (!event.target.matches(".area-select")) return;
  const d = Number(event.target.dataset.day);
  state.plan[d] = { area: event.target.value, picks: [] };
  update();
  refocus(`.area-select[data-day="${d}"]`);
});

// Open a place in the planner, fetching its places first if needed
async function openPlace(name, scrollToPlanner) {
  if (state.busy) return;
  state.mode = "city";
  document.querySelector('input[name="mode"][value="city"]').checked = true;
  update();
  if (scrollToPlanner) document.getElementById("planner").scrollIntoView({ behavior: "smooth" });
  const city = findLoadedCity(name) || (await loadCity(name, cityStatus));
  if (city) chooseCity(city);
}

globeChipList.addEventListener("click", (event) => {
  const chip = event.target.closest("button");
  if (chip) openPlace(chip.dataset.city, true);
});

// "Browse every country": every country and its states, provinces or regions
const browseCountry = document.getElementById("browse-country");
const browseState = document.getElementById("browse-state");
const browseGo = document.getElementById("browse-go");
let countries = [];

fetch("/countries.json")
  .then((response) => response.json())
  .then((list) => {
    countries = list;
    list.forEach((country) => browseCountry.append(new Option(country.name, country.code)));
  })
  .catch(() => {
    browseCountry.options[0].textContent = "Country list unavailable";
  });

browseCountry.addEventListener("change", () => {
  const country = countries.find((c) => c.code === browseCountry.value);
  browseState.replaceChildren(new Option(country ? "Whole country" : "Choose a country first", ""));
  if (country) country.states.forEach((state) => browseState.append(new Option(state, state)));
  browseState.disabled = !country || !country.states.length;
  browseGo.disabled = !country;
});

browseGo.addEventListener("click", () => {
  const country = countries.find((c) => c.code === browseCountry.value);
  if (!country) return;
  openPlace(browseState.value ? `${browseState.value}, ${country.name}` : country.name, false);
});

resetPlan();
update();

// Mobile nav
const navToggle = document.querySelector(".nav-toggle");
const navLinks = document.getElementById("nav-links");

navToggle.addEventListener("click", () => {
  const open = navLinks.classList.toggle("open");
  navToggle.setAttribute("aria-expanded", String(open));
});

navLinks.addEventListener("click", (event) => {
  if (event.target.closest("a")) {
    navLinks.classList.remove("open");
    navToggle.setAttribute("aria-expanded", "false");
  }
});

// Scroll reveal
const revealEls = document.querySelectorAll(".reveal");
if ("IntersectionObserver" in window) {
  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add("in");
          observer.unobserve(entry.target);
        }
      });
    },
    { threshold: 0.12 }
  );
  revealEls.forEach((node) => observer.observe(node));
} else {
  revealEls.forEach((node) => node.classList.add("in"));
}

document.getElementById("year").textContent = new Date().getFullYear();
