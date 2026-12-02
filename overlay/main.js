'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { app, BrowserWindow, dialog, globalShortcut, ipcMain, nativeImage, screen, Tray, Menu } = require('electron');
const { WebSocket, WebSocketServer } = require('ws');
const { parseFrame, originAllowed, isApproved, addApproval } = require('./protocol');
const { parseSettings, clampPosition } = require('./settings');

function numberArg(name, fallback, min, max) {
  const prefix = `--${name}=`;
  const index = process.argv.findIndex((arg) => arg === `--${name}` || arg.startsWith(prefix));
  if (index === -1) return fallback;
  const arg = process.argv[index];
  const value = arg === `--${name}` ? process.argv[index + 1] : arg.slice(prefix.length);
  if (!value || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < min || Number(value) > max) {
    throw new Error(`Invalid --${name} argument`);
  }
  return Number(value);
}

const port = 17896;
let bottom;
try {
  bottom = numberArg('bottom', 0, 0, 100000);
} catch (error) {
  console.error(error.message);
  app.exit(1);
  return;
}

let window;
let tray;
let server;
let activeClient;
let currentCue = null;
let rendererReady = false;
let allowed = [];
let approvalEpoch = 0;
const pendingApprovals = new Map();
const deniedUntil = new Map();
const denialCooldown = 10 * 60 * 1000;
let approvalsPath;
let settingsPath;
let savedPosition = null;
let moving = false;
const windowHeight = 160;

function saveApprovals(next) {
  fs.writeFileSync(approvalsPath, JSON.stringify(next), { mode: 0o600 });
  allowed = next;
}

function requestApproval(origin) {
  if (isApproved(allowed, origin)) return Promise.resolve('allow');
  if (pendingApprovals.has(origin)) return pendingApprovals.get(origin);
  if ((deniedUntil.get(origin) || 0) > Date.now()) return Promise.resolve('denied');
  deniedUntil.delete(origin);
  const epoch = approvalEpoch;
  const decision = dialog.showMessageBox({
    type: 'question', buttons: ['Allow', 'Deny'], defaultId: 1, cancelId: 1,
    message: `Allow Jellyfin Subtitle Window extension (id ${origin.slice('chrome-extension://'.length)}) to display subtitles?`
  }).then(result => {
    if (epoch !== approvalEpoch) return 'unavailable';
    if (result.response !== 0) {
      deniedUntil.set(origin, Date.now() + denialCooldown);
      return 'denied';
    }
    try { saveApprovals(addApproval(allowed, origin)); return 'allow'; } catch { return 'unavailable'; }
  }).catch(() => 'unavailable').finally(() => {
    if (pendingApprovals.get(origin) === decision) pendingApprovals.delete(origin);
  });
  pendingApprovals.set(origin, decision);
  return decision;
}

function showCue(cue) {
  currentCue = cue;
  if (window && !window.isDestroyed() && rendererReady) window.webContents.send('cue', cue);
}

function clearCue() {
  currentCue = null;
  if (window && !window.isDestroyed() && rendererReady) window.webContents.send('clear');
}

function workAreas() {
  const displays = typeof screen.getAllDisplays === 'function' ? screen.getAllDisplays() : [];
  return (displays.length ? displays : [screen.getPrimaryDisplay()]).map(display => display.workArea);
}

function saveSettings() {
  try { fs.writeFileSync(settingsPath, JSON.stringify({ position: savedPosition }), { mode: 0o600 }); } catch {}
}

function positionWindow() {
  if (!window || window.isDestroyed() || moving) return;
  const placed = savedPosition && clampPosition(savedPosition, workAreas(), windowHeight, savedPosition.width);
  if (placed) { window.setBounds(placed); return; }
  const area = screen.getPrimaryDisplay().workArea;
  const height = Math.min(windowHeight, area.height);
  const y = Math.max(area.y, area.y + area.height - height - bottom);
  window.setBounds({ x: area.x, y, width: area.width, height });
}

function setMoveMode(enabled) {
  if (!window || window.isDestroyed() || enabled === moving) return;
  moving = enabled;
  if (enabled) {
    if (!savedPosition) {
      const area = screen.getPrimaryDisplay().workArea;
      const width = Math.min(900, area.width);
      window.setBounds({
        x: area.x + Math.round((area.width - width) / 2),
        y: Math.max(area.y, area.y + area.height - windowHeight - bottom),
        width, height: Math.min(windowHeight, area.height)
      });
    }
    window.setFocusable(true);
    window.setIgnoreMouseEvents(false);
    window.focus();
  } else {
    const bounds = window.getBounds();
    const placed = clampPosition({ x: bounds.x, y: bounds.y, width: bounds.width }, workAreas(), windowHeight, bounds.width);
    if (placed) {
      savedPosition = { x: placed.x, y: placed.y, width: placed.width };
      window.setBounds(placed);
      saveSettings();
    }
    window.setIgnoreMouseEvents(true);
    window.setFocusable(false);
  }
  if (rendererReady) window.webContents.send('move-mode', moving);
}

