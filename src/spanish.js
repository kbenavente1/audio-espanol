// Spanish AUDIO detection. Only `streamingOption.audios` is consulted —
// `streamingOption.subtitles` is deliberately never read, so a title with
// Spanish subtitles but no Spanish dub can never qualify.

// The API reports locales as ISO 639-2 language ("spa") + optional ISO 3166-1
// alpha-3 region ("MEX", "ESP"). Accept a few other spellings defensively.
const SPANISH_LANGS = new Set(['spa', 'es', 'esp', 'spanish']);
const SPAIN_REGIONS = new Set(['ESP', 'ES']);

export function isSpanishLocale(loc) {
  if (!loc) return false;
  const lang = String(loc.language || '').toLowerCase();
  return SPANISH_LANGS.has(lang) || lang.startsWith('es-');
}

// 'castellano' (Spain), 'latino' (any Latin American / US / 419 region), 'es' (unspecified)
export function variantOf(loc) {
  const lang = String(loc.language || '');
  const region = String(loc.region || (lang.includes('-') ? lang.split('-')[1] : '')).toUpperCase();
  if (!region) return 'es';
  if (SPAIN_REGIONS.has(region)) return 'castellano';
  return 'latino';
}

// audios entries are Locale objects; tolerate a {locale:{…}} wrapper too.
const unwrap = a => (a && a.locale ? a.locale : a);

/**
 * Returns { variants:[…], services:[…] } if any eligible streaming option
 * in `country` carries a Spanish audio track, else null.
 */
export function spanishAudio(show, country, optionTypes) {
  const options = (show.streamingOptions && show.streamingOptions[country]) || [];
  const variants = new Set();
  const services = new Set();
  for (const opt of options) {
    if (optionTypes.length && !optionTypes.includes(opt.type)) continue;
    const spanish = (opt.audios || []).map(unwrap).filter(isSpanishLocale);
    if (!spanish.length) continue;
    spanish.forEach(l => variants.add(variantOf(l)));
    services.add((opt.service && (opt.service.name || opt.service.id)) || 'unknown');
  }
  // Region-less Spanish next to an explicit variant adds nothing
  if (variants.size > 1) variants.delete('es');
  return variants.size ? { variants: [...variants].sort(), services: [...services].sort() } : null;
}
