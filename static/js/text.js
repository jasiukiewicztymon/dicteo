// Analyse du texte de la dictée : mots + ponctuation, paragraphes,
// découpage en groupes de mots, et texte à prononcer pour chaque groupe.
// Module sans DOM : testé avec `node --test`.

// Signes collés après un mot (ou isolés, rattachés au mot précédent).
const TRAIL = new Set([',', '.', ';', ':', '!', '?', '…', '»', ')']);
// Signes collés avant un mot (ou isolés, rattachés au mot suivant).
const LEAD = new Set(['«', '(', '—']);
// Fin de groupe obligatoire.
const STRONG = new Set(['.', '!', '?', '…', ';', ':']);
// Fin de groupe naturelle.
const WEAK = new Set([',', '»', ')']);
// Signes que la voix peut interpréter pour l'intonation.
const PROSODIC = new Set([',', '.', ';', ':', '!', '?', '…']);
const SENTENCE_END = new Set(['.', '!', '?', '…']);

export function normalizeRaw(raw) {
  return String(raw ?? '')
    .replace(/^﻿/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[    \t]/g, ' ')
    .replace(/\.{3,}/g, '…')
    .replace(/[“„]/g, '«')
    .replace(/”/g, '»')
    .replace(/[–―]/g, '—');
}

