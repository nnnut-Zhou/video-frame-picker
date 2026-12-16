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
  annotationMenu: sid => ipcRenderer.invoke('vfp:annotation-menu',sid)
}));
