// Lecture audio des phrases synthétisées par le serveur (via /api/tts).
// Web Audio API : un seul AudioContext, débloqué au clic sur « Commencer »,
// ce qui permet ensuite d'enchaîner les lectures sans nouveau geste.

const MAX_CACHE = 300;

export class Speaker {
  constructor({ endpoint = '/api/tts' } = {}) {
    this.endpoint = endpoint;
    this.ctx = null;
    this.cache = new Map(); // clé -> Promise<AudioBuffer>
    this.current = null; // { source, resolve }
    this.token = 0;
  }

  context() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC();
    }
    return this.ctx;
  }

  /** À appeler pendant un geste de l'utilisateur (clic). */
  async unlock() {
    const ctx = this.context();
    if (ctx.state === 'suspended') await ctx.resume();
  }

  key(text, opts) {
    return JSON.stringify([text, opts.voice ?? null, opts.speed ?? 1, opts.pause ?? 0, opts.mode ?? 'reading', opts.take ?? 0]);
  }

  /** Télécharge et décode (avec cache) ; sert aussi au préchargement. */
  load(text, opts = {}) {
    const k = this.key(text, opts);
    let p = this.cache.get(k);
    if (p) {
      this.cache.delete(k); // LRU : remis en fin de file
      this.cache.set(k, p);
      return p;
    }
    p = fetch(this.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text, voice: opts.voice, speed: opts.speed, pause: opts.pause, mode: opts.mode ?? 'reading', take: opts.take ?? 0,
      }),
    })
      .then(async (res) => {
        if (!res.ok) {
          let detail = `${res.status}`;
          try {
            const body = await res.json();
            detail = typeof body.detail === 'string' ? body.detail : JSON.stringify(body.detail);
          } catch { /* corps non JSON */ }
          throw new Error(`Synthèse vocale impossible (${detail})`);
        }
        return res.arrayBuffer();
      })
      .then((data) => this.context().decodeAudioData(data));
    p.catch(() => this.cache.delete(k));
    this.cache.set(k, p);
    while (this.cache.size > MAX_CACHE) this.cache.delete(this.cache.keys().next().value);
    return p;
  }

  prefetch(text, opts) {
    this.load(text, opts).catch(() => {});
  }

  /**
   * Lit `text`. Se résout avec { completed: true } à la fin naturelle,
   * { completed: false } si interrompu par stop() ou une autre lecture.
   */
  async play(text, opts = {}) {
    this.stop();
    const token = ++this.token;
    const buffer = await this.load(text, opts);
    if (token !== this.token) return { completed: false };
    const ctx = this.context();
    if (ctx.state === 'suspended') await ctx.resume().catch(() => {});
    if (token !== this.token) return { completed: false };

    return new Promise((resolve) => {
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      this.current = { source, resolve };
      source.onended = () => {
        if (this.current && this.current.source === source) {
          this.current = null;
          resolve({ completed: true });
        }
      };
      source.start();
    });
  }

  stop() {
    this.token++;
    const cur = this.current;
    if (!cur) return;
    this.current = null;
    cur.source.onended = null;
    try { cur.source.stop(); } catch { /* déjà arrêtée */ }
    cur.resolve({ completed: false });
  }

  get playing() {
    return this.current !== null;
  }
}