// Paragraphes : séparés par une ligne vide. Sans ligne vide, une ligne qui se
// termine par une ponctuation forte clôt le paragraphe (les retours à la ligne
// « de mise en page » au milieu d'une phrase sont ignorés).
export function splitParagraphs(text) {
  const t = text.trim();
  if (!t) return [];
  let paras = t.split(/\n[ ]*\n/);
  if (paras.length === 1 && t.includes('\n')) {
    paras = [];
    let current = '';
    for (const line of t.split('\n')) {
      const l = line.trim();
      if (!l) continue;
      current = current ? `${current} ${l}` : l;
      if (/[.!?…»:]$/.test(l)) {
        paras.push(current);
        current = '';
      }
    }
    if (current) paras.push(current);
  }
  return paras.map((p) => p.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

/**
 * @typedef {{text: string, pre: string[], post: string[], para: number,
 *            paraEnd: boolean, sentenceEnd: boolean}} Word
 * @returns {{words: Word[], paragraphs: number}}
 */
export function parseText(raw) {
  const paragraphs = splitParagraphs(normalizeRaw(raw));
  const words = [];
  let quoteOpen = false;

  paragraphs.forEach((para, p) => {
    let pendingPre = [];
    const first = words.length;

    for (let token of para.split(' ')) {
      if (!token) continue;
      if (/^-+$/.test(token)) token = '—'; // tiret de dialogue tapé « - »

      if (/^"+$/.test(token)) {
        // guillemet droit isolé : ouvrant ou fermant selon le contexte
        token = quoteOpen ? '»' : '«';
      }

      let s = token;
      const pre = [];
      const post = [];
      while (s.length) {
        const c = s[0];
        if (LEAD.has(c)) pre.push(c);
        else if (c === '"') { pre.push('«'); quoteOpen = true; }
        else break;
        s = s.slice(1);
      }
      while (s.length) {
        const c = s[s.length - 1];
        if (TRAIL.has(c)) post.unshift(c);
        else if (c === '"') { post.unshift('»'); quoteOpen = false; }
        else break;
        s = s.slice(0, -1);
      }
      for (const c of [...pre, ...post]) {
        if (c === '«') quoteOpen = true;
        if (c === '»') quoteOpen = false;
      }

      if (!s) {
        // ponctuation seule (typographie française : « ; », « ! », « » »…)
        for (const c of [...pre, ...post]) {
          const prev = words.length > first ? words[words.length - 1] : null;
          if (LEAD.has(c) || !prev) pendingPre.push(c);
          else prev.post.push(c);
        }
        continue;
      }

      words.push({
        text: s,
        pre: [...pendingPre, ...pre],
        post,
        para: p,
        paraEnd: false,
        sentenceEnd: false,
      });
      pendingPre = [];
    }

    if (words.length > first) {
      const last = words[words.length - 1];
      last.post.push(...pendingPre.filter((c) => !LEAD.has(c)));
      last.paraEnd = true;
    }
  });

  for (const w of words) {
    w.sentenceEnd = w.paraEnd || w.post.some((c) => SENTENCE_END.has(c));
  }
  return { words, paragraphs: paragraphs.length };
}

function breaksAfter(words, i) {
  const w = words[i];
  if (!w || w.paraEnd || i === words.length - 1) return true;
  if (w.post.some((c) => STRONG.has(c) || WEAK.has(c))) return true;
  return words[i + 1].pre.length > 0;
}

/**
 * Découpe en groupes de mots « dictables » : on coupe à la ponctuation, et
 * sinon vers `maxWords` mots, de préférence avant un mot-outil (« le »,
 * « de »…) et sans laisser un mot orphelin avant la ponctuation suivante.
 * @returns {{start: number, end: number}[]} indices de mots (end exclu)
 */
export function segmentWords(words, lang, { maxWords = 5 } = {}) {
  const isFunctionWord = (w) => lang.functionWords.has(w.text.toLowerCase());
  const segments = [];
  const hardMax = maxWords + 2;
  let start = 0;

  for (let i = 0; i < words.length; i++) {
    const n = i - start + 1;

    if (breaksAfter(words, i)) {
      segments.push({ start, end: i + 1 });
      start = i + 1;
      continue;
    }
    if (n < maxWords) continue;

    let remaining = 0; // mots restants jusqu'à la prochaine coupure naturelle
    for (let k = i + 1; k < words.length; k++) {
      remaining++;
      if (breaksAfter(words, k)) break;
    }
    if (remaining <= 2 && n < hardMax) continue; // pas de bout de phrase orphelin

    // Couper avant la série de mots-outils qui termine le groupe :
    // « nous rentrons lentement | par le chemin des écoliers »
    let k = i;
    while (k > start && isFunctionWord(words[k])) k--;
    if (k === i) {
      segments.push({ start, end: i + 1 });
      start = i + 1;
    } else if (k > start) {
      segments.push({ start, end: k + 1 });
      start = k + 1;
    } else if (n >= hardMax) {
      segments.push({ start, end: i + 1 });
      start = i + 1;
    }
  }
  if (start < words.length) segments.push({ start, end: words.length });

  // Un mot isolé entre deux virgules rejoint le groupe précédent :
  // « Les pêcheurs, inquiets, »
  const merged = [];
  for (const seg of segments) {
    const prev = merged[merged.length - 1];
    const prevLast = prev && words[prev.end - 1];
    if (
      prev && seg.end - seg.start === 1 && prev.end - prev.start < maxWords
      && !prevLast.paraEnd && !prevLast.post.some((c) => STRONG.has(c))
      && !words[seg.start].pre.length
    ) {
      prev.end = seg.end;
    } else {
      merged.push({ ...seg });
    }
  }
  return merged;
}

function punctName(lang, c) {
  return lang.punctuation[c] || '';
}

/**
 * Texte envoyé à la synthèse vocale pour les mots [start, end).
 * Avec `dictatePunctuation`, les signes sont nommés comme en classe :
 * « Le chat dort, virgule. »
 */
export function speechText(words, { start, end }, lang, { dictatePunctuation = true } = {}) {
  const parts = [];
  const name = (text) => {
    const last = parts.length - 1;
    if (last >= 0 && !/[,.;:!?…]$/.test(parts[last])) parts[last] += ',';
    parts.push(`${text},`);
  };
  for (let i = start; i < end; i++) {
    const w = words[i];
    if (dictatePunctuation) {
      for (const c of w.pre) {
        if (punctName(lang, c)) name(punctName(lang, c));
      }
    }
    const mark = w.post.find((c) => PROSODIC.has(c));
    parts.push(mark ? `${w.text}${mark}` : w.text);
    if (dictatePunctuation) {
      for (const c of w.post) {
        if (punctName(lang, c)) name(punctName(lang, c));
      }
      if (w.paraEnd && i === end - 1 && i < words.length - 1 && lang.newParagraph) {
        name(lang.newParagraph);
      }
    }
  }
  let out = parts.join(' ');
  if (dictatePunctuation) out = out.replace(/,$/, '.');
  return out;
}

/** Texte naturel (sans ponctuation dictée) découpé en morceaux de taille raisonnable. */
export function readingChunks(words, { maxChars = 320 } = {}) {
  const chunks = [];
  let sentence = [];
  let chunk = '';
  const flush = () => {
    if (chunk) chunks.push(chunk);
    chunk = '';
  };
  words.forEach((w, i) => {
    const mark = w.post.filter((c) => PROSODIC.has(c)).join('');
    sentence.push(`${w.text}${mark}`);
    if (w.sentenceEnd || i === words.length - 1) {
      const s = sentence.join(' ');
      sentence = [];
      if (chunk && chunk.length + s.length + 1 > maxChars) flush();
      chunk = chunk ? `${chunk} ${s}` : s;
      if (w.paraEnd) flush();
    }
  });
  flush();
  return chunks;
}

/** Suite de jetons (mots et signes) pour la correction. */
export function tokensForCorrection(words) {
  const tokens = [];
  words.forEach((w, wi) => {
    for (const c of w.pre) tokens.push({ type: 'punct', text: c, word: wi });
    tokens.push({ type: 'word', text: w.text, word: wi });
    for (const c of w.post) tokens.push({ type: 'punct', text: c, word: wi });
    if (w.paraEnd) tokens[tokens.length - 1].paraEnd = true;
  });
  return tokens;
}

/** Mots tapés par l'élève : le dernier est-il terminé (suivi d'une espace ou d'un signe) ? */
export function typedWords(text) {
  const { words } = parseText(text);
  const lastComplete = /[\s,.;:!?…»)"]$/.test(text) || (words.length > 0 && words[words.length - 1].post.length > 0);
  return {
    words: words.map((w) => w.text),
    complete: lastComplete ? words.length : Math.max(0, words.length - 1),
  };
}

export function estimateMinutes(words, segments) {
  // ~ 2,2 s par mot écrit à la main + temps de lecture : ordre de grandeur.
  return Math.max(1, Math.round((words.length * 2.2 + segments.length * 2) / 60));
}

// -- Affichage avec la typographie française ----------------------------------

const NNBSP = ' '; // espace fine insécable

/** Espace à placer avant `tok` (jeton { type, text }) quand il suit `prev`. */
export function spaceBefore(prev, tok) {
  if (!prev) return '';
  if (tok.type === 'punct') {
    if ([',', '.', '…', ')'].includes(tok.text)) return '';
    if ([';', ':', '!', '?', '»'].includes(tok.text)) return NNBSP;
    return ' ';
  }
  if (prev.type === 'punct') {
    if (prev.text === '«') return NNBSP;
    if (prev.text === '(') return '';
  }
  return ' ';
}

/** Texte lisible des mots [start, end). */
export function displayText(words, start = 0, end = words.length) {
  const tokens = tokensForCorrection(words.slice(start, end));
  let out = '';
  tokens.forEach((t, i) => { out += spaceBefore(tokens[i - 1], t) + t.text; });
  return out;
}
