// Per-headline text-metrics: a JavaScript port of the Python dev-time measurement
// pipeline (scripts/headline-analysis/). Computes the same surface features per
// headline so articles can be decorated with metric scores at ingest time in CI.
//
// NLP backbone: compromise.js instead of spaCy. The token stream is reconstructed
// from compromise terms plus their pre/post punctuation so punctuation-sensitive
// scans (sentence breaks, inverted attribution) work like the spaCy token stream.
//
// Validated against the Python oracle in .working/metrics-validation/.

import nlp from 'compromise';

import {
  EVENT_ACTIONS,
  TIME_PLACE,
  CAUSAL,
  CONSEQUENCE,
  ATTRIBUTION,
  ANONYMOUS_SOURCE,
  PRIMARY_EVIDENCE,
  RESEARCH_CLAIM,
  CONTEXT,
  PUBLIC_INTEREST,
  ORIGINALITY,
  EXPLANATORY,
  EXPLICIT_CURIOSITY,
  DIRECT_SERVICE_PACKAGING,
  LEGACY_BAIT,
  SENSATIONAL,
  PERSONAL_LIFE,
  CELEBRITY_CUE,
  TEASER_VERBS,
  ORG_HINT,
  QUOTED_SPAN,
  AMBIGUOUS_EVENT_WORDS,
  EVENT_CONTEXT_ACTIONS,
  EVENT_RECORD_ACTIONS,
  SERVICE_TASK_FRAME,
  EVENT_NOUN_LEMMAS,
  SPEECH_EVENT_RESCUE,
  SPEECH_EVENT_LEMMAS,
  MARKET_NOMINAL_MOVEMENT,
  INFLECTED_EVENT_SURFACE,
  EVENT_NOUN_COMPLEMENT_HEADS,
  NOUN_HEAVY_EVENT_LEMMAS,
  NUM_WORDS,
  SCALE_WORDS,
  ORDINAL_WORDS,
  LISTICLE_NUMERIC_FRAME,
  STRONG_QUANTITY,
  NUMERIC_RANGE,
  EVIDENCE_DOCUMENT_TOKENS,
  EVIDENCE_VISUAL_TOKENS,
  EVIDENCE_RESEARCH_TOKENS,
  AMBIGUOUS_EVIDENCE_TOKENS,
  STANDALONE_CONTENT_OBJECTS,
  EVIDENCE_MODIFIERS,
  EMPIRICAL_EVIDENCE_FORMS,
  EVIDENCE_DISCLOSURE_FORMS,
  LEGAL_TESTIMONY_SURFACE,
  DIRECT_SPEECH_FORMS,
  ANNOUNCEMENT_SPEECH_FORMS,
  PAST_SPEECH_FORMS,
  SPECIFIC_SPEAKER_ROLES,
  VAGUE_SPEAKER_ROLES,
  VAGUE_ATTRIBUTION_SURFACE,
  CURIOSITY_STOCK_TEASER,
  TRAILING_ELLIPSIS,
  LIST_WITHHOLDING_FRAME,
  OPEN_LIST_WITHHOLDING_FRAME,
  WITHHELD_EXAMPLES_BEHAVIOUR,
  WITHHELD_REASON_FRAME,
  RESOLUTION_GAP_FRAME,
  WITHHELD_TIMING_FRAME,
  REACTION_GAP_FRAME,
  EMPHATIC_GAP_FRAME,
  VAGUE_REFERENCE_TERMS,
  FOLLOWUP_QUESTION_FRAME,
  TEACHING_WITHHOLDING_FRAME,
  UNRESOLVED_FINDING_QUESTION_FRAME,
  VERBAL_WITHHOLDING_FRAME,
  BODY_STRONG_EVIDENCE_SURFACE,
  BODY_TESTIMONY_SURFACE,
  COUNTRY_RE,
  COUNTRY_ACRONYM_RE
} from './text-metrics-lexicon.js';

// Static lemma pool extracted from spaCy once (dev-time). Do not recompute.
const EVENT_LEMMAS = new Set(["acquire","acquit","add","admit","adopt","agree","announce","appeal","appoint","approve","arrest","arrive","attack","authorise","authorize","ban","beat","block","bomb","bombing","break","burn","buy","cancel","change","charge","choose","clear","clearing","climb","close","closing","collapse","condemn","confirm","convict","crash","cut","debut","decide","decline","decrease","defeat","delay","delete","deny","die","discover","drop","earn","elect","enact","erupt","escape","evacuate","expand","expel","explode","expose","extend","fail","fall","file","find","fire","flood","flooding","halt","hire","hit","impeach","increase","indict","infect","injure","introduce","invade","investigate","issue","jail","kill","launch","lose","merge","name","ok","okay","oke","oks","open","order","oust","outperform","overturn","pass","plead","pledge","plummet","postpone","prosecute","protest","publish","quit","raze","reach","record","recover","reduce","reject","release","remove","repeal","rescue","resign","restart","resume","retire","return","revive","rise","roll","rule","sack","sanction","scrap","scrutinise","scrutinize","seek","seize","select","sell","sentence","set","settle","shift","ship","shipping","shoot","shut","sign","sink","slump","soar","stab","steal","stole","storm","strike","sue","surge","survive","suspend","target","torch","tumble","undergo","undergoe","underperform","underperformed","underwent","unveil","update","uphold","vote","warn","win","withdraw","wound"]);


