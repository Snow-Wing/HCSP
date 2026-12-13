/**
 * 播放器壳 —— 状态机 + 装配
 *
 *   idle → loading → ready → presenting ⇄ { pen | eraser | magnifier | board }
 *
 * 状态只有 7 个，用库是过度设计；但必须显式，否则"放大镜里能不能画线"
 * 这类问题会散在十几个 if 里。
 *
 * 板中板是唯一的例外：它是一层覆盖，不是一种笔。开着白板时笔/橡皮落在白板上，
 * 再点一次同一项只收起笔，白板留着（否则一收笔就把板书埋了）。
 */

import { Board } from './board'
import { InkLayer } from './ink'
import { Magnifier } from './magnifier'
import { Chrome, type Mode, type PageRef } from './ui'

interface InitPayload {
  pages: PageRef[]
  index: number
  title: string
}

declare global {
  interface Window {
    hcsp: {
      onInit: (cb: (d: InitPayload) => void) => void
      onNavigate: (cb: (d: { index: number; total: number }) => void) => void
      onIntent: (cb: (d: { delta: 1 | -1 }) => void) => void
      firstFrame: () => void
      next: () => void
      prev: () => void
      goto: (index: number) => void
      quit: () => void
      lockNav: (v: boolean) => void
    }
  }
}

const stageA = document.getElementById('stage') as HTMLIFrameElement
const stageB = document.getElementById('stageB') as HTMLIFrameElement
/** 双缓冲的两帧：只有一帧可见（.on），换页时另一帧在后台加载新页 */
const frames: HTMLIFrameElement[] = [stageA, stageB]
let curFrame = 0
let pageToken = 0
let shownUrl = ''
/** 每帧"延迟置空"的定时器：这一帧被下一次翻页复用时必须取消，否则会冲掉新页 */
const blankTimers = new WeakMap<HTMLIFrameElement, number>()
const chromeHost = document.getElementById('chrome') as HTMLElement
const annotHost = document.getElementById('annot') as HTMLElement
const mask = document.getElementById('mask') as HTMLElement

let pages: PageRef[] = []
let index = 0
let mode: Mode = 'presenting'
let boardOn = false
let firstShown = false
let k = 1

/** 当前页走到第几步（0 = 一步未点亮），以及本页总步数 */
let stepIndex = 0
let stepTotal = 0

/** 舞台等比缩放：留黑边，不拉伸 —— 拉伸会让圆变椭圆，批注也跟着歪 */
function fit() {
  k = Math.min(window.innerWidth / 1280, window.innerHeight / 720)
  document.documentElement.style.setProperty('--k', String(k))
}

// ---------------------------------------------------------------------------
// 批注 / 白板 / 放大镜
// ---------------------------------------------------------------------------

const annot = new InkLayer(annotHost, 1280, 720)
annot.color = '#FF1200'
annot.width = 4

/** 进放大镜之前是哪种笔 —— 关掉放大镜要回到它，不能一律退回"演示态" */
let magReturn: Mode = 'presenting'

const magnifier = new Magnifier(() => {
  mode = magReturn
  apply()
})
const board = new Board(() => closeBoard())

/**
 * 收起白板。两条入口（工具条上的板中板按钮 / 点白板底边灰条）必须走同一条路径，
 * 而且**不许动手里那支工具**：白板只是一层覆盖，收起前后笔、橡皮、选择都该原样留着。
 * `mode === 'board'` 是"白板开着、手里没拿笔"的并列态，语义上就是选择 —— 只有它要落回 presenting。
 */
function closeBoard() {
  boardOn = false
  if (mode === 'board') mode = 'presenting'
  // 必须显式关：从灰条进来时不会经过工具条那个分支，
  // 漏了这一句就只剩状态变了、DOM 上的白板还盖在那儿
  board.close()
  apply()
}

document.body.appendChild(magnifier.root)
document.body.appendChild(board.root)

// ---------------------------------------------------------------------------
// 状态机
// ---------------------------------------------------------------------------

