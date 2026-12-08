// Unit tests for the stream-label language parser (simulated labels).
import assert from 'node:assert/strict';
import { classifyStream } from '../src/stream-language.js';

const cases = [
  // [label, expected variants]
  ['Movie.2020.1080p.WEB-DL.Latino.mkv', ['latino']],
  ['Movie 2020 1080p Castellano AC3', ['castellano']],
  ['Movie.2020.DUAL.Latino-Ingles.1080p', ['latino']],
  ['🔊 🇲🇽 🇺🇸 | 💬 🇪🇸 🇺🇸', ['latino']],
  ['🔊 🇪🇸 🇲🇽 🇺🇸', ['castellano', 'latino']],
  ['Audio: Español Latino | Subs: Inglés', ['latino']],
  ['Latino Sub Ingles 720p', ['latino']],
  ['Movie 2020 1080p ESP AC3 5.1', ['es']],
  ['Languages: EN, ES, FR', ['es']],
  ['Movie.2020.es-419.1080p', ['latino']],
  // Subtitle-only — must NOT count
  ['Movie 2020 1080p VOSE', []],
  ['Movie.2020.1080p.Sub.Esp', []],
  ['Movie 2020 Ingles Subtitulado Español', []],
  ['Subs: Español, Castellano', []],
  ['💬 🇪🇸 🇲🇽', []],
  ['Movie 2020 1080p English Español subtitulado', []],
  ['Movie.2020.1080p.SubsSpa.mkv', []],
  // No Spanish / ambiguous
  ['Movie.2020.1080p.MULTi.mkv', []],
  ['Movie 2020 DUAL 1080p', []],
  ['Movie es 2020 1080p', []], // lone "es" is not trusted
  ['The Cast Away 2000 1080p', []],
];

let failed = 0;
for (const [label, expected] of cases) {
  const got = classifyStream({ name: 'Provider', description: label }).variants;
  try {
    assert.deepEqual(got, expected);
  } catch {
    failed++;
    console.log(`✗ ${JSON.stringify(label)} → ${JSON.stringify(got)} (expected ${JSON.stringify(expected)})`);
  }
}
// subtitles array is ignored even if Spanish
assert.deepEqual(classifyStream({ name: 'X', description: '1080p English', subtitles: [{ lang: 'spa', url: 'x' }] }).variants, []);
// filename in behaviorHints is read
assert.deepEqual(classifyStream({ name: 'X', behaviorHints: { filename: 'Show.S01E01.Castellano.mkv' } }).variants, ['castellano']);

if (failed) {
  console.log(`${failed}/${cases.length} parser cases failed`);
  process.exit(1);
}
console.log(`✓ parser: ${cases.length + 2} label cases passed`);
