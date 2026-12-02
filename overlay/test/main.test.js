 'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const origin = 'chrome-extension://' + 'a'.repeat(32);

async function createApp(initial = '[]', extraFiles = {}) {
  let server, window, menu, resolveDecision, shortcut, ipc;
  const files = { 'allowed.json': initial, ...extraFiles };
  const globalShortcut = { register(key, fn) { shortcut = { key, fn }; return true; }, unregisterAll() {} };
  const ipcMain = { on(name, fn) { ipc = fn; } };
  const messages = [], timers = new Map(), dialogs = [];
  let next = 0, now = 0;
  const app = new EventEmitter();
  app.whenReady = () => Promise.resolve(); app.getPath = () => 'userData'; app.quit = () => {};
  class BrowserWindow extends EventEmitter {
    constructor(options) { super(); window = this; this.options = options; this.webContents = new EventEmitter(); this.webContents.send = (...args) => messages.push(args); }
    setAlwaysOnTop() {} setIgnoreMouseEvents(value) { this.clickThrough = value; } setBounds(bounds) { this.bounds = bounds; } getBounds() { return this.bounds; }
    setFocusable(value) { this.focusable = value; } focus() {}
    isDestroyed() { return false; } loadFile() { this.webContents.emit('did-finish-load'); } showInactive() {}
  }
  class WebSocketServer extends EventEmitter { constructor(options) { super(); this.options = options; this.clients = new Set(); server = this; } close() {} }
  class Client extends EventEmitter {
    constructor() { super(); this.readyState = 1; this.sent = []; server.clients.add(this); }
    send(data) { this.sent.push(JSON.parse(data)); }
    close(code, reason) { this.code = code; this.reason = reason; this.readyState = 3; this.emit('close'); }
    terminate() { this.close(); }
    frame(value) { this.emit('message', Buffer.from(JSON.stringify(value)), false); }
  }
  const screen = new EventEmitter(); screen.getPrimaryDisplay = () => ({ workArea: { x: 0, y: 0, width: 1000, height: 700 } });
    screen.getAllDisplays = () => [screen.getPrimaryDisplay()];
    const electron = { app, BrowserWindow, screen, globalShortcut, ipcMain,
    dialog: { showErrorBox() {}, showMessageBox(opts) { dialogs.push(opts); return new Promise(resolve => { resolveDecision = resolve; }); } },
    nativeImage: { createFromBitmap: () => ({}) }, Tray: class { setToolTip() {} setContextMenu(items) { menu = items; } }, Menu: { buildFromTemplate: items => items } };
  const fakeFs = {   readFileSync: p => { const v = files[path.basename(p)]; if (v === undefined) throw new Error('ENOENT'); return v; }, writeFileSync: (p, data) => { files[path.basename(p)] = data; } };
    const load = name => name === 'electron' ? electron : name === 'ws' ? { WebSocket: { OPEN: 1, CLOSED: 3 }, WebSocketServer } : name === 'node:fs' ? fakeFs : name === './protocol' ? require('../protocol') : name === './settings' ? require('../settings') : require(name);
  const source = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const run = vm.runInNewContext(`(function(require, __dirname, process, console, setTimeout, clearTimeout) { ${source}\n})`, { Buffer, Date: class extends Date { static now() { return now; } } });
  run(load, path.join(__dirname, '..'), { argv: ['electron', '.'] }, console, (fn, delay) => { timers.set(++next, {fn, delay}); return next; }, id => timers.delete(id));
  await Promise.resolve();
  const flush = async () => { for (let i=0; i<10; i++) await Promise.resolve(); };
  const connect = (who = origin) => { const client = new Client(); server.emit('connection', client, { headers: { origin: who } }); return client; };
  return { server, window, menu, messages, dialogs, timers, connect, flush, decide: async response => { resolveDecision({ response }); await flush(); }, disk: () => JSON.parse(files['allowed.json']), files, shortcut: () => shortcut, ipc: (...a) => ipc(...a), advance: ms => { now += ms; } };
}

