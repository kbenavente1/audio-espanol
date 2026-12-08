// SIMULATED end-to-end test of the provider source.
// A local mock server plays both Cinemeta and a Stremio-protocol stream provider.
// This proves the pipeline logic, not the behavior of any real provider.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'nuvio-provider-test-'));
const SECRET = 'SECRET-TOKEN-abc123';

const meta = (id, type, name) => ({
  id, type, name, poster: `https://img/${id}.jpg`, background: `https://bg/${id}.jpg`,
  description: `${name} plot`, releaseInfo: type === 'movie' ? '2021' : '2019–2023', genres: ['Drama'], imdbRating: '7.5',
});
const s = (description, filename) => ({ name: 'Mock 1080p', description, url: 'https://example/x', behaviorHints: filename ? { filename } : undefined });

const cinemeta = {
  'movie/top': [
    [meta('tt0000101', 'movie', 'Latino Movie'), meta('tt0000102', 'movie', 'Subs Movie'), meta('tt0000103', 'movie', 'Castellano Movie')],
    [meta('tt0000101', 'movie', 'Latino Movie'), meta('tt0000106', 'movie', 'Broken Provider')], // duplicate on page 2
  ],
  'series/top': [[meta('tt0000104', 'series', 'Latino Series'), meta('tt0000105', 'series', 'English Series')]],
};
let streams = {
  'movie/tt0000101': [s('1080p WEB-DL | 🔊 Latino, Inglés'), s('720p English')],
  'movie/tt0000102': [s('1080p English | Subs: Español'), s('Movie.2021.VOSE.mkv'), s('💬 🇪🇸 🇲🇽')],
  'movie/tt0000103': [s('2160p HDR', 'Castellano.Movie.2021.CASTELLANO.2160p.mkv')],
  'series/tt0000104:1:1': [s('🔊 🇲🇽 🇺🇸 | 💬 🇺🇸')],
  'series/tt0000105:1:1': [s('1080p English')],
};
const probed = [];