/** 所有派生状态只在这一处落地：body class、批注开关、控件选中态 */
function apply() {
  const drawing = mode === 'pen' || mode === 'eraser'
  annot.enabled = drawing && !boardOn
  annot.tool = mode === 'eraser' ? 'eraser' : 'pen'
  document.body.classList.toggle('drawing', drawing)
  board.setActive(drawing && boardOn)

  // 放大镜放大的是"眼下最上层"：白板开着就镜像白板，否则镜像课件页。
  // 白板开着却镜像课件页 = 透视，会把底下的页面透出来。
  if (mode === 'magnifier') {
    magnifier.open(
      boardOn
        ? { kind: 'board', node: board.root, paintInk: (c, r) => board.paintInkTo(c, r) }
        : { kind: 'page', url: pages[index]?.url ?? 'about:blank' },
    )
  } else magnifier.close()

  // 放大镜是封闭聚焦态：翻页键、滚轮、滑动手势一律失效
  window.hcsp.lockNav(mode === 'magnifier')

  ui.setMode(mode, boardOn)
}

function tool(name: 'select' | 'pen' | 'eraser' | 'magnifier' | 'board') {
  let pop: 'pen' | 'eraser' | null = null
  switch (name) {
    case 'magnifier':
      if (mode === 'magnifier') mode = magReturn
      else {
        magReturn = mode
        mode = 'magnifier'
      }
      break
    case 'board':
      // 展开/收起都不改工具：来这里之前手里是什么，收完还是什么
      if (boardOn) {
        closeBoard()
        return
      }
      boardOn = true
      board.open()
      // 开白板不抢工具：原来是笔就接着写，原来在选择态就还是选择态 ——
      // 白板本来就能当"放大的一张纸"看，不一定非要落笔
      if (mode !== 'pen' && mode !== 'eraser') mode = 'board'
      break
    case 'select':
      mode = boardOn ? 'board' : 'presenting'
      break
    default: {
      const wanted = name as 'pen' | 'eraser'
      if (boardOn) {
        // 白板里点同一支笔 = 收笔，白板留着（否则一收笔就把板书埋了）
        if (mode === name) mode = 'board'
        else {
          mode = name
          board.setTool(name)
          pop = wanted
        }
      } else if (mode === name) {
        // 已经是这支笔、面板却关着（比如刚从放大镜退回来）：先把面板找回来，别收笔
        if (!ui.isPopOpenFor(wanted)) {
          ui.showPopFor(wanted)
          return
        }
        mode = 'presenting'
      } else {
        mode = name
        pop = wanted
      }
    }
  }
  apply()
  if (pop) ui.showPopFor(pop)
}

const ui: Chrome = new Chrome(chromeHost, {
  prev: () => window.hcsp.prev(),
  next: () => window.hcsp.next(),
  jump: (i) => window.hcsp.goto(i),
  quit: () => {
    // 先让控件退场（底部条下滑、浮标左右出屏），再让主进程淡出窗口。
    // 直接退会像"啪"一下黑掉，退场动画就是用来盖住这一下的
    ui.playExit()
    window.setTimeout(() => window.hcsp.quit(), 340)
  },
  tool,
  clearInk: () => (boardOn ? board.clear() : annot.clear()),
  pen: (color, width) => {
    annot.color = color
    annot.width = width
    board.setPen(color, width)
  },
})

// 首帧就把控件画到正确状态：演示态 = "选择"这一项选中
apply()

// ---------------------------------------------------------------------------
// 翻页
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// 页内分步
//
// 宿主不直接改 iframe 的 DOM：运行时装在页面主世界，双方只用 postMessage 说话。
// 这样页面即使来自别的 origin，分步也照常工作。
// ---------------------------------------------------------------------------

function postToFrame(msg: Record<string, unknown>) {
  const frame = frames[curFrame]
  if (!frame) return
  try {
    frame.contentWindow?.postMessage({ __hcsp: 1, ...msg }, '*')
  } catch {
    /* 文档已经没了 */
  }
}

/** 页面里 data-step 的最大值。manifest 的 steps 由脚本算，这里只做兜底。 */
function countSteps(doc: Document | null): number {
  if (!doc) return 0
  try {
    let max = 0
    doc.querySelectorAll('[data-step]').forEach((el) => {
      const v = Number(el.getAttribute('data-step')) || 0
      if (v > max) max = v
    })
    return max
  } catch {
    return 0
  }
}

