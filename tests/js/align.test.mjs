import { test } from 'node:test';
import assert from 'node:assert/strict';
import { locate, correct, summarize, looseForm, errorKind } from '../../static/js/align.js';
import { parseText, tokensForCorrection } from '../../static/js/text.js';

const L = (s) => s.split(' ').filter(Boolean).map(looseForm);
const ORIG = L('le petit chat dormait sur le tapis du salon');

test('locate : texte exact', () => {
  assert.equal(locate(L('le petit chat'), ORIG), 3);
  assert.equal(locate([], ORIG), 0);
});

test('locate : fautes, mot oublié, mot ajouté', () => {
  assert.equal(locate(L('le peti chas dormé'), ORIG), 4);
  assert.equal(locate(L('le chat dormait'), ORIG), 4); // « petit » oublié
  assert.equal(locate(L('le petit petit chat'), ORIG), 3); // mot en trop
});

test('locate : du charabia ne fait pas avancer', () => {
  assert.equal(locate(L('xqz'), ORIG), 0);
});

test('locate : rapide sur un long texte', () => {
  const words = Array.from({ length: 500 }, (_, i) => `mot${i % 37}x${i % 11}`);
  const t0 = performance.now();
  const pos = locate(words.slice(0, 480), words, 500);
  const ms = performance.now() - t0;
  assert.equal(pos, 480);
  assert.ok(ms < 150, `${ms} ms`);
});

test('locate : la fenêtre glissante donne le même résultat que l\'alignement complet', () => {
  // Texte pseudo-aléatoire à partir d'un petit vocabulaire (beaucoup de mots répétés).
  const vocab = L('le la les un une de du des et chat chien maison jardin pluie soleil tombe dort court vite lentement sur sous dans petit grand');
  let seed = 7;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const orig = Array.from({ length: 260 }, () => vocab[Math.floor(rand() * vocab.length)]);
  for (const upto of [60, 130, 200, 250]) {
    // fautes sur un mot sur 7, un mot oublié sur 23
    const typed = orig.slice(0, upto).map((w, i) => (i % 7 === 3 ? w + 'e' : w)).filter((_, i) => i % 23 !== 5);
    const full = locate(typed, orig, upto + 10, { tail: Infinity });
    assert.equal(full, upto);
    assert.equal(locate(typed, orig, upto + 10), full);
  }
});

test('correction détaillée', () => {
  const orig = tokensForCorrection(parseText("Le chat d'Émile dort, sur le tapis.").words);
  const typed = tokensForCorrection(parseText("le chats d’Emile dort sur le le tapis.").words);
  const ops = correct(orig, typed);
  const errors = ops.filter((o) => o.op !== 'ok').map((o) => [o.op, o.orig?.text, o.typed?.text, o.kind]);
  assert.deepEqual(errors, [
    ['sub', 'Le', 'le', 'majuscule'],
    ['sub', 'chat', 'chats', 'orthographe'],
    ['sub', "d'Émile", 'd’Emile', 'accent'],
    ['missing', ',', undefined, undefined],
    ['extra', undefined, 'le', undefined],
  ]);
  const s = summarize(ops);
  assert.equal(s.words, 7);
  assert.equal(s.wordErrors, 4);
  assert.equal(s.punctErrors, 1);
});

test('œ tapé « oe » accepté, accents exigés', () => {
  assert.equal(errorKind('élève', 'eleve'), 'accent');
  const ops = correct(
    tokensForCorrection(parseText('Mon cœur bat.').words),
    tokensForCorrection(parseText('Mon coeur bat.').words),
  );
  assert.ok(ops.every((o) => o.op === 'ok'));
});
