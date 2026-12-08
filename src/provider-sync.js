// Provider source: decides "Spanish audio" from the stream labels returned by the
// stream addon you already use, instead of (or in addition to) the
// Streaming Availability API.
//
//   Cinemeta catalogs ──► candidate titles (IMDb id, poster, metadata)
//            │
//            ▼  per title (rotating, MAX_PROBES per run)
//   provider /stream/{type}/{id}.json ──► stream-language parser ──► data/store.json
//
// A Nuvio addon cannot read another addon's results inside the app — each addon
// only answers its own HTTP requests — so this job calls the provider directly.

import { config } from './config.js';
import { loadStore, saveStore, expire } from './sync.js';
import { classifyStreams } from './stream-language.js';
import { inspectProvider, getStreams, getJson, redact } from './provider.js';

const SOURCE_KEY = 'provider';

async function loadCandidates() {
  const out = new Map();
  for (const spec of config.candidateCatalogs) {
    const [type, catId] = spec.split(':');
    let skip = 0;
    for (let page = 0; page < config.maxCandidatePages; page++) {
      const url = `${config.cinemetaUrl}/catalog/${type}/${catId}${skip ? `/skip=${skip}` : ''}.json`;
      let metas;
      try {
        metas = (await getJson(url)).metas || [];
      } catch (e) {
        console.warn(`Cinemeta ${type}/${catId} skip=${skip}: ${e.message}`);
        break;
      }
      if (!metas.length) break;
      metas.forEach((m, i) => {
        if (/^tt\d+$/.test(m.id) && !out.has(m.id)) out.set(m.id, { meta: { ...m, type }, rank: skip + i });
      });
      skip += metas.length;
    }
  }
  // Alternate movies and series so both catalogs fill up evenly
  const byType = { movie: [], series: [] };
  for (const c of out.values()) (byType[c.meta.type] || (byType[c.meta.type] = [])).push(c);
  const mixed = new Map();
  for (let i = 0; i < Math.max(byType.movie.length, byType.series.length); i++) {
    for (const t of ['movie', 'series']) if (byType[t][i]) mixed.set(byType[t][i].meta.id, byType[t][i]);
  }
  return mixed;
}

function upsert(store, meta, rank, result, now) {
  const id = meta.id;
  const item = store.items[id] || { id, type: meta.type, firstSeen: now, byCountry: {} };
  // Keep metadata from another source if present; fill whatever is missing.
  const fill = (k, v) => { if (item[k] == null || item[k] === '' || (Array.isArray(item[k]) && !item[k].length)) item[k] = v; };
  fill('name', meta.name);
  fill('poster', meta.poster);
  fill('background', meta.background);
  fill('description', meta.description || '');
  fill('releaseInfo', meta.releaseInfo || (meta.year ? String(meta.year) : ''));
  fill('genres', meta.genres || meta.genre || []);
  if (item.rating == null && meta.imdbRating) item.rating = Math.round(Number(meta.imdbRating) * 10);
  item.byCountry[SOURCE_KEY] = {
    variants: result.variants,
    services: [config.providerName],
    rank,
    seen: now,
    audioStreams: result.audioStreams,
    evidence: result.evidence,
  };
  store.items[id] = item;
}

function dropSource(store, id) {
  const item = store.items[id];
  if (!item || !item.byCountry[SOURCE_KEY]) return false;
  delete item.byCountry[SOURCE_KEY];
  if (!Object.keys(item.byCountry).length) delete store.items[id];
  return true;
}

async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) await fn(items[i++]);
  }));
}

export async function providerSync() {
  if (!config.providerUrl) {
    console.log('PROVIDER_URL not set — skipping the provider source.');
    return loadStore();
  }
  const store = loadStore();
  const now = Date.now();
  store.health ||= {};

  let info;
  try {
    info = await inspectProvider();
  } catch (e) {
    // Provider down or misconfigured: change nothing, publish existing entries.
    console.log(`::warning::Provider unavailable (${e.message}) — keeping existing entries.`);
    store.health.provider = { ok: false, at: new Date(now).toISOString(), reason: e.message };
    saveStore(store);
    return store;
  }
  console.log(`Provider: ${info.name} ${info.version || ''} @ ${redact(config.providerUrl)} (types: ${info.types.join(',')})`);

  const candidates = await loadCandidates();

  // Re-verify titles this source added earlier even if they dropped out of Cinemeta's lists
  for (const it of Object.values(store.items)) {
    if (it.byCountry[SOURCE_KEY] && !candidates.has(it.id)) {
      candidates.set(it.id, { meta: { id: it.id, type: it.type, name: it.name }, rank: it.byCountry[SOURCE_KEY].rank });
    }
  }
  const list = [...candidates.values()].filter(c => info.types.length === 0 || info.types.includes(c.meta.type));

  // Rotate through the list so a small per-run budget eventually covers everything
  const job = (store.jobs[SOURCE_KEY] ||= { index: 0, cycles: 0 });
  if (job.index >= list.length) { job.index = 0; job.cycles++; }
  const batch = list.slice(job.index, job.index + config.maxProbes);
  if (batch.length < config.maxProbes && list.length > batch.length) {
    batch.push(...list.slice(0, Math.min(config.maxProbes - batch.length, job.index)));
  }

  const stats = { candidates: list.length, probed: 0, spanishAudio: 0, noSpanish: 0, subsOnly: 0, empty: 0, errors: 0, removed: 0, errorCodes: {} };
  const removals = [];
  await pool(batch, config.probeConcurrency, async c => {
    let streams;
    try {
      streams = await getStreams(c.meta.type, c.meta.id);
    } catch (e) {
      stats.errors++; // timeout / HTTP error: inconclusive, keep previous state
      stats.errorCodes[e.status || 'other'] = (stats.errorCodes[e.status || 'other'] || 0) + 1;
      return;
    } finally {
      await new Promise(r => setTimeout(r, config.probeDelayMs));
    }
    stats.probed++;
    if (!streams.length) {
      stats.empty++; // providers return [] when their own backends fail: inconclusive
      return;
    }
    const r = classifyStreams(streams, config.minSpanishStreams);
    if (r.hasSpanishAudio) {
      stats.spanishAudio++;
      upsert(store, c.meta, c.rank, r, now);
    } else {
      stats.noSpanish++;
      if (r.subsOnlyStreams) stats.subsOnly++;
      removals.push(c.meta.id); // applied below only if the run looks healthy
    }
  });

  // Circuit breaker: if most probes failed or came back empty, the provider is
  // having problems — don't remove or expire anything this run.
  const attempts = batch.length || 1;
  const bad = stats.errors + stats.empty;
  const healthy = batch.length > 0 && bad / attempts <= 0.5;
  if (healthy) {
    for (const id of removals) if (dropSource(store, id)) stats.removed++;
  } else {
    console.log(`::warning::Provider unhealthy this run (${bad}/${attempts} failed or empty) — no entries removed.`);
  }

  job.index = (job.index + batch.length) % Math.max(list.length, 1);
  const expired = healthy ? expire(store, now, k => k === SOURCE_KEY) : 0;
  store.health.provider = { ok: healthy, at: new Date(now).toISOString(), probed: stats.probed, errors: stats.errors, empty: stats.empty };
  store.lastRun = new Date(now).toISOString();
  saveStore(store);
  console.log(JSON.stringify({ ...stats, healthy, expired }, null, 1));
  return store;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  // Never fail the workflow over provider problems; existing entries stay published.
  providerSync().catch(err => console.log(`::warning::Provider sync error: ${err.message} — keeping existing entries.`));
}