test('approval is nonblocking, persisted, and ready gates frames; later connections are automatic', async () => {
  const env = await createApp();
  assert.equal(env.server.options.host, '127.0.0.1'); assert.equal(env.server.options.port, 17896);
  assert.equal(env.server.options.maxPayload, 4096);
  assert.equal(env.server.options.verifyClient({origin}), true);
  assert.equal(env.server.options.verifyClient({origin:'http://localhost'}), false);
  assert.equal(env.window.clickThrough, true); assert.equal(env.window.options.webPreferences.sandbox, true);
  const first = env.connect();
  assert.match(env.dialogs[0].message, /Allow Jellyfin Subtitle Window extension/);
  assert.deepEqual(first.sent, []);
  await env.decide(0);
  assert.deepEqual(env.disk(), [origin]); assert.deepEqual(first.sent, [{ type: 'ready' }]);
  first.frame({ type:'cue', text:'hello', fontFamily:'Arial', fontSize:32 });
  assert.equal(env.messages.at(-1)[1].runs[0].t, 'hello');
  first.frame({ type:'cue', runs:[{ t:'hi', i:1, b:0, u:0, c:'#FF0000' }], fontFamily:'Arial', fontSize:32 });
  assert.deepEqual(env.messages.at(-1)[1].runs, [{ t:'hi', i:1, b:0, u:0, c:'#ff0000' }]);
  const second = env.connect(); await env.flush();
  assert.equal(env.dialogs.length, 1); assert.equal(first.code, 4000); assert.equal(first.reason, 'replaced'); assert.deepEqual(second.sent, [{ type:'ready' }]);
  second.close(); assert.equal(env.messages.at(-1)[0], 'clear');
});

test('denial is deduplicated and suppresses prompts for ten minutes per origin', async () => {
  const env = await createApp();
  const first = env.connect(), concurrent = env.connect();
  assert.equal(env.dialogs.length, 1);
  await env.decide(1);
  assert.equal(first.code, 4001); assert.equal(first.reason, 'approval denied');
  assert.equal(concurrent.code, 4001); assert.deepEqual(env.disk(), []);
  const retry = env.connect(); await env.flush();
  assert.equal(retry.code, 4001); assert.equal(env.dialogs.length, 1);
  env.advance(599999);
  const early = env.connect(); await env.flush(); assert.equal(early.code, 4001);
  env.advance(1);
  const after = env.connect(); assert.equal(env.dialogs.length, 2);
  await env.decide(0); assert.deepEqual(after.sent, [{ type: 'ready' }]);
});

test('timeout and reset invalidate pending approval without duplicate dialogs', async () => {
  const env = await createApp();
  const pending = env.connect(); env.timers.values().next().value.fn(); assert.equal(pending.code, 1008);
  env.menu[0].click();
  const next = env.connect(); assert.equal(env.dialogs.length, 1);
  await env.decide(0);
  assert.equal(next.code, 1008); assert.deepEqual(env.disk(), []);
  const fresh = env.connect(); assert.equal(env.dialogs.length, 2);
  await env.decide(0); assert.deepEqual(fresh.sent, [{ type: 'ready' }]);
});

test('pre-approved origin is restored and reset revokes active connections', async () => {
  const env = await createApp(JSON.stringify([origin])); const c = env.connect(); await env.flush();
  assert.equal(env.dialogs.length, 0); assert.deepEqual(c.sent, [{ type:'ready' }]);
  env.menu[0].click(); assert.equal(c.code, 1008); assert.deepEqual(env.disk(), []);
});


test('pre-approval cue is rejected without displaying subtitles', async () => {
  const env = await createApp();
  const client = env.connect();
  client.frame({ type: 'cue', text: 'early', fontFamily: 'Arial', fontSize: 32 });
  assert.equal(client.code, 1008);
  await env.decide(1);
  assert.equal(env.messages.some(([type]) => type === 'cue'), false);
  assert.deepEqual(client.sent, []);
});

test('move mode toggles click-through, saves clamped position and resets', async () => {
  const env = await createApp(); const w = env.window;
  assert.equal(env.shortcut().key, 'Control+Alt+M');
  env.menu.find(i => i.label === 'Move overlay').click();
  assert.equal(w.clickThrough, false); assert.equal(w.focusable, true);
  assert.deepEqual(env.messages.at(-1), ['move-mode', true]);
  w.bounds = { x: 5000, y: -50, width: 400, height: 160 };
  env.ipc({ sender: {} }); assert.equal(w.clickThrough, false);
  env.ipc({ sender: w.webContents });
  assert.equal(w.clickThrough, true); assert.equal(w.focusable, false);
  assert.deepEqual({ ...w.bounds }, { x: 600, y: 0, width: 400, height: 160 });
  assert.deepEqual(JSON.parse(env.files['settings.json']), { position: { x: 600, y: 0, width: 400 } });
  env.shortcut().fn(); assert.equal(w.clickThrough, false);
  env.shortcut().fn(); assert.equal(w.clickThrough, true);
  env.menu.find(i => i.label === 'Reset position').click();
  assert.deepEqual(JSON.parse(env.files['settings.json']), { position: null });
  assert.deepEqual({ ...w.bounds }, { x: 0, y: 540, width: 1000, height: 160 });
});

test('saved position is restored and clamped on startup', async () => {
  const env = await createApp('[]', { 'settings.json': JSON.stringify({ position: { x: 9999, y: 9999, width: 300 } }) });
  assert.deepEqual({ ...env.window.bounds }, { x: 700, y: 540, width: 300, height: 160 });
});

