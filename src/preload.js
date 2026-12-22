'use strict'
const { contextBridge, ipcRenderer, webUtils } = require('electron')

const CHANNELS = new Set(['state', 'transfers', 'peer-changed', 'activity', 'toast', 'open-chat', 'notifications', 'prefs', 'update', 'phone', 'phone-progress', 'open-page'])

contextBridge.exposeInMainWorld('koprik', {
  call: (method, ...args) => ipcRenderer.invoke('engine', method, args),
  phone: (method, ...args) => ipcRenderer.invoke('phone', method, args),
  pick: kind => ipcRenderer.invoke('pick', kind),
  reveal: p => ipcRenderer.invoke('reveal', p),
  open: p => ipcRenderer.invoke('open', p),
  copy: text => ipcRenderer.invoke('copy', text),
  win: action => ipcRenderer.invoke('win', action),
  pickAvatar: () => ipcRenderer.invoke('pick-avatar'),
  setTitlebar: color => ipcRenderer.invoke('titlebar', color),
  savePaste: (name, bytes) => ipcRenderer.invoke('save-paste', name, bytes),
  prefs: () => ipcRenderer.invoke('prefs'),
  setPrefs: patch => ipcRenderer.invoke('set-prefs', patch),
  checkUpdate: () => ipcRenderer.invoke('update-check'),
  installUpdate: () => ipcRenderer.invoke('update-install'),
  openUrl: url => ipcRenderer.invoke('open-url', url),
  platform: process.platform,
  pathForFile: file => webUtils.getPathForFile(file),
  on: (channel, fn) => {
    if (!CHANNELS.has(channel)) return () => {}
    const h = (e, payload) => fn(payload)
    ipcRenderer.on(channel, h)
    return () => ipcRenderer.removeListener(channel, h)
  }
})
