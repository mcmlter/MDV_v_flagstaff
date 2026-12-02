# Flagstaff / McMurdo

A live side-by-side weather comparison: **Flagstaff, Arizona** on the left and
**Lake Bonney** in Antarctica's McMurdo Dry Valleys on the right. Each side shows
air temperature (with wind chill) and wind speed, each with a 24-hour trend line,
and a line
across the top says how much colder (or warmer) it feels at Lake Bonney right now.

The page works on phones, desktops and large lobby displays, and can be embedded
in WordPress via an iframe (it reports its height to the parent page).

> **Provisional data.** The Lake Bonney readings are near-real-time values straight
> from the field logger. They have not been quality-controlled and may contain
> sensor errors or gaps. For research use, please use the published,
> quality-controlled datasets from the
> [MCM LTER data catalog](https://mcm.lternet.edu/data/) instead.

## Data sources

| Side | Station | Source | Updates |
|---|---|---|---|
| Flagstaff | NWS station KFLG, Flagstaff Pulliam Airport | [NWS API](https://www.weather.gov/documentation/services-web-api) (`api.weather.gov/stations/KFLG/observations`), about hourly observations | Fetched every 10 minutes |
| Lake Bonney | MCM LTER met station BOYM (3 m height) | MCM logger proxy (`mcm-proxy.uwcfl.workers.dev`) | Logger uploads every 6 hours; fetched 6 h 10 min after the newest observation, then every 30 min until it arrives |

Because the Antarctic logger only uploads every 6 hours, **Lake Bonney's latest
reading can be up to ~6 hours old**. Each side shows its own "As of" time and how
long ago that was, in that station's local time (Flagstaff: Arizona time, MST
all year; Lake Bonney: UTC+13, the time the loggers keep year-round). Values older
than 3 hours (Flagstaff)
or 12 hours (Lake Bonney) are shown as a dash.

## Reading the display

- **Units** are °F and mph, with °C and m/s underneath.
- **Colours:** whichever side feels warmer (by wind chill) is NAU True Blue and
  the colder side glacier teal; within 1 °F, Flagstaff is NAU blue and Lake Bonney teal.
- **Trend lines** cover the 24 hours up to each station's latest reading. Both sides
  of a row share one y-scale, so the lines can be compared directly.
  The temperature graphs have a dashed line at freezing (32 °F) whenever it falls
  within the graph's range.
- **Wind direction** is the compass point the wind blows *from*; the arrow points
  the way it's blowing.
- **Wind chill** uses the US NWS / Environment Canada (2001) formula. It only
  applies at or below 50 °F (10 °C) with wind above 3 mph (4.8 km/h); otherwise it
  equals the air temperature. It's shown as "Feels like" in a solid box under the
  air temperature, in that side's colour. The formula
  assumes wind measured at 10 m; Lake Bonney's anemometer is at 3 m, so its wind
  chill is slightly milder than a standard one would be.
- **Outlines** beside each name show Arizona and Antarctica, with a dot at the
  station (US Census and Natural Earth boundaries, simplified).
- **The comparison line** at the top uses wind chill ("feels like") from each
  side's latest reading.

## Running it locally

    python3 -m http.server 8000

Then open <http://localhost:8000/>. Flagstaff's data loads from anywhere, but the MCM
proxy only answers pages served from `https://mcmlter.github.io`, so locally Lake
Bonney will show "Couldn't load data". Add `?demo` to the URL for synthetic data
on both sides.

## Changing things

Everything adjustable is in `config.js`: the two stations (to switch the Antarctic
side to another MCM met station, change `url` to `…/met/<code>` and the names),
refresh timing, freshness limits, the trend window and units' minimum chart
range. The solar radiation tile is turned off because KFLG doesn't measure it.
To set this up for a different city, see below.

| File | What it is |
|---|---|
| `index.html` | Page shell, header and footer credits |
| `config.js` | Stations and settings |
| `app.js` | Fetching, wind chill, day length, rendering |
| `outlines.js` | Arizona and Antarctica outline shapes |
| `style.css` | Layout and styling |
| `img/` | MCM LTER logo and app icons |

## Setting it up for another location

This repo is the Flagstaff version of
[MDV_v_Madison](https://github.com/mcmlter/MDV_v_Madison). To make another one
(say, "Boulder / McMurdo"), copy or fork this repo and work through the steps
below. Only the left-hand side changes; Lake Bonney stays as it is.

### 1. Make the repo and its page

Create the new repo under `mcmlter` (for example `mcmlter/MDV_v_Boulder`) and
turn on GitHub Pages for it (Settings → Pages → deploy from the `main` branch).
It must be served from `https://mcmlter.github.io/...`: the MCM logger proxy
only answers pages on that origin, so on any other host Lake Bonney shows
"Couldn't load data".

### 2. Find a weather station

**US locations:** use the National Weather Service API, which is free, needs no
key and works straight from the browser. To find the nearest station's code,
open this in a browser (latitude, longitude to 4 decimals):

    https://api.weather.gov/points/40.0150,-105.2705/stations

The first entry in `features` is usually the nearest station; its
`stationIdentifier` (e.g. `KBDU`) is the code you need. Check it has recent
data at:

    https://api.weather.gov/stations/KBDU/observations/latest

Airport (K…) stations report temperature and wind reliably but have no solar
radiation.

**Outside the US:** NWS only covers the US. You'll need another source with an
open, browser-accessible (CORS-enabled) API, and a loader for it in `app.js`:
copy `loadNws()` as a starting point. It must return rows of
`{ time, temp (°C), wind (m/s), dir (° from), solar (W/m² or null) }`. Then add
the new `source` name to the `site.source === …` line in `fetchSite()`.

### 3. Edit `config.js`

Replace the first entry in `SITES`:

| Field | What to put |
|---|---|
| `key` | Short lowercase id, e.g. `'boulder'`; must match the key in `outlines.js` |
| `name`, `place`, `detail` | Heading, region line and station line shown on the page |
| `source` | `'nws'` for the NWS API |
| `url` | `https://api.weather.gov/stations/<CODE>/observations` |
| `lat` | Station latitude (used for day length) |
| `timeZone` | IANA zone, e.g. `'America/Denver'`; `'America/Phoenix'` for Arizona, which has no daylight saving time |
| `freshHours` | Older readings show as a dash. 3 works for hourly airport reports |
| `refresh` | `{ everyMinutes: 10 }` for NWS |

**Solar radiation:** the tile is turned off because KFLG doesn't measure it. If
your source has solar radiation, put this line back into `TILES` and set
`solar` in your loader:

    { id: 'solar', label: 'Solar Radiation', unit: 'W/m²', digits: 0, minSpan: 50, dayLength: true },

### 4. Replace the outline

`outlines.js` holds one simplified outline per side, keyed by the site `key`,
in a box at most 100 units on a side, with `dot` at the station. To make a
state outline, run this with Python 3 (no extra packages). Change `STATE`,
`LAT`, `LON` and `KEY`:

```python
import json, math, urllib.request
STATE, LAT, LON, KEY = 'Colorado', 40.0150, -105.2705, 'boulder'
url = 'https://raw.githubusercontent.com/PublicaMundi/MappingAPI/master/data/geojson/us-states.json'
geo = json.load(urllib.request.urlopen(url))
g = next(f for f in geo['features'] if f['properties']['name'] == STATE)['geometry']
rings = [g['coordinates'][0]] if g['type'] == 'Polygon' else [p[0] for p in g['coordinates']]
pts = [p for r in rings for p in r]
k = math.cos(math.radians((max(p[1] for p in pts) + min(p[1] for p in pts)) / 2))  # equirectangular
x0 = min(p[0] for p in pts) * k; y0 = -max(p[1] for p in pts)
s = 100 / max(max(p[0] for p in pts) * k - x0, -min(p[1] for p in pts) - y0)
xy = lambda lon, lat: ((lon * k - x0) * s, (-lat - y0) * s)
d = ''.join('M' + 'L'.join('%.1f,%.1f' % xy(*p) for p in r[:-1]) + 'Z' for r in rings)
w, h = xy(max(p[0] for p in pts), min(p[1] for p in pts))
print(f"  {KEY}: {{ w: {w:.1f}, h: {h:.1f}, dot: [%.1f, %.1f],\n    d: '{d}' }}," % xy(LON, LAT))
```

Paste the output over the `flagstaff:` entry in `outlines.js`. States made of
several pieces (Michigan, Hawaii) get all of them.

### 5. Colours

The side colours are at the top of `style.css`. `--red` and `--red-line` are
the warmer side (here NAU True Blue), and `--blue` and `--blue-line` are the
colder side (glacier teal, normally Lake Bonney). The variable names come from
the Madison version and were kept. Use a dark colour for `--red` and `--blue`,
because the "Feels like" box puts white text on it, and a lighter shade of the
same colour for the `-line` version (the trend line). Make sure the two sides
are easy to tell apart.

### 6. Text

- `index.html`: `<title>`, the `apple-mobile-web-app-title`, the description,
  the `<h1>` and the data credit in the footer.
- `manifest.webmanifest`: `name`, `short_name` (keep it to about 12
  characters) and `description`.
- The file-header comments (`Flagstaff / McMurdo — app.js` and so on) and the
  `[flagstaff-mcmurdo]` console tag in `app.js` are optional.
- This README.

### 7. Test

Run it locally (see above) with `?demo` to check the layout, then without it
to check the new station loads (Lake Bonney will only load once the page is on
`mcmlter.github.io`). The browser console shows any loading errors. After
pushing, check the GitHub Pages URL with both sides live.

Forked from [MDV_v_Madison](https://github.com/mcmlter/MDV_v_Madison).
