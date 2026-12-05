# Pause avant le groupe suivant et plafond de syllabes

Date : 2026-12-05. Petite évolution : conception courte.

## Intention

Deux gênes pendant la dictée :

1. Dès que l'élève a écrit le dernier mot du groupe, la voix enchaîne aussitôt sur le
   suivant. L'élève n'a pas le temps de souffler ni de se relire.
2. Le découpage ne compte que les mots (environ 5, jusqu'à 7). Six mots longs et
   compliqués font un groupe trop dur à retenir et à écrire d'un coup.

La mémoire immédiate dépend de la longueur dite des mots, pas de leur nombre
(effet de longueur des mots : Baddeley, Thomson et Buchanan, 1975). C'est pourquoi
on compte en syllabes.

## Objectifs

- Une pause réglable entre la fin de l'écriture d'un groupe et la lecture du
  suivant : 1,5 s par défaut.
- Un plafond de syllabes par groupe, réglable, qui s'ajoute au réglage
  « Mots par groupe » : 8 syllabes par défaut.

## Hors périmètre

- Une syllabation phonétique exacte : une estimation suffit pour un plafond.
- Les voix, les lectures intégrales et la correction.
- Les règles de coupe à la ponctuation et les mots-outils, qui restent telles quelles.

## À éviter

- Une dictée qui paraît bloquée : la pause ne dépasse pas 3 s, et un geste
  manuel (Ctrl + Entrée, « Suivant ») reste immédiat.
- Des groupes d'un seul mot créés par le plafond quand un découpage plus équilibré
  existe.
- Un changement des groupes courts : sur des mots courts, le découpage reste celui
  d'aujourd'hui.

## Contraintes

- JavaScript sans étape de build. Ce qui est propre au français reste dans
  `static/js/lang/fr.js`, le reste dans `text.js` et `dictation.js`.
- Tests avec `node --test` (`tests/js/`).
- Changement visible (deux curseurs dans « Réglages ») : la PR attend la
  validation de Tymon avant la fusion.

## Approches envisagées

| Approche | Ce qu'elle change | Retenue |
| --- | --- | --- |
| **Plafond en plus** des mots | Un curseur de plus ; le groupe s'arrête à la première limite atteinte ; les groupes de mots courts ne changent pas. | **Oui** : choix de Tymon. |
| Syllabes à la place des mots | Un seul curseur, mesure plus fidèle, mais `segmentWords` à réécrire, les réglages enregistrés à convertir et toutes les dictées redécoupées. | Non |
| Plafond automatique (2 syllabes par mot) | Aucun curseur, mais un comportement caché qu'on ne peut pas régler pour un élève plus jeune. | Non |

## Ce qui est décidé

### Pause avant le groupe suivant

- Nouveau réglage `advanceDelay` (secondes) : 1,5 par défaut, curseur de 0 à 3
  par pas de 0,5, libellé « Pause avant le groupe suivant ».
- Quand le groupe en cours est entièrement écrit, le groupe suivant est lu après
  `advanceDelay`. Si le dernier mot n'est pas suivi d'une espace, l'attente est
  d'au moins 1,1 s (`SETTLE_MS`, inchangé).
- Chaque frappe relance le compte. Si l'élève efface et que le groupe n'est plus
  complet, l'avance est annulée.
- Si l'élève a fini d'écrire pendant la lecture, la pause compte à partir de la
  fin de la lecture.
- La répétition automatique (`repeatDelay`) ne se déclenche pas pendant cette pause.
- Ctrl + Entrée et « Suivant » restent immédiats. À 0 s, on retrouve le
  comportement actuel.

### Plafond de syllabes

- `fr.syllables(word)` dans `lang/fr.js` estime les syllabes orales d'un mot :
  - un groupe de voyelles consécutives (y compris `y`, les voyelles accentuées,
    `œ` et `æ`) compte pour une syllabe ;
  - une voyelle à tréma (`ë ï ü ÿ`) ouvre une nouvelle syllabe ;
  - le `e` ou le `es` final muet ne compte pas quand le mot a une autre voyelle ;
  - les parties séparées par une apostrophe ou un trait d'union s'additionnent ;
  - un mot compte au moins 1.

  Approximations connues : le hiatus (« souriant » compte 2 au lieu de 3) et le
  `-ent` verbal (« parlent » compte 2 au lieu de 1). L'erreur est d'une syllabe au
  plus.
- `segmentWords(words, lang, { maxWords, maxSyllables })` découpe d'abord comme
  aujourd'hui. Puis chaque groupe qui dépasse `maxSyllables` est recoupé en
  morceaux équilibrés, chacun sous le plafond, sans finir sur un mot-outil quand
  c'est possible. Exemple : « Sur des étagères bancales | s'alignaient des
  bocaux » plutôt que « … s'alignaient des bocaux remplis | de clous ». Le
  plafond est strict, sauf pour un mot seul plus long que lui. La fusion d'un mot
  isolé entre virgules ne se fait que si le groupe obtenu reste sous le plafond.
  Les groupes déjà sous le plafond ne changent pas. *(Choix de Claude, précisé
  lors du plan : couper « avant le mot qui ferait dépasser » laissait des bouts
  déséquilibrés.)*
- Nouveau réglage `maxSyllables` : 8 par défaut, curseur de 6 à 14, libellé
  « Syllabes par groupe, au plus ». À 14, le plafond n'agit presque jamais (le
  plus long groupe mesuré en fait 11).
- L'aperçu du découpage (écran d'import) et le moteur de dictée utilisent les deux
  réglages.

Mesure sur les 4 textes du dépôt (74 groupes) avec ce compteur : médiane
6 syllabes, 14 groupes au-dessus de 8. Ce sont eux que le plafond par défaut
raccourcit.

## Laissé au constructeur

- La place exacte des deux curseurs dans « Réglages », en suivant le motif
  `.field` + `range` existant et le skill `routage-ui`.
- L'ordre des conditions dans `segmentWords`, tant que les règles ci-dessus et les
  tests existants tiennent.
- La liste des mots de test du compteur de syllabes.
