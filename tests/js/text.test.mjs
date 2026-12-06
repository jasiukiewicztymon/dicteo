import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseText, segmentWords, speechText, readingChunks, typedWords, splitParagraphs } from '../../static/js/text.js';
import { fr } from '../../static/js/lang/fr.js';
import { readdirSync, readFileSync } from 'node:fs';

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

test('syllabes : un groupe trop long est recoupé en morceaux équilibrés', () => {
  const { words } = parseText("Sur des étagères bancales s'alignaient des bocaux.");
  assert.equal(segmentWords(words, fr, { maxWords: 5 }).length, 1);
  assert.deepEqual(
    show(words, segmentWords(words, fr, { maxWords: 5, maxSyllables: 8 })),
    ['Sur des étagères bancales', "s'alignaient des bocaux"],
  );
});

test('syllabes : un groupe sous le plafond ne change pas', () => {
  const { words } = parseText('Le chat dort sur le mur.');
  assert.deepEqual(
    segmentWords(words, fr, { maxWords: 7, maxSyllables: 8 }),
    segmentWords(words, fr, { maxWords: 7 }),
  );
});

test('syllabes : un mot plus long que le plafond reste seul', () => {
  const { words } = parseText('anticonstitutionnellement');
  assert.deepEqual(segmentWords(words, fr, { maxSyllables: 6 }), [{ start: 0, end: 1 }]);
});

test('syllabes : la fusion entre virgules respecte le plafond', () => {
  const { words } = parseText('Les pêcheurs, inquiets, avaient ramené leurs barques.');
  assert.ok(show(words, segmentWords(words, fr, { maxWords: 5, maxSyllables: 4 })).includes('inquiets'));
  assert.ok(show(words, segmentWords(words, fr, { maxWords: 5, maxSyllables: 5 })).includes('Les pêcheurs inquiets'));
});

test('syllabes : découpage complet des exemples pour tout plafond', () => {
  const dir = new URL('../../static/exemples/', import.meta.url);
  for (const file of readdirSync(dir)) {
    const { words } = parseText(readFileSync(new URL(file, dir), 'utf8'));
    for (let max = 6; max <= 14; max++) {
      const segs = segmentWords(words, fr, { maxWords: 5, maxSyllables: max });
      const label = `${file} @${max}`;
      assert.equal(segs[0].start, 0, label);
      assert.equal(segs.at(-1).end, words.length, label);
      segs.forEach((seg, i) => {
        if (i > 0) assert.equal(seg.start, segs[i - 1].end, label);
        if (seg.end - seg.start > 1) {
          const total = words.slice(seg.start, seg.end).reduce((t, w) => t + fr.syllables(w.text), 0);
          assert.ok(total <= max, `${label} : groupe de ${total} syllabes`);
        }
      });
    }
  }
});

test('le trait d\'union conditionnel (invisible) est retiré', () => {
  const { words } = parseText('Il est par\u00adti.');
  assert.deepEqual(words.map((w) => w.text), ['Il', 'est', 'parti']);
});

test('readingChunks : le premier morceau respecte firstMaxChars, les suivants maxChars', () => {
  const sentence = 'Le petit chat dort sur le tapis du salon.';
  const { words } = parseText(Array(10).fill(sentence).join(' '));
  const chunks = readingChunks(words, { maxChars: 120, firstMaxChars: 50 });
  assert.equal(chunks[0], sentence);
  assert.ok(chunks.slice(1).every((c) => c.length <= 120));
  assert.ok(chunks[1].length > 50);
  assert.equal(chunks.join(' '), Array(10).fill(sentence).join(' '));
  // sans l'option, comportement inchangé
  assert.equal(readingChunks(words, { maxChars: 120 })[0].length > 50, true);
});
