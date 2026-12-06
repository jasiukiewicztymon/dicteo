import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickVoice } from '../../static/js/voices.js';

const piper = [{ id: 'fr_FR-siwis-medium' }, { id: 'fr_FR-tom-medium' }];
const all = [...piper, { id: 'supertonic:F1' }];

test('pickVoice : la préférence présente est utilisée', () => {
  assert.equal(pickVoice(all, 'supertonic:F1', 'fr_FR-siwis-medium'), 'supertonic:F1');
});

test('pickVoice : préférence absente, on prend la voix par défaut sans toucher à la préférence', () => {
  const pref = 'supertonic:F1';
  assert.equal(pickVoice(piper, pref, 'fr_FR-siwis-medium'), 'fr_FR-siwis-medium');
  assert.equal(pref, 'supertonic:F1');
});

test('pickVoice : la préférence réapparue redevient la voix utilisée', () => {
  assert.equal(pickVoice(piper, 'supertonic:F1', 'fr_FR-siwis-medium'), 'fr_FR-siwis-medium');
  assert.equal(pickVoice(all, 'supertonic:F1', 'fr_FR-siwis-medium'), 'supertonic:F1');
});

test('pickVoice : sans défaut valide, la première voix ; liste vide, null', () => {
  assert.equal(pickVoice(piper, 'x', 'y'), 'fr_FR-siwis-medium');
  assert.equal(pickVoice([], 'x', 'y'), null);
});