function setStep(n: number) {
  stepIndex = Math.max(0, Math.min(n, stepTotal))
  postToFrame({ type: 'step', n: stepIndex })
}

/**
 * "下一页"的真实含义：本页还有步就先走一步，走完才翻页；"上一页"对称。
 * 键盘、滚轮、点击、滑动都从这里进。控件上的翻页箭头与抽屉是显式的
 * "翻页"，直接走 next/prev，不推进分步。
 */
function intent(delta: 1 | -1) {
  if (delta > 0) {
    if (stepIndex < stepTotal) setStep(stepIndex + 1)
    else window.hcsp.next()
  } else if (stepIndex > 0) {
    setStep(stepIndex - 1)
  } else {
    window.hcsp.prev()
  }
}

function render() {
  const page = pages[index]
  if (!page) return
  // 离开上一页：先让页面收到 leave（停媒体），再换文档
  postToFrame({ type: 'leave' })
  annot.setKey(String(index))
  ui.setPage(index)
  if (mode === 'magnifier') magnifier.sync(page.url)
  stepIndex = 0
  stepTotal = page.steps ?? 0
  loadPage(page.url)
}

/** 一页的背景色（body 优先，其次 html，都没有就按白纸算） */
function backdropOf(doc: Document | null): string {
  const solid = (c: string) => !!c && c !== 'transparent' && c !== 'rgba(0, 0, 0, 0)'
  try {
    if (doc && doc.body) {
      const b = getComputedStyle(doc.body).backgroundColor
      if (solid(b)) return b
    }
    if (doc && doc.documentElement) {
      const h = getComputedStyle(doc.documentElement).backgroundColor
      if (solid(h)) return h
    }
  } catch {
    /* 跨域或文档已销毁 */
  }
  return '#FFFFFF'
}

/** 取消某一帧的"延迟置空" */
function cancelBlank(frame: HTMLIFrameElement) {
  const t = blankTimers.get(frame)
  if (t) {
    window.clearTimeout(t)
    blankTimers.delete(frame)
  }
}

/**
 * 旧页不可见后放掉它的文档（停媒体、停定时器）。
 *
 * 只在"这一帧确实还停在旧页"时才置空：如果它已经被下一次翻页复用来加载新页，
 * 置空会把新页的导航取消，随后 done() 会把一帧 about:blank 当新页切上去 ——
 * 表现就是翻页翻到一半，整页突然全白。
 */
function scheduleBlank(frame: HTMLIFrameElement, url: string) {
  cancelBlank(frame)
  const t = window.setTimeout(() => {
    blankTimers.delete(frame)
    if (frame.classList.contains('on')) return
    if (!url || frame.src !== url) return
    frame.src = 'about:blank'
  }, 300)
  blankTimers.set(frame, t)
}

/**
 * 换页：新页先装进不可见的那一帧，等它真的画出来，再整帧切过去。
 *
 * 以前是直接改同一个 iframe 的 src：旧文档被拆掉、新文档还没画出首帧的那几帧，
 * 露出来的是 iframe 的黑底，所以翻页会闪黑；从抽屉里跨页跳转最明显。
 * 另外两帧的底色都跟着目标页走，就算还有一帧空档也是纸的颜色而不是黑的。
 */
function loadPage(url: string) {
  if (url === shownUrl) return
  const token = ++pageToken
  const next = frames[1 - curFrame]
  cancelBlank(next)
  const done = () => {
    if (token !== pageToken) return
    // 等两帧：document 的 load 只说明资源到齐，首帧往往还没合成出来
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (token !== pageToken) return
        // 这一帧可能已经被上一页的"延迟置空"导航成 about:blank 了：
        // 切过去就是一整页白屏（这正是"翻着翻着突然一页全白"的来源），宁可停在旧页
        if (!next.src || next.src.startsWith('about:')) return
        next.style.background = backdropOf(next.contentDocument)
        next.classList.add('on')
        const old = frames[curFrame]
        const prevUrl = shownUrl
        curFrame = 1 - curFrame
        shownUrl = url
        old.classList.remove('on')
        // 旧页已经不可见了，但它还在跑定时器/播放：放掉它的文档
        scheduleBlank(old, prevUrl)
        // 新页从第 0 步开始；enter 在 step 之前，页面拿到 pageIndex 再收 step
        stepTotal = Math.max(stepTotal, countSteps(next.contentDocument))
        stepIndex = 0
        postToFrame({ type: 'enter', page: index + 1 })
        postToFrame({ type: 'step', n: 0 })
        attachGestures()
        if (!firstShown) {
          firstShown = true
          window.hcsp.firstFrame()
        }
      }),
    )
  }
  next.addEventListener('load', done, { once: true })
  next.classList.remove('on')
  next.src = url
}

