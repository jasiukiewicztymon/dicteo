import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DictationEngine } from '../../static/js/dictation.js';
import { fr } from '../../static/js/lang/fr.js';
import { readingChunks } from '../../static/js/text.js';

const TEXT = 'Le chat dort. Le chien aboie. Fin.';
const flush = () => new Promise((r) => setImmediate(r));

// Faux lecteur : `played` garde les textes lus ; avec `hold`, la lecture attend `release()`.
function makeSpeaker() {
  const sp = {
    played: [],
    calls: [], // ordre des appels : 'play:<texte>' / 'prefetch:<texte>'
    hold: false,
    pending: null,
    async unlock() {},
    prefetched: [],
    prefetch(text, opts) {
      sp.prefetched.push({ text, opts });
      sp.calls.push(`prefetch:${text}`);
    },
    stop() {},
    play(text) {
      sp.played.push(text);
      sp.calls.push(`play:${text}`);
      if (sp.hold) {
        return new Promise((resolve) => {
          sp.pending = resolve;
        });
      }
      return Promise.resolve({ completed: true });
    },
    release() {
      const resolve = sp.pending;
      sp.pending = null;
      sp.hold = false;
      resolve?.({ completed: true });
    },
  };
  return sp;
}

async function setup(t, settings = {}, { hold = false } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const speaker = makeSpeaker();
  speaker.hold = hold;
  const engine = new DictationEngine({
    text: TEXT,
    lang: fr,
    speaker,
    settings: { relecture: false, ...settings },
  });
  await engine.start();
  await flush();
  return { engine, speaker, tick: (ms) => t.mock.timers.tick(ms) };
}

test('pause : le groupe suivant est lu après advanceDelay', async (t) => {
  const { engine, speaker, tick } = await setup(t);
  engine.input('Le chat dort. ');
  tick(1499);
  assert.equal(speaker.played.length, 1);
  tick(1);
  await flush();
  assert.equal(speaker.played.length, 2);
  assert.match(speaker.played[1], /chien/);
});

test('pause : chaque frappe relance le compte', async (t) => {
  const { engine, speaker, tick } = await setup(t);
  engine.input('Le chat dort. ');
  tick(1000);
  engine.input('Le chat dort.  ');
  tick(1000);
  assert.equal(speaker.played.length, 1);
  tick(500);
  await flush();
  assert.equal(speaker.played.length, 2);
});

test("pause : effacer annule l'avance", async (t) => {
  const { engine, speaker, tick } = await setup(t);
  engine.input('Le chat dort. ');
  tick(1000);
  engine.input('Le chat');
  tick(3000);
  await flush();
  assert.equal(speaker.played.length, 1);
});

test('pause : pas de répétition automatique pendant la pause', async (t) => {
  const { engine, speaker, tick } = await setup(t, { advanceDelay: 3, repeatDelay: 3 });
  engine.input('Le chat dort. ');
  tick(3000);
  await flush();
  assert.equal(speaker.played.length, 2);
  assert.match(speaker.played[1], /chien/);
});

test('pause : Suivant reste immédiat', async (t) => {
  const { engine, speaker } = await setup(t);
  engine.next();
  await flush();
  assert.equal(speaker.played.length, 2);
});

test('pause : à 0 s, avance immédiate', async (t) => {
  const { engine, speaker } = await setup(t, { advanceDelay: 0 });
  engine.input('Le chat dort. ');
  await flush();
  assert.equal(speaker.played.length, 2);
});

test('pause : dernier mot sans espace, au moins 1,1 s', async (t) => {
  const { engine, speaker, tick } = await setup(t, { advanceDelay: 0.5 });
  engine.input('Le chat dort');
  tick(1099);
  assert.equal(speaker.played.length, 1);
  tick(1);
  await flush();
  assert.equal(speaker.played.length, 2);
});

test("pause : écrire la suite pendant la pause n'avance que d'un groupe", async (t) => {
  const { engine, speaker, tick } = await setup(t);
  engine.input('Le chat dort. Le');
  tick(1500);
  await flush();
  assert.equal(speaker.played.length, 2);
  assert.match(speaker.played[1], /chien/);
});

