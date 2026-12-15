/**
 * Electron Preload Script (`contextIsolation: true`, `nodeIntegration: false`).
 * Exposes a minimal, safe desktop bridge without altering any web globals.
 */
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("thrivimaDesktop", {
  isDesktop: true,
  openExternal: (url) => ipcRenderer.invoke("thrivima:open-external", url),
  openArchiveDialog: () => ipcRenderer.invoke("thrivima:open-archive"),
  saveArchiveDialog: (docId) => ipcRenderer.invoke("thrivima:save-archive", docId),
  onMenuAction: (cb) => {
    const handler = (_event, action) => cb(action);
    ipcRenderer.on("thrivima:menu-action", handler);
    return () => ipcRenderer.removeListener("thrivima:menu-action", handler);
  },
});
