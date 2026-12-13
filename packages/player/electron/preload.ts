import { contextBridge, ipcRenderer } from 'electron'
import { pageRuntimeBootstrap } from './page-runtime'

/**
 * 这个 preload 会跑在每一个 frame 里（stage 窗口开了 nodeIntegrationInSubFrames）：
 *
 * - 顶层壳：暴露播放器 API（window.hcsp），课件页永远拿不到它
 * - 课件 iframe：只装页面运行时（window.HCSP），让页面的 HCSP.ready() / on('step')
 *   在页面自己的脚本执行之前就可用
 */
const isMainFrame =
  (process as unknown as { isMainFrame?: boolean }).isMainFrame !== false

if (isMainFrame) {
  contextBridge.exposeInMainWorld('hcsp', {
    onInit: (cb: (data: unknown) => void) => ipcRenderer.on('hcsp:init', (_e, d) => cb(d)),
    onNavigate: (cb: (data: unknown) => void) => ipcRenderer.on('hcsp:navigate', (_e, d) => cb(d)),
    /** 翻页笔/键盘的"下一页"意图：由渲染进程决定是走一步还是翻页 */
    onIntent: (cb: (data: { delta: 1 | -1 }) => void) =>
      ipcRenderer.on('hcsp:intent', (_e, d) => cb(d)),
    firstFrame: () => ipcRenderer.send('hcsp:first-frame'),
    next: () => ipcRenderer.send('hcsp:next'),
    prev: () => ipcRenderer.send('hcsp:prev'),
    goto: (index: number) => ipcRenderer.send('hcsp:goto', index),
    quit: () => ipcRenderer.send('hcsp:quit'),
    lockNav: (v: boolean) => ipcRenderer.send('hcsp:lock-nav', v),
  })
} else {
  installPageRuntime()
}

function installPageRuntime() {
  // 首选：在主世界直接装（不受页面 CSP 影响）
  try {
    contextBridge.executeInMainWorld({ func: pageRuntimeBootstrap })
    return
  } catch {
    // 老版本 Electron 没有这个 API，往下走脚本注入
  }

  // 兜底：插一段 inline script。页面若设了 CSP 会拦，只影响分步，不影响播放。
  try {
    const src = `(${pageRuntimeBootstrap.toString()})()`
    const inject = () => {
      const s = document.createElement('script')
      s.textContent = src
      ;(document.head || document.documentElement).appendChild(s)
      s.remove()
    }
    if (document.documentElement) inject()
    else document.addEventListener('readystatechange', inject, { once: true })
  } catch {
    /* 放弃 */
  }
}
