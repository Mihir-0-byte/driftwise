# Driftwise: Travel Planner

Plan a trip anywhere in the world, day by day, within your budget, and get a
travel-agency style itinerary you can print or share. It's completely free: no
account, no API key, nothing to pay. All prices are in US dollars.

There are two versions:

- **The website** (`server.py` + the `website` folder): a 3D globe, search for any
  place, a browser of every country and state, a day-by-day planner, a budget
  optimizer and a printable itinerary.
- **The terminal planner** (`planner.py`): the original Python version, using the
  places in `data.py`.

## What it does

- **Anywhere on Earth:** type any city, town or village, or pick from **all 249
  countries and their 3,581 states, provinces and regions** (the official ISO
  lists). The planner finds the areas, sights, activities and places to eat,
  each with a cost in dollars and a type (food, shopping or sightseeing). Big
  places get up to 9 areas and over 100 places.
- **Two ways to plan:** pick a destination, or enter only your budget and get
  ideas from 50 popular destinations around the world that fit.
- **Day by day:** choose an area for each day, then up to 2 places in it. A place
  can't be added to two different days.
- **Budget check:** the total updates as you plan. Costs are per person, and the
  budget is for the whole group.
- **Budget optimizer:** if you go over, it suggests the smallest cut that gets you
  back within budget. It never cuts meals or free places.
- **Itinerary:** "2 Nights / 3 Days", highlights, a day-wise plan with arrival and
  departure, inclusions and exclusions, the package cost per person and for the
  group, and travel tips. You can copy it or save it as a PDF.

Hotels and travel to the destination are not included.

## Run it on your computer

1. **Install Python 3.10 or newer** from https://www.python.org/downloads/.
   During installation, tick "Add Python to PATH".
2. Double-click **`start.bat`**. It installs what it needs (just Flask), starts
   the server and opens http://localhost:5000 in your browser. Keep the black
   window open while you use the site. Close it to stop.

Or, from a terminal in this folder:

```
pip install -r requirements.txt
python server.py
```

Then open http://localhost:5000. Opening `website/index.html` directly will not
work, because the page gets its data from the server. You need an internet
connection to look up new places.

## Put it online (free)

This makes the website available to anyone at an address like
`https://driftwise.onrender.com`. It uses two free services. You need to create
the accounts yourself.

1. **Make a GitHub account** at https://github.com/signup (GitHub stores the code).
2. **Create a repository:** click **+** (top right) → **New repository**. Name it
   `driftwise`, choose **Public**, and click **Create repository**.
3. **Upload the files:** on the new repository page, click **uploading an
   existing file**. Drag in these from the `driftwise` folder:
   `data.py`, `guide.py`, `planner.py`, `server.py`, `requirements.txt`,
   `render.yaml`, `README.md`, `start.bat`, and the **`website`** and **`tools`**
   folders. Don't upload `city_cache.json`, `__pycache__` or `.claude`.
   Then click **Commit changes**.
4. **Make a Render account** at https://render.com and choose **Sign in with
   GitHub**.
5. In Render, click **New +** → **Blueprint**, pick your `driftwise` repository
   and click **Apply**. Render reads `render.yaml` and builds the site. That takes
   about 3 to 5 minutes.
6. Open the address Render shows (ending in `.onrender.com`). That's your site.
   Share it with anyone.

Good to know about the free plan: the site goes to sleep after about 15 minutes
with no visitors, and the next visit takes up to a minute to wake it. Saved
search results are cleared whenever it restarts. To update the site later,
upload the changed files to GitHub again and Render rebuilds it automatically.

## Run the terminal planner

```
python planner.py
```

## Add your own places

Edit **`data.py`**. Both the website and the terminal planner read it, and its
cities are used instead of the travel guide.

- Add places under a city and area, with a `name`, a `cost` in US dollars and a
  `type` (`"food"`, `"shopping"` or `"sightseeing"`). You can also add an
  `"about"` sentence, which shows up in the website's itinerary.
- For a new city, also add it to `city_info` in `data.py`, and its map position
  to `CITY_COORDS` in `website/globe.js` so it gets a pin on the globe.

Restart the server after editing `data.py`.

## Where the information comes from

- **Cities, states and countries** use [Wikivoyage](https://en.wikivoyage.org),
  the free travel guide written by volunteers: its sights, activities, places to
  eat and shop, descriptions and tips. Big cities use its districts as the
  areas; states and countries use their main cities.
- **"More to see nearby"** adds notable places within 10 km from Wikipedia's
  nearby search (temples, forts, waterfalls, lakes, museums, treks…).
- **Small towns and villages** without a Wikivoyage guide are built from
  Wikipedia's nearby places plus attractions, viewpoints, waterfalls, temples,
  churches, parks and restaurants from [OpenStreetMap](https://www.openstreetmap.org).
  OpenStreetMap is also used to find any place by name and its country.
- **The country and state list** (`website/countries.json`) is the official ISO
  3166 list, made with `tools/build_countries.py`.
- **Prices:** when the guide gives a price, it's converted to US dollars using
  rough exchange rates in `guide.py`. Otherwise the cost is estimated from the
  type of place and how expensive the country is. Shopping always uses the
  estimate. These are guides, not exact prices, so check before you go.

Wikivoyage and Wikipedia text is shared under the
[CC BY-SA](https://creativecommons.org/licenses/by-sa/4.0/) licence, and map data is
© OpenStreetMap contributors, so the website credits them.

A new place takes about 5 to 30 seconds to look up the first time (OpenStreetMap
allows one request per second). It's then saved in `city_cache.json`, so looking
it up again is instant. Delete that file to get fresh results. The free travel
guide limits how fast it can be used: after many lookups in a few minutes it may
say it's busy, and waiting a minute fixes it.

## Project files

| File | What it is |
| --- | --- |
| `data.py` | Your places. Edit this to add cities and places. |
| `planner.py` | The terminal version of the planner. |
| `server.py` | Runs the website. |
| `guide.py` | Finds places anywhere (Wikivoyage, Wikipedia, OpenStreetMap) and converts prices to dollars. |
| `website/index.html` | The web page. |
| `website/styles.css` | How the page looks. |
| `website/script.js` | The planner, budget optimizer and itinerary. |
| `website/globe.js` | The 3D globe. |
| `website/countries.json` | Every country with its states, provinces and regions. |
| `tools/build_countries.py` | Remakes `countries.json` (needs `pip install pycountry`). |
| `start.bat` | Double-click to run the website on your computer. |
| `requirements.txt` | The Python packages the website needs. |
| `render.yaml` | Settings for running the website online on Render. |
| `city_cache.json` | Saved search results (created automatically). |
