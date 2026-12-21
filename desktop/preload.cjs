'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('vfpDesktop', Object.freeze({
  chooseFolder: () => ipcRenderer.invoke('vfp:choose'),
  sampleVideo: (sid,id,start,end) => ipcRenderer.invoke('vfp:sample',sid,id,start,end),
  revealVideo: (sid,id) => ipcRenderer.invoke('vfp:reveal',sid,id),
  loadFrame: (sid,id) => ipcRenderer.invoke('vfp:project-frame',sid,id),
  saveFrame: (sid,id,rev,bytes) => ipcRenderer.invoke('vfp:project-put',sid,id,rev,bytes),
  saveProject: (sid,envelope) => ipcRenderer.invoke('vfp:project-commit',sid,envelope),
  setDirty: (sid,dirty) => ipcRenderer.invoke('vfp:status',sid,dirty),
  startZipExport: (name,size) => ipcRenderer.invoke('vfp:zip-start',name,size),
  appendZipExport: (token,chunk) => ipcRenderer.invoke('vfp:zip-append',token,chunk),
  finishZipExport: token => ipcRenderer.invoke('vfp:zip-finish',token),
  abortZipExport: token => ipcRenderer.invoke('vfp:zip-abort',token),
  annotationMenu: sid => ipcRenderer.invoke('vfp:annotation-menu',sid)
}));
