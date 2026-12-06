// Tout ce qui est propre au français : ponctuation dictée, mots-outils
// (pour ne pas couper un groupe après « le », « de »…), caractères spéciaux.
// Pour ajouter une langue, créer un module sur le même modèle.

// Voyelles françaises ; celles à tréma ouvrent toujours une nouvelle syllabe.
const VOYELLES = 'aàâäeéèêëiîïoôöuùûüyÿœæ';
const TREMA = 'ëïüÿ';
const SUITE_VOYELLES = new RegExp(`[${VOYELLES}]+`, 'g');
const E_MUET_FINAL = new RegExp(`[^${VOYELLES}]es?$`);

export const fr = {
  code: 'fr',
  label: 'Français',

  // Nom de chaque signe tel qu'on le dicte.
  punctuation: {
    ',': 'virgule',
    '.': 'point',
    ';': 'point-virgule',
    ':': 'deux-points',
    '!': "point d'exclamation",
    '?': "point d'interrogation",
    '…': 'points de suspension',
    '«': 'ouvrez les guillemets',
    '»': 'fermez les guillemets',
    '(': 'ouvrez la parenthèse',
    ')': 'fermez la parenthèse',
    '—': 'tiret',
  },
  newParagraph: 'à la ligne',

  // Un groupe ne se termine pas volontiers sur l'un de ces mots.
  functionWords: new Set([
    'le', 'la', 'les', 'un', 'une', 'des', 'du', 'de', 'au', 'aux', 'à',
    'et', 'ou', 'ni', 'mais', 'or', 'car', 'donc', 'que', 'qui', 'dont', 'où',
    'ce', 'cet', 'cette', 'ces', 'mon', 'ma', 'mes', 'ton', 'ta', 'tes',
    'son', 'sa', 'ses', 'notre', 'nos', 'votre', 'vos', 'leur', 'leurs',
    'je', 'tu', 'il', 'elle', 'on', 'nous', 'vous', 'ils', 'elles',
    'me', 'te', 'se', 'ne', 'en', 'y', 'lui',
    'dans', 'sur', 'sous', 'par', 'pour', 'avec', 'sans', 'chez', 'vers',
    'entre', 'contre', 'depuis', 'pendant', 'avant', 'après', 'devant', 'derrière',
    'très', 'plus', 'moins', 'si', 'comme', 'quand', 'lorsque', 'puis',
    'tout', 'toute', 'tous', 'toutes',
  ]),

  // Barre de caractères sous la feuille (utile sur un clavier QWERTY).
  specialChars: [
    'é', 'è', 'ê', 'ë', 'à', 'â', 'ç', 'î', 'ï', 'ô', 'û', 'ù', 'ü', 'œ', 'æ',
    'É', 'È', 'À', 'Ç', 'Œ', '«', '»', '’', '…', '—',
  ],

  // Libellés des voix Piper françaises connues.
  voiceLabels: {
    'fr_FR-siwis-medium': 'Siwis — voix féminine',
    'fr_FR-siwis-low': 'Siwis — voix féminine (légère)',
    'fr_FR-tom-medium': 'Tom — voix masculine',
    'fr_FR-gilles-low': 'Gilles — voix masculine (légère)',
    'fr_FR-upmc-medium': 'UPMC — voix féminine',
    'fr_FR-mls-medium': 'MLS — voix multiples',
    ...Object.fromEntries(
      [['F', 'féminine'], ['M', 'masculine']].flatMap(([k, g]) =>
        [1, 2, 3, 4, 5].map((n) => [`supertonic:${k}${n}`, `Supertonic ${k}${n} — voix ${g}`])),
    ),
  },

  // Estimation orale du nombre de syllabes d'un mot (au moins 1).
  syllables(word) {
    const parties = word.toLowerCase().replace(/qu/g, 'q').split(/['’-]/);
    let total = 0;
    for (const partie of parties) {
      let n = 0;
      for (const suite of partie.match(SUITE_VOYELLES) ?? []) {
        n += 1;
        // Une voyelle à tréma après une autre ouvre une syllabe de plus.
        for (let i = 1; i < suite.length; i++) if (TREMA.includes(suite[i])) n += 1;
      }
      // « e » muet final (« porte », « bancales ») : pas de syllabe en plus.
      if (n > 1 && E_MUET_FINAL.test(partie)) n -= 1;
      total += n;
    }
    return Math.max(1, total);
  },

  sampleVoiceText: 'Bonjour ! Je vais vous lire la dictée. Prenez votre plus belle plume.',
};
