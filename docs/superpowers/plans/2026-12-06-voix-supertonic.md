# Voix Supertonic 3 — plan d'exécution

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**But :** proposer les 10 voix de Supertonic 3 (F1 à F5, M1 à M5) dans Dictéo,
à côté de Siwis et Tom, sans rien casser quand Supertonic manque.

**Architecture :**
- Un moteur facultatif `SupertonicEngine` (`server/supertonic.py`), sur le
  modèle de `PocketEngine` retiré en #2. On le lit avec
  `git show 5eb02ae:server/pocket.py`.
- Le serveur le charge dans un fil en arrière-plan et route chaque requête
  `/api/tts` vers Piper ou Supertonic selon le préfixe de l'identifiant de voix.
- Le client envoie un champ `mode` (`dictation` ou `reading`) et range les voix
  par moteur.

**Pile :** Python 3.14, FastAPI, paquet `supertonic` 1.3.1 (ONNX Runtime) ;
JavaScript ES modules sans build ; `node --test` et `pytest`.

**Spec :** `docs/superpowers/specs/2026-12-06-voix-supertonic-design.md`

## Global Constraints

- Tout se fait dans le worktree `/Users/tymon/Dev/dicteo/.claude/worktrees/voix-supertonic`, sur la branche `feat/voix-supertonic`. Aucun commit sur `claude/exciting-bardeen-nr2alv`.
- Chaque commit nomme ses chemins (`git add <chemins>`) : jamais `git add -A`, `git add .` ni `git commit -a`. Jamais `--no-verify`.
- Les messages de commit sont en français et finissent par `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Python : l'environnement du worktree, `.venv/bin/python`, créé par la tâche 1.
- Les tests Python se lancent avec `DICTEO_VOICES_DIR=/Users/tymon/Dev/dicteo/voices`, car les voix Piper ne sont que dans le dépôt principal.
- Tests JS : `npm test`. Tests Python : `DICTEO_VOICES_DIR=/Users/tymon/Dev/dicteo/voices .venv/bin/python -m pytest -q`.
- Le test JS `locate : rapide sur un long texte` (`tests/js/align.test.mjs`) échoue parfois quand la machine est chargée : c'est connu et sans lien avec cette branche. Le relancer avant de conclure à une régression.
- Dépendance : `supertonic>=1.3.1,<2` dans `requirements.txt`.
- Modèle : `supertonic-3`, langue `"fr"`. Les identifiants de voix sont `supertonic:<nom>`, où `<nom>` est un style du modèle (F1…F5, M1…M5).
- Le serveur du dépôt principal tourne sur le port 8000 : on n'y touche pas. Un serveur de cette branche se lance sur le port 8001 et s'arrête par son PID, jamais par `pkill` ni `killall`.
- Les textes d'interface sont en français, sans emoji. On ne crée pas de nouvelle règle CSS : la classe `.hint` existe déjà.
- Pour chaque style, la langue affichée est `fr_FR`, le moteur `supertonic` et la qualité `supertonic-3`.

## Review Focus

1. **Paquet `supertonic` absent ou import qui échoue.** Le serveur démarre, `/api/voices` liste Siwis et Tom, et l'état de Supertonic vaut `indisponible`. C'est épinglé en tâche 1 (`test_engine_without_package`).
2. **Le chargement lève une exception** (réseau coupé, cache partiel). Le moteur reste non prêt, `error` est renseigné et Piper marche toujours. C'est épinglé en tâche 1 (`test_engine_load_failure`).
3. **Requête vers une voix Supertonic avant que le moteur soit prêt.** La réponse est 404 (« Voix inconnue »), sans erreur 500. C'est épinglé en tâche 2 (`test_tts_supertonic_not_ready_is_404`).
4. **Le curseur de vitesse au plus lent** (`length_scale` 2,0). La vitesse passée au SDK reste dans [0,7 ; 2,0], sinon le SDK lève `ValueError`. C'est épinglé en tâche 1 (`test_speed_is_clamped`).
5. **Plusieurs requêtes en parallèle**, quand le client précharge deux groupes d'avance. Les synthèses passent une par une, sous verrou, et le cache rend des octets identiques. C'est épinglé en tâche 1 (`test_parallel_requests_share_cache`).

---

### Task 1 : le moteur `SupertonicEngine`

**Files:**
- Create: `server/supertonic.py`
- Modify: `server/tts.py` (champ `engine` de `VoiceInfo`)
- Modify: `requirements.txt`
- Test: `tests/test_supertonic.py`, `tests/conftest.py` (à créer : `FakeTTS` et la fixture `fake_tts`)

**Interfaces:**
- Consumes: `VoiceInfo` et `VoiceNotFound` de `server/tts.py`.
- Produces (utilisé par les tâches 2 et 3) :
  - `VoiceInfo.engine: str = "piper"` : nouveau champ, à placer en dernier avec sa valeur par défaut, donc sans changer les appels existants.
  - `PREFIX = "supertonic:"`.
  - `SPEED_AT_NORMAL: float = 1.05` (valeur provisoire, calibrée en tâche 3) et `TOTAL_STEPS: int = 8`.
  - `GAP_DICTATION = 0.6` et `GAP_READING = 0.2` (secondes au débit normal).
  - `split_text(text: str, phrases: bool = False) -> list[tuple[str, bool]]`.
  - `trim_silence(audio: np.ndarray, sample_rate: int, before: float = 0.04, after: float = 0.08) -> np.ndarray`.
  - `to_wav(audio: np.ndarray, sample_rate: int) -> bytes`.
  - `to_supertonic_speed(length_scale: float) -> float`.
  - La classe `SupertonicEngine(auto_download: bool = True, loader: Callable[[], object] | None = None, cache_size: int = 256)`, qui offre :
    - `load() -> bool` ;
    - la propriété `ready: bool` ;
    - l'attribut `error: str | None` ;
    - `list_voices(language: str | None = None) -> list[VoiceInfo]` ;
    - `has_voice(voice_id: str) -> bool` ;
    - `synthesize(text: str, voice_id: str, speed: float = 1.0, pause: float = 0.0, phrases: bool = False) -> bytes`, où `speed` est un `length_scale` Piper (plus grand = plus lent).

- [ ] **Step 1 : préparer l'environnement du worktree**

```bash
cd /Users/tymon/Dev/dicteo/.claude/worktrees/voix-supertonic
python3.14 -m venv .venv
```

Ajouter `supertonic>=1.3.1,<2` à `requirements.txt`, après `piper-tts`. On ne touche pas au blocage d'`opentelemetry-api`. Puis :

```bash
.venv/bin/pip install -q -r requirements-dev.txt
```

Résultat attendu : `.venv/bin/python -c "import supertonic; print(supertonic.__version__)"` affiche `1.3.1`.

- [ ] **Step 2 : écrire les tests, qui doivent échouer** (`tests/test_supertonic.py`)

Reprendre tels quels, en remplaçant l'import, les tests de découpe, de rognage et de WAV de `git show 5eb02ae:tests/test_pocket.py` :
- `test_dictated_punctuation_is_said_apart` ;
- `test_reading_is_cut_at_sentences_only` ;
- `test_numbers_and_lone_marks_are_kept_together` ;
- `test_trim_silence_keeps_the_voice` ;
- `test_to_wav`.

Ajouter ensuite les tests suivants. `FakeTTS` est un faux modèle : il imite `supertonic.TTS` et répond en un instant. Il se range dans `tests/conftest.py`, avec la fixture `fake_tts` (une instance neuve à chaque test), pour que `test_api.py` s'en serve aussi en tâche 2. `ready_engine` se range dans `test_supertonic.py`.

```python
class FakeTTS:
    sample_rate = 44100
    voice_style_names = ["M1", "F2", "F1"]

    def __init__(self):
        self.calls = []

    def get_voice_style(self, name):
        return f"style-{name}"

    def synthesize(self, text, voice_style, total_steps, speed, lang, **_):
        self.calls.append((text, voice_style, speed, lang))
        n = int(self.sample_rate * 0.5)
        t = np.arange(n) / self.sample_rate
        return (0.3 * np.sin(2 * np.pi * 220 * t)).astype(np.float32)[None, :], np.array([0.5])


