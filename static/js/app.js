// Interface de Dictéo : choix du texte, réglages, dictée, correction.

import { fr } from './lang/fr.js';
import { parseText, segmentWords, estimateMinutes, tokensForCorrection, displayText } from './text.js';
import { correct, summarize } from './align.js';
import { Speaker } from './audio.js';
import { pickVoice } from './voices.js';
import { DictationEngine, DEFAULT_SETTINGS } from './dictation.js';
import { renderCorrected, renderErrors, renderScore } from './correction.js';

const lang = fr;

const SAMPLES = [
  { file: 'exemples/le-chat.txt', title: 'Le chat paresseux', level: 'CE2' },
  { file: 'exemples/le-marche.txt', title: 'Le marché du samedi', level: 'CM1' },
  { file: 'exemples/la-tempete.txt', title: 'La tempête', level: 'Collège' },
];

const $ = (id) => document.getElementById(id);

const store = {
  get(key, fallback) {
    try {
      const v = localStorage.getItem(`dicteo.${key}`);
      return v == null ? fallback : JSON.parse(v);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try { localStorage.setItem(`dicteo.${key}`, JSON.stringify(value)); } catch { /* stockage plein ou désactivé */ }
  },
};

const ENGINE_LABELS = { piper: 'Piper', supertonic: 'Supertonic' };

const VOICE_STATUS = {
  chargement: 'Voix Supertonic en préparation. Au premier lancement, le modèle (environ 400 Mo) se télécharge.',
  indisponible: 'Voix Supertonic indisponibles : détails dans le journal du serveur.',
};

const state = {
  text: '',
  title: '',
  settings: { ...DEFAULT_SETTINGS, ...store.get('settings', {}) },
  voices: [],
  voice: null,
  voicesLoading: false,
  voiceIds: null,
  voicesTimer: null,
  speaker: new Speaker(),
  engine: null,
  snap: null,
};

// ---------------------------------------------------------------------------
// Utilitaires

let toastTimer = null;
function toast(message, ms = 5000) {
  const t = $('toast');
  t.textContent = message;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

function showView(name) {
  for (const v of ['setup', 'dictation', 'correction']) $(`view-${v}`).hidden = v !== name;
  window.scrollTo({ top: 0 });
  if (name === 'setup' && state.voicesLoading) loadVoices();
}

function plural(n, word) {
  return `${n} ${word}${n > 1 ? 's' : ''}`;
}

// ---------------------------------------------------------------------------
// 1. Le texte

async function decodeFile(file) {
  const buf = await file.arrayBuffer();
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    // Fichiers enregistrés sous Windows (Bloc-notes ancien, Word « texte brut »)
    return new TextDecoder('windows-1252').decode(buf);
  }
}

function setText(text, title) {
  const { words } = parseText(text);
  if (!words.length) {
    toast('Ce texte ne contient aucun mot à dicter.');
    return;
  }
  state.text = text;
  state.title = title || 'Texte collé';
  store.set('text', { text: state.text, title: state.title });
  renderSource();
}

function clearText() {
  state.text = '';
  state.title = '';
  store.set('text', null);
  $('paste-input').value = '';
  $('file-input').value = '';
  renderSource();
}

function renderSource() {
  const loaded = Boolean(state.text);
  $('source-empty').hidden = loaded;
  $('source-loaded').hidden = !loaded;
  if (loaded) {
    const { words } = parseText(state.text);
    const segments = segmentWords(words, lang, { maxWords: state.settings.groupSize, maxSyllables: state.settings.maxSyllables });
    $('doc-title').textContent = state.title;
    $('doc-stats').textContent =
      `${plural(words.length, 'mot')} · ${plural(segments.length, 'groupe')} · environ ${estimateMinutes(words, segments)} min`;
    if ($('preview').open) renderPreview();
  }
  updateStartButton();
}

function renderPreview() {
  const body = $('preview-body');
  body.replaceChildren();
  const { words } = parseText(state.text);
  const segments = segmentWords(words, lang, { maxWords: state.settings.groupSize, maxSyllables: state.settings.maxSyllables });
  let p = null;
  let para = -1;
  for (const seg of segments) {
    if (words[seg.start].para !== para) {
      para = words[seg.start].para;
      p = document.createElement('p');
      body.append(p);
    } else {
      const sep = document.createElement('span');
      sep.className = 'sep';
      sep.textContent = '|';
      p.append(sep);
    }
    const span = document.createElement('span');
    span.className = 'grp';
    span.textContent = displayText(words, seg.start, seg.end);
    p.append(span);
  }
}

function updateStartButton() {
  const ready = Boolean(state.text) && state.voices.length > 0;
  $('start').disabled = !ready;
  const hint = $('start-hint');
  if (!state.voices.length) {
    hint.textContent = state.voicesLoading ? 'Chargement des voix…' : state.voicesError || 'Chargement des voix…';
  } else if (!state.text) {
    hint.textContent = "Choisissez d'abord un texte.";
  } else {
    hint.textContent = 'Mettez votre casque ou montez le son, puis écrivez ce que vous entendez.';
  }
}

function setupSource() {
  const input = $('file-input');
  const zone = $('dropzone');

  const loadFile = async (file) => {
    if (!file) return;
    if (file.size > 500_000) {
      toast('Fichier trop volumineux pour une dictée (500 Ko maximum).');
      return;
    }
    try {
      setText(await decodeFile(file), file.name.replace(/\.[^.]+$/, ''));
    } catch {
      toast('Impossible de lire ce fichier.');
    }
  };

  input.addEventListener('change', () => loadFile(input.files[0]));
  zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('over'));
  zone.addEventListener('drop', (e) => {
    e.preventDefault();
    zone.classList.remove('over');
    loadFile(e.dataTransfer.files[0]);
  });

  $('paste-ok').addEventListener('click', () => {
    const text = $('paste-input').value;
    if (!text.trim()) {
      toast('Collez un texte dans la zone ci-dessus.');
      return;
    }
    const firstLine = text.trim().split('\n')[0];
    setText(text, firstLine.length <= 60 ? firstLine : 'Texte collé');
  });

  const list = $('sample-list');
  for (const sample of SAMPLES) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn';
    b.textContent = `${sample.title} · ${sample.level}`;
    b.addEventListener('click', async () => {
      try {
        const res = await fetch(sample.file);
        if (!res.ok) throw new Error(res.statusText);
        setText(await res.text(), sample.title);
      } catch {
        toast("Impossible de charger l'exemple.");
      }
    });
    list.append(b);
  }

  $('doc-change').addEventListener('click', clearText);
  $('preview').addEventListener('toggle', () => { if ($('preview').open) renderPreview(); });

  const saved = store.get('text', null);
  if (saved?.text) {
    state.text = saved.text;
    state.title = saved.title;
  }
  renderSource();
}

