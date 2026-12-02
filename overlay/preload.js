'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('overlay', {
  onCue: (callback) => ipcRenderer.on('cue', (_event, cue) => callback(cue)),
  onClear: (callback) => ipcRenderer.on('clear', () => callback()),
  onMoveMode: (callback) => ipcRenderer.on('move-mode', (_event, enabled) => callback(enabled === true)),
  done: () => ipcRenderer.send('move-done')
});
