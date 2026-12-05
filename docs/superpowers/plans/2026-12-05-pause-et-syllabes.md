# Pause avant le groupe suivant et plafond de syllabes : plan d'implémentation

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal :** attendre une pause réglable (1,5 s) après l'écriture d'un groupe avant de lire le
suivant, et plafonner les groupes en syllabes (8) en plus du plafond en mots.

**Architecture :** un compteur de syllabes français dans `lang/fr.js`. Une passe de
recoupage équilibré dans `segmentWords` (`text.js`). Une avance différée dans
`DictationEngine.evaluate` (`dictation.js`). Deux curseurs dans « Réglages »
(`index.html`, `app.js`).

**Tech Stack :** JavaScript ES modules sans build, tests `node --test` (Node 26).

**Spec :** `docs/superpowers/specs/2026-12-05-pause-et-syllabes-design.md`

## Global Constraints

- Pas d'étape de build. Ce qui est propre au français va dans `static/js/lang/fr.js`.
- `advanceDelay` : 1,5 par défaut, de 0 à 3 par pas de 0,5, libellé exact
  « Pause avant le groupe suivant ».
- `maxSyllables` : 8 par défaut, de 6 à 14 par pas de 1, libellé exact
  « Syllabes par groupe, au plus ».
- `SETTLE_MS` reste à 1100.
- Ctrl + Entrée et « Suivant » restent immédiats.
- Les tests existants passent sans modification : `npm test` et
  `.venv/bin/python -m pytest`.
- Commits en français, chemins nommés (jamais `git add -A`), message terminé par
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Mot seul plus long que le plafond** (« anticonstitutionnellement », plafond 6) :
   il forme un groupe à lui seul, sans boucle infinie ni groupe vide. Test dans la tâche 2.
2. **Découpage complet** : sur les textes d'exemple et pour tout plafond de 6 à 14, les
   groupes sont contigus et couvrent tous les mots. Chacun reste sous le plafond, sauf
   un mot seul. Test dans la tâche 2.
3. **Élève qui écrit déjà le groupe suivant pendant la pause** : un seul groupe est
   avancé, et le suivant est lu 1,5 s après la dernière frappe. Test dans la tâche 3.
4. **Clic sur « Pause » pendant la pause d'avance** : aucune avance ne part. Test dans
   la tâche 3.
5. **Groupe fini pendant que la voix lit encore** : la pause compte à partir de la fin
   de la lecture. Test dans la tâche 3.

---

### Task 1 : compteur de syllabes français

