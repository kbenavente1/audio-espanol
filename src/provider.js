// Shared helpers for talking to a Stremio-protocol stream provider and to Cinemeta.
import { config } from './config.js';

export function providerBase(url = config.providerUrl) {
  return url.replace(/\/manifest\.json(\?.*)?$/, '').replace(/\/$/, '');
}

// Never log the full URL: it often embeds API/debrid tokens.
export const redact = url => {
  try { return new URL(url).host; } catch { return '(invalid url)'; }
};

const sleep = ms => new Promise(r => setTimeout(r, ms));

// Retries once on rate limits (429), server errors (5xx) and timeouts.
export async function getJson(url, timeoutMs = config.probeTimeoutMs, attempt = 0) {
  let res;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { Accept: 'application/json' } });
  } catch (e) {
    if (attempt < 1) { await sleep(3000); return getJson(url, timeoutMs, attempt + 1); }
    const err = new Error(e.name === 'TimeoutError' ? 'timeout' : 'network error');
    err.status = e.name === 'TimeoutError' ? 'timeout' : 'network';
    throw err;
  }
  if (!res.ok) {
    if ((res.status === 429 || res.status >= 500) && attempt < 1) {
      const wait = Math.min(Number(res.headers.get('retry-after')) * 1000 || 8000, 30000);
      await sleep(wait);
      return getJson(url, timeoutMs, attempt + 1);
    }
    const err = new Error(`HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

/** Checks the provider manifest: must serve streams for movie/series by IMDb id. */
export async function inspectProvider() {
  const m = await getJson(`${providerBase()}/manifest.json`);
  const resources = (m.resources || []).map(r => (typeof r === 'string' ? r : r.name));
  const prefixes = m.idPrefixes || (m.resources || []).flatMap(r => (typeof r === 'object' && r.idPrefixes) || []);
  const info = {
    name: m.name,
    version: m.version,
    hasStream: resources.includes('stream'),
    types: m.types || [],
    imdbIds: !prefixes.length || prefixes.includes('tt'),
  };
  if (!info.hasStream) throw new Error(`Provider "${m.name}" has no stream resource`);
  if (!info.imdbIds) throw new Error(`Provider "${m.name}" does not accept IMDb ids (idPrefixes: ${prefixes})`);
  return info;
}

export function streamPath(type, imdbId) {
  const id = type === 'series' ? `${imdbId}:${config.seriesProbe}` : imdbId;
  return `${providerBase()}/stream/${type}/${encodeURIComponent(id)}.json`;
}

export async function getStreams(type, imdbId) {
  const data = await getJson(streamPath(type, imdbId));
  return Array.isArray(data.streams) ? data.streams : [];
}
