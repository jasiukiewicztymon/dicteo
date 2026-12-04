import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseText, segmentWords, speechText, readingChunks, typedWords, splitParagraphs } from '../../static/js/text.js';
import { fr } from '../../static/js/lang/fr.js';

const show = (words, segs) => segs.map((s) => words.slice(s.start, s.end).map((w) => w.text).join(' '));

test('ponctuation française (espaces avant ; : ! ? et guillemets)', () => {
  const { words } = parseText('Il a dit : « Viens ici ! » Puis il est parti ; enfin…');
  assert.deepEqual(words.map((w) => w.text), ['Il', 'a', 'dit', 'Viens', 'ici', 'Puis', 'il', 'est', 'parti', 'enfin']);
  assert.deepEqual(words[2].post, [':']);
  assert.deepEqual(words[3].pre, ['«']);
  assert.deepEqual(words[4].post, ['!', '»']);
  assert.deepEqual(words[8].post, [';']);
  assert.deepEqual(words[9].post, ['…']);
});

test('guillemets droits, apostrophes et tirets de dialogue', () => {
  const { words } = parseText('- "Bonjour", dit l\'homme.\n- Aujourd’hui ?');
  assert.deepEqual(words.map((w) => w.text), ['Bonjour', 'dit', "l'homme", 'Aujourd’hui']);
  assert.deepEqual(words[0].pre, ['—', '«']);
  assert.deepEqual(words[0].post, ['»', ',']);
  assert.ok(words[2].paraEnd);
  assert.deepEqual(words[3].pre, ['—']);
  assert.deepEqual(words[3].post, ['?']);
});

test('paragraphes : lignes vides, ou lignes finissant par une ponctuation forte', () => {
  assert.equal(splitParagraphs('Un.\n\nDeux.').length, 2);
  assert.equal(splitParagraphs('Une phrase coupée\nau milieu. Fin.\nAutre paragraphe.').length, 2);
});

test('groupes : coupe à la ponctuation, évite les mots-outils en fin de groupe', () => {
  const { words } = parseText('Le petit chat de la voisine dormait paisiblement sur le vieux tapis rouge du salon. Il rêvait.');
  const segs = segmentWords(words, fr, { maxWords: 4 });
  const groups = show(words, segs);
  for (const g of groups) {
    const last = g.split(' ').at(-1).toLowerCase();
    assert.ok(!fr.functionWords.has(last), `groupe finissant par un mot-outil : « ${g} »`);
  }
  assert.equal(groups.at(-1), 'Il rêvait');
  assert.equal(segs.at(-1).end, words.length);
  // chaque mot appartient à exactement un groupe
  assert.equal(segs.reduce((n, s) => n + (s.end - s.start), 0), words.length);
});

test('texte prononcé avec et sans ponctuation dictée', () => {
  const { words } = parseText('Le chat dort, sur le tapis.\n\nIl rêve.');
  const segs = segmentWords(words, fr, { maxWords: 5 });
  assert.equal(speechText(words, segs[0], fr), 'Le chat dort, virgule.');
  assert.equal(speechText(words, segs[1], fr), 'sur le tapis. point, à la ligne.');
  assert.equal(speechText(words, segs[2], fr), 'Il rêve. point.');
  assert.equal(speechText(words, segs[0], fr, { dictatePunctuation: false }), 'Le chat dort,');
});

test('guillemets dictés', () => {
  const { words } = parseText('Il cria : « Au secours ! »');
  const segs = segmentWords(words, fr, { maxWords: 5 });
  assert.deepEqual(show(words, segs), ['Il cria', 'Au secours']);
  assert.equal(speechText(words, segs[1], fr), "ouvrez les guillemets, Au secours! point d'exclamation, fermez les guillemets.");
});

test('lecture intégrale en morceaux', () => {
  const { words } = parseText('Un. Deux, trois.\n\nQuatre !');
  assert.deepEqual(readingChunks(words), ['Un. Deux, trois.', 'Quatre!']);
});

test('mots tapés : le dernier mot est-il terminé ?', () => {
  assert.deepEqual(typedWords('Le petit ch'), { words: ['Le', 'petit', 'ch'], complete: 2 });
  assert.deepEqual(typedWords('Le petit chat '), { words: ['Le', 'petit', 'chat'], complete: 3 });
  assert.deepEqual(typedWords('Le petit chat,'), { words: ['Le', 'petit', 'chat'], complete: 3 });
  assert.deepEqual(typedWords(''), { words: [], complete: 0 });
});