**Files :**
- Modify : `static/js/lang/fr.js` (propriété `syllables` de l'objet `fr`)
- Create : `tests/js/fr.test.mjs`

**Interfaces :**
- Produces : `fr.syllables(word: string) => number`, un entier ≥ 1.

- [ ] **Step 1 : écrire le test qui échoue**, `test('syllabes : estimation orale d\'un mot', …)` :

```js
const cas = {
  chat: 1, porte: 1, quatre: 1, que: 1, "qu'il": 1, Chaque: 1, joie: 1, y: 1, le: 1, '12': 1,
  été: 2, soignée: 2, année: 2, naïf: 2, Noël: 2, oiseau: 2, rouillés: 2, bancales: 2,
  personne: 2, "n'osait": 2, 'grand-père': 2,
  étagères: 3, "s'alignaient": 3, 'celui-ci': 3, 'Aujourd’hui': 3, 'au-dessus': 3, feuilleta: 3,
  'murmura-t-elle': 4, paisiblement: 4,
};
for (const [mot, n] of Object.entries(cas)) assert.equal(fr.syllables(mot), n, mot);
```

- [ ] **Step 2 : lancer le test pour le voir échouer.** `node --test tests/js/fr.test.mjs` :
  FAIL (`fr.syllables is not a function`).

- [ ] **Step 3 : implémenter `syllables(word)` dans `fr`.** Règles, dans l'ordre :
  - mettre le mot en minuscules et remplacer `qu` par `q` ;
  - découper aux apostrophes (`'` et `’`) et aux traits d'union, puis additionner
    les parties ;
  - dans une partie, chaque suite de voyelles (`aàâäeéèêëiîïoôöuùûüyÿœæ`) compte 1,
    et une voyelle à tréma (`ëïüÿ`) ouvre toujours une nouvelle syllabe ;
  - si la partie compte plus d'une syllabe et se termine par une consonne suivie de
    `e` ou de `es` (`/[^voyelles]es?$/`), retirer 1 ;
  - renvoyer au moins 1.

- [ ] **Step 4 : lancer le test pour le voir passer.** `node --test tests/js/fr.test.mjs` : PASS.

- [ ] **Step 5 : commiter**
  `git add static/js/lang/fr.js tests/js/fr.test.mjs`, message « Compte les syllabes d'un mot français ».

### Task 2 : plafond de syllabes dans le découpage

**Files :**
- Modify : `static/js/text.js` (`segmentWords`)
- Test : `tests/js/text.test.mjs`

**Interfaces :**
- Consumes : `lang.syllables(word) => number` (tâche 1).
- Produces : `segmentWords(words, lang, { maxWords = 5, maxSyllables = Infinity } = {})
  => {start, end}[]`. Sans `maxSyllables`, le résultat est identique à aujourd'hui.

- [ ] **Step 1 : écrire les tests qui échouent** dans `tests/js/text.test.mjs` (helper `show` existant) :
  - `'syllabes : un groupe trop long est recoupé en morceaux équilibrés'` : pour
    `'Sur des étagères bancales s\'alignaient des bocaux.'`, `{ maxWords: 5 }` donne
    1 groupe, et `{ maxWords: 5, maxSyllables: 8 }` donne
    `['Sur des étagères bancales', "s'alignaient des bocaux"]`.
  - `'syllabes : un groupe sous le plafond ne change pas'` : pour `'Le chat dort sur le mur.'`,
    `{ maxWords: 7, maxSyllables: 8 }` donne le même résultat que `{ maxWords: 7 }`.
  - `'syllabes : un mot plus long que le plafond reste seul'` : pour
    `'anticonstitutionnellement'`, `{ maxSyllables: 6 }` donne `[{ start: 0, end: 1 }]`.
  - `'syllabes : la fusion entre virgules respecte le plafond'` : pour
    `'Les pêcheurs, inquiets, avaient ramené leurs barques.'`, `{ maxWords: 5, maxSyllables: 4 }`
    a « inquiets » seul dans son groupe, et `{ maxWords: 5, maxSyllables: 5 }` a
    « Les pêcheurs inquiets » dans un même groupe.
  - `'syllabes : découpage complet des exemples pour tout plafond'` : pour chaque
    fichier de `static/exemples/` (lu avec `fs` depuis `import.meta.url`) et chaque
    `maxSyllables` de 6 à 14 (`maxWords: 5`) :
    - `segs[0].start === 0`, `segs.at(-1).end === words.length`, et
      `segs[i].start === segs[i - 1].end` ;
    - pour chaque groupe de plus d'un mot, la somme des `fr.syllables` est
      `<= maxSyllables`.

- [ ] **Step 2 : lancer les tests pour les voir échouer.** `npm test` : les nouveaux
  tests échouent, les anciens passent.

- [ ] **Step 3 : implémenter dans `segmentWords`.** On garde la boucle actuelle. Avant
  la fusion finale, chaque groupe dont la somme dépasse `maxSyllables` est remplacé
  par le meilleur découpage possible, calculé ainsi :
  - énumérer toutes les coupes internes (masque de `m - 1` bits, `m ≤ 11`) ;
  - ne garder que les découpages où chaque morceau est `<= maxSyllables` ou réduit à
    un seul mot ;
  - choisir dans cet ordre : (a) le moins de coupes juste après un mot-outil, (b) le
    moins de morceaux, (c) le plus petit morceau maximal (en syllabes), (d) le moins
    de morceaux d'un seul mot, (e) le premier masque dans l'ordre croissant.

  Dans la fusion finale, ajouter la condition : somme du groupe précédent + somme
  du mot isolé `<= maxSyllables`. Calculer les syllabes une seule fois par mot.

- [ ] **Step 4 : lancer les tests pour les voir passer.** `npm test` : tous PASS.

- [ ] **Step 5 : commiter**
  `git add static/js/text.js tests/js/text.test.mjs`, message « Recoupe les groupes trop longs en syllabes ».

### Task 3 : pause avant le groupe suivant dans le moteur

**Files :**
- Modify : `static/js/dictation.js` (`DEFAULT_SETTINGS`, constructeur, `evaluate`)
- Create : `tests/js/dictation.test.mjs`

**Interfaces :**
- Consumes : `segmentWords(..., { maxWords, maxSyllables })` (tâche 2).
- Produces :
  - `DEFAULT_SETTINGS.advanceDelay = 1.5` (secondes) et `DEFAULT_SETTINGS.maxSyllables = 8` ;
  - `evaluate()` renvoie `true` si l'avance est faite **ou programmée**.

- [ ] **Step 1 : écrire les tests qui échouent.** Mise en place commune :
  - `t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })` ;
  - `flush = () => new Promise((r) => setImmediate(r))` ;
  - un faux `speaker` avec `played: string[]` et `async unlock() {}`, `prefetch() {}`,
    `stop() {}`. Son `play(text)` ajoute `text` à `played` et se résout aussitôt avec
    `{ completed: true }`, sauf si `hold` est vrai : il attend alors `release()` ;
  - texte `'Le chat dort. Le chien aboie. Fin.'` et réglages `{ relecture: false }`.

  On démarre avec `await engine.start(); await flush();`, puis :
  - `'pause : le groupe suivant est lu après advanceDelay'` :
    `input('Le chat dort. ')`, `tick(1499)` → `played.length === 1`, `tick(1)` + `flush` →
    `played.length === 2` et `played[1]` contient « chien ».
  - `'pause : chaque frappe relance le compte'` : `input('Le chat dort. ')`, `tick(1000)`,
    `input('Le chat dort.  ')`, `tick(1000)` → 1, `tick(500)` → 2.
  - `'pause : effacer annule l\'avance'` : `input('Le chat dort. ')`, `tick(1000)`,
    `input('Le chat')`, `tick(3000)` → 1.
  - `'pause : pas de répétition automatique pendant la pause'`, avec
    `{ advanceDelay: 3, repeatDelay: 3 }` : `input('Le chat dort. ')`, `tick(3000)` + `flush` →
    `played.length === 2` et `played[1]` contient « chien ».
  - `'pause : Suivant reste immédiat'` : `engine.next()` + `flush` → 2 sans `tick`.
  - `'pause : à 0 s, avance immédiate'`, avec `{ advanceDelay: 0 }` :
    `input('Le chat dort. ')` + `flush` → 2.
  - `'pause : dernier mot sans espace, au moins 1,1 s'`, avec `{ advanceDelay: 0.5 }` :
    `input('Le chat dort')`, `tick(1099)` → 1, `tick(1)` + `flush` → 2.
  - `'pause : écrire la suite pendant la pause n\'avance que d\'un groupe'` (Review Focus 3) :
    `input('Le chat dort. Le')`, `tick(1500)` + `flush` → `played.length === 2` et
    `played[1]` contient « chien ».
  - `'pause : le bouton Pause annule l\'avance programmée'` (Review Focus 4) :
    `input('Le chat dort. ')`, `engine.pause()`, `tick(5000)` → 1.
  - `'pause : comptée à partir de la fin de la lecture'` (Review Focus 5) : avec
    `hold = true` avant `start`, `input('Le chat dort. ')` pendant la lecture, `tick(2000)`
    → 1. Puis `release()` + `flush`, `tick(1499)` → 1, `tick(1)` + `flush` → 2.

- [ ] **Step 2 : lancer les tests pour les voir échouer.** `node --test tests/js/dictation.test.mjs` : FAIL.

- [ ] **Step 3 : implémenter.**
  - Ajouter les deux réglages à `DEFAULT_SETTINGS`, et passer
    `maxSyllables: this.s.maxSyllables` à `segmentWords` dans le constructeur.
  - Dans `evaluate()`, toujours `clearTimeout(this.timers.settle)`. Si `all >= target`,
    calculer `wait = advanceDelay * 1000`, porté à au moins `SETTLE_MS` quand
    `done < target`.
  - Si `wait === 0`, avancer tout de suite. Sinon : annuler `timers.idle`, mettre
    `deadline = null` et `waitingManual = false`, `emit()`, puis programmer
    `timers.settle`. À l'échéance, avancer si la dictée est toujours en cours, non
    lue, non en pause et que `progress().all >= target`, sinon `armIdle()`.
  - Renvoyer `true` dans les deux cas, `false` si `all < target`. Mettre à jour le
    commentaire de la méthode.

- [ ] **Step 4 : lancer les tests pour les voir passer.** `npm test` : tous PASS.

- [ ] **Step 5 : commiter**
  `git add static/js/dictation.js tests/js/dictation.test.mjs`, message « Attend une pause avant de lire le groupe suivant ».

### Task 4 : deux curseurs dans « Réglages »

**Files :**
- Modify : `static/index.html` (bloc « Réglages »)
- Modify : `static/js/app.js` (`setupSettings`, `renderSource`, `renderPreview`)

**Interfaces :**
- Consumes : `state.settings.maxSyllables` et `state.settings.advanceDelay` (tâche 3).

- [ ] **Step 1 : HTML.** Deux `.field` sur le modèle exact de `group-size`. Le premier,
  `max-syllables` (`min="6" max="14" step="1"`, sortie `max-syllables-out`), juste
  après le champ `group-size`. Le second, `advance-delay` (`min="0" max="3" step="0.5"`,
  sortie `advance-delay-out`), juste avant le champ `repeat-delay`. Avec les libellés
  exacts des Global Constraints, et sans nouvelle CSS.

- [ ] **Step 2 : JS.** Dans `setupSettings`, un helper local
  `bindRange(id, key, format, onInput)` remplace les blocs identiques de `group-size`
  et `repeat-delay` (comportement inchangé) et sert aux deux nouveaux curseurs.
  `speed` garde son bloc, car sa conversion diffère. Les formats :
  - `max-syllables-out` → `${n}` ;
  - `advance-delay-out` → `${n} s`, avec virgule décimale (« 1,5 s », « 0 s ») ;
  - `group-size-out` et `repeat-delay-out` gardent leur format actuel.

  `max-syllables` et `group-size` appellent `renderSource()`. `renderSource` et
  `renderPreview` passent `maxSyllables: state.settings.maxSyllables` à `segmentWords`.

- [ ] **Step 3 : vérifier sans navigateur.**
  - `node --check static/js/app.js` : aucune sortie.
  - `npm test` : tous PASS.
  - Serveur du worktree (`DICTEO_VOICES_DIR=/Users/tymon/Dev/dicteo/voices`) :
    `curl -s http://127.0.0.1:8000/ | grep -cE 'id="(max-syllables|advance-delay)"'` → `2`.

- [ ] **Step 4 : commiter**
  `git add static/index.html static/js/app.js`, message « Ajoute les réglages de pause et de syllabes ».

### Task 5 : README

**Files :**
- Modify : `README.md` (« Ce que fait le site »)

- [ ] **Step 1 : rédiger.** Deux lignes, l'une sur la pause réglable avant le groupe
  suivant, l'autre sur le plafond de syllabes par groupe. À ajouter aux points
  « Dictée automatique » et « Comme en classe ».
- [ ] **Step 2 : commiter**
  `git add README.md`, message « README : pause et plafond de syllabes ».
