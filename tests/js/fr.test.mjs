import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fr } from '../../static/js/lang/fr.js';

test('syllabes : estimation orale d\'un mot', () => {
  const cas = {
    chat: 1, porte: 1, quatre: 1, que: 1, "qu'il": 1, Chaque: 1, joie: 1, y: 1, le: 1, '12': 1,
    été: 2, soignée: 2, année: 2, naïf: 2, Noël: 2, oiseau: 2, rouillés: 2, bancales: 2,
    personne: 2, "n'osait": 2, 'grand-père': 2,
    étagères: 3, "s'alignaient": 3, 'celui-ci': 3, 'Aujourd’hui': 3, 'au-dessus': 3, feuilleta: 3,
    'murmura-t-elle': 4, paisiblement: 4,
  };
  for (const [mot, n] of Object.entries(cas)) assert.equal(fr.syllables(mot), n, mot);
});
