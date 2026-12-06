// Moteur de dictée : lit les groupes de mots les uns après les autres,
// avance quand l'élève a écrit le groupe en cours, répète quand il s'arrête.
//
// Phases : ready → [prelecture] → dictation → [relecture] → done

import { parseText, segmentWords, speechText, readingChunks, typedWords } from './text.js';
import { locate, looseForm } from './align.js';

const FIRST_CHUNK_CHARS = 120; // premier morceau de la lecture intégrale : court, pour démarrer vite
const SETTLE_MS = 1100; // dernier mot tapé sans espace : on attend un peu avant d'avancer

export const DEFAULT_SETTINGS = {
  voice: null,
  speed: 1.35, // durée relative de la voix (1 = débit normal, 1.35 = 35 % plus lent)
  groupSize: 5, // mots par groupe (environ)
  repeatDelay: 7, // secondes d'inactivité avant de répéter
  advanceDelay: 1.5, // secondes de pause, groupe écrit, avant de lire le suivant
  maxSyllables: 8, // plafond de syllabes par groupe
  maxRepeats: 3, // répétitions automatiques d'un même groupe
  repeatFrom: 'group', // 'group' | 'position'
  punctuation: true, // dicter la ponctuation
  prelecture: false, // lecture intégrale avant la dictée
  relecture: true, // lecture intégrale à la fin
};

export class DictationEngine extends EventTarget {
  constructor({ text, lang, speaker, settings }) {
    super();
    this.lang = lang;
    this.speaker = speaker;
    this.s = { ...DEFAULT_SETTINGS, ...settings };

    const { words } = parseText(text);
    this.words = words;
    this.segments = segmentWords(words, lang, { maxWords: this.s.groupSize, maxSyllables: this.s.maxSyllables });
    this.origLoose = words.map((w) => looseForm(w.text));

    this.phase = 'ready';
    this.seg = 0;
    this.speaking = false;
    this.paused = false;
    this.repeats = 0;
    this.typed = '';
    this.bestPos = 0;
    this.deadline = null; // échéance de la prochaine répétition (Date.now())
    this.waitingManual = false; // répétitions épuisées
    this.error = null;
    this.gen = 0; // invalide les actions asynchrones devenues obsolètes
    this.timers = { idle: null, settle: null };
  }

  // -- Infos pour l'interface ------------------------------------------------

  snapshot() {
    return {
      phase: this.phase,
      seg: this.seg,
      total: this.segments.length,
      speaking: this.speaking,
      paused: this.paused,
      repeats: this.repeats,
      maxRepeats: this.s.maxRepeats,
      deadline: this.deadline,
      repeatDelay: this.s.repeatDelay,
      waitingManual: this.waitingManual,
      error: this.error,
    };
  }

  emit() {
    this.dispatchEvent(new CustomEvent('change', { detail: this.snapshot() }));
  }

  // -- Synthèse ----------------------------------------------------------------

  ttsOptions(kind) {
    const speed = kind === 'reading' ? 1 + (this.s.speed - 1) * 0.35 : this.s.speed;
    return {
      voice: this.s.voice,
      speed: Math.round(speed * 100) / 100,
      pause: kind === 'reading' ? 0.45 : 0.3,
      // sans ponctuation dictée, un groupe se lit comme un texte : pas de coupe à chaque virgule
      mode: kind === 'reading' || !this.s.punctuation ? 'reading' : 'dictation',
    };
  }

  segmentText(i, from) {
    const seg = this.segments[i];
    const range = from != null ? { start: from, end: seg.end } : seg;
    return speechText(this.words, range, this.lang, { dictatePunctuation: this.s.punctuation });
  }

  /** Morceaux de la lecture intégrale, calculés une seule fois. */
  readingChunks() {
    this._chunks ??= readingChunks(this.words, { firstMaxChars: FIRST_CHUNK_CHARS });
    return this._chunks;
  }

  prefetch(i) {
    if (i >= 0 && i < this.segments.length) {
      this.speaker.prefetch(this.segmentText(i), this.ttsOptions('group'));
    }
  }

