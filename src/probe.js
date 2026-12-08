// Real-provider check for one title. Prints how each stream label was classified.
//   PROVIDER_URL="https://…/manifest.json" npm run probe -- tt0110912 movie
//   PROVIDER_URL="https://…/manifest.json" npm run probe -- tt0903747 series
import { inspectProvider, getStreams, redact } from './provider.js';
import { classifyStream, classifyStreams } from './stream-language.js';
import { config } from './config.js';

const [id, type = 'movie'] = process.argv.slice(2);
if (!config.providerUrl || !/^tt\d+$/.test(id || '')) {
  console.log('Usage: PROVIDER_URL=<manifest url> npm run probe -- <imdb id> [movie|series]');
  process.exit(1);
}

const info = await inspectProvider();
console.log(`Provider ${info.name} @ ${redact(config.providerUrl)} — ${type} ${id}${type === 'series' ? ` (S${config.seriesProbe.replace(':', 'E')})` : ''}\n`);
const streams = await getStreams(type, id);
for (const s of streams) {
  const r = classifyStream(s);
  const tag = r.variants.length ? `AUDIO ${r.variants.join('+')}` : r.spanishSubsOnly ? 'subs only' : '—';
  console.log(`[${tag.padEnd(18)}] ${r.label.replace(/\s+/g, ' ').slice(0, 150)}`);
}
const sum = classifyStreams(streams, config.minSpanishStreams);
console.log(`\n${sum.totalStreams} streams · ${sum.audioStreams} Spanish audio · ${sum.subsOnlyStreams} Spanish subs only → ${sum.hasSpanishAudio ? `INCLUDED (${sum.variants.join(', ')})` : 'not included'}`);
