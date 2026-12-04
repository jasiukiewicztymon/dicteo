// Alignement mot à mot entre ce que l'élève a tapé et le texte original.
// - locate()  : où en est l'élève dans le texte (tolère fautes, oublis, ajouts)
// - correct() : correction détaillée à la fin de la dictée
// Module sans DOM : testé avec `node --test`.

/** Forme « lâche » d'un mot : minuscules, sans accents ni ponctuation. */
export function looseForm(s) {
  return String(s)
    .toLowerCase()
    .replace(/œ/g, 'oe')
    .replace(/æ/g, 'ae')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[’‘`´]/g, "'")
    .replace(/[^\p{L}\p{N}'-]/gu, '');
}

/**
 * Forme « stricte » : accents et majuscules comptent. Seules équivalences
 * admises, parce qu'elles relèvent du clavier et pas de l'orthographe :
 * apostrophe droite/courbe, « oe » pour « œ », « ae » pour « æ ».
 */
export function strictForm(s) {
  return String(s)
    .normalize('NFC')
    .replace(/[’‘`´]/g, "'")
    .replace(/œ/g, 'oe').replace(/Œ/g, 'Oe')
    .replace(/æ/g, 'ae').replace(/Æ/g, 'Ae');
}

export function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = new Array(b.length + 1);
  let cur = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= b.length; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[b.length];
}

/** Coût de substitution entre deux formes lâches, dans [0, 2]. */
function wordCost(a, b) {
  if (a === b) return 0;
  const len = Math.max(a.length, b.length) || 1;
  return (2 * levenshtein(a, b)) / len;
}

const EXTRA = 1; // mot tapé en trop
const SKIP = 0.8; // mot du texte oublié (un peu moins cher : on préfère avancer)

/**
 * Nombre de mots du texte « couverts » par ce que l'élève a tapé.
 * Alignement semi-global : tout le tapé contre un préfixe du texte.
 * Pour rester instantané sur une longue dictée, seuls les `tail` derniers mots
 * tapés sont alignés, contre les `span` mots du texte qui précèdent `limit`.
 * @param {string[]} typed   formes lâches des mots tapés
 * @param {string[]} orig    formes lâches des mots du texte
 * @param {number}   limit   ne regarder que les `limit` premiers mots du texte
 */
export function locate(typed, orig, limit = orig.length, { tail = 40, span = 120 } = {}) {
  const K = Math.min(limit, orig.length);
  let from = 0;
  let words = typed;
  let freeStart = false;
  if (typed.length > tail && K > span) {
    words = typed.slice(-tail);
    from = K - span;
    freeStart = true; // le début de la fenêtre n'est pas le début du texte
  }
  const N = K - from;
  let prev = new Float64Array(N + 1);
  let cur = new Float64Array(N + 1);
  for (let j = 0; j <= N; j++) prev[j] = freeStart ? 0 : j * SKIP;
  for (let i = 1; i <= words.length; i++) {
    cur[0] = i * EXTRA;
    const t = words[i - 1];
    for (let j = 1; j <= N; j++) {
      cur[j] = Math.min(
        prev[j - 1] + wordCost(t, orig[from + j - 1]),
        prev[j] + EXTRA,
        cur[j - 1] + SKIP,
      );
    }
    [prev, cur] = [cur, prev];
  }
  let best = 0;
  for (let j = 1; j <= N; j++) if (prev[j] < prev[best] - 1e-9) best = j;
  return from + best;
}

// ---------------------------------------------------------------------------
// Correction

function pairCost(o, t) {
  if (o.type !== t.type) return 3;
  if (o.type === 'punct') return o.text === t.text ? 0 : 1;
  if (strictForm(o.text) === strictForm(t.text)) return 0;
  const lo = looseForm(o.text);
  const lt = looseForm(t.text);
  if (lo === lt) return 0.3; // accent ou majuscule
  return wordCost(lo, lt);
}

function gapCost(token) {
  return token.type === 'punct' ? 0.9 : 1;
}

/** Nature de la faute sur un mot mal orthographié. */
export function errorKind(expected, typed) {
  if (looseForm(expected) !== looseForm(typed)) return 'orthographe';
  const noCase = (s) => strictForm(s).toLowerCase();
  if (noCase(expected) === noCase(typed)) return 'majuscule';
  return 'accent';
}

/**
 * Alignement global avec reconstruction du chemin.
 * @param {{type: 'word'|'punct', text: string}[]} orig
 * @param {{type: 'word'|'punct', text: string}[]} typed
 * @returns {{op: 'ok'|'sub'|'missing'|'extra', orig?: object, typed?: object, kind?: string}[]}
 */
export function correct(orig, typed) {
  const n = orig.length;
  const m = typed.length;
  const W = m + 1;
  const D = new Float64Array((n + 1) * W);
  const B = new Uint8Array((n + 1) * W); // 1 diag, 2 haut (oubli), 3 gauche (ajout)
  for (let i = 1; i <= n; i++) { D[i * W] = D[(i - 1) * W] + gapCost(orig[i - 1]); B[i * W] = 2; }
  for (let j = 1; j <= m; j++) { D[j] = D[j - 1] + gapCost(typed[j - 1]); B[j] = 3; }

  for (let i = 1; i <= n; i++) {
    const o = orig[i - 1];
    const go = gapCost(o);
    for (let j = 1; j <= m; j++) {
      const t = typed[j - 1];
      const diag = D[(i - 1) * W + j - 1] + pairCost(o, t);
      const up = D[(i - 1) * W + j] + go;
      const left = D[i * W + j - 1] + gapCost(t);
      let best = diag;
      let dir = 1;
      if (up < best - 1e-9) { best = up; dir = 2; }
      if (left < best - 1e-9) { best = left; dir = 3; }
      D[i * W + j] = best;
      B[i * W + j] = dir;
    }
  }

  const ops = [];
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    const dir = B[i * W + j];
    if (dir === 1) {
      const o = orig[i - 1];
      const t = typed[j - 1];
      if (o.type !== t.type) {
        ops.push({ op: 'extra', typed: t }, { op: 'missing', orig: o });
      } else if (o.type === 'word' ? strictForm(o.text) === strictForm(t.text) : o.text === t.text) {
        ops.push({ op: 'ok', orig: o, typed: t });
      } else {
        ops.push({
          op: 'sub', orig: o, typed: t,
          kind: o.type === 'word' ? errorKind(o.text, t.text) : 'ponctuation',
        });
      }
      i--; j--;
    } else if (dir === 2) {
      ops.push({ op: 'missing', orig: orig[i - 1] });
      i--;
    } else {
      ops.push({ op: 'extra', typed: typed[j - 1] });
      j--;
    }
  }
  return ops.reverse();
}

/** Bilan chiffré d'une correction. */
export function summarize(ops) {
  const s = { words: 0, wordErrors: 0, punctErrors: 0, byKind: {} };
  for (const o of ops) {
    const type = (o.orig || o.typed).type;
    if (o.orig && o.orig.type === 'word') s.words++;
    if (o.op === 'ok') continue;
    if (type === 'punct') s.punctErrors++;
    else s.wordErrors++;
    const kind = o.op === 'sub' ? o.kind : o.op === 'missing' ? (type === 'punct' ? 'ponctuation' : 'oubli') : (type === 'punct' ? 'ponctuation' : 'ajout');
    s.byKind[kind] = (s.byKind[kind] || 0) + 1;
  }
  s.accuracy = s.words ? Math.max(0, Math.round(100 * (1 - s.wordErrors / s.words))) : 0;
  return s;
}