  // -- Déroulé -----------------------------------------------------------------

  async start() {
    await this.speaker.unlock();
    if (this.s.prelecture) {
      // La lecture part d'abord : le serveur traite les requêtes dans l'ordre d'arrivée.
      this.read('prelecture', () => this.beginDictation());
      this.prefetch(0);
    } else {
      this.beginDictation();
    }
  }

  async read(phase, next) {
    const gen = ++this.gen;
    this.clearTimers();
    this.phase = phase;
    this.deadline = null;
    this.waitingManual = false;
    const chunks = this.readingChunks();
    const opts = this.ttsOptions('reading');
    for (let k = 0; k < chunks.length; k++) {
      this.setSpeaking(true);
      let result;
      try {
        const playing = this.speaker.play(chunks[k], opts);
        if (chunks[k + 1]) this.speaker.prefetch(chunks[k + 1], opts); // après la lecture : ordre d'arrivée au serveur
        result = await playing;
      } catch (err) {
        if (gen === this.gen) this.fail(err);
        return;
      }
      if (gen !== this.gen || !result.completed) return;
    }
    this.setSpeaking(false);
    next();
  }

  beginDictation() {
    this.phase = 'dictation';
    this.seg = 0;
    this.repeats = 0;
    this.speakSegment(0);
  }

  /** Lit le groupe `i` (ou seulement à partir du mot `from`). */
  speakSegment(i, from) {
    // La lecture part avant les préchargements : le serveur traite les requêtes dans l'ordre d'arrivée.
    const spoken = this.speak(this.segmentText(i, from));
    this.prefetch(i + 1);
    this.prefetch(i + 2);
    // Près de la fin : on prépare le début de la relecture (Supertonic met plusieurs secondes par morceau).
    if (this.s.relecture && i >= this.segments.length - 2) {
      const first = this.readingChunks()[0];
      if (first) this.speaker.prefetch(first, this.ttsOptions('reading'));
    }
    return spoken;
  }

  async speak(text) {
    const gen = ++this.gen;
    this.clearTimers();
    this.deadline = null;
    this.waitingManual = false;
    this.error = null;
    this.setSpeaking(true);
    let result;
    try {
      result = await this.speaker.play(text, this.ttsOptions('group'));
    } catch (err) {
      if (gen === this.gen) this.fail(err);
      return;
    }
    if (gen !== this.gen || !result.completed) return;
    this.setSpeaking(false);
    if (!this.evaluate()) this.armIdle();
  }

  setSpeaking(value) {
    this.speaking = value;
    this.emit();
  }

  fail(err) {
    this.error = err?.message || String(err);
    this.speaking = false;
    this.paused = this.phase === 'dictation';
    this.clearTimers();
    this.deadline = null;
    this.emit();
  }

  // -- Suivi de l'élève ----------------------------------------------------------

  /** Position de l'élève dans le texte (en nombre de mots). */
  progress() {
    const { words, complete } = typedWords(this.typed);
    const loose = words.map(looseForm);
    const limit = this.segments[this.seg].end + 10;
    const all = locate(loose, this.origLoose, limit);
    const done = complete === words.length ? all : locate(loose.slice(0, complete), this.origLoose, limit);
    return { done, all };
  }

  /**
   * Avance quand le groupe en cours est écrit, après une pause de `advanceDelay`
   * (au moins SETTLE_MS si le dernier mot est tapé sans espace). Renvoie true si
   * l'avance est faite ou programmée, false sinon.
   */
  evaluate() {
    if (this.phase !== 'dictation' || this.paused || this.speaking) return false;
    const target = this.segments[this.seg].end;
    const { done, all } = this.progress();
    if (all > this.bestPos) {
      this.bestPos = all;
      this.repeats = 0; // l'élève progresse : il a droit à de nouvelles répétitions
    }
    clearTimeout(this.timers.settle);
    this.timers.settle = null;
    if (all < target) return false;

    let wait = this.s.advanceDelay * 1000;
    if (done < target) wait = Math.max(wait, SETTLE_MS);
    if (wait === 0) {
      this.advance();
      return true;
    }
    // Pause avant le groupe suivant : pas de répétition automatique pendant l'attente.
    clearTimeout(this.timers.idle);
    this.timers.idle = null;
    this.deadline = null;
    this.waitingManual = false;
    this.emit();
    this.timers.settle = setTimeout(() => {
      if (this.phase === 'dictation' && !this.speaking && !this.paused && this.progress().all >= target) {
        this.advance();
      } else {
        this.armIdle();
      }
    }, wait);
    return true;
  }

