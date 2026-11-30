// Preload bridge for the dedicated Daily Wordle window (wordle-window.html, wordle-popout.mjs).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('asscrack', {
    getWordle: () => ipcRenderer.invoke('asscrack:wordle-window-state'),
    guessWordle: word => ipcRenderer.invoke('asscrack:wordle-window-guess', String(word ?? '')),
    markWordleShared: () => ipcRenderer.invoke('asscrack:wordle-window-shared'),
    copyText: text => ipcRenderer.invoke('asscrack:wordle-window-copy', String(text ?? '')),
    shareWordle: () => ipcRenderer.invoke('asscrack:wordle-window-share'),
    onWordle: callback => {
        ipcRenderer.on('asscrack:wordle-window-changed', (_event, data) => callback(data));
    }
});

contextBridge.exposeInMainWorld('desktopFrame', {
    state: () => ipcRenderer.invoke('asscrack:frame-state'),
    minimize: () => ipcRenderer.invoke('asscrack:frame-action', 'minimize'),
    toggleMaximize: () => ipcRenderer.invoke('asscrack:frame-action', 'maximize'),
    close: () => ipcRenderer.invoke('asscrack:frame-action', 'close'),
    useSystemButtons: enabled => ipcRenderer.invoke('asscrack:frame-system', enabled),
    setColors: (color, ink) => ipcRenderer.invoke('asscrack:frame-colors', color, ink),
    onChanged: callback => {
        ipcRenderer.on('asscrack:frame-changed', (_event, data) => callback(data));
    }
});
