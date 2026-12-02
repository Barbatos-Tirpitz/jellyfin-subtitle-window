'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseFrame, isApproved, addApproval, originAllowed, sanitizeStyle } = require('../protocol');
const { parseSettings, clampPosition } = require('../settings');

const encode = (value) => JSON.stringify(value);
const cue = (overrides = {}) => ({ type: 'cue', text: 'Hello', fontFamily: 'Arial', fontSize: 32, ...overrides });

test('rejects frames over 4096 bytes, including UTF-8 bytes', () => {
  assert.equal(parseFrame(' '.repeat(4097)), null);
  assert.equal(parseFrame(encode(cue({ text: 'あ'.repeat(1000), fontFamily: 'a'.repeat(1200) }))), null);
  const overhead = Buffer.byteLength(encode({ type: 'clear', padding: '' }));
  const exact = encode({ type: 'clear', padding: 'x'.repeat(4096 - overhead) });
  assert.equal(Buffer.byteLength(exact), 4096);
  assert.deepEqual(parseFrame(exact), { type: 'clear' });
});

test('validates origins and adds approvals without duplicates', () => {
  const origin = 'chrome-extension://' + 'a'.repeat(32);
  assert.equal(originAllowed(origin), true);
  for (const bad of [undefined, '', 'http://localhost', origin + '/path', 'chrome-extension://' + 'z'.repeat(32)]) assert.equal(originAllowed(bad), false);
  assert.equal(isApproved([], origin), false);
  const list = addApproval([], origin);
  assert.equal(isApproved(list, origin), true);
  assert.deepEqual(addApproval(list, origin), list);
  assert.throws(() => addApproval(list, 'http://localhost'));
});

test('allows known fonts and falls back for unknown fonts', () => {
  assert.equal(sanitizeStyle('Comic Sans MS', 32).fontFamily, 'Comic Sans MS');
  assert.equal(parseFrame(encode(cue({ fontFamily: 'Arial; color: red' }))).fontFamily, 'system-ui');
});

test('rounds and clamps sizes, using 32 for null', () => {
  for (const [input, expected] of [[null, 32], [-10, 14], [200, 96], [32.6, 33], [14, 14], [96, 96]]) {
    assert.equal(parseFrame(encode(cue({ fontSize: input }))).fontSize, expected);
  }
});

test('accepts up to 1000 text characters and ignores invalid cues', () => {
  assert.equal(parseFrame(encode(cue({ text: 'a'.repeat(1000) }))).runs[0].t.length, 1000);
  assert.equal(parseFrame(encode(cue({ text: 'a'.repeat(1001) }))), null);
  for (const invalid of [cue({ text: 10 }), cue({ fontFamily: null }), cue({ fontSize: '32' }), cue({ fontSize: undefined })]) {
    assert.equal(parseFrame(encode(invalid)), null);
  }
});

test('caps the UTF-8 size of JSON-serialized cue text', () => {
  assert.ok(parseFrame(encode(cue({ text: '?'.repeat(1000) }))));
  const text = '\u0001'.repeat(520);
  assert.ok(Buffer.byteLength(encode(cue({ text }))) < 4096);
  assert.ok(Buffer.byteLength(encode(text)) > 3072);
  assert.equal(parseFrame(encode(cue({ text }))), null);
});

test('validates styled runs: limits, color filtering and flag normalization', () => {
  const run = (overrides = {}) => ({ t: 'x', i: 0, b: 0, u: 0, c: null, ...overrides });
  const frame = runs => encode({ type: 'cue', runs, fontFamily: 'Arial', fontSize: 32 });
  assert.deepEqual(parseFrame(frame([run({ i: 1, c: '#AbCdEf' }), run({ b: 1, c: 'red' }), run({ u: 1, c: '#fff' }), run({ i: 'yes' })])).runs, [
    run({ i: 1, c: '#abcdef' }), run({ b: 1 }), run({ u: 1 }), run()
  ]);
  assert.ok(parseFrame(frame(Array.from({ length: 24 }, () => run()))));
  assert.equal(parseFrame(frame(Array.from({ length: 25 }, () => run()))), null);
  assert.equal(parseFrame(frame([run({ t: 'a'.repeat(600) }), run({ t: 'a'.repeat(401) })])), null);
  assert.equal(parseFrame(frame([run({ t: 5 })])), null);
  assert.equal(parseFrame(frame(['x'])), null);
  assert.equal(parseFrame(frame([run({ t: '\u0001'.repeat(520) })])), null);
});

test('settings validation and clamping to a display work area', () => {
  assert.deepEqual(parseSettings(encode({ position: { x: 10.4, y: 20, width: 300 } })), { position: { x: 10, y: 20, width: 300 } });
  assert.deepEqual(parseSettings(encode({ position: { x: 10, y: 20, width: 5 } })), { position: { x: 10, y: 20 } });
  for (const bad of ['{', 'null', encode({ position: { x: '1', y: 2 } }), encode({ position: { x: 1e9, y: 2 } }), encode({ position: [] })]) {
    assert.deepEqual(parseSettings(bad), { position: null });
  }
  const left = { x: 0, y: 0, width: 1000, height: 700 }, right = { x: 1000, y: 0, width: 800, height: 600 };
  assert.deepEqual(clampPosition({ x: 1500, y: 580, width: 500 }, [left, right], 160, 900), { x: 1300, y: 440, width: 500, height: 160 });
  assert.deepEqual(clampPosition({ x: -9000, y: -9000 }, [left, right], 160, 900), { x: 0, y: 0, width: 900, height: 160 });
  assert.deepEqual(clampPosition({ x: 5, y: 5, width: 5000 }, [left], 160, 900), { x: 0, y: 5, width: 1000, height: 160 });
  assert.equal(clampPosition({ x: 0, y: 0 }, [], 160, 900), null);
});

test('ignores malformed JSON, unknown frames and non-string inputs', () => {
  for (const raw of ['{', 'null', '[]', '42', encode({ type: 'hello', key: 1 }), encode({ type: 'unknown' }), 123]) {
    assert.equal(parseFrame(raw), null);
  }
  assert.deepEqual(parseFrame(Buffer.from(encode({ type: 'clear' }))), { type: 'clear' });
});
