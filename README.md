# Dictéo

Des dictées lues à voix haute, à votre rythme. Vous donnez un texte, Dictéo le
dicte groupe de mots par groupe de mots avec la synthèse vocale
[Piper](https://github.com/OHF-Voice/piper1-gpl) ou
[Pocket TTS](https://github.com/kyutai-labs/pocket-tts), puis corrige la copie.

## Ce que fait le site

- **Import du texte** : fichier `.txt` (UTF-8 ou encodage Windows), glisser-déposer,
  copier-coller, ou un des trois exemples fournis. Le texte reste caché pour ne
  pas dévoiler la dictée. Un aperçu montre le découpage en groupes.
- **Dictée automatique** : au clic sur « Commencer la dictée », le premier groupe
  est lu. Dès que l'élève l'a écrit, le groupe suivant est lu, sans rien toucher.
- **Répétition quand l'élève s'arrête** : sans frappe pendant quelques secondes
  (réglable), le groupe est relu. Le nombre de répétitions automatiques est
  réglable ; il est remis à zéro dès que l'élève progresse. Option : ne répéter
  qu'à partir du dernier mot écrit.
- **Suivi tolérant** : la position de l'élève est retrouvée par alignement
  mot à mot. Une faute, un mot oublié ou ajouté ne bloquent pas la dictée.
- **Comme en classe** : ponctuation dictée (« virgule », « point à la ligne »,
  « ouvrez les guillemets »…), lecture intégrale avant et/ou relecture finale,
  groupes coupés à la ponctuation et jamais après « le », « de », « que »…
- **Correction au stylo rouge** : copie annotée (mot corrigé au-dessus du mot
  barré, oublis, mots en trop), nombre de fautes, détail par type (orthographe,
  accent, majuscule, oubli, ajout, ponctuation).
- Feuille à grands carreaux (Seyès), barre de caractères spéciaux (é, ç, œ, « »…),
  correcteur orthographique du navigateur désactivé, collage interdit.

Raccourcis pendant la dictée : **Échap** répète le groupe, **Ctrl + Entrée**
passe au groupe suivant.

## Lancer le site

Il faut Python 3.10 ou plus récent.

```bash
python3 -m venv .venv
```

```bash
.venv/bin/pip install -r requirements.txt
```

```bash
.venv/bin/python -m server
```

Ouvrez ensuite <http://127.0.0.1:8000>. Au premier lancement, les voix sont
téléchargées : Siwis et Tom (Piper, ~60 Mo chacune) dans `voices/`, et le modèle
Pocket TTS (~440 Mo) dans le cache Hugging Face. Le site répond tout de suite
avec les voix Piper ; Estelle apparaît dans la liste une fois son modèle chargé.

L'installation pèse environ 1 Go, surtout à cause de PyTorch, dont Pocket TTS a
besoin (la version pour processeur, sans carte graphique, est installée).

Pour rendre le site accessible depuis d'autres appareils du réseau :
`python -m server --host 0.0.0.0 --port 8000`.

### Avec Docker

```bash
docker build -t dicteo .
```

```bash
docker run -p 8000:8000 dicteo
```

Les voix Siwis, Tom et Estelle sont intégrées à l'image. Pour choisir d'autres
voix Piper : `--build-arg VOICES="fr_FR-siwis-medium fr_FR-upmc-medium"`.
L'image pèse environ 2,7 Go, dont ~1 Go pour PyTorch et ~440 Mo pour le modèle
Pocket TTS. Pour une image sans Pocket TTS : `--build-arg POCKET_VOICES=` (le
modèle n'est alors ni téléchargé ni chargé).

## Voix

Trois voix sont proposées d'office dans les réglages. Le choix est mémorisé
dans le navigateur.

| Voix | Moteur | Caractère |
| --- | --- | --- |
| **Siwis** (par défaut) | Piper | féminine, réponse immédiate |
| **Tom** | Piper | masculine, réponse immédiate |
| **Estelle** | Pocket TTS | féminine, plus naturelle, calcul plus lent |

### Pocket TTS

[Pocket TTS](https://github.com/kyutai-labs/pocket-tts) (Kyutai) donne une voix
plus naturelle que Piper et tourne sur le processeur, sans carte graphique. Sur
un serveur à 4 cœurs, il faut environ 0,5 s de calcul par seconde de voix
(Piper : 0,03 s). Dictéo prépare donc les groupes suivants et le début de la
relecture pendant que l'élève écrit.

Pocket TTS n'a pas de réglage de débit : pour dicter lentement, Dictéo étire le
son sans changer la hauteur de la voix (`server/stretch.py`). Dans les groupes
dictés, chaque signe de ponctuation (« virgule », « point »…) est prononcé à
part, après une vraie pause : d'un seul tenant, Pocket TTS les avale.

Qualité mesurée avec une transcription automatique (Whisper) sur les 51 groupes
des trois textes d'exemple, au débit par défaut : environ 13 % de mots mal
compris avec Estelle contre 11 % avec Siwis, mais 86 % des noms de signes
(« virgule », « point »…) bien entendus contre 74 %. Pocket TTS tire au hasard
chaque prononciation : de temps en temps, un mot sort mal prononcé. Avec
Estelle, « Répéter » (ou Échap) redemande donc le groupe au modèle, qui le
prononce autrement (une à deux secondes de calcul), au lieu de rejouer le même
son. Les répétitions automatiques rejouent la dernière prononciation demandée.

Le modèle par défaut est `french`. Le modèle `french_24l` (~670 Mo) est réputé
de meilleure qualité, mais il est deux fois plus lent et, dans nos essais, il
prononçait souvent mal « virgule » dite seule (`DICTEO_POCKET_MODEL=french_24l`
pour l'essayer). Licences : modèle CC BY 4.0, voix Estelle CC0. D'autres voix
du catalogue Kyutai peuvent être ajoutées avec `DICTEO_POCKET_VOICES`, mais
seule Estelle est une voix française d'origine ; les autres gardent souvent un
accent.

Pour se passer de Pocket TTS : `DICTEO_POCKET=0`, ou installer seulement
`piper-tts`, `fastapi` et `uvicorn`.

### Voix Piper

Toutes les voix Piper placées dans `voices/` (paires `.onnx` + `.onnx.json`) et
dont la langue commence par `fr` apparaissent aussi dans la liste. Pour en
ajouter une :

```bash
.venv/bin/python -m piper_tts.download_voices --data-dir voices fr_FR-upmc-medium
```

(ou ajoutez-la à `DICTEO_VOICES` pour qu'elle soit téléchargée au démarrage).

Voix françaises disponibles : `fr_FR-siwis-medium` (féminine, par défaut),
`fr_FR-tom-medium` (masculine), `fr_FR-upmc-medium`, `fr_FR-gilles-low`,
`fr_FR-siwis-low`, `fr_FR-mls-medium`. Écoutez-les sur la
[page d'échantillons Piper](https://rhasspy.github.io/piper-samples/).

Variables d'environnement :

| Variable | Défaut | Rôle |
| --- | --- | --- |
| `DICTEO_VOICES_DIR` | `./voices` | dossier des voix |
| `DICTEO_DEFAULT_VOICE` | `fr_FR-siwis-medium` | voix par défaut |
| `DICTEO_VOICES` | `fr_FR-siwis-medium,fr_FR-tom-medium` | voix installées au démarrage |
| `DICTEO_LANGUAGE` | `fr` | langue des voix proposées |
| `DICTEO_AUTO_DOWNLOAD` | `1` | télécharger les voix manquantes au démarrage |
| `DICTEO_POCKET` | `1` | proposer les voix Pocket TTS |
| `DICTEO_POCKET_MODEL` | `french` | modèle Pocket TTS (`french` ou `french_24l`) |
| `DICTEO_POCKET_VOICES` | `estelle` | voix Pocket TTS proposées |

## Organisation du code

```
server/            serveur FastAPI
  app.py           API + fichiers statiques
  tts.py           Piper : chargement des voix, synthèse WAV, cache
  pocket.py        Pocket TTS : découpage du texte, synthèse, pauses, cache
  stretch.py       ralentissement de la voix sans changer sa hauteur
static/            le site (HTML/CSS/JS sans étape de build)
  js/lang/fr.js    tout ce qui est propre au français
  js/text.js       analyse du texte, groupes de mots, texte prononcé
  js/align.js      position de l'élève dans le texte, correction
  js/dictation.js  moteur de dictée (lecture, avance, répétitions)
  js/audio.js      lecture audio (Web Audio, préchargement, cache)
  js/correction.js affichage de la correction
  js/app.js        interface
  exemples/        textes d'exemple
tests/             tests Python (API) et JavaScript (texte, alignement)
```

API :

- `GET /api/voices?lang=fr` → voix installées (avec leur moteur, `piper` ou
  `pocket`) et voix par défaut
- `POST /api/tts` avec `{"text": "…", "voice": "fr_FR-siwis-medium", "speed": 1.35, "pause": 0.3, "mode": "dictation"}`
  → fichier WAV. `speed` est la durée relative (1 = débit normal, plus grand =
  plus lent ; c'est le `length_scale` de Piper) ; `pause` est le silence entre
  les phrases, en secondes ; `mode` vaut `dictation` pour un groupe avec
  ponctuation dictée, `reading` (défaut) pour une lecture suivie ; `take`
  (0 par défaut) est le numéro de prise : avec Pocket TTS, un autre numéro donne
  une nouvelle prononciation au lieu du son gardé en mémoire.

## Tests

```bash
.venv/bin/pip install -r requirements-dev.txt
```

```bash
.venv/bin/python -m pytest
```

```bash
npm test
```

## Ajouter une langue

Le site est prévu pour le français, mais la langue est isolée dans
`static/js/lang/fr.js` (noms des signes de ponctuation, mots-outils, caractères
spéciaux, libellés des voix). Une autre langue demande un module équivalent,
le choix de ce module dans `static/js/app.js`, une voix Piper de cette langue
(et, pour Pocket TTS, le modèle de cette langue : `DICTEO_POCKET_MODEL=german`…)
et `DICTEO_LANGUAGE`. Les textes de l'interface sont en français dans
`static/index.html` et `static/js/app.js`.