// ---------------------------------------------------------------------------
// 2. Réglages

function speedLabel(scale) {
  if (scale <= 1.12) return 'normale';
  if (scale <= 1.45) return 'posée';
  if (scale <= 1.75) return 'lente';
  return 'très lente';
}

function saveSettings() {
  store.set('settings', state.settings);
}

function setupSettings() {
  const s = state.settings;

  const speed = $('speed');
  const showSpeed = () => { $('speed-out').textContent = speedLabel(s.speed); };
  speed.value = String(Math.round(100 / s.speed));
  speed.addEventListener('input', () => {
    s.speed = Math.round((100 / Number(speed.value)) * 100) / 100;
    showSpeed();
    saveSettings();
  });
  showSpeed();

  // Curseur numérique : valeur initiale, texte de sortie (aussi lu par les
  // lecteurs d'écran via aria-valuetext), enregistrement, rappel facultatif.
  const bindRange = (id, key, format, onInput) => {
    const input = $(id);
    const show = () => {
      const text = format(s[key]);
      $(`${id}-out`).textContent = text;
      input.setAttribute('aria-valuetext', text);
    };
    input.value = String(s[key]);
    input.addEventListener('input', () => {
      s[key] = Number(input.value);
      show();
      saveSettings();
      onInput?.();
    });
    show();
  };

  bindRange('group-size', 'groupSize', (n) => `≈ ${n}`, renderSource);
  bindRange('max-syllables', 'maxSyllables', (n) => `${n}`, renderSource);
  bindRange('advance-delay', 'advanceDelay', (n) => `${String(n).replace('.', ',')} s`);
  bindRange('repeat-delay', 'repeatDelay', (n) => `${n} s`);

  const maxRepeats = $('max-repeats');
  maxRepeats.value = String(s.maxRepeats);
  if (maxRepeats.value !== String(s.maxRepeats)) maxRepeats.value = '3';
  maxRepeats.addEventListener('change', () => { s.maxRepeats = Number(maxRepeats.value); saveSettings(); });

  const from = $('repeat-from');
  from.value = s.repeatFrom;
  from.addEventListener('change', () => { s.repeatFrom = from.value; saveSettings(); });

  for (const key of ['punctuation', 'prelecture', 'relecture']) {
    const box = $(key);
    box.checked = Boolean(s[key]);
    box.addEventListener('change', () => { s[key] = box.checked; saveSettings(); });
  }

  const voice = $('voice');
  voice.addEventListener('change', () => { s.voice = voice.value; state.voice = voice.value; saveSettings(); });

  const test = $('voice-test');
  test.addEventListener('click', async () => {
    test.disabled = true;
    try {
      await state.speaker.unlock();
      await state.speaker.play(lang.sampleVoiceText, { voice: state.voice, speed: s.speed, pause: 0.3, mode: 'reading' });
    } catch (err) {
      toast(err.message);
    } finally {
      test.disabled = false;
    }
  });
}

