import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('splash', {
  onStage: (cb: (data: unknown) => void) => ipcRenderer.on('splash:stage', (_e, d) => cb(d)),
  cancel: () => ipcRenderer.send('splash:cancel'),
})