const PLACE_FALSE_POSITIVE_ENTITIES = new Set(('ai,man city,manchester city,man united,nvidia,poundland,netflix,f1,badenoch,duran,infantino,burnham,isak,tributes,steam,pochettino,ebola,liv golf,kompany,haaland,titan,ubisoft,us,osimhen,grand slam,game pass,bungie,atlus,the ocarina of time,toy story,infinity ward,night city,zombies,navi,dungeon,south park,alien,ninja gaiden,lost ark,the game awards,grand theft auto,grey cup,uconn,magician,g20,bundesliga,carney,prabowo,clavius,audi korea,premium bonds,fedex,wawa,royal,ea,lammens,mississippi senate,qa').split(','));
const PLACE_CONTEXT_REQUIRED_ENTITIES = new Set(('liverpool,newcastle,sunderland,brighton,ipswich,leeds,barcelona,madrid,milan,brugge,sporting,washington,warren,hollywood,delta,belmont,lexington,west,hamilton,reading,victoria,chelsea,arsenal,portland,oakland,memphis,st. thomas,le havre,rome,jerusalem').split(','));
const PLACE_GEO_SUFFIX_RE = /^(?:city|county|province|state|island|islands|coast|airport|hospital|prison|school|university|council|police|border|harbour|harbor|beach|port|region|district|highway|runway)\b/i;
const LOCATIVE_PREFIX_RE = /\b(?:in|at|near|across|around|throughout|inside|outside|off|from|to|into|towards?|on)\s+(?:the\s+)?$/i;

// ---------------------------------------------------------------------------
// Tokenizer: compromise terms + pre/post punctuation reconstructed into a flat
// token stream with offsets, shaped like the spaCy token list the Python code scans.
// ---------------------------------------------------------------------------

function mapPos(tags) {
  const t = new Set(tags);
  const pos = new Set();
  if (t.has('Verb') || t.has('Infinitive') || t.has('Gerund') || t.has('PastTense') || t.has('PresentTense') || t.has('Auxiliary') || t.has('Participle') || t.has('PhrasalVerb')) pos.add('VERB');
  if (t.has('ProperNoun') || t.has('Person') || t.has('FirstName') || t.has('LastName') || t.has('Place') || t.has('Organization') || t.has('Country') || t.has('City') || t.has('Region')) pos.add('PROPN');
  else if (t.has('Noun') || t.has('Pronounced') || t.has('Uncountable') || t.has('Singular') || t.has('Plural')) pos.add('NOUN');
  if (t.has('Pronoun')) pos.add('PRON');
  if (t.has('Adjective') || t.has('Comparable') || t.has('Comparative') || t.has('Superlative')) pos.add('ADJ');
  if (t.has('Adverb')) pos.add('ADV');
  if (t.has('Value') || t.has('Cardinal') || t.has('Ordinal') || t.has('Money') || t.has('Percent') || t.has('NumericValue') || t.has('Year') || t.has('Multiple') || t.has('Fraction')) pos.add('NUM');
  if (t.has('Determiner') || t.has('Article') || t.has('Possessive')) pos.add('DET');
  if (t.has('Preposition')) pos.add('ADP');
  if (t.has('Conjunction')) pos.add('CCONJ');
  if (t.has('Acronym')) pos.add('PROPN');
  if (t.has('Date') || t.has('Month') || t.has('WeekDay') || t.has('Time')) pos.add('NOUN');
  return pos;
}

