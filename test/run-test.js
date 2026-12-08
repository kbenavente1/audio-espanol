// End-to-end test against a mock Streaming Availability API.
// Run: npm test
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const execFileAsync = promisify(execFile);
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'nuvio-test-'));

const opt = (audios, subtitles = []) => ({
  service: { id: 'netflix', name: 'Netflix' },
  type: 'subscription',
  audios,
  subtitles: subtitles.map(l => ({ closedCaptions: false, locale: l })),
});
const show = (imdbId, showType, title, options, extra = {}) => ({
  itemType: 'show', showType, imdbId, title, overview: `${title} overview`,
  releaseYear: showType === 'movie' ? 2020 : undefined,
  firstAirYear: showType === 'series' ? 2019 : undefined,
  lastAirYear: showType === 'series' ? 2022 : undefined,
  genres: [{ id: 'drama', name: 'Drama' }], rating: 80,
  imageSet: { verticalPoster: { w480: `https://img/${imdbId}.jpg` }, horizontalBackdrop: { w1080: `https://bg/${imdbId}.jpg` } },
  streamingOptions: options, ...extra,
});

const EN = { language: 'eng' };
const MX = { language: 'spa', region: 'MEX' };
const ESP = { language: 'spa', region: 'ESP' };

// Mutable "catalog" so we can simulate availability changes between runs.
let data = {
  'us:movie': [
    [ // page 1
      show('tt0000001', 'movie', 'Dubbed Latino', { us: [opt([EN, MX])] }),
      show('tt0000002', 'movie', 'Subtitles Only', { us: [opt([EN], [MX])] }),       // must be excluded
      show(undefined, 'movie', 'No IMDb', { us: [opt([MX])] }),                         // skipped
    ],
    [ // page 2
      show('tt0000003', 'movie', 'Rental Dub', { us: [{ ...opt([EN, { language: 'spa' }]), type: 'rent' }] }),
    ],
  ],
  'es:movie': [[
    show('tt0000001', 'movie', 'Dubbed Latino', { es: [opt([EN, ESP])] }),             // duplicate → merged
    show('tt0000004', 'movie', 'Castellano Only', { es: [opt([ESP])] }),
  ]],
  'us:series': [[ show('tt0000010', 'series', 'Series Latino', { us: [opt([EN, MX])] }) ]],
  'es:series': [[ show('tt0000011', 'series', 'Series Subs', { es: [opt([EN], [ESP])] }) ]],
};

let requests = 0;
const server = http.createServer((req, res) => {
  requests++;
  const u = new URL(req.url, 'http://x');
  assert.equal(req.headers['x-api-key'], 'test-key');
  const key = `${u.searchParams.get('country')}:${u.searchParams.get('show_type')}`;
  const pages = data[key] || [[]];
  const page = Number(u.searchParams.get('cursor') || 0);
  const hasMore = page + 1 < pages.length;
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ shows: pages[page] || [], hasMore, nextCursor: hasMore ? String(page + 1) : undefined }));
});
await new Promise(r => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;

const env = { ...process.env, SA_API_KEY: 'test-key', SA_BASE_URL: base, COUNTRIES: 'us,es', DELAY_MS: '0', MAX_REQUESTS: '50' };
// Async so the in-process mock server keeps answering while the child runs.
const run = script => execFileAsync('node', [path.join(projectRoot, 'src', script)], { cwd: work, env, timeout: 30000 });
const readJson = p => JSON.parse(fs.readFileSync(path.join(work, p), 'utf8'));

// ---- Run 1
await run('sync.js');
await run('build.js');

const movies = readJson('public/catalog/movie/audio-es-movies.json').metas;
const series = readJson('public/catalog/series/audio-es-series.json').metas;
const ids = movies.map(m => m.id);

assert.deepEqual(ids.sort(), ['tt0000001', 'tt0000003', 'tt0000004'], 'movies = only real Spanish audio');
assert.ok(!ids.includes('tt0000002'), 'subtitle-only title excluded');
assert.equal(new Set(ids).size, ids.length, 'no duplicates');
assert.deepEqual(series.map(s => s.id), ['tt0000010'], 'series catalog separate & subtitle-only series excluded');

const dubbed = movies.find(m => m.id === 'tt0000001');
assert.match(dubbed.description, /Latino · Castellano|Castellano · Latino/, 'both variants merged');
assert.equal(dubbed.poster, 'https://img/tt0000001.jpg');
assert.equal(dubbed.releaseInfo, '2020');
assert.equal(series[0].releaseInfo, '2019-2022');

const latino = readJson('public/catalog/movie/audio-es-movies/genre=Latino.json').metas.map(m => m.id).sort();
const castellano = readJson('public/catalog/movie/audio-es-movies/genre=Castellano.json').metas.map(m => m.id).sort();
assert.deepEqual(latino, ['tt0000001']);
assert.deepEqual(castellano, ['tt0000001', 'tt0000004']);
assert.deepEqual(readJson('public/catalog/movie/audio-es-movies/skip=100.json').metas, [], 'end-of-pagination page');

const manifest = readJson('public/manifest.json');
assert.deepEqual(manifest.catalogs.map(c => c.name), ['Películas en Español para Padre', 'Series en Español para Padre']);

// ---- Run 2: tt0000004 loses its dub in Spain → must be removed on refresh
data['es:movie'][0][1] = show('tt0000004', 'movie', 'Castellano Only', { es: [opt([EN], [ESP])] });
await run('sync.js');
await run('build.js');
const movies2 = readJson('public/catalog/movie/audio-es-movies.json').metas.map(m => m.id).sort();
assert.deepEqual(movies2, ['tt0000001', 'tt0000003'], 'availability refresh removes lost dubs');

server.close();
console.log(`✓ all checks passed (${requests} mock API calls)\n`);
console.log('Sample catalog entry:\n' + JSON.stringify(dubbed, null, 1));
