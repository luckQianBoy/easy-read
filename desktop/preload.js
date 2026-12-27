const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('easyReadDesktop', {
  isElectron: true,
  platform: process.platform,

  registerImageHeaders(entries) {
    ipcRenderer.send('easyread:register-image-headers', entries);
  },

  fetch(req) {
    return ipcRenderer.invoke('easyread:fetch', req);
  },

  dbLoad() {
    return ipcRenderer.invoke('easyread:db-load');
  },

  dbSave(jsonText) {
    return ipcRenderer.invoke('easyread:db-save', jsonText);
  },

  chapterWrite(bookId, key, content) {
    return ipcRenderer.invoke('easyread:chapter-write', { bookId, key, content });
  },

  chapterRead(bookId, key) {
    return ipcRenderer.invoke('easyread:chapter-read', { bookId, key });
  },

  chapterDeleteBook(bookId) {
    return ipcRenderer.invoke('easyread:chapter-delete-book', { bookId });
  },

  chapterClearAll() {
    return ipcRenderer.invoke('easyread:chapter-clear-all');
  },

  chapterSize(bookIds) {
    return ipcRenderer.invoke('easyread:chapter-size', { bookIds });
  },

  synthEdgeTts(params) {
    return ipcRenderer.invoke('easyread:edge-tts', params);
  },

  getDataDir() {
    return ipcRenderer.invoke('easyread:get-data-dir');
  },

  openDataDir() {
    return ipcRenderer.invoke('easyread:open-data-dir');
  },

  chooseDataDir() {
    return ipcRenderer.invoke('easyread:choose-data-dir');
  },

  setBossKey(accelerator) {
    return ipcRenderer.invoke('easyread:set-boss-key', accelerator);
  },

  getShortcuts() {
    return ipcRenderer.invoke('easyread:get-shortcuts');
  },

  saveShortcuts(shortcuts) {
    return ipcRenderer.invoke('easyread:save-shortcuts', shortcuts);
  },

  setTitle(title) {
    ipcRenderer.send('easyread:set-title', title);
  },

  setStealthMode(enabled, opacity) {
    return ipcRenderer.invoke('easyread:set-stealth-mode', { enabled, opacity });
  },
});
