'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('gxPopup', {
  close: () => ipcRenderer.send('extpopup:close')
});
