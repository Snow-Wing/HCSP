/**
 * 页面主世界运行时（window.HCSP）。
 *
 * 这个函数会被序列化后送进课件页面的主世界，并且必须在页面自己的 <script>
 * 之前执行 —— 页面里那句 `HCSP.ready()` 才不会抛 ReferenceError。
 *
 * 因此它必须是**自包含**的：任何模块级变量、闭包、import 都不会跟过去。
 * 依赖宿主的只有 window.parent 的 postMessage（同源与否都成立）。
 *
 * 协议（宿主 ↔ 页面，全部是 postMessage，避免跨文档直接改 DOM）：
 *   宿主 → 页面：{ __hcsp: 1, type: 'enter' | 'step' | 'leave', page?, n? }
 *   页面 → 宿主：{ __hcsp: 1, type: 'go', page }   （HCSP.go 用）
 */
export function pageRuntimeBootstrap(): void {
  const w = window as unknown as Record<string, unknown>
  if (w.HCSP) return

  type Handler = (arg: number) => void
  const listeners: Record<string, Handler[]> = { enter: [], leave: [], step: [] }
  let page = 0

  const fire = (name: string, arg: number) => {
    const list = listeners[name] || []
    for (let i = 0; i < list.length; i++) {
      try {
        list[i](arg)
      } catch {
        // 页面自己的回调出错不该拖垮宿主
      }
    }
  }

  const api = {
    ready() {
      w.__hcspReady = true
    },
    on(name: string, fn: Handler) {
      if (listeners[name] && typeof fn === 'function') listeners[name].push(fn)
    },
    go(n: number) {
      try {
        window.parent.postMessage({ __hcsp: 1, type: 'go', page: n }, '*')
      } catch {
        // 没有父窗口（直接拿浏览器打开）就忽略
      }
    },
    pageIndex: 0,
    stepIndex: 0,
    /** 宿主调用：进入本页。page 从 1 起，与 manifest 的 index 一致。 */
    __enter(n: number) {
      page = n
      api.pageIndex = n
      api.stepIndex = 0
      fire('enter', n)
    },
    /** 宿主调用：点亮到第 n 步（0 = 全部熄灭）。 */
    __step(n: number) {
      api.stepIndex = n
      const nodes = document.querySelectorAll('[data-step]')
      for (let i = 0; i < nodes.length; i++) {
        const el = nodes[i]
        const v = Number(el.getAttribute('data-step')) || 0
        if (v > 0 && v <= n) el.classList.add('step-on')
        else el.classList.remove('step-on')
      }
      fire('step', n)
    },
    /** 宿主调用：离开本页。 */
    __leave() {
      fire('leave', page)
    },
  }

  w.HCSP = api

  window.addEventListener('message', (e: MessageEvent) => {
    if (e.source !== window.parent) return
    const d = e.data as { __hcsp?: number; type?: string; page?: number; n?: number } | null
    if (!d || d.__hcsp !== 1) return
    if (d.type === 'enter') api.__enter(Number(d.page) || 1)
    else if (d.type === 'step') api.__step(Number(d.n) || 0)
    else if (d.type === 'leave') api.__leave()
  })
}