function resetPosition() {
  savedPosition = null;
  saveSettings();
  if (moving) setMoveMode(false);
  positionWindow();
}

function createTrayIcon() {
  const width = 16;
  const pixels = Buffer.alloc(width * width * 4);
  for (let y = 4; y < 12; y++) {
    for (let x = 2; x < 14; x++) {
      if (y === 4 || y === 11 || x === 2 || x === 13 || (y === 8 && x >= 5 && x <= 10)) {
        const offset = (y * width + x) * 4;
        pixels[offset] = pixels[offset + 1] = pixels[offset + 2] = pixels[offset + 3] = 255;
      }
    }
  }
  return nativeImage.createFromBitmap(pixels, { width, height: width });
}

app.whenReady().then(() => {
  window = new BrowserWindow({
    show: false,
    transparent: true,
    frame: false,
    focusable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    resizable: false,
    hasShadow: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  window.setAlwaysOnTop(true, 'screen-saver');
  window.setIgnoreMouseEvents(true);
  settingsPath = path.join(app.getPath('userData'), 'settings.json');
  try { savedPosition = parseSettings(fs.readFileSync(settingsPath, 'utf8')).position; } catch { savedPosition = null; }
  positionWindow();
  window.webContents.on('did-start-loading', () => { rendererReady = false; });
  window.webContents.on('did-finish-load', () => {
    rendererReady = true;
    if (currentCue) window.webContents.send('cue', currentCue);
    if (moving) window.webContents.send('move-mode', true);
  });
  ipcMain.on('move-done', (event) => {
    if (window && !window.isDestroyed() && event.sender === window.webContents) setMoveMode(false);
  });
  window.loadFile(path.join(__dirname, 'overlay.html'));
  window.once('ready-to-show', () => window.showInactive());
  screen.on('display-metrics-changed', positionWindow);
  screen.on('display-added', positionWindow);
  screen.on('display-removed', positionWindow);

  tray = new Tray(createTrayIcon());
  approvalsPath = path.join(app.getPath('userData'), 'allowed.json');
  try { const data = JSON.parse(fs.readFileSync(approvalsPath, 'utf8')); allowed = Array.isArray(data) ? data.filter(originAllowed) : []; } catch { allowed = []; }
  tray.setToolTip('Jellyfin subtitle overlay');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Reset approvals', click: () => {
      approvalEpoch++;
      deniedUntil.clear();
      try { saveApprovals([]); } catch { allowed = []; dialog.showErrorBox('Subtitle overlay', 'Unable to reset approvals on disk.'); }
      for (const client of server.clients) client.close(1008);
      clearCue();
    } },
    { label: 'Show test text', click: () => showCue({ runs: [{ t: 'Subtitle overlay test', i: 0, b: 0, u: 0, c: null }], fontFamily: 'system-ui', fontSize: 32 }) },
    { label: 'Move overlay', click: () => setMoveMode(!moving) },
    { label: 'Reset position', click: resetPosition },
    { label: 'Quit', click: () => app.quit() }
  ]));

  try { globalShortcut.register('Control+Alt+M', () => setMoveMode(!moving)); } catch {}

  server = new WebSocketServer({
    host: '127.0.0.1',
    port,
    maxPayload: 4096,
    perMessageDeflate: false,
    verifyClient: (info) => originAllowed(info.origin)
  });
  server.on('error', () => {
    dialog.showErrorBox('Subtitle overlay', `Unable to start the local WebSocket server on port ${port}.`);
    app.quit();
  });
  server.on('connection', (client, request) => {
    let approved = false;
    let pending = true;
    const timeout = setTimeout(() => { pending = false; client.close(1008); }, 60000);
    client.on('error', () => {});
    client.on('message', (raw, isBinary) => {
      if (!approved || client !== activeClient || isBinary) { if (!approved) client.close(1008); return; }
      const frame = parseFrame(raw);
      if (!frame) return;
      if (frame.type === 'cue') showCue(frame);
      else if (frame.type === 'clear') clearCue();
    });
    client.on('close', () => {
      pending = false;
      clearTimeout(timeout);
      if (client === activeClient) { activeClient = null; clearCue(); }
    });
    void requestApproval(request.headers.origin).then(decision => {
      if (!pending || client.readyState !== WebSocket.OPEN) return;
      pending = false;
      clearTimeout(timeout);
      if (decision !== 'allow') {
        if (decision === 'denied') client.close(4001, 'approval denied');
        else client.close(1008);
        return;
      }
      approved = true;
      const previous = activeClient;
      activeClient = client;
      if (previous && previous !== client) { clearCue(); previous.close(4000, 'replaced'); }
      client.send(JSON.stringify({ type: 'ready' }));
    });
  });
});

app.on('window-all-closed', () => {});
app.on('will-quit', () => { try { globalShortcut.unregisterAll(); } catch {} });
app.on('before-quit', () => {
  if (server) {
    for (const client of server.clients) {
      if (client.readyState !== WebSocket.CLOSED) client.terminate();
    }
    server.close();
  }
});
