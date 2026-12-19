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

## AI features (optional)

With an NVIDIA API key (from build.nvidia.com), three extra features switch on:

- **Better places and prices:** the AI writes short descriptions where a place
  has none, improves rough price guesses (shown with "≈") and adds travel tips.
  Prices the travel guide states itself are never replaced.
- **Plan my days with AI:** pick your interests and the AI chooses an area and
  two places for each day, only from the real places the planner found.
- **Ask about a place:** short answers to travel questions about the destination.

It uses the Llama 3.3 70B model through NVIDIA's API. AI answers can be wrong,
and the website says so wherever they appear.

**On your computer:** run `start.bat` once. It makes a private file called
`.env`. Open it in Notepad, paste your key after `NVIDIA_API_KEY=`, save, and
start `start.bat` again. The black window then says "AI features: on".

**Online (Render):** never upload `.env`. Instead, in Render open your
**driftwise** service → **Environment** → **Add Environment Variable**, name it
`NVIDIA_API_KEY`, paste the key as the value and save. Render restarts the site
with the AI switched on.

To protect your credits, each visitor can make 20 AI requests an hour, and the
whole site 300 a day. Change these with the `AI_PER_VISITOR_PER_HOUR` and
`AI_PER_DAY_TOTAL` environment variables.

## Reviews

The **Reviews** page (`/reviews`) lets visitors leave a 1 to 5 star rating and a
short review. **Every review waits for your approval** before it appears, so
spam or rude posts never show under your name. There's also a hidden bot trap
and a limit of 3 reviews per visitor per hour.

Render wipes saved files whenever the site restarts, so online the reviews live
in a free **Supabase** database:

1. Make a free account at https://supabase.com and create a project (any name;
   pick the region closest to you).
