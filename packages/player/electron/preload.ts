import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('hcsp', {
  onInit: (cb: (data: unknown) => void) => ipcRenderer.on('hcsp:init', (_e, d) => cb(d)),
  onNavigate: (cb: (data: unknown) => void) => ipcRenderer.on('hcsp:navigate', (_e, d) => cb(d)),
  firstFrame: () => ipcRenderer.send('hcsp:first-frame'),
  next: () => ipcRenderer.send('hcsp:next'),
  prev: () => ipcRenderer.send('hcsp:prev'),
  goto: (index: number) => ipcRenderer.send('hcsp:goto', index),
  quit: () => ipcRenderer.send('hcsp:quit'),
  lockNav: (v: boolean) => ipcRenderer.send('hcsp:lock-nav', v),
})
