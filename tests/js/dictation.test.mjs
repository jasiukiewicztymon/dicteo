import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DictationEngine } from '../../static/js/dictation.js';
import { fr } from '../../static/js/lang/fr.js';

const TEXT = 'Le petit chat dort sur le muret du jardin. Il ouvre un œil quand un oiseau se pose près de lui.';

/** Faux lecteur : chaque lecture se termine aussitôt ; on garde la trace des demandes. */
function fakeSpeaker() {
  return {
    plays: [],
    prefetches: [],
    async unlock() {},
    prefetch(text, opts) { this.prefetches.push({ text, ...opts }); },
    async play(text, opts) { this.plays.push({ text, ...opts }); return { completed: true }; },
    stop() {},
  };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

async function run(freshRepeat) {
  const speaker = fakeSpeaker();
  const engine = new DictationEngine({
    text: TEXT, lang: fr, speaker, settings: { relecture: false, groupSize: 4 }, freshRepeat,
  });
  await engine.start();
  await tick();
  engine.repeat();
  await tick();
  engine.repeat();
  await tick();
  engine.next();
  await tick();
  engine.previous();
  await tick();
  engine.stop();
  return speaker;
}

test('« Répéter » demande une nouvelle prononciation quand la voix tire au hasard', async () => {
  const { plays, prefetches } = await run(true);
  const first = plays[0].text;
  assert.deepEqual(plays.map((p) => p.take), [0, 1, 2, 0, 2]);
  assert.deepEqual(plays.slice(0, 3).map((p) => p.text), [first, first, first]);
  // « Groupe précédent » rejoue la dernière prise demandée, pas l'ancienne.
  assert.equal(plays[4].text, first);
  // Les groupes suivants sont préparés avec leur propre prise.
  assert.ok(prefetches.length > 0 && prefetches.every((p) => p.take === 0 && p.mode === 'dictation'));
});

test('sans tirage au hasard, « Répéter » rejoue le même son', async () => {
  const { plays } = await run(false);
  assert.deepEqual(plays.map((p) => p.take), [0, 0, 0, 0, 0]);
});
