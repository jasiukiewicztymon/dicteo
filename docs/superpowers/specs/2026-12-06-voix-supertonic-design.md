# Voix Supertonic 3 dans Dictéo — conception

Date : 2026-12-06. Validée par Tymon le 2026-12-06 (« Oui, valide »).

## Pourquoi

Tymon juge les voix de Supertonic 3 (Supertone) « beaucoup meilleures » que
Siwis et Tom, les deux voix Piper actuelles, et demande de les ajouter.

## Objectifs

- Les 10 voix prêtes de Supertonic 3 (F1 à F5, M1 à M5) apparaissent dans la
  liste des voix et lisent la dictée en français.
- Siwis et Tom restent. Siwis reste la voix par défaut, parce qu'elle marche
  sans téléchargement. Le choix de l'élève est déjà mémorisé dans ses réglages.
- Au démarrage, le site répond tout de suite, même pendant le téléchargement
  du modèle (environ 400 Mo au premier lancement).

**Non-objectifs** : voix sur mesure (Voice Builder, payant), autres langues,
Supertonic 2, nouvelle prononciation à « Répéter ».

**Anti-objectifs** (à éviter même si « ça marche ») :

- Une panne de Supertonic qui casse le reste : sans le paquet, sans réseau ou
  si le chargement échoue, Dictéo continue avec les voix Piper.
- Un premier lancement bloqué par le téléchargement.

## Contraintes (lues dans le paquet `supertonic` 1.3.1 et la fiche du modèle)

- Paquet PyPI `supertonic` 1.3.1, code sous licence MIT. Dépendances :
  `onnxruntime` et `numpy` (déjà présents avec Piper), `soundfile`,
  `huggingface-hub`.
- Modèle `Supertone/supertonic-3`, révision figée par le paquet (`724fb5a…`),
  licence OpenRAIL-M, environ 400 Mo. Rangé dans `~/.cache/supertonic3`, ou
  dans `SUPERTONIC_CACHE_DIR`.
- API :
  - `TTS(model="supertonic-3", auto_download=…)` ;
  - `tts.get_voice_style("F1")` ;
  - `tts.synthesize(text, voice_style, total_steps=8, speed=1.05,
    silence_duration=0.3, lang="fr")`, qui renvoie `(wav float32 de forme
    (1, n), durée)` ;
  - `tts.sample_rate`.
- `speed` est un multiplicateur de débit, borné à [0,7 ; 2,0]. Dans Dictéo, la
  vitesse est un `length_scale` Piper de 1,0 à 2,0 (curseur de 50 à 100), avec
  1,35 par défaut.
- Chaque synthèse part d'un bruit tiré au hasard : un même texte ne sonne
  jamais deux fois exactement pareil.

## Approches

| Approche | Ce qu'elle implique | Décision |
| --- | --- | --- |
| A. Paquet officiel `supertonic` | Une dépendance ; Supertone entretient le téléchargement et l'inférence | **Retenue** |
| B. Copier leur `helper.py` et appeler `onnxruntime` | Pas de dépendance, mais du code à entretenir | Écartée : aucun gain |
| C. Supertonic 2 | 5 langues, moins stable, même poids | Écartée |

Pour le branchement, on reprend le schéma de `PocketEngine`, retiré en #2 : un
moteur facultatif, chargé en arrière-plan et routé par préfixe d'identifiant.
Ce schéma avait été relu et fonctionnait.

## Conception

1. **Serveur.**
   - `server/supertonic.py` définit `SupertonicEngine`, avec :
     - `load()`, appelé dans un fil en arrière-plan ;
     - `list_voices()`, qui donne les identifiants `supertonic:F1` à
       `supertonic:M5`, la langue `fr_FR` et le moteur `supertonic` ;
     - `has_voice()` ;
     - `synthesize()`, qui renvoie un WAV, garde les sons en cache (LRU) et
       pose un verrou.
   - `VoiceInfo` gagne un champ `engine`, qui vaut `piper` par défaut.
   - `server/app.py` :
     - ajoute la variable `DICTEO_SUPERTONIC` (activée par défaut) et route les
       requêtes vers le bon moteur ;
     - `/api/health` donne l'état de Supertonic : désactivé, chargement, prêt
       ou indisponible ;
     - avec `DICTEO_AUTO_DOWNLOAD=0`, rien ne se télécharge : le modèle doit
       déjà être en cache, sinon Supertonic est indisponible.
2. **Vitesse.**
   - Le `length_scale` est converti en `speed` Supertonic. La conversion est
     calibrée en mesurant le débit (syllabes par seconde) face à Siwis, sur les
     groupes des textes d'exemple.
   - La valeur est bornée à [0,7 ; 2,0]. Si la borne basse coupe le bas du
     curseur, le README le dit.
3. **Ponctuation dictée.**
   - En mode `dictation`, le texte est coupé après `, ; : . ! ?` (la fonction
     `split_text` d'Estelle).
   - Une pause de 0,6 s × `length_scale` précède le morceau suivant. Cette
     valeur avait été mesurée avec Whisper pour Estelle. La mesure n'est pas
     refaite, faute de Whisper installé ici : Tymon juge à l'oreille.
   - En mode `reading`, le silence entre les phrases est la pause demandée.
4. **Cache.** La clé est (voix, texte, vitesse, pause, mode). « Répéter »
   rejoue le même son.
5. **Client.**
   - Les requêtes portent un champ `mode` (`dictation` ou `reading`).
   - Avec plusieurs moteurs, la liste des voix est rangée en `<optgroup>`, un
     groupe par moteur. Les libellés sont du type « Supertonic F1 — voix
     féminine ».
   - Tant que Supertonic charge et que les réglages sont affichés, la liste
     est relue régulièrement. Elle cesse de l'être quand le moteur est prêt ou
     indisponible (règle 14 de Tymon).
   - Le pied de page cite les deux moteurs.
6. **Docker.** Le modèle est téléchargé à la construction de l'image, comme les
   voix Piper. Un argument de construction permet de s'en passer.
7. **Livraison.**
   - README : les voix, les variables, la licence et le poids.
   - Tests pytest :
     - le moteur et la route sur un faux modèle ;
     - la vraie synthèse si le modèle est en cache, sinon le test est sauté.
   - PR depuis le worktree. Le changement visible, la liste des voix, est jugé
     par Tymon.

## Laissé au constructeur

- `total_steps` : 8 par défaut. On mesure le temps de calcul d'un groupe et on
  le baisse si un groupe dépasse environ 1 s.
- La taille des morceaux de la lecture intégrale.
- Le rognage des silences en début et en fin de morceau.
