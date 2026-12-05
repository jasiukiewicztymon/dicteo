# Dictéo

Des dictées lues à voix haute, à votre rythme. Vous donnez un texte, Dictéo le
dicte groupe de mots par groupe de mots avec la synthèse vocale
[Piper](https://github.com/OHF-Voice/piper1-gpl), puis corrige la copie.

## Ce que fait le site

- **Import du texte** : fichier `.txt` (UTF-8 ou encodage Windows), glisser-déposer,
  copier-coller, ou un des trois exemples fournis. Le texte reste caché pour ne
  pas dévoiler la dictée. Un aperçu montre le découpage en groupes.
- **Dictée automatique** : au clic sur « Commencer la dictée », le premier groupe
  est lu. Une fois le groupe écrit par l'élève, le groupe suivant est lu après
  une courte pause (1,5 s par défaut, réglable), sans rien toucher. Chaque frappe
  relance la pause, pour qu'une correction ne coupe pas l'élève.
- **Répétition quand l'élève s'arrête** : sans frappe pendant quelques secondes
  (réglable), le groupe est relu. Le nombre de répétitions automatiques est
  réglable ; il est remis à zéro dès que l'élève progresse. Option : ne répéter
  qu'à partir du dernier mot écrit.
- **Suivi tolérant** : la position de l'élève est retrouvée par alignement
  mot à mot. Une faute, un mot oublié ou ajouté ne bloquent pas la dictée.
- **Comme en classe** : ponctuation dictée (« virgule », « point à la ligne »,
  « ouvrez les guillemets »…), lecture intégrale avant et/ou relecture finale,
  groupes coupés à la ponctuation et jamais après « le », « de », « que »…,
  et groupes plafonnés en syllabes (8 par défaut, réglable) pour qu'un mot long
  ne rende pas un groupe trop lourd.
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

Ouvrez ensuite <http://127.0.0.1:8000>. Au premier lancement, les deux voix
françaises (Siwis et Tom, ~60 Mo chacune) sont téléchargées dans `voices/`.

Pour rendre le site accessible depuis d'autres appareils du réseau :
`python -m server --host 0.0.0.0 --port 8000`.

### Avec Docker

```bash
docker build -t dicteo .
```

```bash
docker run -p 8000:8000 dicteo
```

Les voix Siwis et Tom sont intégrées à l'image. Pour en choisir d'autres :
`--build-arg VOICES="fr_FR-siwis-medium fr_FR-upmc-medium"`.

## Voix

Deux voix sont proposées d'office dans les réglages : **Siwis** (féminine, par
défaut) et **Tom** (masculine). Le choix est mémorisé dans le navigateur.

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

## Organisation du code

```
server/            serveur FastAPI
  app.py           API + fichiers statiques
  tts.py           Piper : chargement des voix, synthèse WAV, cache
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

- `GET /api/voices?lang=fr` → voix installées et voix par défaut
- `POST /api/tts` avec `{"text": "…", "voice": "fr_FR-siwis-medium", "speed": 1.35, "pause": 0.3}`
  → fichier WAV. `speed` est le `length_scale` de Piper (1 = débit normal,
  plus grand = plus lent) ; `pause` est le silence entre les phrases, en secondes.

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
et `DICTEO_LANGUAGE`. Les textes de l'interface sont en français dans
`static/index.html` et `static/js/app.js`.
