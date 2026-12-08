// Detects Spanish AUDIO from Stremio/Nuvio stream labels.
//
// The Stremio stream protocol has no audio-language field: language only appears
// as free text in `name`, `description` (or legacy `title`) and
// `behaviorHints.filename`. The `subtitles` array is ignored entirely.
// This parser reads those strings token by token and discards any Spanish mention
// that sits in a subtitle context ("Sub Esp", "Subs: Castellano", "VOSE",
// "Español subtitulado", "💬 🇪🇸"…).

const LATAM_FLAGS = new Set(['🇲🇽', '🇦🇷', '🇨🇴', '🇨🇱', '🇵🇪', '🇻🇪', '🇺🇾', '🇵🇾', '🇧🇴', '🇪🇨', '🇬🇹', '🇨🇺', '🇩🇴', '🇭🇳', '🇳🇮', '🇸🇻', '🇵🇦', '🇨🇷', '🇵🇷']);
const SPAIN_FLAG = '🇪🇸';
const OTHER_FLAGS_RE = /\p{Regional_Indicator}{2}/u;
const AUDIO_EMOJI = /[🔊🔉🗣🎙🎧]/u;
const SUB_EMOJI = /[💬📝]/u;

const LATINO = new Set(['latino', 'latina', 'latinoamericano', 'lat', 'latam', 'es-419', 'es419', 'spa-419', 'es-mx', 'es-la']);
const CASTELLANO = new Set(['castellano', 'castilian', 'es-es', 'espana', 'spain', 'spa-es']);
const SPANISH_GENERIC = new Set(['espanol', 'spanish', 'spa', 'esp']);
const SPANISH_CODE = 'es'; // only trusted inside a language list like "EN, ES, FR"

const SUB_WORDS = new Set(['sub', 'subs', 'subt', 'subtitle', 'subtitles', 'subtitulo', 'subtitulos', 'subtitulado', 'subtitulada', 'subtitulados', 'subbed', 'cc', 'forced']);
const SUB_COMBINED = new Set(['vose', 'vos', 'subesp', 'subspa', 'subsesp', 'subsspa', 'subeng', 'vosi']);
const AUDIO_WORDS = new Set(['audio', 'audios', 'dub', 'dubbed', 'doblado', 'doblada', 'doblaje', 'dual']);

const OTHER_LANGS = new Set([
  'en', 'eng', 'english', 'ingles', 'fr', 'fre', 'french', 'frances', 'it', 'ita', 'italian', 'de', 'ger', 'german', 'aleman',
  'pt', 'por', 'portuguese', 'portugues', 'ja', 'jap', 'jpn', 'japanese', 'japones', 'ko', 'kor', 'korean', 'ru', 'rus', 'russian',
  'zh', 'chi', 'chinese', 'hi', 'hin', 'hindi', 'ar', 'ara', 'arabic', 'pl', 'pol', 'tr', 'tur', 'nl', 'dut', 'multi',
]);

const strip = s => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