// ---------------------------------------------------------------------------
// 翻页手势：鼠标单击空白处 → 下一页；触摸横向滑动 → 上一页/下一页
//
// 用 pointer 事件一套到底，不分别写 mouse 与 touch：Chromium 全平台都派发
// pointerdown（pointerType 区分 mouse / touch / pen），一套判定就同时管住
// "鼠标点空白"和"手指划一下"。老写法只绑 touch，鼠标点击和黑边都落不到。
// ---------------------------------------------------------------------------

/** 连续翻页的最小间隔。滚轮、手势、连击共用一道闸，免得一个动作翻两页 */
const NAV_GAP = 220
let navLock = 0

function nav(delta: 1 | -1) {
  const now = Date.now()
  if (now < navLock) return
  navLock = now + NAV_GAP
  intent(delta)
}

/**
 * 课件里"看起来能点"的东西。点它们时不许翻页 —— 在按钮、拖拽题、分步揭示上
 * 误翻一页，比"点了没反应"糟糕得多。
 * 两条判据：语义标签/角色；以及 cursor 是手形/移动形（课件常用 div 当按钮）。
 * 课件若另有独占点击的区域，标 `data-noflip` 即可。
 */
const INTERACTIVE =
  'a,button,input,select,textarea,label,summary,details,audio,video,iframe,' +
  '[contenteditable],[role="button"],[role="link"],[role="tab"],[role="checkbox"],' +
  '[role="radio"],[role="switch"],[role="slider"],[role="menuitem"],[role="option"],' +
  '[onclick],[data-noflip]'

function isInteractive(el: EventTarget | null): boolean {
  const node = el as Element | null
  if (!node || typeof node.closest !== 'function') return false
  if (node.closest(INTERACTIVE)) return true
  const doc = node.ownerDocument
  // getComputedStyle 必须用元素自己的 window —— 拿外壳的去量 iframe 里的元素会抛错
  const view = doc.defaultView
  if (!view) return false
  let n: Element | null = node
  // 只往上看几层：课件根节点常被整体设成 pointer，爬太高会一律判成可交互
  for (let i = 0; i < 4 && n; i++) {
    if (n === doc.body || n === doc.documentElement) break
    let cur = ''
    try {
      cur = view.getComputedStyle(n).cursor
    } catch {
      return false
    }
    if (cur === 'pointer' || cur === 'grab' || cur === 'grabbing' || cur === 'move') return true
    n = n.parentElement
  }
  return false
}

interface NavGesture {
  id: number
  x0: number
  y0: number
  axis: '' | 'x' | 'y'
  fired: boolean
}

/**
 * 在外壳或课件文档上装一套翻页手势。
 * - 单击（位移 ≤ 6）且起点不在可交互元素上 → 下一页
 * - 横向滑动 ≥ 60 → 按方向上一页/下一页
 * 触摸轻点不翻页：触屏上的"点"几乎都是想点课件里的东西。
 */