async function loadVoices() {
  const select = $('voice');
  try {
    const res = await fetch(`/api/voices?lang=${encodeURIComponent(lang.code)}`);
    if (!res.ok) throw new Error(String(res.status));
    const data = await res.json();
    state.voices = data.voices;
    if (!state.voices.length) {
      state.voicesError = 'Aucune voix française installée sur le serveur (voir le README).';
    }
    // La liste n'est reconstruite que si les identifiants changent : un lecteur d'écran
    // ne doit pas relire la liste, ni perdre sa place, à chaque relecture.
    const ids = state.voices.map((v) => v.id).join('|');
    if (ids !== state.voiceIds) {
      state.voiceIds = ids;
      select.replaceChildren();
      // Avec plusieurs moteurs, les voix sont rangées par moteur.
      const engines = [...new Set(state.voices.map((v) => v.engine || 'piper'))];
      for (const name of engines) {
        let parent = select;
        if (engines.length > 1) {
          parent = document.createElement('optgroup');
          parent.label = ENGINE_LABELS[name] || name;
          select.append(parent);
        }
        for (const v of state.voices.filter((x) => (x.engine || 'piper') === name)) {
          const opt = document.createElement('option');
          opt.value = v.id;
          opt.textContent = lang.voiceLabels[v.id] || `${v.name} (${v.quality})`;
          parent.append(opt);
        }
      }
    }
    // state.settings.voice reste la préférence ; state.voice est la voix réellement utilisée.
    state.voice = pickVoice(state.voices, state.settings.voice, data.default);
    if (select.value !== (state.voice || '')) select.value = state.voice || '';
    const engineState = data.engines?.supertonic;
    state.voicesLoading = engineState === 'chargement';
    setVoiceStatus(VOICE_STATUS[engineState] || '');
  } catch {
    state.voicesError = 'Le serveur de synthèse vocale ne répond pas. Lancez-le avec « python -m server ».';
    // Pendant le chargement, voicesLoading reste vrai : la relecture reprend après un redémarrage.
    if (state.voicesLoading) setVoiceStatus('Le serveur ne répond pas : nouvel essai dans quelques secondes.');
  }
  updateStartButton();
  // Tant que le moteur charge, que les réglages sont affichés et que l'onglet est visible, on relit la liste.
  clearTimeout(state.voicesTimer);
  if (state.voicesLoading && !$('view-setup').hidden && document.visibilityState === 'visible') {
    state.voicesTimer = setTimeout(loadVoices, 3000);
  }
}

