// Turns data/store.json into a fully static Stremio/Nuvio addon in public/:
//   manifest.json
//   catalog/movie/audio-es-movies.json                 (first 100)
//   catalog/movie/audio-es-movies/skip=100.json        (next pages)
//   catalog/movie/audio-es-movies/genre=Latino.json    (variant filter)
//   …same for series
// Any static host with CORS (GitHub Pages sends Access-Control-Allow-Origin: *) can serve it.

import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { loadStore } from './sync.js';

const CATALOGS = [
  { type: 'movie', id: 'audio-es-movies', name: process.env.MOVIES_CATALOG_NAME || 'Películas en Español para Padre' },
  { type: 'series', id: 'audio-es-series', name: process.env.SERIES_CATALOG_NAME || 'Series en Español para Padre' },
];

// Filter values shown in Nuvio's catalog filter. No spaces → clean static file names.
const FILTERS = {
  Latino: it => variantsOf(it).has('latino'),
  Castellano: it => variantsOf(it).has('castellano'),
};

const VARIANT_LABEL = { latino: 'Latino', castellano: 'Castellano', es: 'Español' };

function variantsOf(item) {
  const s = new Set();
  Object.values(item.byCountry).forEach(c => c.variants.forEach(v => s.add(v)));
  return s;
}

function servicesOf(item) {
  const s = new Set();
  Object.values(item.byCountry).forEach(c => c.services.forEach(v => s.add(v)));
  return [...s];
}

const bestRank = item => Math.min(...Object.values(item.byCountry).map(c => c.rank));

function toMeta(item) {
  const audio = [...variantsOf(item)].map(v => VARIANT_LABEL[v]).join(' · ');
  const where = servicesOf(item).slice(0, 4).join(', ');
  const header = `🔊 Audio: ${audio}${where ? ` — ${where}` : ''}`;
  return {
    id: item.id,
    type: item.type,
    name: item.name,
    poster: item.poster,
    posterShape: 'poster',
    background: item.background,
    description: item.description ? `${header}\n\n${item.description}` : header,
    releaseInfo: item.releaseInfo,
    genres: item.genres,
    imdbRating: item.rating != null ? (item.rating / 10).toFixed(1) : undefined,
    runtime: item.runtime ? `${item.runtime} min` : undefined,
    cast: item.cast,
  };
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data));
}

function writePaged(baseDir, catId, metas, extraPrefix) {
  const { pageSize } = config;
  const pages = Math.max(1, Math.ceil(metas.length / pageSize));
  for (let p = 0; p <= pages; p++) {
    // p === pages writes a final empty page so the client knows to stop.
    const chunk = metas.slice(p * pageSize, (p + 1) * pageSize);
    const skip = p * pageSize;
    if (!extraPrefix) {
      const file = p === 0 ? `${baseDir}/${catId}.json` : `${baseDir}/${catId}/skip=${skip}.json`;
      writeJson(file, { metas: chunk });
      if (p === 0) writeJson(`${baseDir}/${catId}/skip=0.json`, { metas: chunk });
    } else if (p === 0) {
      writeJson(`${baseDir}/${catId}/${extraPrefix}.json`, { metas: chunk });
    } else {
      // Clients may order extra args either way — write both.
      writeJson(`${baseDir}/${catId}/${extraPrefix}&skip=${skip}.json`, { metas: chunk });
      writeJson(`${baseDir}/${catId}/skip=${skip}&${extraPrefix}.json`, { metas: chunk });
    }
  }
  return pages;
}

export function build(store = loadStore()) {
  const out = config.outDir;
  fs.rmSync(out, { recursive: true, force: true });

  // Duplicate guard: one entry per IMDb id, and only valid, named entries.
  const seen = new Set();
  const items = Object.values(store.items)
    .filter(i => /^tt\d+$/.test(i.id) && i.name && Object.keys(i.byCountry || {}).length && !seen.has(i.id) && seen.add(i.id))
    .sort((a, b) => bestRank(a) - bestRank(b) || (b.rating || 0) - (a.rating || 0) || a.name.localeCompare(b.name));

  const counts = {
    movies: items.filter(i => i.type === 'movie').length,
    series: items.filter(i => i.type === 'series').length,
  };
  const updated = store.lastRun || new Date().toISOString();
  const updatedText = new Date(updated).toLocaleString('es-US', {
    timeZone: process.env.DISPLAY_TZ || 'America/New_York',
    dateStyle: 'medium',
    timeStyle: 'short',
  });

  const manifest = {
    id: config.addonId,
    version: `1.0.${Math.floor(Date.now() / 1000)}`,
    name: config.addonName,
    description:
      `${counts.movies} películas · ${counts.series} series · Actualizado: ${updatedText} — ` +
      'Títulos con pista de AUDIO en español (Latino y Castellano). Los subtítulos no cuentan. Se actualiza a diario.',
    resources: ['catalog'],
    types: ['movie', 'series'],
    idPrefixes: ['tt'],
    catalogs: CATALOGS.map(c => ({
      type: c.type,
      id: c.id,
      name: c.name,
      genres: Object.keys(FILTERS),
      extra: [
        { name: 'genre', isRequired: false, options: Object.keys(FILTERS) },
        { name: 'skip', isRequired: false },
      ],
    })),
    behaviorHints: { configurable: false, configurationRequired: false },
  };
  writeJson(`${out}/manifest.json`, manifest);

  const summary = {};
  for (const cat of CATALOGS) {
    const metas = items.filter(i => i.type === cat.type).map(toMeta);
    const dir = `${out}/catalog/${cat.type}`;
    summary[cat.id] = { titles: metas.length, pages: writePaged(dir, cat.id, metas) };
    for (const [name, test] of Object.entries(FILTERS)) {
      const filtered = items.filter(i => i.type === cat.type && test(i)).map(toMeta);
      writePaged(dir, cat.id, filtered, `genre=${name}`);
      summary[cat.id][name] = filtered.length;
    }
  }

  // Machine-readable status (no secrets: only counts, times, source health)
  writeJson(`${out}/status.json`, {
    updated,
    movies: counts.movies,
    series: counts.series,
    latino: items.filter(FILTERS.Latino).length,
    castellano: items.filter(FILTERS.Castellano).length,
    sources: store.health || {},
  });

  fs.writeFileSync(`${out}/.nojekyll`, '');
  fs.writeFileSync(
    `${out}/index.html`,
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${config.addonName}</title>
<body style="font-family:system-ui;max-width:640px;margin:40px auto;padding:0 16px;line-height:1.5">
<h1>${config.addonName}</h1>
<p>${manifest.description}</p>
<p>Instalar en Nuvio: Addons → Install by URL → pega la dirección de <code>manifest.json</code>:</p>
<p><a id="m" href="manifest.json">manifest.json</a></p>
<p><b>${counts.movies}</b> películas · <b>${counts.series}</b> series · Actualizado: ${updatedText}</p>
<script>document.getElementById('m').textContent=new URL('manifest.json',location.href).href</script>
</body>`
  );

  console.log(JSON.stringify({ updated, ...counts, catalogs: summary }, null, 1));
  return summary;
}

if (import.meta.url === `file://${process.argv[1]}`) build();