function bindNavGestures(
  doc: Document,
  opts: { shell?: boolean; skip?: (t: EventTarget | null) => boolean } = {},
) {
  let g: NavGesture | null = null

  const blocked = (t: EventTarget | null) =>
    mode !== 'presenting' || (opts.skip ? opts.skip(t) : false)

  doc.addEventListener(
    'pointerdown',
    (e) => {
      g = null
      if (blocked(e.target)) return
      // 鼠标只认左键；触摸与笔没有按键语义
      if (e.pointerType === 'mouse' && e.button !== 0) return
      // 起点在可交互元素上：整个手势交给课件，滑动也不翻（拖拽题就靠这条）
      if (!opts.shell && isInteractive(e.target)) return
      g = { id: e.pointerId, x0: e.clientX, y0: e.clientY, axis: '', fired: false }
    },
    true,
  )

  doc.addEventListener(
    'pointermove',
    (e) => {
      if (!g || e.pointerId !== g.id || g.fired) return
      const dx = e.clientX - g.x0
      const dy = e.clientY - g.y0
      if (!g.axis) {
        if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return
        // 横向要明显压过纵向才算翻页手势，否则当纵向滚动/误触
        g.axis = Math.abs(dx) > Math.abs(dy) * 1.2 ? 'x' : 'y'
      }
      if (g.axis === 'x' && Math.abs(dx) >= 60) {
        g.fired = true
        nav(dx < 0 ? 1 : -1)
      }
    },
    { passive: true },
  )

  doc.addEventListener(
    'pointerup',
    (e) => {
      if (!g || e.pointerId !== g.id) return
      const gg = g
      g = null
      if (gg.fired) return
      if (e.pointerType !== 'mouse') return
      if (Math.hypot(e.clientX - gg.x0, e.clientY - gg.y0) > 6) return
      nav(1)
    },
    true,
  )

  doc.addEventListener('pointercancel', () => (g = null), { passive: true })
}

/**
 * 滚轮与手势要能穿透课件 iframe。键盘由主进程 before-input-event 兜住；
 * 滚轮/指针只能在页内转发 —— 拿不到同源文档就静默降级，不抛错。
 */
function attachGestures() {
  let doc: Document | null = null
  try {
    doc = frames[curFrame].contentDocument
  } catch {
    doc = null
  }
  if (!doc) return

  doc.addEventListener(
    'wheel',
    (e) => {
      if (mode !== 'presenting') return
      if (Math.abs(e.deltaY) < 12 || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return
      nav(e.deltaY > 0 ? 1 : -1)
    },
    { passive: true },
  )

  // 课件页内的点击与滑动。点正文文字也算"空白处"—— 只有真正的交互元素才排除
  bindNavGestures(doc)
}

// 外壳（黑边）：这里不存在课件元素，点哪儿都是空白。控件与遮罩各有自己的点击
bindNavGestures(document, {
  shell: true,
  skip: (t) => {
    const el = t as Element | null
    if (!el || typeof el.closest !== 'function') return true
    // 落在课件上：交给 iframe 里那套，避免同一下被两边各算一次
    if (el === stageA || el === stageB) return true
    if (el.closest('#chrome, #mask')) return true
    return false
  },
})

window.hcsp.onInit((d) => {
  pages = d.pages
  index = d.index
  ui.setPages(pages)
  render()
})

window.hcsp.onNavigate((d) => {
  index = d.index
  render()
})

// 键盘/翻页笔的意图：先走步，走完翻页
window.hcsp.onIntent((d) => intent(d.delta))

// 页面里调 HCSP.go(n)：n 与 HCSP.pageIndex 一致，从 1 起
window.addEventListener('message', (e: MessageEvent) => {
  const d = e.data as { __hcsp?: number; type?: string; page?: number } | null
  if (!d || d.__hcsp !== 1 || d.type !== 'go') return
  if (!frames.some((f) => f.contentWindow === e.source)) return
  const n = Number(d.page)
  if (Number.isFinite(n) && n >= 1 && n <= pages.length) window.hcsp.goto(n - 1)
})

// 抽屉展开时，点课件那边任意位置收起抽屉（抽屉自己提供翻页入口）
mask.addEventListener('click', () => ui.setDrawer('none'))

window.addEventListener('resize', () => {
  fit()
  annot.setScale(k)
})

fit()
annot.setScale(k)

// 调试钩子：联调用（HCSP_SCRIPT 驱动界面截图），正式行为不依赖它
// touch 是这台机器的触摸点数：0 表示系统没报告触摸设备，排查"滑动不翻页"时先看它
;(window as unknown as Record<string, unknown>).__hcsp = {
  annot,
  board,
  ui,
  magnifier,
  touch: navigator.maxTouchPoints,
  state: () => ({ index, stepIndex, stepTotal }),
  intent,
}

// 控件不参与 Tab 焦点环：讲台上没人用键盘选控件
document.querySelectorAll('button').forEach((b) => b.setAttribute('tabindex', '-1'))
