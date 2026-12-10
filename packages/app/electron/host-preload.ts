declare const __HOST__: {ownHost?:boolean};
import { contextBridge, ipcRenderer, webFrame } from "electron";

const bridge = {
  retryTunnel:()=>ipcRenderer.invoke("myharness:retryTunnel"),
  saveConversation: (filename: string, html: string) => ipcRenderer.invoke("myharness:saveConversation", filename, html),
  copyVmPath: (path: string): Promise<void> => ipcRenderer.invoke("myharness:copyVmPath", path),
  openVmPath: (path: string): Promise<string> => ipcRenderer.invoke("myharness:openVmPath", path),
  onPathOpenResult: (cb: (result: { message: string; path?: string; error?: string; pending?: boolean }) => void): (() => void) => {
    const listener = (_e: unknown, result: { message: string; path?: string; error?: string; pending?: boolean }): void => cb(result);
    ipcRenderer.on("myharness:pathOpenResult", listener);
    return () => { ipcRenderer.removeListener("myharness:pathOpenResult", listener); };
  },
  notify: (title: string, body: string, hash: string) => ipcRenderer.invoke("myharness:notify", title, body, hash),
  zoomFactor: () => webFrame.getZoomFactor(),
  copyImageAt: (x: number, y: number): Promise<void> => ipcRenderer.invoke("myharness:copyImageAt", x, y),
  pressPane: (x: number, y: number) => ipcRenderer.invoke("myharness:pressPane", x, y),
  hostShutdownCheck: (): Promise<{ ok: boolean; reason?: string; script: string }> => ipcRenderer.invoke("myharness:hostShutdownCheck"),
  hostShutdown: (force: boolean): Promise<{ code: number | null; error?: string; pending?: boolean }> =>
    ipcRenderer.invoke("myharness:hostShutdownRun", force),
  onHostShutdownLine: (cb: (line: unknown) => void): (() => void) => {
    const listener = (_e: unknown, line: unknown): void => cb(line);
    ipcRenderer.on("myharness:hostShutdownLine", listener);
    return () => { ipcRenderer.removeListener("myharness:hostShutdownLine", listener); };
  },
};
if(__HOST__.ownHost){delete (bridge as any).hostShutdownCheck;delete (bridge as any).hostShutdown;delete (bridge as any).onHostShutdownLine;}
contextBridge.exposeInMainWorld("myharness",bridge);