/** N'écrit la ligne d'état des voix que si elle change (pas de relecture inutile par un lecteur d'écran). */
function setVoiceStatus(text) {
  const status = $('voice-status');
  if (status.textContent !== text) status.textContent = text;
  status.hidden = !text;
}

// Onglet de nouveau visible : la relecture suspendue reprend.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') {
    // Onglet masqué : plus aucune requête en arrière-plan.
    clearTimeout(state.voicesTimer);
    state.voicesTimer = null;
  } else if (state.voicesLoading && !$('view-setup').hidden) {
    loadVoices();
  }
});

// ---------------------------------------------------------------------------
// 3. Dictée

const answer = () => $('answer');
const RING = 2 * Math.PI * 9;

function startDictation() {
  if (state.engine) state.engine.stop();
  const engine = new DictationEngine({
    text: state.text,
    lang,
    speaker: state.speaker,
    settings: { ...state.settings, voice: state.voice },
  });
  state.engine = engine;
  engine.addEventListener('change', (e) => renderStatus(e.detail));

  const area = answer();
  area.value = '';
  showView('dictation');
  renderStatus(engine.snapshot());
  area.focus();
  engine.start().catch((err) => toast(err.message));
}

function statusInfo(snap) {
  if (snap.error) {
    const retry = snap.phase === 'dictation' ? ' — « Reprendre » pour réessayer.' : '';
    return { state: 'error', title: 'La voix ne répond pas', sub: snap.error + retry };
  }
  switch (snap.phase) {
    case 'ready':
      return { state: 'idle', title: 'Préparation…', sub: '' };
    case 'prelecture':
      return { state: 'speaking', title: 'Écoutez le texte en entier', sub: 'La dictée commencera ensuite.' };
    case 'relecture':
      return { state: 'speaking', title: 'Relecture du texte', sub: 'Vérifiez votre copie pendant la lecture.' };
    case 'done':
      return { state: 'done', title: 'Dictée terminée', sub: 'Relisez-vous, puis cliquez sur « Terminer et corriger ».' };
    default:
      break;
  }
  if (snap.paused) return { state: 'paused', title: 'En pause', sub: 'Cliquez sur « Reprendre » pour réécouter le groupe.' };
  if (snap.speaking) {
    return {
      state: 'speaking',
      title: snap.repeats > 0 ? 'Je répète…' : 'Écoutez…',
      sub: `Groupe ${snap.seg + 1} sur ${snap.total}`,
    };
  }
  if (snap.waitingManual) {
    return { state: 'manual', title: 'À vous !', sub: 'Échap pour réécouter · Ctrl + Entrée pour continuer' };
  }
  return { state: 'waiting', title: "À vous d'écrire", sub: '' };
}

function renderStatus(snap) {
  state.snap = snap;
  const info = statusInfo(snap);
  $('status').dataset.state = info.state;
  $('status-title').textContent = info.title;
  $('status-sub').textContent = info.sub;

  const inDictation = snap.phase === 'dictation';
  const reading = snap.phase === 'prelecture' || snap.phase === 'relecture';
  let label = '';
  let ratio = 0;
  if (snap.phase === 'prelecture') label = 'Première lecture';
  else if (snap.phase === 'dictation') {
    label = `Groupe ${snap.seg + 1} sur ${snap.total}`;
    ratio = snap.seg / snap.total;
  } else if (snap.phase === 'relecture') {
    label = 'Relecture';
    ratio = 1;
  } else if (snap.phase === 'done') {
    label = 'Terminé';
    ratio = 1;
  }
  $('progress-label').textContent = label;
  $('progress-fill').style.width = `${Math.round(ratio * 100)}%`;

  for (const id of ['btn-prev', 'btn-repeat', 'btn-next', 'btn-pause']) $(id).disabled = !inDictation;
  $('btn-skip').hidden = !reading;
  $('btn-pause').querySelector('span').textContent = snap.paused ? 'Reprendre' : 'Pause';
  answer().readOnly = snap.phase === 'prelecture';

  if (snap.deadline) tickCountdown();
}

