/* =============================================================
   Flagstaff / McMurdo — config.js
   Everything you're likely to want to tweak lives here.
   ============================================================= */

'use strict';

const CONFIG = {
  trendHours: 24,             // trend line + range window, back from each site's latest observation
  fetchTimeoutSeconds: 15,    // give up on a request after this (it's retried on the next refresh)

  // Logo shown in the footer credit. Set to null to hide it.
  logoImage: 'img/MCM_bigger_better_trans.png',
};

// ─── The two sides (left, right) ─────────────────────────────
// source:      'nws' (NWS api.weather.gov), 'ssec' (SSEC Metobs API) or
//              'mcm' (MCM LTER logger proxy)
// fields:      where to find air temperature (°C), wind speed (m/s), wind
//              direction (° from) and incoming solar radiation (W/m²) in that source
// lat:         latitude, for the day length shown under solar radiation
// timeZone:    IANA zone for observation times; tzLabel overrides the zone's
//              own short name (e.g. the loggers' fixed "UTC+13")
// freshHours:  values older than this (from now) are shown as a dash
// refresh:     how often to ask for new data (see dueAt() in app.js)
const SITES = [
  {
    key: 'flagstaff',
    name: 'Flagstaff',
    place: 'Arizona, USA',
    detail: 'NWS station KFLG, Flagstaff Pulliam Airport',
    source: 'nws',
    url: 'https://api.weather.gov/stations/KFLG/observations',
    lat: 35.1440,               // for day length (not shown without a solar tile)
    timeZone: 'America/Phoenix',
    freshHours: 3,
    // Airport observations arrive about hourly; check every 10 minutes.
    refresh: { everyMinutes: 10 },
  },
  {
    key: 'boym',
    name: 'Lake Bonney',
    place: 'McMurdo Dry Valleys, Antarctica',
    detail: 'MCM LTER met station BOYM',
    source: 'mcm',
    url: 'https://mcm-proxy.uwcfl.workers.dev/met/boym',
    fields: { temp: 'air_temp_3m', wind: 'wind_spd_avg', dir: 'wind_direction', solar: 'sw_rad_in' },
    lat: -77.7146,              // for day length
    timeZone: 'Etc/GMT-13',     // fixed UTC+13 like the loggers (IANA sign is inverted)
    tzLabel: 'UTC+13',
    loggerUtcOffset: '+13:00',  // used only if a timestamp arrives without an offset
    freshHours: 12,
    // The logger uploads every 6 hours: don't ask again until 6 h 10 min after
    // the newest observation, then every 30 min until the upload arrives.
    refresh: { updateHours: 6, graceMinutes: 10, lateMinutes: 30, noDataHours: 1, errorMinutes: 10 },
  },
];

// ─── Tiles, top to bottom on each side ───────────────────────
// unit / alt = headline and secondary units. minSpan (headline units) is the
// smallest y-range a trend line draws, so sensor noise doesn't look like a trend.
// Both sides share one y-scale per tile so the lines can be compared directly.
// mark = dashed reference line on the trend (headline units), shown when in range.
const TILES = [
  // feelsLike: show the wind chill in a box under the reading.
  { id: 'temp', label: 'Air Temperature', unit: '°F', alt: '°C', digits: 1, minSpan: 4, mark: { value: 32, label: 'freezing' }, feelsLike: true },
  { id: 'wind', label: 'Wind Speed', unit: 'mph', alt: 'm/s', digits: 1, minSpan: 5 },
  // No solar radiation tile: the Flagstaff NWS station doesn't measure it.
];
