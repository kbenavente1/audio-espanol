// Incremental sync: scans each country's streaming catalogs (most popular first),
// keeps only titles whose audio tracks include Spanish, and stores them in
// data/store.json. Each run spends at most MAX_REQUESTS API calls and resumes
// where the previous run stopped, so a small free quota covers a large catalog
// over a few days. Titles that lose their Spanish audio (or disappear) are removed.

import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { spanishAudio } from './spanish.js';

const DAY = 86_400_000;
const sleep = ms => new Promise(r => setTimeout(r, ms));

function apiBase() {
  if (config.baseUrl) return config.baseUrl.replace(/\/$/, '');
  return config.keySource === 'rapidapi'
    ? 'https://streaming-availability.p.rapidapi.com'
    : 'https://api.movieofthenight.com/v4';
}

function apiHeaders() {
  return config.keySource === 'rapidapi'
    ? { 'X-RapidAPI-Key': config.apiKey, 'X-RapidAPI-Host': 'streaming-availability.p.rapidapi.com' }
    : { 'X-API-Key': config.apiKey };
}

export function loadStore(file = config.storePath) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return { version: 1, jobs: {}, items: {}, lastRun: null };
  }
}

export function saveStore(store, file = config.storePath) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(store, null, 1));
}

let outputLanguage = process.env.OUTPUT_LANGUAGE || 'es';

async function searchPage(country, showType, cursor) {
  const params = new URLSearchParams({
    country,
    show_type: showType,
    order_by: config.orderBy,
    series_granularity: 'show',
    output_language: outputLanguage,
  });
  if (config.catalogs.length) params.set('catalogs', config.catalogs.join(','));
  if (cursor) params.set('cursor', cursor);

  const res = await fetch(`${apiBase()}/shows/search/filters?${params}`, { headers: apiHeaders() });
  if (res.status === 400 && outputLanguage !== 'en') {
    console.warn(`output_language=${outputLanguage} rejected; falling back to en`);
    outputLanguage = 'en';
    return searchPage(country, showType, cursor);
  }
  if (res.status === 429) {
    const err = new Error('Rate limit / quota reached (429)');
    err.quota = true;
    throw err;
  }
  if (!res.ok) throw new Error(`API ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return res.json();
}

function yearInfo(show) {
  if (show.showType === 'series') {
    const first = show.firstAirYear;
    if (!first) return '';
    const last = show.lastAirYear;
    return last && last !== first ? `${first}-${last}` : `${first}-`;
  }
  return show.releaseYear ? String(show.releaseYear) : '';
}

const img = (set, key, sizes) => {
  const group = set && set[key];
  if (!group) return undefined;
  for (const s of sizes) if (group[s]) return group[s];
  return undefined;
};

export function applyShow(store, show, country, rank, now) {
  const id = show.imdbId;
  if (!id || !/^tt\d+$/.test(id)) return 'skipped'; // Nuvio/Cinemeta + stream addons key on IMDb ids
  const type = show.showType === 'series' ? 'series' : 'movie';
  const audio = spanishAudio(show, country, config.optionTypes);
  const existing = store.items[id];

  if (!audio) {
    // Actively confirmed: no Spanish audio in this country right now.
    if (existing && existing.byCountry[country]) {
      delete existing.byCountry[country];
      if (!Object.keys(existing.byCountry).length) delete store.items[id];
      return 'removed';
    }
    return 'no-spanish';
  }

  const item = existing || { id, type, firstSeen: now, byCountry: {} };
  Object.assign(item, {
    type,
    name: show.title,
    originalName: show.originalTitle,
    releaseInfo: yearInfo(show),
    description: show.overview || '',
    genres: (show.genres || []).map(g => g.name).filter(Boolean),
    rating: typeof show.rating === 'number' ? show.rating : undefined,
    runtime: show.runtime,
    cast: (show.cast || []).slice(0, 5),
    poster: img(show.imageSet, 'verticalPoster', ['w480', 'w360', 'w600', 'w240', 'w720']) || item.poster,
    background: img(show.imageSet, 'horizontalBackdrop', ['w1080', 'w720', 'w1440']) || item.background,
  });
  item.byCountry[country] = { variants: audio.variants, services: audio.services, rank, seen: now };
  store.items[id] = item;
  return existing ? 'updated' : 'added';
}

// Drops source entries not re-confirmed within TTL_DAYS. Each source only
// expires its own keys, and only after a run where that source worked, so an
// outage can never empty the catalog.
export function expire(store, now, isOwnKey = () => true) {
  let dropped = 0;
  for (const [id, item] of Object.entries(store.items)) {
    for (const [c, info] of Object.entries(item.byCountry)) {
      if (!isOwnKey(c)) continue;
      if (now - info.seen > config.ttlDays * DAY) delete item.byCountry[c];
    }
    if (!Object.keys(item.byCountry).length) {
      delete store.items[id];
      dropped++;
    }
  }
  return dropped;
}

export async function sync() {
  if (!config.apiKey && !config.baseUrl) {
    console.warn('SA_API_KEY not set — skipping the Streaming Availability source.');
    return loadStore();
  }
  const store = loadStore();
  const now = Date.now();
  const stats = { requests: 0, added: 0, updated: 0, removed: 0, 'no-spanish': 0, skipped: 0 };

  const jobKeys = [];
  for (const c of config.countries) for (const t of ['movie', 'series']) jobKeys.push(`${c}:${t}`);
  for (const k of jobKeys) store.jobs[k] ||= { cursor: null, page: 0, cycles: 0 };

  // Round-robin one page per job until the request budget is spent.
  let active = [...jobKeys];
  let failed = false;
  try {
    while (active.length && stats.requests < config.maxRequests) {
      for (const key of [...active]) {
        if (stats.requests >= config.maxRequests) break;
        const [country, showType] = key.split(':');
        const job = store.jobs[key];
        const data = await searchPage(country, showType, job.cursor);
        stats.requests++;

        (data.shows || []).forEach((show, i) => {
          stats[applyShow(store, show, country, job.page * 20 + i, now)]++;
        });

        job.page++;
        if (data.hasMore && data.nextCursor && job.page < config.maxPagesPerCycle) {
          job.cursor = data.nextCursor;
        } else {
          // Reached the end (or the cycle cap): next run starts again from the top.
          job.cursor = null;
          job.page = 0;
          job.cycles++;
          active = active.filter(k => k !== key);
        }
        await sleep(config.delayMs);
      }
    }
  } catch (err) {
    // Never fatal: keep what we have and let the build publish it.
    if (!err.quota) failed = true;
    console.log(`::warning::Streaming Availability source: ${err.message} — keeping existing entries.`);
  }

  // Only expire when the source actually worked this run.
  const expired = failed || stats.requests === 0 ? 0 : expire(store, now, k => k !== 'provider');
  store.health ||= {};
  store.health.availability = { ok: !failed, at: new Date(now).toISOString(), requests: stats.requests };
  store.lastRun = new Date(now).toISOString();
  saveStore(store);

  const counts = Object.values(store.items).reduce((a, it) => ((a[it.type] = (a[it.type] || 0) + 1), a), {});
  console.log(JSON.stringify({ ...stats, expired, totals: counts }, null, 1));
  return store;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  sync().catch(err => {
    console.log(`::warning::Availability sync error: ${err.message}`);
    process.exit(0); // keep existing entries; the build still publishes them
  });
}