function tokenize(title, doc) {
  doc = doc || nlp(title);
  const terms = doc.json({ terms: { whitespace: true } });
  const tokens = [];
  let offset = 0;
  for (const sentence of terms) {
    for (const term of sentence.terms) {
      const pre = term.pre || '';
      const post = term.post || '';
      // Emit punctuation from pre
      for (const ch of pre) {
        if (/\s/.test(ch)) { offset += 1; continue; }
        tokens.push({ text: ch, lower: ch, pos: new Set(), isPunct: true, isAlpha: false, start: offset, end: offset + 1 });
        offset += 1;
      }
      const start = offset;
      const text = term.text;
      offset += text.length;
      const pos = mapPos(term.tags || []);
      tokens.push({ text, lower: text.toLowerCase(), pos, tags: new Set(term.tags || []), isPunct: false, isAlpha: /^[A-Za-z][A-Za-z'’\-]*$/.test(text) || /^[a-z]/.test(text), start, end: offset });
      for (const ch of post) {
        if (/\s/.test(ch)) { offset += 1; continue; }
        tokens.push({ text: ch, lower: ch, pos: new Set(), isPunct: true, isAlpha: false, start: offset, end: offset + 1 });
        offset += 1;
      }
    }
  }
  return tokens;
}

function extractEntities(title, doc) {
  // Entity spans via compromise, with char offsets located in the original string.
  doc = doc || nlp(title);
  const ents = [];
  const addMatches = (matches, label) => {
    for (const m of matches) {
      const text = m.text || m.normal;
      if (!text) continue;
      const idx = title.toLowerCase().indexOf(text.toLowerCase());
      ents.push({ text, label, start: idx, end: idx + text.length });
    }
  };
  try { addMatches(doc.people().json(), 'PERSON'); } catch {}
  try { addMatches(doc.places().json(), 'GPE'); } catch {}
  try { addMatches(doc.organizations().json(), 'ORG'); } catch {}
  return ents;
}

// ---------------------------------------------------------------------------
// Feature logic — direct ports of the Python detectors.
// ---------------------------------------------------------------------------

function eventSurfaceLemmas(token) {
  const surface = token.lower;
  const candidates = new Set([surface]);
  if (surface.endsWith('ies') && surface.length > 3) candidates.add(surface.slice(0, -3) + 'y');
  if (surface.endsWith('s') && surface.length > 1) candidates.add(surface.slice(0, -1));
  if (surface.endsWith('es') && surface.length > 2) { candidates.add(surface.slice(0, -2)); candidates.add(surface.slice(0, -2) + 'e'); }
  if (surface.endsWith('ed') && surface.length > 2) {
    candidates.add(surface.slice(0, -2));
    candidates.add(surface.slice(0, -2) + 'e');
    const stem = surface.slice(0, -2);
    if (stem.length > 1 && stem[stem.length - 1] === stem[stem.length - 2]) candidates.add(stem.slice(0, -1));
  }
  if (surface.endsWith('ing') && surface.length > 3) {
    candidates.add(surface.slice(0, -3));
    candidates.add(surface.slice(0, -3) + 'e');
    const stem = surface.slice(0, -3);
    if (stem.length > 1 && stem[stem.length - 1] === stem[stem.length - 2]) candidates.add(stem.slice(0, -1));
  }
  return candidates;
}

function isPunct(t) { return t.isPunct; }
function hasPos(t, p) { return t.pos.has(p); }

function subjectObjectVerbShape(tokenList, index) {
  const token = tokenList[index];
  const surface = token.lower;
  if (!INFLECTED_EVENT_SURFACE.test(surface)) return false;
  let subject = false;
  for (let prior = index - 1; prior > Math.max(-1, index - 4); prior--) {
    const item = tokenList[prior];
    if (isPunct(item)) break;
    if (['NOUN','PROPN','PRON'].some(p => hasPos(item, p))) { subject = true; break; }
    if (['ADJ','ADV','NUM','DET'].some(p => hasPos(item, p))) continue;
    break;
  }
  if (!subject) return false;
  if (surface.endsWith('ed')) return true;
  let following = null;
  for (let later = index + 1; later < Math.min(tokenList.length, index + 4); later++) {
    const item = tokenList[later];
    if (isPunct(item)) break;
    following = item;
    break;
  }
  if (!following || !['NOUN','PROPN','PRON','DET','ADJ','NUM','ADV'].some(p => hasPos(following, p))) return false;
  const lemmas = eventSurfaceLemmas(token);
  if (['release','launch','update'].some(x => lemmas.has(x)) && (EVENT_NOUN_COMPLEMENT_HEADS.has(following.lower) || following.lower === 'of')) return false;
  return true;
}

function subjectOnlyVerbShape(tokenList, index) {
  const token = tokenList[index];
  const surface = token.lower;
  if (!INFLECTED_EVENT_SURFACE.test(surface)) return false;
  const lemmas = eventSurfaceLemmas(token);
  if ([...NOUN_HEAVY_EVENT_LEMMAS].some(x => lemmas.has(x))) return false;
  for (let prior = index - 1; prior > Math.max(-1, index - 4); prior--) {
    const item = tokenList[prior];
    if (isPunct(item)) break;
    if (hasPos(item, 'PROPN') || hasPos(item, 'PRON')) return true;
    if (['ADJ','ADV','NUM','DET'].some(p => hasPos(item, p))) continue;
    break;
  }
  return false;
}

function titleishShare(title) {
  const alpha = title.match(/\b[A-Za-z][A-Za-z'’\-]*\b/g) || [];
  if (alpha.length < 5) return false;
  const later = alpha.slice(1);
  return later.filter(w => /^[A-Z]/.test(w)).length / later.length >= 0.35;
}

function detectEventActionSingle(title, tokenList) {
  if (EVENT_CONTEXT_ACTIONS.test(title) || EVENT_RECORD_ACTIONS.test(title)) return 1;
  let speechHit = false;
  let weakActionHit = false;
  for (let index = 0; index < tokenList.length; index++) {
    const token = tokenList[index];
    if (token.isPunct) continue;
    const candidates = eventSurfaceLemmas(token);
    const speechLemma = [...candidates].find(c => SPEECH_EVENT_LEMMAS.has(c));
    const actionLemma = [...candidates].find(c => EVENT_LEMMAS.has(c));
    let verbal = hasPos(token, 'VERB');
    if (!verbal && token.lower.endsWith('ed')) {
      // Copula+participle passive ("is delayed", "was cancelled"): compromise tags
      // the participle as an adjective where spaCy marks it verbal. Rescue only
      // when the preceding non-punct token is a copula.
      for (let back = index - 1; back >= 0; back--) {
        const bt = tokenList[back];
        if (bt.isPunct) continue;
        if (['is','are','was','were','be','been','being','am'].includes(bt.lower)) verbal = true;
        break;
      }
    }
    const strongRescue = !verbal && subjectObjectVerbShape(tokenList, index);
    const weakRescue = !verbal && !strongRescue && subjectOnlyVerbShape(tokenList, index);
    if (!verbal && !strongRescue && !weakRescue) continue;
    if (speechLemma) { speechHit = true; continue; }
    if (!actionLemma) continue;
    if (actionLemma === 'roll') {
      const following = tokenList.slice(index + 1, index + 3).map(t => t.lower).join(' ');
      if (!following.includes('out')) continue;
    }
    if (AMBIGUOUS_EVENT_WORDS.has(actionLemma) && !EVENT_CONTEXT_ACTIONS.test(title)) continue;
    if (verbal || strongRescue) return 1;
    weakActionHit = true;
  }
  const titleish = titleishShare(title);
  if (weakActionHit) return 0.75;
  if (speechHit || (titleish && SPEECH_EVENT_RESCUE.test(title))) return 0.5;
  const nominalEvent = tokenList.some(t => [...eventSurfaceLemmas(t)].some(c => EVENT_NOUN_LEMMAS.has(c)) && (hasPos(t, 'NOUN') || hasPos(t, 'PROPN')));
  return (nominalEvent || MARKET_NOMINAL_MOVEMENT.test(title)) ? 0.5 : 0;
}

function crudeTruecaseVariant(title) {
  // Lowercase every capitalised non-acronym word after the first. Compromise's
  // tagger reads title-case verbs as proper nouns/adjectives; a lowercased variant
  // recovers verbal evidence the same way the Python pipeline's statistical
  // truecaser does. Used ONLY as an event-detection parse input.
  if (!titleishShare(title)) return null;
  const words = title.split(/(\s+)/);
  let seenFirst = false;
  const out = words.map(w => {
    if (!/^[A-Za-z]/.test(w)) return w;
    if (!seenFirst) { seenFirst = true; return w; }
    if (/^[A-Z][a-z]/.test(w) && !/^[A-Z]+$/.test(w)) return w.toLowerCase();
    return w;
  });
  const variant = out.join('');
  return variant !== title ? variant : null;
}

export function detectEventAction(title, tokenList) {
  if (SERVICE_TASK_FRAME.test(title)) return 0;
  if (tokenList) {
    const base = detectEventActionSingle(title, tokenList);
    const variant = crudeTruecaseVariant(title);
    if (!variant) return base;
    const variantTokens = tokenize(variant);
    return Math.max(base, detectEventActionSingle(title, variantTokens));
  }
  // No-parser fallback: bare regex matching like the Python blank-tokeniser path.
  const matches = [...title.matchAll(new RegExp(EVENT_ACTIONS.source, 'gi'))];
  for (const match of matches) {
    if (!AMBIGUOUS_EVENT_WORDS.has(match[0].toLowerCase())) return 1;
  }
  return (matches.length && EVENT_CONTEXT_ACTIONS.test(title)) ? 1 : 0;
}

export function quantifiedSpecificity(title, tokenList) {
  if (STRONG_QUANTITY.test(title)) return 1.0;
  let score = /\b(?:19|20)\d{2}\b/.test(title) ? 0.5 : 0.0;
  if (NUMERIC_RANGE.test(title)) score = Math.max(score, 0.75);
  if (!tokenList) return score;
  const listicle = LISTICLE_NUMERIC_FRAME.test(title);
  const tokens = tokenList;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const low = token.lower;
    let value = 0.0;
    if (/^\d+(?:[.,]\d+)?$/.test(token.text)) {
      const prev = i ? tokens[i - 1] : null;
      const nxt = i + 1 < tokens.length ? tokens[i + 1] : null;
      const isYear = token.text.length === 4 && /^\d+$/.test(token.text) && +token.text >= 1900 && +token.text <= 2100;
      if (isYear) value = Math.max(value, 0.5);
      else if ((prev && hasPos(prev, 'PROPN')) || (nxt && hasPos(nxt, 'PROPN'))) value = Math.min(value, 0.15);
      else if (listicle) value = Math.min(value, 0.25);
      else if (prev && ['at','age','aged'].includes(prev.lower)) value = Math.max(value, 1.0);
      else value = Math.max(value, 0.75);
    } else if (NUM_WORDS.has(low)) {
      const nxt = i + 1 < tokens.length ? tokens[i + 1] : null;
      if (low === 'one' && nxt && nxt.lower === 'of') value = 0.0;
      else if (nxt && (hasPos(nxt, 'NOUN') || hasPos(nxt, 'PROPN'))) value = listicle ? 0.25 : 0.75;
      else if (['hundred','thousand','million','billion'].includes(low)) value = 0.5;
    } else if (SCALE_WORDS.has(low)) value = 0.5;
    else if (ORDINAL_WORDS.has(low)) value = 0.25;
    score = Math.max(score, value);
  }
  return score;
}

function normalisePlaceEntity(text) {
  let value = String(text).trim().toLowerCase().replace(/\s+/g, ' ');
  value = value.replace(/[’']s$/, '').replace(/^[ .,:;|]+|[ .,:;|]+$/g, '');
  return value;
}

function locativePlaceContext(title, ent) {
  const prefix = title.slice(0, ent.start).replace(/\s+$/, '');
  const suffix = title.slice(ent.end).replace(/^\s+/, '');
  return LOCATIVE_PREFIX_RE.test(prefix) || PLACE_GEO_SUFFIX_RE.test(suffix);
}

export function timePlaceAnchor(title, tokenList, ents) {
  if (TIME_PLACE.test(title) || COUNTRY_RE.test(title) || COUNTRY_ACRONYM_RE.test(title)) return 1;
  if (!ents) return 0;
  let score = 0.0;
  for (const ent of ents) {
    if (!['GPE','LOC','FAC'].includes(ent.label)) continue;
    const normalised = normalisePlaceEntity(ent.text);
    if (!normalised || PLACE_FALSE_POSITIVE_ENTITIES.has(normalised)) continue;
    const locative = locativePlaceContext(title, ent);
    if (ent.label === 'FAC') {
      if (locative) score = Math.max(score, 0.5);
      continue;
    }
    if (PLACE_CONTEXT_REQUIRED_ENTITIES.has(normalised) && !locative) continue;
    score = Math.max(score, 1.0);
  }
  return score;
}

export function explanatoryFraming(title) {
  if (EXPLANATORY.test(title)) return 1;
  if (EXPLICIT_CURIOSITY.test(title)) return 0;
  const lower = title.toLowerCase();
  if (/^\s*(?:why|how)\b/.test(lower)) return 1;
  if (/^\s*what\b.{0,90}\?\s*$/.test(lower)) return 1;
  if (/\bwhat\b.{1,55}\bmeans?\b/.test(lower)) return 1;
  if (/^\s*inside\b/.test(lower)) return 1;
  return 0;
}

export function contextComparison(title, tokenList) {
  if (CONTEXT.test(title)) return 1;
  if (/\b(?:amid|following)\b/i.test(title)) return 0.75;
  if (/\b(?:after|before)\b/i.test(title)) return 0.5;
  if (tokenList && tokenList.some(t => t.tags && t.tags.has('Comparative') && !['more','less','fewer'].includes(t.lower))) return 0.5;
  return 0;
}

function tokensBetweenHaveSentenceBreak(tokens, start, end) {
  const [lo, hi] = start < end ? [start, end] : [end, start];
  for (let i = lo + 1; i < hi; i++) {
    if (['.', '|', '…'].includes(tokens[i].text)) return true;
  }
  return false;
}

function nearbySurfaceIndex(tokens, start, stop, forms, excludeIndex = -1) {
  for (let j = Math.max(0, start); j < Math.min(tokens.length, stop); j++) {
    if (j === excludeIndex) continue;
    if (forms.has(tokens[j].lower)) return j;
  }
  return -1;
}

function speakerStrengthBefore(tokens, verbIndex) {
  let inspected = 0;
  for (let j = verbIndex - 1; j > Math.max(-1, verbIndex - 7); j--) {
    const tok = tokens[j];
    if (isPunct(tok)) {
      if ([',', ':', ';'].includes(tok.text)) break;
      continue;
    }
    const lower = tok.lower;
    inspected += 1;
    if (SPECIFIC_SPEAKER_ROLES.has(lower)) return 1.0;
    if (VAGUE_SPEAKER_ROLES.has(lower)) return 0.5;
    if (hasPos(tok, 'PROPN')) return 1.0;
    if (hasPos(tok, 'NOUN') || hasPos(tok, 'PRON')) return 0.0;
    if (['ADJ','DET','NUM','ADP','CCONJ','ADV'].some(p => hasPos(tok, p))) continue;
    if (inspected >= 5) break;
  }
  return 0.0;
}

function speakerStrengthAfter(tokens, verbIndex) {
  if (verbIndex > 0 && ![',', ':', ';', '"', '”', "'", '”'].includes(tokens[verbIndex - 1].text) && verbIndex > 2) return 0.0;
  let inspected = 0;
  for (let j = verbIndex + 1; j < Math.min(tokens.length, verbIndex + 7); j++) {
    const tok = tokens[j];
    if (isPunct(tok)) continue;
    const lower = tok.lower;
    if (['the','a','an','his','her','their'].includes(lower)) continue;
    inspected += 1;
    if (hasPos(tok, 'PROPN') || (/^[A-Z]/.test(tok.text) && tok.isAlpha)) return 1.0;
    if (SPECIFIC_SPEAKER_ROLES.has(lower)) return 1.0;
    if (VAGUE_SPEAKER_ROLES.has(lower)) return 0.5;
    if (inspected >= 4) break;
  }
  return 0.0;
}

export function evidenceSurfaceFeatures(title, tokenList, ents) {
  const tokens = tokenList;
  const flags = {
    document_object_surface: false, research_object_surface: false, visual_object_surface: false,
    weak_typed_object_surface: false, document_empirical_surface: false, research_empirical_surface: false,
    visual_empirical_surface: false, modified_evidence_surface: false, document_disclosure_surface: false,
    legal_testimony_surface: LEGAL_TESTIMONY_SURFACE.test(title),
    direct_testimony_surface: false, direct_testimony_vague_speaker: false,
    announcement_surface: false, vague_attribution_surface: VAGUE_ATTRIBUTION_SURFACE.test(title),
  };
  const anchorSurface = TIME_PLACE.test(title) || STRONG_QUANTITY.test(title) ||
    (ents || []).some(e => ['PERSON','ORG','GPE','LOC','PRODUCT','EVENT','LAW','NORP'].includes(e.label));

  const normObj = tok => {
    const lower = tok.lower;
    if (lower === 'datum') return 'data';
    if (lower === 'analyses') return 'analysis';
    return lower;
  };

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.isPunct) continue;
    const obj = normObj(tok);
    if (hasPos(tok, 'NOUN') || hasPos(tok, 'PROPN')) {
      const inDocument = EVIDENCE_DOCUMENT_TOKENS.has(obj);
      const inVisual = EVIDENCE_VISUAL_TOKENS.has(obj);
      const inResearch = EVIDENCE_RESEARCH_TOKENS.has(obj);
      if (inDocument || inVisual || inResearch) {
        flags.document_object_surface = flags.document_object_surface || inDocument;
        flags.research_object_surface = flags.research_object_surface || inResearch;
        flags.visual_object_surface = flags.visual_object_surface || inVisual;
        if (!AMBIGUOUS_EVIDENCE_TOKENS.has(obj) && !STANDALONE_CONTENT_OBJECTS.has(obj) && !inVisual && (!hasPos(tok, 'PROPN') || /^[a-z]/.test(tok.text))) {
          flags.weak_typed_object_surface = true;
        }
        const end = Math.min(tokens.length, i + 7);
        const verbIndex = nearbySurfaceIndex(tokens, i + 1, end, EMPIRICAL_EVIDENCE_FORMS, i);
        const compoundObject = i + 1 < tokens.length && (hasPos(tokens[i + 1], 'NOUN') || hasPos(tokens[i + 1], 'PROPN')) && !EMPIRICAL_EVIDENCE_FORMS.has(tokens[i + 1].lower);
        if (verbIndex >= 0 && !compoundObject && !tokensBetweenHaveSentenceBreak(tokens, i, verbIndex)) {
          if (inDocument) flags.document_empirical_surface = true;
          if (inVisual) flags.visual_empirical_surface = true;
          if (inResearch) flags.research_empirical_surface = true;
        }
        const modifierIndex = nearbySurfaceIndex(tokens, Math.max(0, i - 4), i, EVIDENCE_MODIFIERS);
        if (modifierIndex >= 0 && !tokensBetweenHaveSentenceBreak(tokens, modifierIndex, i)) flags.modified_evidence_surface = true;
        const beforeIndex = nearbySurfaceIndex(tokens, Math.max(0, i - 5), i, EVIDENCE_DISCLOSURE_FORMS);
        const afterIndex = nearbySurfaceIndex(tokens, i + 1, Math.min(tokens.length, i + 5), EVIDENCE_DISCLOSURE_FORMS);
        const disclosureIndex = beforeIndex >= 0 ? beforeIndex : afterIndex;
        if (disclosureIndex >= 0 && !tokensBetweenHaveSentenceBreak(tokens, disclosureIndex, i)) flags.document_disclosure_surface = true;
      }
    }
    const lower = tok.lower;
    if (DIRECT_SPEECH_FORMS.has(lower) || ANNOUNCEMENT_SPEECH_FORMS.has(lower)) {
      const passiveFragment = PAST_SPEECH_FORMS.has(lower) && i + 1 < tokens.length && tokens[i + 1].lower === 'to';
      const negated = Array.from({ length: Math.min(3, i) }, (_, k) => tokens[i - 1 - k]).some(t => t && ['not',"n't",'never','no','cannot',"can't","don't","doesn't","didn't","won't"].includes(t.lower));
      if (!passiveFragment && !negated) {
        const strength = Math.max(speakerStrengthBefore(tokens, i), speakerStrengthAfter(tokens, i));
        if (strength > 0) {
          if (DIRECT_SPEECH_FORMS.has(lower)) {
            flags.direct_testimony_surface = true;
            if (strength < 1) flags.direct_testimony_vague_speaker = true;
          } else {
            flags.announcement_surface = true;
          }
        }
      }
    }
  }

  const strongDocument = flags.document_empirical_surface || flags.visual_empirical_surface || flags.legal_testimony_surface || (flags.document_disclosure_surface && flags.document_object_surface);
  const strongResearch = flags.research_empirical_surface || flags.modified_evidence_surface;
  const quotePresent = QUOTED_SPAN.test(title);
  const primaryRegex = PRIMARY_EVIDENCE.test(title);
  const researchRegex = RESEARCH_CLAIM.test(title);

  let score = 0.0;
  if (strongDocument || primaryRegex) score = 1.0;
  else if (strongResearch) score = 0.8;
  else if (flags.direct_testimony_surface && !flags.direct_testimony_vague_speaker) {
    score = 0.6;
    if (quotePresent || anchorSurface) score = Math.min(0.7, score + 0.05);
  }
  else if (researchRegex) score = 0.45;
  else if (flags.weak_typed_object_surface) score = 0.25;
  else if (flags.direct_testimony_surface) score = 0.35;
  else if (flags.announcement_surface) score = 0.25;
  else if (flags.vague_attribution_surface) score = 0.15;

  let strength = 0;
  if (strongDocument || primaryRegex) strength = 4;
  else if (strongResearch) strength = 3;
  else if (flags.direct_testimony_surface || researchRegex || flags.weak_typed_object_surface) strength = 2;
  else if (flags.announcement_surface || flags.vague_attribution_surface) strength = 1;

  flags.evidence_surface_score = score;
  flags.evidence_surface_strength = strength;
  flags.evidence_anchor_surface = anchorSurface;
  flags.quote_testimony_surface = quotePresent && flags.direct_testimony_surface;
  return flags;
}

export function bodyEvidenceSurfaceScore(text) {
  text = String(text || '');
  if (BODY_STRONG_EVIDENCE_SURFACE.test(text)) return 1.0;
  if (BODY_TESTIMONY_SURFACE.test(text)) return 0.6;
  if (VAGUE_ATTRIBUTION_SURFACE.test(text)) return 0.15;
  return 0.0;
}

function noisyOr(weights) {
  let remaining = 1.0;
  for (const w of weights) remaining *= 1.0 - Math.min(Math.max(w, 0), 1);
  return 1.0 - remaining;
}

export function curiosityGapFeatures(title, tokenList, ents, { eventAction = 0, numeric = 0, timePlace = 0, evidenceScore = 0, explanatory = 0, directService = 0 } = {}) {
  const words = tokenList.filter(t => t.isAlpha);
  const lowers = words.map(t => t.lower);
  const nWords = Math.max(words.length, 1);
  const whWords = new Set(['what','why','how','when','where','who','which']);
  const forwardishWords = new Set([...whWords, 'this','these','that','those','here','there']);
  const pronounLexicon = new Set(['i','me','my','we','us','our','you','your','he','him','his','she','her','they','them','their','it','its']);
  const pronounCount = words.filter(t => hasPos(t, 'PRON') || pronounLexicon.has(t.lower)).length;
  const determinerCount = words.filter(t => hasPos(t, 'DET')).length;
  const whCount = lowers.filter(x => whWords.has(x)).length;
  const forwardishCount = lowers.filter(x => forwardishWords.has(x)).length;
  const pronounDensity = pronounCount / nWords;
  const determinerDensity = determinerCount / nWords;
  const whDensity = whCount / nWords;
  const forwardishDensity = forwardishCount / nWords;

  const firstAlpha = words.length ? words[0].lower : '';
  const secondPos = words.length > 1 ? words[1].pos : new Set();
  const unresolvedStart = ['it','this','that'].includes(firstAlpha) && !secondPos.has('NOUN') && !secondPos.has('PROPN');
  const narrativePronounHook = ['i','we','she','he','they'].includes(firstAlpha) && /\b(?:then|but|until|after|when)\b|,/.test(title);
  const questionForm = title.includes('?');

  let mechanismGap = false;
  const tokensNoPunct = tokenList.filter(t => !t.isPunct);
  for (let i = 0; i < tokensNoPunct.length - 1; i++) {
    if (tokensNoPunct[i].lower !== 'how') continue;
    const following = tokensNoPunct.slice(i + 1, Math.min(tokensNoPunct.length, i + 10));
    if (!following.length || ['to','do','does','can','could','should','would','you','we'].includes(following[0].lower)) continue;
    if (following.slice(1).some(x => hasPos(x, 'VERB') && x.lower.endsWith('ing') || /ing$/.test(x.lower))) {
      mechanismGap = true;
      break;
    }
  }

  const flags = {
    stock_teaser_surface: CURIOSITY_STOCK_TEASER.test(title),
    trailing_ellipsis_surface: TRAILING_ELLIPSIS.test(title),
    listicle_withholding_surface: LIST_WITHHOLDING_FRAME.test(title) || OPEN_LIST_WITHHOLDING_FRAME.test(title),
    mechanism_gap_surface: mechanismGap,
    teaching_withholding_surface: TEACHING_WITHHOLDING_FRAME.test(title),
    unresolved_finding_question_surface: UNRESOLVED_FINDING_QUESTION_FRAME.test(title),
    verbal_withholding_surface: VERBAL_WITHHOLDING_FRAME.test(title),
    withheld_examples_surface: WITHHELD_EXAMPLES_BEHAVIOUR.test(title),
    withheld_reason_surface: WITHHELD_REASON_FRAME.test(title),
    resolution_gap_surface: RESOLUTION_GAP_FRAME.test(title),
    withheld_timing_surface: WITHHELD_TIMING_FRAME.test(title),
    reaction_gap_surface: REACTION_GAP_FRAME.test(title),
    emphatic_gap_surface: EMPHATIC_GAP_FRAME.test(title),
    vague_reference_surface: VAGUE_REFERENCE_TERMS.test(title),
    followup_question_surface: FOLLOWUP_QUESTION_FRAME.test(title),
    unresolved_forward_start: unresolvedStart,
    narrative_pronoun_hook: narrativePronounHook,
  };

  const weights = [];
  if (flags.trailing_ellipsis_surface) weights.push(0.30);
  if (flags.listicle_withholding_surface) weights.push(0.38);
  if (flags.mechanism_gap_surface) weights.push(0.32);
  if (flags.teaching_withholding_surface) weights.push(0.32);
  if (flags.unresolved_finding_question_surface) weights.push(0.34);
  if (flags.verbal_withholding_surface) weights.push(0.32);
  if (flags.withheld_examples_surface) weights.push(0.40);
  if (flags.withheld_reason_surface) weights.push(0.42);
  if (flags.resolution_gap_surface) weights.push(0.38);
  if (flags.withheld_timing_surface) weights.push(0.28);
  if (flags.reaction_gap_surface) weights.push(0.28);
  if (flags.emphatic_gap_surface) weights.push(0.58);
  if (flags.vague_reference_surface) weights.push(0.30);
  if (flags.followup_question_surface) weights.push(0.20);
  if (flags.unresolved_forward_start) weights.push(0.36);
  if (flags.narrative_pronoun_hook) weights.push(0.30);

  const structuralWeights = [];
  if (pronounDensity >= 0.14) structuralWeights.push(0.10);
  if (determinerDensity >= 0.24) structuralWeights.push(0.08);
  if (forwardishDensity >= 0.12) structuralWeights.push(0.10);
  if (whCount && questionForm) structuralWeights.push(0.08);
  let structural = noisyOr(structuralWeights);
  const moderate = noisyOr(weights);

  const entityCount = (ents || []).filter(e => ['PERSON','ORG','GPE','LOC','PRODUCT','EVENT','WORK_OF_ART','NORP','LAW','FAC'].includes(e.label)).length;
  let specificityPoints = Math.min(entityCount, 2);
  specificityPoints += numeric >= 0.75 ? 1.0 : numeric > 0 ? 0.5 : 0.0;
  specificityPoints += timePlace >= 0.75 ? 1.0 : timePlace > 0 ? 0.5 : 0.0;
  specificityPoints += eventAction ? 0.5 : 0.0;

  let attenuation = 1.0;
  if (specificityPoints >= 2.0) attenuation = 0.65;
  else if (specificityPoints >= 1.0) attenuation = 0.82;
  structural *= attenuation;
  if (!weights.length && (directService || explanatory)) structural = Math.min(structural, 0.14);
  else if (!weights.length && questionForm) structural = Math.min(structural, 0.20);

  let stockScore = 0.0;
  if (/\b(?:can you guess|guess who|you won't believe|you won't expect)\b/i.test(title)) stockScore = 0.95;
  else if (/\b(?:the secret of|secret behind|what they don't tell you|what nobody tells you|what no one tells you|big clue)\b/i.test(title)) stockScore = 0.86;
  else if (/\b(?:the one thing|the truth about)\b/i.test(title)) stockScore = 0.58;
  else if (/\bthe (?:incredible|shocking|surprising|strange|weird|unexpected|bizarre|real|simple) reason\b/i.test(title)) stockScore = 0.78;
  else if (/\b(?:what happened to|find out why)\b/i.test(title)) stockScore = 0.62;

  const combinedModerate = (weights.length || structural) ? noisyOr([moderate, structural]) : 0.0;
  const score = Math.max(stockScore, Math.min(1.0, combinedModerate));

  return {
    ...flags,
    curiosity_gap_score: score,
    curiosity_pronoun_density: pronounDensity,
    curiosity_determiner_density: determinerDensity,
    curiosity_wh_density: whDensity,
    curiosity_forwardish_density: forwardishDensity,
    curiosity_specificity_points: specificityPoints,
    curiosity_structural_load: structural,
  };
}

// ---------------------------------------------------------------------------
// Top-level orchestration: the full per-headline feature set.
// ---------------------------------------------------------------------------

function promoteCapitalisedProperNouns(title, tokenList) {
  if (titleishShare(title)) return;
  let pastInitial = false;
  for (const t of tokenList) {
    if (t.isPunct) continue;
    if (!pastInitial) { pastInitial = true; continue; }
    if (t.isAlpha && /^[A-Z]/.test(t.text) && t.text.length > 1) {
      if (hasPos(t, 'NOUN') && !hasPos(t, 'PROPN')) t.pos.add('PROPN');
    }
  }
}

export function analyseHeadline(title) {
  title = String(title || '');
  const doc = nlp(title);
  const tokenList = tokenize(title, doc);
  promoteCapitalisedProperNouns(title, tokenList);
  const ents = extractEntities(title, doc);
  const words = tokenList.filter(t => t.isAlpha);

  // Casing diagnostics on the original string
  const stringTokens = title.match(/\b[A-Za-z][A-Za-z'’\-]*\b/g) || [];
  let capTokens = 0;
  stringTokens.forEach((text, i) => {
    if (/^[A-Z]+$/.test(text) && text.length > 1) capTokens++;
    else if (/^[A-Z]/.test(text) && /^[a-z]/.test(text.slice(1)) && i > 0) capTokens++;
  });
  const capMulti = (title.match(/\b[A-Z][a-z]+(?:\s+(?:of|the|and|[A-Z][a-z]+)){1,4}\b/g) || []).length;
  const acronym = (title.match(/\b[A-Z]{2,}(?:\d+)?\b/g) || []).length;
  const nerNamed = ents.some(e => ['PERSON','ORG','GPE','LOC','PRODUCT','EVENT','WORK_OF_ART','NORP','LAW','FAC'].includes(e.label));
  const namedEntity = (capMulti > 0 || acronym > 0 || ORG_HINT.test(title) || nerNamed) ? 1 : 0;

  const eventAction = detectEventAction(title, tokenList);
  const numeric = quantifiedSpecificity(title, tokenList);
  const timePlace = timePlaceAnchor(title, tokenList, ents);
  const causal = CAUSAL.test(title) ? 1 : 0;
  const consequence = CONSEQUENCE.test(title) ? 1 : 0;
  const context = contextComparison(title, tokenList);
  const publicInterest = PUBLIC_INTEREST.test(title) ? 1 : 0;
  const original = ORIGINALITY.test(title) ? 1 : 0;
  const explanatory = explanatoryFraming(title);
  const primaryEvidence = PRIMARY_EVIDENCE.test(title);
  const researchClaim = RESEARCH_CLAIM.test(title);
  const evidenceFeatures = evidenceSurfaceFeatures(title, tokenList, ents);
  const evidenceScore = evidenceFeatures.evidence_surface_score;

  const explicitGap = EXPLICIT_CURIOSITY.test(title) ? 1 : 0;
  const packagingText = title.replace(new RegExp(QUOTED_SPAN.source, 'g'), ' ');
  let directService = DIRECT_SERVICE_PACKAGING.test(packagingText) ? 1 : 0;
  const legacyBait = LEGACY_BAIT.test(title) ? 1 : 0;
  const question = title.includes('?') ? 1 : 0;
  const personal = PERSONAL_LIFE.test(title);
  const celebrity = CELEBRITY_CUE.test(title);
  const sens = SENSATIONAL.test(title);
  const teaserVerb = TEASER_VERBS.test(title);
  const lifestyleDetail = /\b(?:flaunts?|pos(?:es|ed|ing) for|bikini|outfit|fashion|red carpet|rare photo|rare snap|snapshots?|love life|sex life|cosmetic surgery|plastic surgery|steps out|inside .* home)\b/i.test(title);
  const intimateLifestyleDetail = /\b(?:bikini|red carpet|rare photo|rare snap|love life|sex life|weight loss|weight gain|cosmetic surgery|plastic surgery|steps out|inside .* home|holiday snaps)\b/i.test(title);
  const personNameProxy = capMulti > 0;
  const personalSensational = (sens || (personal && (celebrity || lifestyleDetail || (personNameProxy && teaserVerb))) || (celebrity && lifestyleDetail) || (personNameProxy && intimateLifestyleDetail)) ? 1 : 0;

  const curiosityFeatures = curiosityGapFeatures(title, tokenList, ents, {
    eventAction, numeric, timePlace, evidenceScore, explanatory, directService,
  });
  const curiosityGapScore = curiosityFeatures.curiosity_gap_score;

  const raw = [eventAction, numeric, timePlace, causal, consequence, evidenceScore, context, explanatory, 1 - curiosityGapScore, 1 - directService, 1 - personalSensational];
  const titleValue = raw.reduce((a, b) => a + b, 0) / raw.length;

  return {
    word_count: words.length,
    event_clarity: eventAction,
    quantified_specificity: numeric,
    time_place_anchor: timePlace,
    causal_explanation: causal,
    material_consequence: consequence,
    evidence_provenance: evidenceScore,
    context_comparison: context,
    explanatory_framing: explanatory,
    original_reporting_signal: original,
    curiosity_gap: curiosityGapScore,
    direct_service_packaging: directService,
    sensational_personal: personalSensational,
    low_explicit_curiosity_gap: 1 - curiosityGapScore,
    low_direct_service_packaging: 1 - directService,
    low_sensational_personal: 1 - personalSensational,
    title_value_signal: titleValue,
    named_entity: namedEntity,
    question_form: question,
    sensational_word: sens ? 1 : 0,
    attribution: ATTRIBUTION.test(title) ? 1 : 0,
    anonymous_source: ANONYMOUS_SOURCE.test(title) ? 1 : 0,
    evidence_strength: primaryEvidence ? 2 : researchClaim ? 1 : 0,
    evidence_surface_strength: evidenceFeatures.evidence_surface_strength,
    curiosity_surfaces: Object.fromEntries(Object.entries(curiosityFeatures).filter(([k]) => k.endsWith('_surface') || k.endsWith('_start') || k.endsWith('_hook')).map(([k, v]) => [k, v ? 1 : 0])),
    evidence_surfaces: Object.fromEntries(Object.entries(evidenceFeatures).filter(([k]) => k.endsWith('_surface')).map(([k, v]) => [k, v ? 1 : 0])),
  };
}

// Compact per-article decoration hash for ingestion: small, ordered, rounded.
export function metricsForArticle(title) {
  const f = analyseHeadline(title);
  const r2 = x => Math.round(x * 100) / 100;
  return {
    event: r2(f.event_clarity),
    quantified: r2(f.quantified_specificity),
    timePlace: r2(f.time_place_anchor),
    causal: f.causal_explanation,
    consequence: f.material_consequence,
    evidence: r2(f.evidence_provenance),
    context: r2(f.context_comparison),
    explanatory: f.explanatory_framing,
    curiosity: r2(f.curiosity_gap),
    service: f.direct_service_packaging,
    sensational: f.sensational_personal,
    value: r2(f.title_value_signal),
  };
}
