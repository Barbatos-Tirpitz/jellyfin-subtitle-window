'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function setup() {
  const classes = new Set();
  const make = () => ({ textContent: '', style: {}, children: [], hidden: true, listeners: {},
    replaceChildren(...children) { this.children = children; },
    addEventListener(name, fn) { this.listeners[name] = fn; },
    classList: { add: (value) => classes.add(value), remove: (value) => classes.delete(value), toggle: (value, on) => (on ? classes.add(value) : classes.delete(value)) } });
  const elements = { subtitle: make(), hint: make(), done: make() };
  const callbacks = {};
  const timers = new Map();
  let nextTimer = 0;
  let doneCalls = 0;
  const document = { getElementById: (id) => elements[id], createElement: () => make(), body: make(), addEventListener: (name, fn) => { callbacks[name] = fn; } };
  classes.clear();
  const context = {
    document,
    window: { overlay: {
      onCue: (fn) => { callbacks.cue = fn; }, onClear: (fn) => { callbacks.clear = fn; },
      onMoveMode: (fn) => { callbacks.move = fn; }, done: () => { doneCalls++; }
    } },
    setTimeout: (fn, delay) => { const id = ++nextTimer; timers.set(id, { fn, delay }); return id; },
    clearTimeout: (id) => timers.delete(id)
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'overlay.js'), 'utf8'), context);
  return { elements, callbacks, timers, classes, document, doneCalls: () => doneCalls };
}

test('renderer shows literal styled spans, resets idle fade and clears', () => {
  const { elements, callbacks, timers, classes } = setup();
  const element = elements.subtitle;
  callbacks.cue({ runs: [{ t: '<img src=x>', i: 1, b: 1, u: 1, c: '#ff0000' }, { t: ' plain', i: 0, b: 0, u: 0, c: null }], fontFamily: 'Arial', fontSize: 24 });
  assert.equal(element.children.length, 2);
  assert.equal(element.children[0].textContent, '<img src=x>');
  assert.deepEqual(element.children[0].style, { fontStyle: 'italic', fontWeight: 'bold', textDecoration: 'underline', color: '#ff0000' });
  assert.deepEqual(element.children[1].style, {});
  assert.equal(element.style.fontFamily, 'Arial');
  assert.equal(element.style.fontSize, '24px');
  assert.equal(classes.has('visible'), true);
  assert.equal(timers.get(1).delay, 6000);
  callbacks.cue({ text: '<img src=x>', fontFamily: 'system-ui', fontSize: 32 });
  assert.equal(element.children[0].textContent, '<img src=x>');
  assert.equal(timers.has(1), false);
  assert.equal(timers.get(2).delay, 6000);
  timers.get(2).fn();
  assert.equal(classes.has('visible'), false);
  callbacks.cue({ runs: [{ t: 'again', i: 0, b: 0, u: 0, c: null }], fontFamily: 'Arial', fontSize: 32 });
  assert.equal(classes.has('visible'), true);
  callbacks.clear();
  assert.equal(classes.has('visible'), false);
  assert.equal(timers.has(3), false);
});

test('renderer move mode shows hint and Done/Escape call done', () => {
  const { elements, callbacks, classes, doneCalls } = setup();
  callbacks.move(true);
  assert.equal(classes.has('moving'), true);
  assert.equal(elements.hint.hidden, false);
  elements.done.listeners.click();
  callbacks.keydown({ key: 'Escape' });
  callbacks.keydown({ key: 'a' });
  assert.equal(doneCalls(), 2);
  callbacks.move(false);
  assert.equal(elements.hint.hidden, true);
});
