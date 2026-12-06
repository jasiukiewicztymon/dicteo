import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Speaker } from '../../static/js/audio.js';

test('Speaker.key : le mode distingue deux sons', () => {
  const sp = new Speaker();
  assert.notEqual(sp.key('a', { mode: 'dictation' }), sp.key('a', { mode: 'reading' }));
  assert.equal(sp.key('a', {}), sp.key('a', { mode: 'reading' }));
});

test('Speaker.load : le mode part dans la requête', async () => {
  const realFetch = globalThis.fetch;
  let body = null;
  globalThis.fetch = async (url, init) => {
    body = init.body;
    return { ok: false, status: 500, json: async () => ({}) };
  };
  try {
    await new Speaker().load('a', { mode: 'dictation' }).catch(() => {});
    assert.equal(JSON.parse(body).mode, 'dictation');
  } finally {
    globalThis.fetch = realFetch;
  }
});
