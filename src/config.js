// All settings come from environment variables (GitHub Actions secrets/vars),
// with sensible defaults so it runs out of the box.

const list = (v, d) => (v && v.trim() ? v.split(',').map(s => s.trim()).filter(Boolean) : d);
const int = (v, d) => (v && !Number.isNaN(Number(v)) ? Number(v) : d);

export const config = {
  // Streaming Availability API key (https://developers.movieofthenight.com — free plan available)
  apiKey: process.env.SA_API_KEY || '',
  // "direct" = key from developers.movieofthenight.com, "rapidapi" = key from RapidAPI
  keySource: (process.env.SA_KEY_SOURCE || 'direct').toLowerCase(),
  // Override base URL (used by the test suite's mock server)
  baseUrl: process.env.SA_BASE_URL || '',

  // Countries whose streaming catalogs are scanned. us+mx → mostly Latino, es → Castellano.
  countries: list(process.env.COUNTRIES, ['us', 'mx', 'es']),
  // Optional: limit to specific services, e.g. "netflix,disney,prime.subscription,hbo"
  catalogs: list(process.env.CATALOGS, []),
  // Which offer types count as "available": subscription, free, addon, rent, buy
  optionTypes: list(process.env.OPTION_TYPES, ['subscription', 'free', 'addon', 'rent', 'buy']),
  // Popularity ordering so the most relevant titles are scanned first
  orderBy: process.env.ORDER_BY || 'popularity_1year',

  // API calls allowed per sync run (keep under your plan's daily quota)
  maxRequests: int(process.env.MAX_REQUESTS, 90),
  // Max pages (20 titles each) per country+type before restarting the scan cycle
  maxPagesPerCycle: int(process.env.MAX_PAGES_PER_CYCLE, 50),
  // Drop a title if it hasn't been re-confirmed with Spanish audio in this many days
  ttlDays: int(process.env.TTL_DAYS, 21),
  // Pause between API calls (ms)
  delayMs: int(process.env.DELAY_MS, 300),

  // ---- Provider source (stream-label based) ----
  // Manifest URL of the Stremio-compatible stream addon you already use in Nuvio.
  // It may contain private tokens: keep it in a secret, it is never written to public/.
  providerUrl: process.env.PROVIDER_URL || '',
  providerName: process.env.PROVIDER_NAME || 'Proveedor',
  // Where candidate titles + posters/metadata come from (Stremio's public Cinemeta)
  cinemetaUrl: (process.env.CINEMETA_URL || 'https://v3-cinemeta.strem.io').replace(/\/$/, ''),
  candidateCatalogs: list(process.env.CANDIDATE_CATALOGS, ['movie:top', 'series:top']),
  maxCandidatePages: int(process.env.MAX_CANDIDATE_PAGES, 10),
  // Titles probed against the provider per run (rotates through the candidate list)
  maxProbes: int(process.env.MAX_PROBES, 150),
  probeConcurrency: int(process.env.PROBE_CONCURRENCY, 1),
  // Pause between provider requests (ms) — be gentle, providers rate-limit
  probeDelayMs: int(process.env.PROBE_DELAY_MS, 1500),
  probeTimeoutMs: int(process.env.PROBE_TIMEOUT_MS, 20000),
  // Spanish-audio streams required before a title qualifies (raise to 2 for stricter)
  minSpanishStreams: int(process.env.MIN_SPANISH_STREAMS, 1),
  // Episode probed for series (season:episode)
  seriesProbe: process.env.SERIES_PROBE || '1:1',

  // Addon presentation
  addonId: process.env.ADDON_ID || 'community.audio.espanol',
  addonName: process.env.ADDON_NAME || 'Audio en Español',
  pageSize: 100, // Stremio/Nuvio standard: skip = 0, 100, 200…

  storePath: 'data/store.json',
  outDir: 'public',
};