let rafId = 0;
function tickCountdown() {
  cancelAnimationFrame(rafId);
  const loop = () => {
    const snap = state.snap;
    const fg = $('ring-fg');
    if (!snap || !snap.deadline || snap.speaking || snap.paused) {
      fg.style.strokeDashoffset = '0';
      return;
    }
    const total = snap.repeatDelay * 1000;
    const left = Math.max(0, snap.deadline - Date.now());
    fg.style.strokeDashoffset = String(RING * (1 - left / total));
    const n = snap.maxRepeats - snap.repeats;
    $('status-sub').textContent =
      `Répétition dans ${Math.ceil(left / 1000)} s${n < 50 ? ` · ${plural(n, 'répétition')} restante${n > 1 ? 's' : ''}` : ''}`;
    if (left > 0) rafId = requestAnimationFrame(loop);
  };
  loop();
}

function finishAndCorrect() {
  const engine = state.engine;
  if (engine && ['prelecture', 'dictation'].includes(engine.phase)) {
    const left = engine.segments.length - engine.seg - 1;
    if (left > 0 && !window.confirm(`Il reste ${plural(left, 'groupe')} à dicter. Corriger quand même ?`)) return;
  }
  engine?.stop();

  const orig = tokensForCorrection(parseText(state.text).words);
  const typed = tokensForCorrection(parseText(answer().value).words);
  const ops = correct(orig, typed);
  const summary = summarize(ops);

  renderScore(document.querySelector('.score'), summary);
  renderCorrected($('corrected'), ops);
  renderErrors($('errors-body'), ops, lang);
  $('errors-card').hidden = ops.every((o) => o.op === 'ok');

  const original = $('original-text');
  original.replaceChildren();
  const { words } = parseText(state.text);
  let start = 0;
  words.forEach((w, i) => {
    if (w.paraEnd) {
      const p = document.createElement('p');
      p.textContent = displayText(words, start, i + 1);
      original.append(p);
      start = i + 1;
    }
  });

  showView('correction');
}

function setupDictation() {
  const area = answer();
  area.addEventListener('input', () => state.engine?.input(area.value));
  area.addEventListener('paste', (e) => e.preventDefault()); // pas de copier-coller pendant une dictée

  document.addEventListener('keydown', (e) => {
    if ($('view-dictation').hidden || !state.engine) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      state.engine.repeat();
    } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      state.engine.next();
    }
  });

  $('btn-prev').addEventListener('click', () => { state.engine?.previous(); area.focus(); });
  $('btn-repeat').addEventListener('click', () => { state.engine?.repeat(); area.focus(); });
  $('btn-next').addEventListener('click', () => { state.engine?.next(); area.focus(); });
  $('btn-skip').addEventListener('click', () => { state.engine?.skip(); area.focus(); });
  $('btn-pause').addEventListener('click', () => {
    const e = state.engine;
    if (!e) return;
    if (e.paused) e.resume();
    else e.pause();
    area.focus();
  });
  $('btn-finish').addEventListener('click', finishAndCorrect);

  const bar = $('charbar');
  for (const ch of lang.specialChars) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = ch;
    b.title = `Insérer « ${ch} »`;
    b.addEventListener('mousedown', (e) => e.preventDefault()); // garde le curseur dans la feuille
    b.addEventListener('click', () => {
      area.focus();
      area.setRangeText(ch, area.selectionStart, area.selectionEnd, 'end');
      area.dispatchEvent(new Event('input'));
    });
    bar.append(b);
  }

  window.addEventListener('beforeunload', (e) => {
    const phase = state.engine?.phase;
    if (!$('view-dictation').hidden && phase && phase !== 'ready') {
      e.preventDefault();
      e.returnValue = '';
    }
  });
}

// ---------------------------------------------------------------------------

function init() {
  setupSource();
  setupSettings();
  setupDictation();
  loadVoices();

  $('start').addEventListener('click', startDictation);
  $('again').addEventListener('click', startDictation);
  $('new-text').addEventListener('click', () => {
    state.engine = null;
    clearText();
    showView('setup');
  });
}

init();