const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const send = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
  let m;
  if ((m = p.match(/^\/cinemeta\/catalog\/(movie|series)\/(\w+)(?:\/skip=(\d+))?\.json$/))) {
    const pages = cinemeta[`${m[1]}/${m[2]}`] || [];
    const skip = Number(m[3] || 0);
    let acc = 0;
    for (const pg of pages) { if (acc === skip) return send(200, { metas: pg }); acc += pg.length; }
    return send(200, { metas: [] });
  }
  if (p === `/${SECRET}/manifest.json`) {
    return send(200, { id: 'mock.provider', name: 'Mock Provider', version: '1.0.0', resources: ['stream'], types: ['movie', 'series'], idPrefixes: ['tt'] });
  }
  if ((m = p.match(new RegExp(`^/${SECRET}/stream/(movie|series)/(.+)\\.json$`)))) {
    probed.push(`${m[1]}/${m[2]}`);
    if (m[2] === 'tt0000106') return send(500, { err: 'boom' });
    return send(200, { streams: streams[`${m[1]}/${m[2]}`] || [] });
  }
  send(404, { err: 'not found' });
});
await new Promise(r => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;

const env = {
  ...process.env,
  SA_API_KEY: '', SA_BASE_URL: '',
  PROVIDER_URL: `${base}/${SECRET}/manifest.json`,
  PROVIDER_NAME: 'MockProv',
  CINEMETA_URL: `${base}/cinemeta`,
  MAX_PROBES: '50',
  PROBE_DELAY_MS: '0',
};
const run = script => execFileAsync('node', [path.join(projectRoot, 'src', script)], { cwd: work, env, timeout: 30000 });
const readJson = p => JSON.parse(fs.readFileSync(path.join(work, p), 'utf8'));

// ---- Run 1
const out = await run('provider-sync.js');
await run('build.js');

const movies = readJson('public/catalog/movie/audio-es-movies.json').metas;
const series = readJson('public/catalog/series/audio-es-series.json').metas;

assert.deepEqual(movies.map(x => x.id).sort(), ['tt0000101', 'tt0000103'], 'only movies with Spanish audio labels');
assert.ok(!movies.some(x => x.id === 'tt0000102'), 'Spanish-subtitle-only movie excluded');
assert.equal(movies.filter(x => x.id === 'tt0000101').length, 1, 'duplicate candidate appears once');
assert.deepEqual(series.map(x => x.id), ['tt0000104'], 'series kept separate');
assert.ok(probed.includes('series/tt0000104:1:1'), 'series probed by episode id');
assert.equal(probed.filter(x => x === 'movie/tt0000101').length, 1, 'duplicate probed once');

const latino = movies.find(x => x.id === 'tt0000101');
assert.equal(latino.poster, 'https://img/tt0000101.jpg');
assert.equal(latino.releaseInfo, '2021');
assert.match(latino.description, /^🔊 Audio: Latino — MockProv/);
const cast = movies.find(x => x.id === 'tt0000103');
assert.match(cast.description, /Castellano/);
assert.deepEqual(readJson('public/catalog/movie/audio-es-movies/genre=Castellano.json').metas.map(x => x.id), ['tt0000103']);

// Secret never published or stored
const allPublic = execFileSync('grep', ['-rl', SECRET, path.join(work, 'public'), path.join(work, 'data')]);
assert.equal(allPublic, '', 'provider token must not leak');
assert.doesNotMatch(out.stdout + out.stderr, new RegExp(SECRET), 'token not logged');

// ---- Run 2: Latino movie's Spanish streams disappear; provider error must not drop anything
streams['movie/tt0000101'] = [s('720p English')];
probed.length = 0;
await run('provider-sync.js');
await run('build.js');
const movies2 = readJson('public/catalog/movie/audio-es-movies.json').metas.map(x => x.id);
assert.deepEqual(movies2, ['tt0000103'], 'lost Spanish audio → removed on refresh');

// Count + timestamp visible in the manifest Nuvio shows, and in status.json
const man = readJson('public/manifest.json');
assert.match(man.description, /^1 películas · 1 series · Actualizado: /, 'manifest shows counts + last update');
const status = readJson('public/status.json');
assert.equal(status.movies, 1);
assert.equal(status.series, 1);
assert.ok(!Number.isNaN(Date.parse(status.updated)));

// ---- Run 3: provider completely down → exit 0, nothing removed
const snapshot = JSON.stringify(readJson('public/catalog/movie/audio-es-movies.json'));
const downEnv = { ...env, PROVIDER_URL: `http://127.0.0.1:1/${SECRET}/manifest.json`, PROBE_TIMEOUT_MS: '2000' };
const down = await execFileAsync('node', [path.join(projectRoot, 'src', 'provider-sync.js')], { cwd: work, env: downEnv, timeout: 30000 });
await run('build.js');
assert.match(down.stdout, /Provider unavailable/);
assert.doesNotMatch(down.stdout + down.stderr, new RegExp(SECRET), 'token not logged on failure');
assert.equal(JSON.stringify(readJson('public/catalog/movie/audio-es-movies.json')), snapshot, 'outage keeps entries');

// ---- Run 4: provider up but returns [] for everything (backend outage) → nothing removed
for (const k of Object.keys(streams)) streams[k] = [];
const empty = await run('provider-sync.js');
await run('build.js');
assert.match(empty.stdout, /"healthy": false/);
assert.deepEqual(readJson('public/catalog/movie/audio-es-movies.json').metas.map(x => x.id), ['tt0000103'], 'empty responses keep entries');
assert.deepEqual(readJson('public/catalog/series/audio-es-series.json').metas.map(x => x.id), ['tt0000104']);

// ---- Run 5: TTL passes during an outage → still kept (expiry only after healthy runs)
const store = readJson('data/store.json');
for (const it of Object.values(store.items)) for (const c of Object.values(it.byCountry)) c.seen -= 60 * 86400000;
fs.writeFileSync(path.join(work, 'data/store.json'), JSON.stringify(store));
await execFileAsync('node', [path.join(projectRoot, 'src', 'provider-sync.js')], { cwd: work, env: downEnv, timeout: 30000 });
await run('build.js');
assert.equal(readJson('public/status.json').movies, 1, 'no expiry while provider is down');

server.close();
console.log('✓ provider (SIMULATED): all checks passed');
console.log('  run-1 log:', out.stdout.replace(/\s+/g, ' ').trim());

// Returns the files under the given dirs that contain `needle` ('' if none).
function execFileSync(_cmd, args) {
  const needle = args[1];
  const hits = [];
  const walk = dir => {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (fs.readFileSync(p, 'utf8').includes(needle)) hits.push(p);
    }
  };
  args.slice(2).forEach(walk);
  return hits.join('\n');
}
