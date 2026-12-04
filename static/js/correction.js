// Affichage de la correction : copie annotée « au stylo rouge »,
// tableau des erreurs et bilan chiffré.

import { spaceBefore } from './text.js';

const KIND_LABELS = {
  orthographe: 'Orthographe',
  accent: 'Accent',
  majuscule: 'Majuscule',
  oubli: 'Mot oublié',
  ajout: 'Mot en trop',
  ponctuation: 'Ponctuation',
};

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else node.setAttribute(k, v);
  }
  for (const c of children) node.append(c);
  return node;
}

function ruby(base, annotation, cls) {
  return el('ruby', { class: cls }, base, el('rp', {}, '('), el('rt', {}, annotation), el('rp', {}, ')'));
}

/** Copie corrigée : le texte de l'élève, annoté. */
export function renderCorrected(container, ops) {
  container.replaceChildren();
  let p = el('p');
  let prev = null;

  for (const o of ops) {
    const shown = o.op === 'extra' ? o.typed : o.orig;
    p.append(spaceBefore(prev, shown));
    prev = shown;

    if (o.op === 'ok') {
      p.append(o.typed.text);
    } else if (o.op === 'sub') {
      p.append(ruby(el('s', {}, o.typed.text), o.orig.text, 'sub'));
    } else if (o.op === 'missing') {
      if (o.orig.type === 'punct') {
        p.append(el('span', { class: 'miss-p', title: 'Signe oublié' }, o.orig.text));
      } else {
        p.append(ruby(el('span', {}, '‸'), o.orig.text, 'miss'));
      }
    } else {
      p.append(el('s', { class: 'extra', title: 'En trop' }, o.typed.text));
    }

    if (o.orig?.paraEnd) {
      container.append(p);
      p = el('p');
      prev = null;
    }
  }
  if (p.childNodes.length) container.append(p);
}

function describe(token, lang) {
  if (!token) return el('span', { class: 'none' }, 'rien');
  if (token.type === 'punct') {
    const name = lang.punctuation[token.text];
    return name ? `${token.text}  (${name})` : token.text;
  }
  return token.text;
}

export function renderErrors(tbody, ops, lang) {
  tbody.replaceChildren();
  for (const o of ops) {
    if (o.op === 'ok') continue;
    const type = (o.orig || o.typed).type;
    let kind = o.kind;
    if (!kind) kind = type === 'punct' ? 'ponctuation' : o.op === 'missing' ? 'oubli' : 'ajout';
    tbody.append(el('tr', {},
      el('td', {}, describe(o.typed, lang)),
      el('td', {}, describe(o.orig, lang)),
      el('td', {}, el('span', { class: `tag tag-${kind}` }, KIND_LABELS[kind] || kind)),
    ));
  }
}

export function renderScore(card, summary) {
  const { wordErrors, punctErrors, accuracy, byKind } = summary;
  const perfect = wordErrors === 0 && punctErrors === 0;
  card.classList.toggle('perfect', perfect);
  card.querySelector('#score-number').textContent = String(wordErrors);
  card.querySelector('#score-label').textContent = wordErrors > 1 ? 'fautes' : 'faute';

  const chip = (html, cls = '') => {
    const c = el('span', { class: `chip ${cls}` });
    c.innerHTML = html;
    return c;
  };
  const details = card.querySelector('#score-details');
  details.replaceChildren();
  if (perfect) {
    details.append(chip('Copie parfaite, bravo !', 'good'));
  }
  details.append(chip(`<b>${accuracy} %</b> de mots justes`, accuracy >= 90 ? 'good' : ''));
  details.append(chip(`<b>${punctErrors}</b> erreur${punctErrors > 1 ? 's' : ''} de ponctuation`));
  const s = (n) => (n > 1 ? 's' : '');
  const parts = {
    accent: (n) => `erreur${s(n)} d'accent`,
    majuscule: (n) => `erreur${s(n)} de majuscule`,
    oubli: (n) => `mot${s(n)} oublié${s(n)}`,
    ajout: (n) => `mot${s(n)} en trop`,
  };
  for (const [k, label] of Object.entries(parts)) {
    const n = byKind[k];
    if (n) details.append(chip(`dont <b>${n}</b> ${label(n)}`));
  }
}
