# planner.py
# AI Travel Planner - terminal version
#
# Two ways to use it:
#   1. "I know where I'm going"  -> pick a city, then plan each day
#   2. "I only know my budget"   -> the planner recommends cities that fit
#                                   the budget, then you plan each day
#
# After the plan is built, the budget optimizer checks the total. If the trip
# is over budget, it suggests which NON-food items to cut so it fits.
#
# Run it with:  python planner.py

from data import places   # the dataset: city -> area -> list of places

# How many places we assume (and ask for) per day. It is used both when the
# user plans a day and when we estimate a trip cost, so the two always agree.
PLACES_PER_DAY = 2


# ---------------------------------------------------------------------------
# 1. BUDGET FUNCTIONS
# ---------------------------------------------------------------------------

def money(amount):
    """Show dollars nicely: 12 -> "$12", 0.3 -> "$0.30"."""
    amount = round(amount, 2)
    if amount == int(amount):
        return f"${int(amount)}"
    return f"${amount:.2f}"


def calculate_total(trip):
    """Add up the cost of every item in the trip."""
    total = 0
    for item in trip:
        total = total + item["cost"]
    return round(total, 2)   # round away tiny errors like 18.299999999


def check_budget(total, budget):
    """Return a message saying whether the total fits the budget."""
    if total <= budget:
        return f"Within budget! You have {money(budget - total)} left."
    else:
        return f"Over budget by {money(total - budget)}."


# ---------------------------------------------------------------------------
# 2. OPTIMIZER (the part that "reasons" about tradeoffs)
# ---------------------------------------------------------------------------

def choose_cut(trip, gap):
    """Pick the next item to cut when the trip is `gap` dollars over budget.
    Returns None if nothing sensible is left to cut.

    Rules:
    - Never cut meals (food).
    - Never cut free items: removing them saves nothing.
    - If one item costs at least the gap, cut the CHEAPEST such item, so being
      $1 over doesn't cost you a $12 activity.
    - Otherwise cut the most expensive item, and look again next time."""
    cuttable = []
    for item in trip:
        if item["type"] != "food" and item["cost"] > 0:
            cuttable.append(item)
    if not cuttable:
        return None

    # Items that would close the whole gap on their own
    closes_gap = []
    for item in cuttable:
        if item["cost"] >= gap:
            closes_gap.append(item)

    if closes_gap:
        cheapest = closes_gap[0]
        for item in closes_gap:
            if item["cost"] < cheapest["cost"]:
                cheapest = item
        return cheapest

    priciest = cuttable[0]
    for item in cuttable:
        if item["cost"] > priciest["cost"]:
            priciest = item
    return priciest


def optimize(trip, budget):
    """Keep cutting items until the trip fits the budget.
    Returns two lists: what is left, and what was cut."""
    remaining = trip.copy()      # work on a copy so the original trip is safe
    cut = []
    while calculate_total(remaining) > budget:
        # Round to cents: computers store 18.30 - 18 as 0.3000000000000007,
        # which would make a $0.30 item look too small to close the gap
        gap = round(calculate_total(remaining) - budget, 2)
        item = choose_cut(remaining, gap)
        if item is None:         # only meals and free items left
            break                # without this, the loop would never end
        remaining.remove(item)
        cut.append(item)
    return remaining, cut


# ---------------------------------------------------------------------------
# 3. RECOMMENDATION FUNCTIONS (budget-only mode)
# ---------------------------------------------------------------------------

def estimate_trip_cost(city, days):
    """Rough cost of a trip: the average price of a place in this city,
    times places per day, times number of days.

    It is only an estimate. It leaves out hotels and travel because the
    dataset does not contain them yet."""
    all_costs = []
    for area in places[city]:
        for place in places[city][area]:
            all_costs.append(place["cost"])
    average = sum(all_costs) / len(all_costs)
    return average * PLACES_PER_DAY * days


def get_cost(pair):
    """Helper for sorting: a pair is (city, cost), so the cost is item 1."""
    return pair[1]


def recommend_cities(budget, days):
    """Return a list of (city, estimated_cost) for every city whose
    estimate fits inside the budget, cheapest first."""
    fits = []
    for city in places:
        cost = estimate_trip_cost(city, days)
        if cost <= budget:
            fits.append((city, cost))
    fits.sort(key=get_cost)   # sort the list by each pair's estimated cost
    return fits


# ---------------------------------------------------------------------------
# 4. INPUT HELPERS (so typing a wrong value does not crash the program)
# ---------------------------------------------------------------------------

