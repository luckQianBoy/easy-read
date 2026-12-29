const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('easyReadStealth', {
  sendAction(action, payload) {
    ipcRenderer.send('easyread:stealth-action', { action, payload });
  },
  getBounds() {
    return ipcRenderer.invoke('easyread:stealth-get-bounds');
  },
  setBounds(bounds) {
    ipcRenderer.send('easyread:stealth-set-bounds', bounds);
  },
  setPosition(x, y) {
    ipcRenderer.send('easyread:stealth-set-position', { x, y });
  },
  onSync(callback) {
    const handler = (_event, state) => callback(state);
    ipcRenderer.on('easyread:stealth-sync', handler);
    return () => ipcRenderer.removeListener('easyread:stealth-sync', handler);
  },
});
