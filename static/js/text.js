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
    .replace(/\u00ad/g, '') // trait d'union conditionnel : invisible, et refusé par la synthèse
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
 * Meilleur découpage d'un groupe de mots dont les syllabes (`syl`) dépassent
 * le plafond. `fw[i]` dit si le mot i est un mot-outil. Chaque morceau tient
 * dans le plafond ou n'a qu'un mot. On préfère, dans l'ordre : peu de coupes
 * après un mot-outil, peu de morceaux, un plus petit morceau maximal, peu de
 * morceaux d'un seul mot, puis le premier masque.
 * @returns {number[]} tailles des morceaux, dans l'ordre
 */
function bestSplit(syl, fw, maxSyllables) {
  const m = syl.length;
  let best = null;
  for (let mask = 0; mask < 1 << (m - 1); mask++) {
    const sizes = [];
    const sums = [];
    let size = 0;
    let sum = 0;
    let funcCuts = 0;
    for (let i = 0; i < m; i++) {
      size++;
      sum += syl[i];
      if (i < m - 1 && mask & (1 << i)) {
        if (fw[i]) funcCuts++;
        sizes.push(size);
        sums.push(sum);
        size = 0;
        sum = 0;
      }
    }
    sizes.push(size);
    sums.push(sum);
    if (sums.some((t, k) => t > maxSyllables && sizes[k] > 1)) continue;
    const score = [
      funcCuts,
      sizes.length,
      Math.max(...sums),
      sizes.filter((n) => n === 1).length,
    ];
    const k = best ? score.findIndex((v, i) => v !== best.score[i]) : 0;
    const better = !best || (k >= 0 && score[k] < best.score[k]);
    if (better) best = { score, sizes };
  }
  return best.sizes;
}

/**
 * Découpe en groupes de mots « dictables » : on coupe à la ponctuation, et
 * sinon vers `maxWords` mots, de préférence avant un mot-outil (« le »,
 * « de »…) et sans laisser un mot orphelin avant la ponctuation suivante.
 * Avec `maxSyllables`, un groupe plus long en syllabes est recoupé en morceaux
 * équilibrés (un mot seul peut dépasser le plafond).
 * @returns {{start: number, end: number}[]} indices de mots (end exclu)
 */
export function segmentWords(words, lang, { maxWords = 5, maxSyllables = Infinity } = {}) {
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

  // Syllabes de chaque mot, calculées une fois (seulement si un plafond existe).
  const capped = Number.isFinite(maxSyllables);
  const syl = capped ? words.map((w) => lang.syllables(w.text)) : [];
  const sylSum = (seg) => syl.slice(seg.start, seg.end).reduce((t, n) => t + n, 0);

  // Un groupe trop long en syllabes est recoupé au mieux (ses morceaux ne
  // sont plus fusionnés ensuite : la coupe a été choisie exprès).
  const bounded = [];
  for (const seg of segments) {
    const m = seg.end - seg.start;
    if (!capped || m < 2 || m > 16 || sylSum(seg) <= maxSyllables) {
      bounded.push(seg);
      continue;
    }
    const fw = words.slice(seg.start, seg.end).map(isFunctionWord);
    let from = seg.start;
    for (const size of bestSplit(syl.slice(seg.start, seg.end), fw, maxSyllables)) {
      bounded.push({ start: from, end: from + size, split: true });
      from += size;
    }
  }

  // Un mot isolé entre deux virgules rejoint le groupe précédent :
  // « Les pêcheurs, inquiets, »
  const merged = [];
  for (const seg of bounded) {
    const prev = merged[merged.length - 1];
    const prevLast = prev && words[prev.end - 1];
    if (
      prev && !seg.split && seg.end - seg.start === 1 && prev.end - prev.start < maxWords
      && !prevLast.paraEnd && !prevLast.post.some((c) => STRONG.has(c))
      && !words[seg.start].pre.length
      && (!capped || sylSum(prev) + syl[seg.start] <= maxSyllables)
    ) {
      prev.end = seg.end;
    } else {
      merged.push({ start: seg.start, end: seg.end });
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
export function readingChunks(words, { maxChars = 320, firstMaxChars = maxChars } = {}) {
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
      const limit = chunks.length === 0 ? firstMaxChars : maxChars; // premier morceau court : la lecture démarre vite
      if (chunk && chunk.length + s.length + 1 > limit) flush();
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