def ask_whole_number(prompt, minimum=1):
    """Keep asking until the user types a whole number >= minimum."""
    while True:
        text = input(prompt).strip()
        if text.isdigit() and int(text) >= minimum:
            return int(text)
        print(f"  Please type a whole number, {minimum} or more.")


def choose_index(prompt, labels):
    """Show a numbered menu of labels. Return the 0-based position of the
    one the user picked."""
    for number, label in enumerate(labels, start=1):
        print(f"{number}. {label}")
    while True:
        choice = ask_whole_number(prompt)
        if choice <= len(labels):
            return choice - 1            # menu starts at 1, lists start at 0
        print(f"  Please pick a number from 1 to {len(labels)}.")


# ---------------------------------------------------------------------------
# 5. BUILDING THE TRIP
# ---------------------------------------------------------------------------

def plan_trip(city, days):
    """For each day: pick an area, then pick places in that area.
    Returns the trip as a list of dictionaries."""
    trip = []
    for day in range(1, days + 1):
        print(f"\n--- Day {day} in {city}: pick an area ---")
        areas = list(places[city])
        area = areas[choose_index("Area number: ", areas)]

        # Leave out places already picked on an earlier day, so nothing
        # ends up in the trip twice.
        already_picked = []
        for item in trip:
            already_picked.append(item["name"])
        available = []
        for place in places[city][area]:
            if place["name"] not in already_picked:
                available.append(place)

        if not available:
            print(f"You've already picked every place in {area}. Day {day} is a free day.")
            continue

        how_many = min(PLACES_PER_DAY, len(available))
        for _ in range(how_many):
            print(f"\nPlaces in {area}:")
            labels = []
            for place in available:
                labels.append(f"{place['name']} ({money(place['cost'])}, {place['type']})")
            index = choose_index("Place number: ", labels)
            chosen = available.pop(index)   # pop removes it so it can't be picked twice today
            entry = chosen.copy()           # copy so we never change the dataset itself
            entry["day"] = day              # remember which day it belongs to
            trip.append(entry)
    return trip


def show_trip(city, trip):
    """Print the whole itinerary."""
    print(f"\nYour {city} trip:")
    for item in trip:
        print(f"Day {item['day']}: {item['name']} ({item['type']}) - {money(item['cost'])}")


def show_optimizer_result(trip, budget):
    """Run the optimizer and print what it would cut."""
    remaining, cut = optimize(trip, budget)
    if not cut:
        print("\nOnly meals and free places are left, so there's nothing sensible to cut.")
        return
    print("\nTo fit your budget, I'd cut:")
    for item in cut:
        print(f"- Day {item['day']}: {item['name']} ({money(item['cost'])})")
    new_total = calculate_total(remaining)
    print(f"New total: {money(new_total)}")
    if new_total <= budget:
        print("That fits your budget!")
    else:
        print(f"Still over by {money(new_total - budget)}. Only meals and free places are left.")


# ---------------------------------------------------------------------------
# 6. MAIN PROGRAM
# ---------------------------------------------------------------------------

def main():
    print("=== AI Travel Planner ===\n")
    modes = ["I know where I'm going", "I only know my budget"]
    mode = choose_index("Mode: ", modes)
    cities = list(places)

    if mode == 0:
        # Mode 1: the user already has a destination
        print("\nPick a destination:")
        city = cities[choose_index("City number: ", cities)]
        days = ask_whole_number("How many days? ")
        budget = ask_whole_number("What's your total budget in $? ")
    else:
        # Mode 2: the user only has a budget, so we recommend cities
        budget = ask_whole_number("What's your total budget in $? ")
        days = ask_whole_number("How many days? ")
        fits = recommend_cities(budget, days)
        if not fits:
            print("\nSorry, none of my cities fit that budget yet. Try a bigger "
                  "budget or fewer days.")
            return
        print("\nCities that fit your budget (rough estimates):")
        labels = []
        for city_name, cost in fits:
            labels.append(f"{city_name} (about {money(round(cost))})")
        city = fits[choose_index("City number: ", labels)][0]

    # From here on, both modes work the same way
    trip = plan_trip(city, days)
    show_trip(city, trip)

    total = calculate_total(trip)
    print(f"\nTotal cost: {money(total)}")
    print(check_budget(total, budget))

    if total > budget:
        show_optimizer_result(trip, budget)


# This line means: only run main() when this file is run directly, not when
# another file imports it. It is a standard Python habit.
if __name__ == "__main__":
    main()