function tokenize(segment) {
  // Flags, emoji markers and word tokens (keeping internal hyphens like es-419)
  const re = /(\p{Regional_Indicator}{2})|([🔊🔉🗣🎙🎧💬📝])|([\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*)/gu;
  const out = [];
  for (const m of segment.matchAll(re)) {
    if (!m[3]) { out.push(m[1] || m[2]); continue; }
    const w = strip(m[3]);
    // Keep locale codes (es-419, es-es) whole; split "Latino-Ingles", "WEB-DL"
    if (w.includes('-') && !LATINO.has(w) && !CASTELLANO.has(w)) out.push(...w.split('-'));
    else out.push(w);
  }
  return out;
}

function spanishVariant(tok, langListContext) {
  if (LATAM_FLAGS.has(tok) || LATINO.has(tok)) return 'latino';
  if (tok === SPAIN_FLAG || CASTELLANO.has(tok)) return 'castellano';
  if (SPANISH_GENERIC.has(tok)) return 'es';
  if (tok === SPANISH_CODE && langListContext) return 'es';
  return null;
}

const isLang = (tok, ctx) =>
  spanishVariant(tok, ctx) !== null || OTHER_LANGS.has(tok) || OTHER_FLAGS_RE.test(tok);

function classifySegment(segment) {
  const toks = tokenize(segment);
  const twoLetterLangs = toks.filter(t => t.length === 2 && (t === 'es' || OTHER_LANGS.has(t))).length;
  const ctx = twoLetterLangs >= 2;
  const audio = new Set();
  const subs = new Set();

  // A segment starting with a subtitle marker ("Subs: …", "💬 …") is all subtitles
  // unless it also carries an explicit audio marker.
  const head = toks[0];
  const segmentIsSubs = (SUB_WORDS.has(head) || SUB_EMOJI.test(head || '')) && !toks.some(t => AUDIO_WORDS.has(t) || AUDIO_EMOJI.test(t));

  let subScope = 0; // tokens remaining in a forward subtitle scope
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (AUDIO_WORDS.has(t) || AUDIO_EMOJI.test(t)) { subScope = 0; continue; }
    if (SUB_COMBINED.has(t)) { if (t.includes('esp') || t.includes('spa') || t === 'vose') subs.add('es'); continue; }
    if (SUB_WORDS.has(t) || SUB_EMOJI.test(t)) {
      // "Latino Sub Ingles" → sub applies forward; "ESP SUB" / "Español subtitulado" → backward
      const next = toks[i + 1];
      if (next && isLang(next, ctx)) subScope = 4;
      else {
        const prev = toks[i - 1];
        const v = prev && spanishVariant(prev, ctx);
        if (v) { audio.delete(v); subs.add(v); }
      }
      continue;
    }
    const v = spanishVariant(t, ctx);
    if (subScope > 0) {
      subScope--;
      if (v) subs.add(v);
      else if (!isLang(t, ctx) && !['y', 'and', 'en', 'in', 'de'].includes(t)) subScope = 0;
      continue;
    }
    if (!v) continue;
    if (segmentIsSubs) subs.add(v);
    else audio.add(v);
  }
  return { audio, subs };
}

/**
 * @returns {{variants:string[], spanishSubsOnly:boolean, label:string}}
 */
export function classifyStream(stream) {
  const label = [stream.name, stream.description ?? stream.title, stream.behaviorHints && stream.behaviorHints.filename]
    .filter(Boolean)
    .join('\n');
  const audio = new Set();
  const subs = new Set();
  // Most formatters separate fields with newlines, pipes or bullets.
  for (const seg of label.split(/\n|\||•|│/)) {
    const r = classifySegment(seg);
    r.audio.forEach(v => audio.add(v));
    r.subs.forEach(v => subs.add(v));
  }
  if (audio.size > 1) audio.delete('es');
  return { variants: [...audio].sort(), spanishSubsOnly: !audio.size && subs.size > 0, label };
}

/** Aggregate a provider's streams for one title. */
export function classifyStreams(streams, minStreams = 1) {
  const variants = new Set();
  let audioStreams = 0;
  let subsOnly = 0;
  const evidence = [];
  for (const s of streams || []) {
    const r = classifyStream(s);
    if (r.variants.length) {
      audioStreams++;
      r.variants.forEach(v => variants.add(v));
      if (evidence.length < 2) evidence.push(r.label.replace(/\s+/g, ' ').slice(0, 140));
    } else if (r.spanishSubsOnly) subsOnly++;
  }
  if (variants.size > 1) variants.delete('es');
  return {
    hasSpanishAudio: audioStreams >= minStreams,
    variants: [...variants].sort(),
    audioStreams,
    subsOnlyStreams: subsOnly,
    totalStreams: (streams || []).length,
    evidence,
  };
}