test("pause : le bouton Pause annule l'avance programmée", async (t) => {
  const { engine, speaker, tick } = await setup(t);
  engine.input('Le chat dort. ');
  engine.pause();
  tick(5000);
  await flush();
  assert.equal(speaker.played.length, 1);
});

test('pause : comptée à partir de la fin de la lecture', async (t) => {
  const { engine, speaker, tick } = await setup(t, {}, { hold: true });
  engine.input('Le chat dort. ');
  tick(2000);
  assert.equal(speaker.played.length, 1);
  speaker.release();
  await flush();
  tick(1499);
  assert.equal(speaker.played.length, 1);
  tick(1);
  await flush();
  assert.equal(speaker.played.length, 2);
});

test('ttsOptions : mode dictée pour les groupes, lecture pour la lecture intégrale', async (t) => {
  const { engine } = await setup(t);
  assert.equal(engine.ttsOptions('group').mode, 'dictation');
  assert.equal(engine.ttsOptions('reading').mode, 'reading');
});

test('préchargement : la lecture intégrale est préparée avant la fin de la dictée', async (t) => {
  const { engine, speaker } = await setup(t, { relecture: true });
  const first = readingChunks(engine.words)[0];
  const isFirstChunk = (p) => p.text === first && p.opts.mode === 'reading';
  assert.equal(speaker.prefetched.some(isFirstChunk), false);
  engine.speakSegment(engine.segments.length - 2);
  assert.equal(speaker.prefetched.some(isFirstChunk), true);
});

test('préchargement : rien de la lecture intégrale quand la relecture est désactivée', async (t) => {
  const { engine, speaker } = await setup(t, { relecture: false });
  const first = readingChunks(engine.words)[0];
  engine.speakSegment(engine.segments.length - 2);
  assert.equal(speaker.prefetched.some((p) => p.text === first && p.opts.mode === 'reading'), false);
});

test('la lecture du groupe part avant les préchargements', async (t) => {
  const { engine, speaker } = await setup(t, {}, { hold: true });
  const firstPlay = speaker.calls.findIndex((c) => c.startsWith('play:'));
  const firstPrefetch = speaker.calls.findIndex((c) => c.startsWith('prefetch:'));
  assert.equal(firstPlay, 0);
  assert.ok(firstPrefetch > firstPlay);
  speaker.calls.length = 0;
  engine.speakSegment(1);
  assert.ok(speaker.calls[0].startsWith('play:'), speaker.calls.join(' | '));
  assert.ok(speaker.calls.slice(1).every((c) => c.startsWith('prefetch:')));
  speaker.release();
});

test('la lecture intégrale : le morceau k part avant le préchargement du morceau k+1', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const speaker = makeSpeaker();
  const text = 'Une phrase assez longue pour remplir un morceau. '.repeat(12);
  const engine = new DictationEngine({ text, lang: fr, speaker, settings: { prelecture: true, relecture: false } });
  const chunks = engine.readingChunks();
  assert.ok(chunks.length >= 3);
  await engine.start();
  await flush();
  const at = (call) => speaker.calls.indexOf(call);
  for (let k = 0; k + 1 < chunks.length; k++) {
    assert.ok(at(`play:${chunks[k]}`) >= 0 && at(`play:${chunks[k]}`) < at(`prefetch:${chunks[k + 1]}`), `morceau ${k}`);
  }
  // le groupe 0 est préchargé après le début de la lecture intégrale
  const group0 = engine.segmentText(0);
  assert.ok(at(`play:${chunks[0]}`) < at(`prefetch:${group0}`));
});

test('ponctuation dictée désactivée : les groupes partent en mode lecture', async (t) => {
  const { engine, speaker } = await setup(t, { punctuation: false }, { hold: true });
  assert.ok(speaker.prefetched.length > 0);
  assert.ok(speaker.prefetched.every((p) => p.opts.mode === 'reading'));
  assert.equal(engine.ttsOptions('group').mode, 'reading');
});

test('ponctuation dictée activée : les groupes partent en mode dictée', async (t) => {
  const { engine } = await setup(t, { punctuation: true }, { hold: true });
  assert.equal(engine.ttsOptions('group').mode, 'dictation');
  assert.equal(engine.ttsOptions('reading').mode, 'reading');
});