2. Create the tables with the files in `supabase/migrations/`: open **SQL Editor**
   and run `0000` to `0006`, one at a time and in order. Each runs only once. Then
   run `supabase/tests/rls_two_users.sql`: it checks the security rules, and always
   ends with an error on purpose, which should say `RLS TESTS PASSED: 17 of 17`.
   (Don't use table commands from older versions of this README.)
3. Open **Project Settings → API Keys**. Copy the **Project URL** and a
   **secret key** (starts with `sb_secret_`). Never put the secret key in a page
   or on GitHub.
4. In Render: **driftwise → Environment**, add `SUPABASE_URL` (the project URL)
   and `SUPABASE_SECRET_KEY` (the secret key), and save.

**To approve a review:** in Supabase open **Table Editor → reviews**, tick the
`approved` box on the row and save. It shows on the site within a minute. To
remove spam, delete the row.

On your computer, without Supabase settings, reviews are saved in
`reviews.json`: change `"approved": false` to `true` to approve one.

Supabase pauses free projects after a week without activity. Point your uptime
checker (below) at `https://YOUR-SITE.onrender.com/api/reviews`, which also keeps
the database active.

## Accounts (sign in and saved trips)

Anyone can browse and fill in the trip form. When they press **Create my
trip**, Driftwise asks them to create a free account or sign in, then makes
the plan. Their trips are saved to their account, so they can open them on
any device. There's also a sign-in page at `/login`.

Passwords are never stored: only a scrambled hash (scrypt) that can check a
password but can't be turned back into one. The sign-in is a cookie that page
scripts can't read, and it lasts 30 days.

**On your computer** accounts are saved in `people.db` (a small SQLite file,
created automatically). **Online** they live in the same Supabase project as
the reviews, through Supabase Auth: see the next section.

> **Older version:** accounts used to be kept in a table called `people`, with
> passwords hashed by Driftwise. That code (`people.py`) is still what runs when
> `SUPABASE_PUBLISHABLE_KEY` isn't set, but the files in `supabase/migrations/`
> don't create its tables. Don't point it at a project made with them.

Also add **SECRET_KEY** in Render (**driftwise → Environment**) with any long
random text, if Render didn't make one from `render.yaml`. It signs the
sign-in cookie; changing it signs everyone out.

### Signing in with Supabase Auth and Google (not finished)

The new account system is in `auth.py` (signing in, also with Google, and "forgot
password") and `trips.py` (profiles, saved trips and favourites). It's **switched off** unless
`SUPABASE_PUBLISHABLE_KEY` is set, so leave that empty for now. So far it has only
been tested against a fake Supabase on one computer, never with the real service
or a real Google account. `docs/ACCOUNTS.md` lists what is done, what still needs
testing, and how to move the live site over safely.

| Table | What it keeps | Who can reach it |
|---|---|---|
| `profiles` | Name, picture, home currency. Made automatically for each new account | Only its owner |
| `trips` | Each saved trip, with a version number | Only its owner |
| `favorites` | The hearts in Explore | Only its owner |
| `trip_ai_runs` | A record of AI plans (not used yet) | Its owner, to read |
| `reviews`, `rate_events` | Reviews, and counts for the limits below | Only the server's secret key |

**The same trip on two devices:** every save says which version it started from. If
the trip changed on another device meanwhile, nothing is overwritten: both are kept,
and the second is called "... (conflicting copy)". A trip deleted on one device isn't
brought back by another; if that device had unsaved changes, they're kept as
"... (restored copy)".

The older accounts are for now only: without Supabase, Render keeps them in a file
that is wiped at every restart.

### Rate limits shared between servers

Sign-in, sign-up, reviews and the AI have limits ("at most 10 sign-in tries in
15 minutes", "300 AI answers a day"). Online they're counted in Supabase, so
they hold even when the host runs several copies of the site (Vercel does).
The table is `rate_events`, made by `supabase/migrations/0006_server_tables.sql`.

`who` is a scrambled code made from the visitor's IP address with
`SECRET_KEY`; the address itself is never stored, and rows older than two days
are deleted automatically. Without this table (or without Supabase) the limits
are counted in memory, as on your computer.

## How many people use it (visitor numbers)

The site counts visits with **GoatCounter**: free for personal sites, no ads, and
it stores totals rather than anything that identifies a person.

1. Sign up at https://www.goatcounter.com and choose a **code**, for example
   `driftwise`. Your dashboard is then `https://driftwise.goatcounter.com`.
2. In Render: **driftwise → Environment**, add `GOATCOUNTER_CODE` with your code
   (just `driftwise`, not the whole address) and save.

The dashboard shows **visitors per day, page views, where people came from**
(Instagram, WhatsApp, Reddit, Google…), countries, browsers and screen sizes.
It also counts what people **do**, under these names:

| Event | Counted when |
| --- | --- |
| `place-searched: Tokyo` | someone loads a place |
| `trip-planned: Tokyo` | someone picks their first place for a destination |
| `ai-plan-made` | "Plan my days with AI" works |
| `ai-question-asked` | someone asks the AI a question |
| `budget-ideas-shown` | someone uses "Suggest cities worldwide" |
| `itinerary-copied` / `itinerary-printed` | someone takes the plan with them |
| `review-sent` | someone sends a review |

Some ad blockers block GoatCounter, so the real numbers are a bit higher than it
shows. Render's **Metrics** tab shows raw requests too, but those include bots
and uptime checks, so use GoatCounter for people.

**Keep the site awake (and Supabase active):** make a free account at
https://uptimerobot.com, add an HTTP monitor for
`https://YOUR-SITE.onrender.com/api/reviews`, every 5 minutes. Exclude its visits
from GoatCounter automatically: they don't load the page, so they're never counted.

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

## Deploy on Vercel

Vercel runs `server.py` as a serverless Python function and serves the React
site's pictures, videos and code straight from its CDN. The settings are in
`vercel.json`.

The frontend build (`npm run build` in `frontend/`) is split in two:

- `public/`: the scripts, styles, photos, video, audio and data. Vercel's CDN
  serves this folder directly, without running Python.
- `site/index.html`: the page itself, which Flask serves (so it gets the
  visitor counter, a "check for a newer version" header and proper 404s).

Commit both folders after building, as before: Vercel doesn't need Node. On
your computer and on Render, Flask serves both folders.

On Vercel the disk is read-only, so:

- **Accounts and reviews need Supabase** (the tables above). Without it they show "not set up".
- **`SECRET_KEY` is required** for accounts; without it they're switched off.
- **Preview deployments don't use the database** unless two things are both
  true: `PREVIEW_DATABASE` is set to `on` for Preview, and `SUPABASE_URL` is the
  separate test project, `driftwise-preview`. Any other database is refused on
  previews, and the live site refuses the test project (see `hosting.py`).
- The place cache is kept in the temporary folder, so it's lost now and then
  (places are just looked up again).

Environment variables (Vercel → Project → Settings → Environment Variables):

| Variable | Production | Preview |
|---|---|---|
| `SECRET_KEY` | a long random text | a *different* long random text |
| `SUPABASE_URL`, `SUPABASE_SECRET_KEY` | yes (the live project) | only the `driftwise-preview` project's |
| `PREVIEW_DATABASE` | **no** | `on` to use the test database |
| `SUPABASE_PUBLISHABLE_KEY` | **not yet** | **not yet** (see `docs/ACCOUNTS.md`) |
| `NVIDIA_API_KEY` | optional | optional (uses your credits) |
| `GOATCOUNTER_CODE` | optional | no |

To check the backend before deploying: `python -m unittest discover -s tests -v`
(it simulates Vercel's read-only disk and a Supabase database; nothing is sent
anywhere). In `frontend/`, `npm test` checks the part that keeps trips and hearts in
step between devices, and `npm run test:ui` (after `npm run build`) tries the real pages
in an invisible Edge, Chrome or Brave.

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
| `ai.py` | The optional AI features (NVIDIA API). |
| `reviews.py` | Stores and checks reviews (Supabase online, `reviews.json` on your computer). |
| `people.py` | Accounts and each person's saved trips (Supabase online, `people.db` on your computer). |
| `auth.py` | The new sign-in with Supabase Auth and Google. Switched off for now: see `docs/ACCOUNTS.md`. |
| `trips.py` | Profiles and saved trips in the new tables (used with `auth.py`). |
| `supabase/` | The database's tables and security rules, and the test for them. |
| `hosting.py` | Where the site is running (your computer, Render or Vercel) and what that allows. |
| `limits.py` | Rate limits, shared through Supabase when it's set up. |
| `vercel.json` | Vercel settings (cache and security headers, the Flask function). |
| `public/`, `site/index.html` | The built React site (`npm run build` in `frontend/`): files for the CDN, and the page. |
| `tests/` | Backend tests: `python -m unittest discover -s tests -v`. |
| `website/reviews.html`, `website/reviews.js` | The reviews page. |
| `.env.example` | Template for your private `.env` file with the AI key. Never upload `.env`. |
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