def ready_engine(fake=None):
    fake = fake or FakeTTS()
    eng = SupertonicEngine(loader=lambda: fake)
    assert eng.load()
    return eng, fake
```

| Test | Ce qu'il vérifie |
| --- | --- |
| `test_speed_is_clamped` | `to_supertonic_speed(1.0) == pytest.approx(SPEED_AT_NORMAL)` ; `to_supertonic_speed(2.0) >= 0.7` ; `to_supertonic_speed(0.5) <= 2.0` ; `to_supertonic_speed(1.35) < to_supertonic_speed(1.0)` |
| `test_engine_without_package` | Avec `monkeypatch.setitem(sys.modules, "supertonic", None)` et le chargeur par défaut : `load()` renvoie `False`, `ready` est faux, `"supertonic"` figure dans `error`, `list_voices("fr")` vaut `[]` et `has_voice("supertonic:F1")` est faux |
| `test_engine_load_failure` | Un chargeur qui lève `OSError("réseau")` : `load()` renvoie `False`, `"réseau"` figure dans `error`, `ready` est faux |
| `test_voices_listed` | Après `ready_engine()`, les identifiants sont `["supertonic:F1", "supertonic:F2", "supertonic:M1"]` (F avant M, puis par numéro). Chaque voix a `engine == "supertonic"`, `language == "fr_FR"`, `quality == "supertonic-3"` et `sample_rate == 44100`. `list_voices("de")` vaut `[]`. `has_voice("supertonic:F1")` est vrai, `has_voice("F1")` et `has_voice("supertonic:X9")` sont faux |
| `test_synthesize_returns_wav` | Le WAV est mono, en 16 bits, à 44100 Hz. Le texte est passé avec `lang == "fr"` et la vitesse avec `to_supertonic_speed(1.35)` |
| `test_dictation_mode_says_punctuation_apart` | `synthesize("Le chat dort, virgule.", "supertonic:F1", phrases=True)` fait 2 appels (`"Le chat dort,"` puis `"virgule."`) et dure au moins `GAP_DICTATION` de plus que la même phrase avec `phrases=False`, qui ne fait qu'un appel |
| `test_cache_returns_same_audio` | Deux appels identiques rendent les mêmes octets et n'appellent le modèle qu'une fois. Une autre vitesse rappelle le modèle |
| `test_parallel_requests_share_cache` | 4 fils lancent la même synthèse : les octets sont identiques et `len(fake.calls) == 1` (le verrou couvre le test du cache, la synthèse et l'écriture) |
| `test_unknown_voice_raises` | `synthesize("x", "supertonic:Z1")` lève `VoiceNotFound` |

- [ ] **Step 3 : lancer les tests et vérifier qu'ils échouent**

Run : `.venv/bin/python -m pytest tests/test_supertonic.py -q`
Résultat attendu : échec à l'import (`ModuleNotFoundError: server.supertonic`).

- [ ] **Step 4 : écrire `server/supertonic.py`**

- Copier `split_text`, `trim_silence` et `to_wav`, ainsi que les constantes `_SENTENCE_END` et `_CLOSERS`, depuis `git show 5eb02ae:server/pocket.py`, sans les modifier.
- La docstring du module dit :
  - ce qu'est Supertonic 3 ;
  - qu'il est facultatif ;
  - que le modèle pèse environ 400 Mo, téléchargé dans `~/.cache/supertonic3` (ou `SUPERTONIC_CACHE_DIR`) ;
  - qu'une pause précède la ponctuation dictée, valeur reprise de la mesure faite pour Estelle.
- `to_supertonic_speed` : `min(2.0, max(0.7, SPEED_AT_NORMAL / length_scale))`.
- Chargeur par défaut : importer `from supertonic import TTS` dans `load()`.
  - Un `ImportError` donne l'erreur `"le paquet supertonic n'est pas installé"`.
  - Sinon, le chargeur fait `TTS(model="supertonic-3", auto_download=self.auto_download)`.
  - Toute autre exception est journalisée (`_LOGGER.exception`) et sa chaîne va dans `error`.
- `load()` prend les styles de `tts.voice_style_names`, triés F avant M puis par numéro. Il appelle `get_voice_style(nom)` pour chacun et les garde dans un dictionnaire.
- Pour `synthesize`, reprendre la structure de `PocketEngine.synthesize` (5eb02ae) :
  - clé de cache `(voice_id, text, round(speed, 3), round(pause, 3), phrases)` ;
  - un 0,05 s de silence au début ;
  - pour chaque morceau de `split_text(text, phrases)` (ou `[(text, True)]` si la découpe est vide) : `tts.synthesize(piece, voice_style=style, total_steps=TOTAL_STEPS, speed=to_supertonic_speed(speed), lang="fr")`, puis `wav.reshape(-1).astype(np.float32)`, puis `trim_silence` ;
  - entre deux morceaux, un silence de `(GAP_DICTATION if phrases else GAP_READING) * speed`, plus `pause` si le morceau finit une phrase ;
  - 0,1 s de silence à la fin.
  - Pas d'étirement du son : la vitesse est réglée par le modèle lui-même.
- Un seul verrou couvre la lecture du cache, la synthèse et l'écriture. Le cache est un LRU de `cache_size` entrées.
- `server/tts.py` : ajouter `engine: str = "piper"` en dernier champ de `VoiceInfo`.

- [ ] **Step 5 : lancer les tests et vérifier qu'ils passent**

Run : `DICTEO_VOICES_DIR=/Users/tymon/Dev/dicteo/voices .venv/bin/python -m pytest -q`
Résultat attendu : tous les tests passent, y compris les 8 de `test_api.py`.

- [ ] **Step 6 : commiter**

```bash
git add requirements.txt server/supertonic.py server/tts.py tests/test_supertonic.py tests/conftest.py
git commit -m "Moteur Supertonic 3 : voix, découpe de la ponctuation dictée, cache"
```

---

### Task 2 : le serveur route vers Supertonic

**Files:**
- Modify: `server/app.py`
- Test: `tests/test_api.py`

**Interfaces:**
- Consumes (tâche 1) : `SupertonicEngine`, `PREFIX` et `VoiceInfo.engine`.
- Produces (utilisé par les tâches 3 et 4) :
  - le module expose `supertonic` (l'instance) et `supertonic_loaded: threading.Event` ;
  - `/api/voices` renvoie en plus `"engines": {"supertonic": <état>}`, où l'état vaut `"désactivé"`, `"chargement"`, `"prêt"` ou `"indisponible"` ;
  - `/api/health` renvoie en plus `"supertonic"`, avec le même état ; quand il est indisponible, la raison suit : `"indisponible (<error>)"` ;
  - `TTSRequest.mode: Literal["dictation", "reading"] = "reading"`.

- [ ] **Step 1 : écrire les tests, qui doivent échouer** (`tests/test_api.py`)

- `test_voices` vérifie en plus que la voix par défaut a `engine == "piper"`, et que `data["engines"]["supertonic"]` vaut l'un des quatre états.
- `test_tts_rejects_bad_input` vérifie en plus que `{"text": "Bonjour", "mode": "chant"}` donne 422.
- `test_tts_supertonic_not_ready_is_404` : une instance non chargée, posée avec `monkeypatch.setattr(server.app, "supertonic", SupertonicEngine(loader=lambda: (_ for _ in ()).throw(OSError("x"))))`. Une requête vers `"voice": "supertonic:F1"` donne 404.
- `test_tts_routes_to_supertonic` : un moteur prêt sur la fixture `fake_tts` (`tests/conftest.py`), posé par `monkeypatch.setattr(server.app, "supertonic", …)`. Le test vérifie que :
  - `/api/voices` contient `supertonic:F1` avec `engine == "supertonic"` ;
  - une requête `{"text": "Il pleut, virgule.", "voice": "supertonic:F1", "mode": "dictation"}` donne 200, un WAV à 44100 Hz et 2 appels au faux modèle ;
  - la même requête avec `"mode": "reading"` ne fait qu'un nouvel appel.
- `test_real_supertonic` (marqué lent) : il attend `supertonic_loaded.wait(timeout=900)` et se saute si `not supertonic.ready`. Il vérifie :
  - `/api/health` → `"supertonic" == "prêt"` ;
  - une vraie synthèse de `"Le chat dort, virgule."` en `supertonic:F1` et mode `dictation` : 200 et une durée entre 0,8 s et 8 s ;
  - la durée à `speed` 1,6 dépasse 1,3 fois celle à 1,0.

- [ ] **Step 2 : lancer les tests et vérifier qu'ils échouent**

Run : `DICTEO_VOICES_DIR=/Users/tymon/Dev/dicteo/voices .venv/bin/python -m pytest tests/test_api.py -q`
Résultat attendu : échec sur `engines`, sur `mode` et sur l'attribut `supertonic`.

- [ ] **Step 3 : modifier `server/app.py`**

- Docstring : ajouter `DICTEO_SUPERTONIC` (voix Supertonic 3 activées si le paquet est installé ; vaut `1` par défaut).
- `SUPERTONIC = _flag("DICTEO_SUPERTONIC", "1")`, avec `_flag` repris de 5eb02ae.
- `supertonic = SupertonicEngine(auto_download=AUTO_DOWNLOAD)`.
- `_all_voices(language)` réunit Piper et Supertonic. `_default_voice_id()` et `/api/voices` s'en servent.
- Dans `lifespan`, si `SUPERTONIC`, lancer `threading.Thread(target=_load_supertonic, name="supertonic", daemon=True)`. Sinon, `supertonic_loaded.set()`. `_load_supertonic` appelle `supertonic.load()` puis, dans un `finally`, `supertonic_loaded.set()`.
- `_supertonic_status()` reprend `_pocket_status()` de 5eb02ae.
- `/api/tts` :
  - si `supertonic.has_voice(voice_id)`, appeler `supertonic.synthesize(text, voice_id, speed=req.speed, pause=req.pause, phrases=req.mode == "dictation")` ;
  - sinon, si `voice_id` commence par `PREFIX`, lever `VoiceNotFound` ;
  - sinon, garder l'appel Piper actuel ;
  - le message 503 devient « Aucune voix n'est installée. »

- [ ] **Step 4 : lancer les tests et vérifier qu'ils passent**

Run : `DICTEO_VOICES_DIR=/Users/tymon/Dev/dicteo/voices .venv/bin/python -m pytest -q`
Résultat attendu : tous les tests passent. `test_real_supertonic` peut être sauté tant que le modèle n'est pas en cache : la tâche 3 le télécharge.

- [ ] **Step 5 : commiter**

```bash
git add server/app.py tests/test_api.py
git commit -m "Serveur : voix Supertonic chargées en arrière-plan, mode dictée ou lecture"
```

---

### Task 3 : calibrer la vitesse et le temps de calcul (mesures)

**Files:**
- Modify: `server/supertonic.py` (valeurs de `SPEED_AT_NORMAL` et de `TOTAL_STEPS`, avec la mesure en commentaire)
- Scripts de mesure : dans le dossier scratchpad de la session, jamais dans le dépôt.

**Interfaces:**
- Consumes : `SupertonicEngine` (vrai modèle), `TTSEngine` (Piper) et les textes de `static/exemples/*.txt`.
- Produces : les valeurs définitives de `SPEED_AT_NORMAL` et de `TOTAL_STEPS`.

- [ ] **Step 1 : télécharger et charger le vrai modèle**

Run : `.venv/bin/python -c "from supertonic import TTS; t = TTS(model='supertonic-3', auto_download=True); print(t.sample_rate, sorted(t.voice_style_names))"`
Résultat attendu : la fréquence d'échantillonnage s'affiche, puis `['F1', …, 'M5']`. Environ 400 Mo arrivent dans `~/.cache/supertonic3`.

- [ ] **Step 2 : mesurer le débit**

- Découper les trois textes d'exemple en phrases.
- Pour chaque phrase, mesurer deux durées, silences de début et de fin retirés (`trim_silence`) :
  - Piper Siwis à `length_scale` 1,0 : `D_p` ;
  - Supertonic F1 au `speed` 1,05 du SDK : `D_s`.
- Calculer `SPEED_AT_NORMAL = 1.05 × médiane(D_s / D_p)`, arrondi à 0,01. Avec cette valeur, une voix Supertonic au curseur « normal » parle au même débit que Siwis.
- Refaire la mesure avec M1 et retenir la moyenne des deux.

- [ ] **Step 3 : mesurer le temps de calcul**

- Avec la valeur trouvée et `length_scale` 1,35 (le réglage par défaut), mesurer le temps de `SupertonicEngine.synthesize` sur 20 groupes de 4 à 6 mots en mode dictée, cache vidé.
- Si la médiane dépasse 1 s avec `TOTAL_STEPS = 8`, prendre le plus grand `TOTAL_STEPS` de 8 à 4 dont la médiane reste sous 1 s.

- [ ] **Step 4 : reporter les valeurs**

- Dans `server/supertonic.py`, écrire les deux valeurs et, en commentaire au-dessus, les mesures : la médiane des rapports, les médianes de temps et le nombre de phrases.
- Indiquer à partir de quel `length_scale` la borne 0,7 s'applique : c'est `SPEED_AT_NORMAL / 0.7`.

- [ ] **Step 5 : vérifier**

Run : `DICTEO_VOICES_DIR=/Users/tymon/Dev/dicteo/voices .venv/bin/python -m pytest -q`
Résultat attendu : tout passe. Cette fois, `test_real_supertonic` s'exécute.

- [ ] **Step 6 : commiter**

```bash
git add server/supertonic.py
git commit -m "Supertonic : vitesse calibrée sur Siwis et nombre d'étapes mesuré"
```

Le message de commit reprend les chiffres mesurés.

---

### Task 4 : le client (mode, liste rangée par moteur, état du chargement)

**Files:**
- Modify: `static/js/audio.js` (clé du cache et corps de la requête)
- Modify: `static/js/dictation.js` (`ttsOptions`)
- Modify: `static/js/app.js` (test de voix, `loadVoices`, `showView`)
- Modify: `static/js/lang/fr.js` (libellés)
- Modify: `static/index.html` (ligne d'état sous la voix, pied de page)
- Test: `tests/js/dictation.test.mjs`, `tests/js/audio.test.mjs` (à créer)

**Interfaces:**
- Consumes (tâche 2) : `/api/voices` → `voices[].engine` et `engines.supertonic` ; `/api/tts` accepte `mode`.
- Produces : rien pour les autres tâches.

**Sources des décisions d'interface :**
- `<optgroup>` : groupement natif des options de `<select>` (HTML Living Standard). La relation est exposée aux technologies d'assistance (WCAG 2.2, 1.3.1 Info et relations). C'est le même rendu qu'Estelle en #2.
- Ligne d'état « en cours de chargement » : Nielsen 1, visibilité de l'état du système. Elle ne dit que ce que le serveur prouve (règle 15 de Tymon) : rien d'affiché quand l'état est `prêt` ou `désactivé`.
- Relecture de la liste toutes les 3 s tant que l'état vaut `chargement` et que la vue des réglages est affichée ; elle reprend au retour sur cette vue (règle 14 de Tymon).

- [ ] **Step 1 : écrire les tests, qui doivent échouer**

`tests/js/dictation.test.mjs`, test `ttsOptions : mode dictée pour les groupes, lecture pour la lecture intégrale` : `engine.ttsOptions('group').mode === 'dictation'` et `engine.ttsOptions('reading').mode === 'reading'`. On construit le moteur comme dans les tests existants du fichier.

`tests/js/audio.test.mjs` (nouveau) :
- `Speaker.key : le mode distingue deux sons` : `new Speaker().key('a', { mode: 'dictation' }) !== new Speaker().key('a', { mode: 'reading' })`, et un `mode` absent vaut `'reading'`.
- `Speaker.load : le mode part dans la requête` : on remplace `globalThis.fetch` par une fonction qui garde `init.body` et renvoie `{ ok: false, status: 500, json: async () => ({}) }`. On appelle `load('a', { mode: 'dictation' })`, on ignore son rejet, puis on vérifie `JSON.parse(body).mode === 'dictation'`. On rétablit `fetch` dans un `finally`.

- [ ] **Step 2 : lancer les tests et vérifier qu'ils échouent**

Run : `npm test`
Résultat attendu : les trois nouveaux tests échouent.

- [ ] **Step 3 : modifier le client**

- `audio.js` :
  - le commentaire d'en-tête dit « synthétisées par le serveur » ;
  - `key()` ajoute `opts.mode ?? 'reading'` ;
  - le corps de la requête ajoute `mode: opts.mode ?? 'reading'`.
- `dictation.js` : `ttsOptions(kind)` ajoute `mode: kind === 'reading' ? 'reading' : 'dictation'`. Le commentaire de `speed` dans `DEFAULT_SETTINGS` devient « durée relative de la voix (1 = débit normal, 1.35 = 35 % plus lent) ».
- `app.js`, bouton « Écouter » : passer `mode: 'reading'`.
- `app.js`, `loadVoices()` :
  - Constante `ENGINE_LABELS = { piper: 'Piper', supertonic: 'Supertonic' }`.
  - Quand les voix viennent de plusieurs moteurs, chaque moteur a son `<optgroup label=…>`, dans l'ordre d'arrivée ; avec un seul moteur, pas de groupe. On reprend la boucle retirée en #2 (`git show 5eb02ae:static/js/app.js`).
  - Le message « Aucune voix Piper française… » devient « Aucune voix française installée sur le serveur (voir le README). »
  - `state.voicesLoading = data.engines?.supertonic === 'chargement'`.
  - La ligne `#voice-status` affiche :

    | État | Texte |
    | --- | --- |
    | `chargement` | « Voix Supertonic en préparation. Au premier lancement, le modèle (environ 400 Mo) se télécharge. » |
    | `indisponible` | « Voix Supertonic indisponibles : détails dans le journal du serveur. » |
    | autre | rien (`hidden`) |

  - Si `state.voicesLoading` et que la vue des réglages est affichée (`!$('view-setup').hidden`), `setTimeout(loadVoices, 3000)`. On garde l'identifiant du minuteur dans `state.voicesTimer` et on l'annule avant d'en armer un autre.
- `app.js`, `showView(name)` : si `name === 'setup'` et `state.voicesLoading`, appeler `loadVoices()`.
- `fr.js`, `voiceLabels` : ajouter les 10 libellés `'supertonic:F1': 'Supertonic F1 — voix féminine'` … `'supertonic:M5': 'Supertonic M5 — voix masculine'`, générés par une boucle sur F/M et 1 à 5.
- `index.html` :
  - sous la `.row` du champ « Voix », ajouter `<p class="hint" id="voice-status" role="status" hidden></p>` ;
  - le pied de page dit : « Synthèse vocale : `<a …>Piper</a>` et `<a href="https://github.com/supertone-inc/supertonic" target="_blank" rel="noopener">Supertonic</a>`, exécutées sur votre serveur. »

- [ ] **Step 4 : lancer les tests et vérifier qu'ils passent**

Run : `npm test`
Résultat attendu : tout passe, en dehors du test de durée connu pour échouer parfois ; le relancer s'il échoue.

- [ ] **Step 5 : vérifier sans navigateur**

- Lancer le serveur de la branche sur le port 8001 en arrière-plan, en notant son PID : `DICTEO_VOICES_DIR=/Users/tymon/Dev/dicteo/voices .venv/bin/python -m server --port 8001`.
- `curl -s 127.0.0.1:8001/api/voices` liste 12 voix, Supertonic à l'état `prêt`.
- `curl -s 127.0.0.1:8001/ | grep -c voice-status` affiche `1`.
- Laisser ce serveur tourner : Tymon jugera le rendu sur `http://127.0.0.1:8001`.

- [ ] **Step 6 : commiter**

```bash
git add static/js/audio.js static/js/dictation.js static/js/app.js static/js/lang/fr.js static/index.html tests/js/dictation.test.mjs tests/js/audio.test.mjs
git commit -m "Client : voix rangées par moteur, état du chargement de Supertonic, mode dictée"
```

---

### Task 5 : Docker et README

**Files:**
- Modify: `Dockerfile`
- Modify: `README.md`

**Interfaces:**
- Consumes : `DICTEO_SUPERTONIC` (tâche 2) ; `SPEED_AT_NORMAL`, `TOTAL_STEPS` et la borne mesurée (tâche 3).

- [ ] **Step 1 : modifier le `Dockerfile`**

- Après le téléchargement des voix Piper, ajouter `ARG SUPERTONIC=1` et `ENV SUPERTONIC_CACHE_DIR=/app/models/supertonic3`.
- Ajouter `RUN if [ "$SUPERTONIC" = "1" ]; then python -c "from supertonic import TTS; TTS(model='supertonic-3', auto_download=True)"; fi`, avec un commentaire : environ 400 Mo ; `--build-arg SUPERTONIC=0` pour s'en passer.
- Ajouter `DICTEO_SUPERTONIC=${SUPERTONIC}` à la ligne `ENV` existante.

- [ ] **Step 2 : vérifier l'image**

Run : `docker build -t dicteo-test .`, en arrière-plan, puis `docker run --rm -p 8002:8000 dicteo-test` et `curl -s 127.0.0.1:8002/api/health`.
Résultat attendu : `"supertonic": "prêt"`. Arrêter le conteneur par son identifiant. Si le démon Docker ne tourne pas, ne pas le démarrer : noter « image non construite » dans le rapport.

- [ ] **Step 3 : modifier le `README.md`**

- En-tête : Piper et Supertonic.
- Section « Voix » :
  - les 10 voix Supertonic 3 (F1 à F5, M1 à M5), environ 400 Mo téléchargés au premier lancement dans `~/.cache/supertonic3` (`SUPERTONIC_CACHE_DIR`), chargées en arrière-plan ;
  - Siwis reste la voix par défaut ;
  - la vitesse est calibrée sur Siwis, avec la borne mesurée en tâche 3 : « au-delà de X % plus lent, les voix Supertonic ne ralentissent plus » ;
  - la pause avant la ponctuation dictée ;
  - la licence : code MIT, modèle OpenRAIL-M, avec le lien vers `https://huggingface.co/Supertone/supertonic-3`.
- Tableau des variables : `DICTEO_SUPERTONIC` (`1`) et `SUPERTONIC_CACHE_DIR` (`~/.cache/supertonic3`).
- Arborescence : `supertonic.py`, « Supertonic 3 : voix, découpe, cache ».
- API : le champ `mode` de `/api/tts`, et `engines` dans `/api/voices`.
- Docker : `--build-arg SUPERTONIC=0`.

- [ ] **Step 4 : commiter**

```bash
git add Dockerfile README.md
git commit -m "Docker et README : voix Supertonic 3"
```