  armIdle() {
    clearTimeout(this.timers.idle);
    if (this.phase !== 'dictation' || this.paused) return;
    if (this.repeats >= this.s.maxRepeats) {
      this.deadline = null;
      this.waitingManual = true;
      this.emit();
      return;
    }
    this.waitingManual = false;
    const delay = this.s.repeatDelay * 1000;
    this.deadline = Date.now() + delay;
    this.timers.idle = setTimeout(() => this.autoRepeat(), delay);
    this.emit();
  }

  autoRepeat() {
    this.repeats++;
    if (this.s.repeatFrom === 'position') {
      const seg = this.segments[this.seg];
      const { done } = this.progress();
      const from = Math.min(Math.max(done - 1, seg.start), seg.end - 1);
      if (from > seg.start) {
        this.speakSegment(this.seg, from);
        return;
      }
    }
    this.speakSegment(this.seg);
  }

  advance() {
    this.clearTimers();
    if (this.seg < this.segments.length - 1) {
      this.seg++;
      this.repeats = 0;
      this.speakSegment(this.seg);
    } else {
      this.endDictation();
    }
  }

  endDictation() {
    if (this.s.relecture) {
      this.read('relecture', () => this.complete());
    } else {
      this.complete();
    }
  }

  complete() {
    this.gen++;
    this.clearTimers();
    this.phase = 'done';
    this.speaking = false;
    this.deadline = null;
    this.waitingManual = false;
    this.emit();
  }

  // -- Actions de l'utilisateur -----------------------------------------------

  input(text) {
    this.typed = text;
    if (this.phase !== 'dictation' || this.paused) return;
    if (this.speaking) return; // on évaluera à la fin de la lecture
    if (!this.evaluate()) this.armIdle();
  }

  repeat() {
    if (this.phase !== 'dictation') return;
    this.paused = false;
    this.speakSegment(this.seg);
  }

  previous() {
    if (this.phase !== 'dictation') return;
    this.paused = false;
    if (this.seg === 0) this.speakSegment(0);
    else this.speak(this.segmentText(this.seg - 1));
  }

  next() {
    if (this.phase !== 'dictation') return;
    this.paused = false;
    this.advance();
  }

  /** Passe la lecture intégrale en cours. */
  skip() {
    if (this.phase === 'prelecture') {
      this.gen++;
      this.speaker.stop();
      this.speaking = false;
      this.beginDictation();
    } else if (this.phase === 'relecture') {
      this.speaker.stop();
      this.complete();
    }
  }

  pause() {
    if (this.phase !== 'dictation' || this.paused) return;
    this.gen++;
    this.paused = true;
    this.speaker.stop();
    this.speaking = false;
    this.clearTimers();
    this.deadline = null;
    this.emit();
  }

  resume() {
    if (this.phase !== 'dictation') return;
    this.paused = false;
    this.error = null;
    this.speakSegment(this.seg);
  }

  /** Arrête tout (avant la correction ou en quittant). */
  stop() {
    this.gen++;
    this.speaker.stop();
    this.clearTimers();
    this.speaking = false;
    this.deadline = null;
    if (this.phase !== 'ready') this.phase = 'done';
  }

  clearTimers() {
    clearTimeout(this.timers.idle);
    clearTimeout(this.timers.settle);
    this.timers.idle = null;
    this.timers.settle = null;
  }
}
