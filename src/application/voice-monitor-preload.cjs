const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('voiceMonitor', {
    onState: listener => ipcRenderer.on('asscrack:voice-monitor-state', (_event, view) => listener(view)),
    setMuted: value => ipcRenderer.send('asscrack:voice-monitor-set-muted', value),
    close: () => ipcRenderer.send('asscrack:voice-monitor-close'),
    // P8b: Stop sharing of the screen share.
    stopShare: () => ipcRenderer.send('asscrack:voice-monitor-stop-share')
});

contextBridge.exposeInMainWorld('desktopFrame', {
    state: () => ipcRenderer.invoke('asscrack:frame-state'),
    minimize: () => ipcRenderer.invoke('asscrack:frame-action', 'minimize'),
    toggleMaximize: () => ipcRenderer.invoke('asscrack:frame-action', 'maximize'),
    close: () => ipcRenderer.invoke('asscrack:frame-action', 'close'),
    useSystemButtons: enabled => ipcRenderer.invoke('asscrack:frame-system', enabled),
    setColors: (color, ink) => ipcRenderer.invoke('asscrack:frame-colors', color, ink),
    onChanged: listener => ipcRenderer.on('asscrack:frame-changed', (_event, data) => listener(data))
});
