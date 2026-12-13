/**
 * 控件层（第 6 层）—— 浮标 / 页面抽屉 / 底部工具条 / 结束放映 / 工具弹层
 *
 * 层级（下 → 上）：抽屉 6 · 浮标 7 · 工具条 8 · 弹层 9
 * 抽屉展开时浮标仍压在它上面（切深色变体），否则抽屉一旦盖住浮标就再也关不掉。
 */

import {
  boardOff,
  boardOn,
  chevronDown,
  chevronUp,
  exitIcon,
  floatNext,
  floatPrev,
  magnifierOff,
  magnifierOn,
  PALETTE_COLORS,
  penOff,
  penOn,
  selectOff,
  selectOn,
  eraserOff,
  eraserOn,
  widthGlyph,
} from './icons'

export type Mode = 'presenting' | 'pen' | 'eraser' | 'magnifier' | 'board'
export type Side = 'left' | 'right'

export interface PageRef {
  index: number
  title: string
  url: string
  /** 本页步数（data-step 的最大值），0 = 不分步 */
  steps?: number
}

export interface UiHooks {
  prev(): void
  next(): void
  jump(i: number): void
  quit(): void
  /** 工具条点了哪一项 —— 状态机在 app 里，控件层只管把意图递出去 */
  tool(name: 'select' | 'pen' | 'eraser' | 'magnifier' | 'board'): void
  clearInk(): void
  pen(color: string, width: number): void
}

const WIDTHS = [2, 4, 7]

/**
 * 相对亮度（sRGB → 线性）。只回答一个问题：这颜色放在白底上还看不看得出来。
 * 白 = 1，纯黑的 = 0，红 #FF1200 ≈ 0.21。
 */
function luminance(hex: string) {
  const n = parseInt(hex.replace('#', ''), 16)
  const lin = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2]
}

/**
 * 阈值 0.8 只咬纯白（以及以后可能加的浅黄一类）。
 * 0.5 附近的绿、蓝在白底上靠"有色"就能分辨，不补圈 —— 补了反而把笔尖画脏。
 */
const isTooLightForWhite = (hex: string) => luminance(hex) > 0.8

/** 浅色笔尖的护圈：深灰半透明，白底上读作一圈明确的边，不是又把尖涂黑 */
const PEN_RING_ON_LIGHT = 'rgba(24, 28, 34, 0.55)'


export class Chrome {
  readonly root: HTMLElement
  private bar!: HTMLElement
  private tools!: HTMLElement
  private handle!: HTMLElement
  private drawers: Record<Side, HTMLElement> = {} as never
  private floats: Record<Side, HTMLElement> = {} as never
  private nums: Record<Side, HTMLElement> = {} as never
  private palette!: HTMLElement
  private clearPanel!: HTMLElement
  private pages: PageRef[] = []
  private page = 0
  private open: Side | 'none' = 'none'
  private collapsed = false
  private mode: Mode = 'presenting'
  private boardOn = false
  private color = PALETTE_COLORS[0]
  private penWidth = 4
  private thumbTimer = 0
  private collapseTimer = 0

  constructor(root: HTMLElement, private hooks: UiHooks) {
    this.root = root
    this.build()
    this.bind()
  }

  // ---------------------------------------------------------------------------
  // 结构
  // ---------------------------------------------------------------------------

  private build() {
    const num = '1 / 1'
    this.root.innerHTML = `
      <div class="drawer left" data-side="left"><div class="thumbs"></div></div>
      <div class="drawer right" data-side="right"><div class="thumbs"></div></div>

      <div class="float left" data-side="left">
        <button class="fbtn" data-act="prev" aria-label="上一页">${floatPrev()}</button>
        <i class="fdiv"></i>
        <button class="fnum" data-act="drawer" aria-label="页面抽屉">${num}</button>
        <i class="fdiv"></i>
        <button class="fbtn" data-act="next" aria-label="下一页">${floatNext()}</button>
      </div>

      <div class="float right" data-side="right">
        <button class="fbtn" data-act="prev" aria-label="上一页">${floatPrev()}</button>
        <i class="fdiv"></i>
        <button class="fnum" data-act="drawer" aria-label="页面抽屉">${num}</button>
        <i class="fdiv"></i>
        <button class="fbtn" data-act="next" aria-label="下一页">${floatNext()}</button>
      </div>

      <div class="bar">
        <div class="tools">
          <button class="tool" data-tool="select" aria-label="选择">${two(selectOff, selectOn)}</button>
          <button class="tool" data-tool="pen" aria-label="笔">${two(penOff, penOn, 'ic-28')}</button>
          <button class="tool" data-tool="eraser" aria-label="橡皮">${two(eraserOff, eraserOn)}</button>
          <button class="tool" data-tool="magnifier" aria-label="放大镜">${two(magnifierOff, magnifierOn)}</button>
          <button class="tool" data-tool="board" aria-label="板中板">${two(boardOff, boardOn)}</button>
          <button class="tool" data-tool="collapse" aria-label="收起工具条">${chevronDown}</button>
        </div>
        <button class="exit" data-act="quit" aria-label="结束放映">${exitIcon}</button>
      </div>

      <!-- 把手不在 .bar 里：收起时工具条整体滑出屏幕，把手要反向从边缘升起来 -->
      <button class="handle" data-act="expand" aria-label="展开工具条">${chevronUp()}</button>

      <div class="pop palette" hidden>
        ${WIDTHS.map(
          (w, i) =>
            `<button class="pw" data-w="${w}" style="left:21px;top:${21 + i * 62}px" aria-label="${w} 像素">${widthGlyph(
              [3.25, 5.63, 8.23][i],
            )}</button>`,
        ).join('')}
        ${PALETTE_COLORS.map((c, i) => {
          const col = i % 3
          const row = Math.floor(i / 3)
          return `<button class="pc${isTooLightForWhite(c) ? ' lt' : ''}" data-c="${c}" style="left:${75 + col * 54}px;top:${21 + row * 62}px" aria-label="${c}"><i style="background:${c}"></i></button>`
        }).join('')}
      </div>

      <div class="pop clearpanel" hidden>
        <div class="capsule">
          <div class="knob">${'<i></i>'.repeat(3)}</div>
          <span class="ctext">滑动清屏</span>
          <em class="cfill"></em>
        </div>
      </div>
    `

    this.bar = this.root.querySelector('.bar') as HTMLElement
    this.tools = this.root.querySelector('.tools') as HTMLElement
    this.handle = this.root.querySelector('.handle') as HTMLElement
    this.palette = this.root.querySelector('.palette') as HTMLElement
    this.clearPanel = this.root.querySelector('.clearpanel') as HTMLElement
    for (const side of ['left', 'right'] as Side[]) {
      this.drawers[side] = this.root.querySelector(`.drawer.${side}`) as HTMLElement
      this.floats[side] = this.root.querySelector(`.float.${side}`) as HTMLElement
      this.nums[side] = this.floats[side].querySelector('.fnum') as HTMLElement
    }
    this.paintPalette()
  }

  private bind() {
    this.root.addEventListener('click', (e) => {
      const el = (e.target as HTMLElement).closest('[data-act],[data-tool],[data-w],[data-c]') as HTMLElement | null
      if (!el) return
      e.stopPropagation()

      if (el.dataset.tool) return this.onTool(el.dataset.tool as Mode | 'collapse')
      if (el.dataset.w) {
        this.penWidth = Number(el.dataset.w)
        this.hooks.pen(this.color, this.penWidth)
        this.paintPalette()
        this.closePops()
        return
      }
      if (el.dataset.c) {
        this.color = el.dataset.c
        this.paintPalette()
        this.hooks.pen(this.color, this.penWidth)
        this.closePops()
        return
      }
      const act = el.dataset.act
      if (act === 'prev') this.hooks.prev()
      else if (act === 'next') this.hooks.next()
      else if (act === 'quit') this.hooks.quit()
      else if (act === 'expand') this.setCollapsed(false)
      else if (act === 'drawer') {
        const side = (el.closest('.float') as HTMLElement).dataset.side as Side
        this.toggleDrawer(side)
      }
    })

    // 点弹层外面收起。舞台上的点击由 app 的遮罩兜底
    document.addEventListener('pointerdown', (e) => {
      const t = e.target as HTMLElement
      if (t.closest('.pop') || t.closest('.tool')) return
      this.closePops()
    })

    this.bindClearGesture()
  }

  // ---------------------------------------------------------------------------
  // 工具
  // ---------------------------------------------------------------------------

  private onTool(tool: string) {
    if (tool === 'collapse') {
      this.closePops()
      this.setCollapsed(true)
      return
    }
    if (tool === 'select' || tool === 'pen' || tool === 'eraser' || tool === 'magnifier' || tool === 'board') {
      this.hooks.tool(tool)
    }
  }

  /** 弹层只在"用户主动点工具"时开。状态被动恢复（比如关掉放大镜退回笔态）不该弹 */
  showPopFor(tool: 'pen' | 'eraser') {
    const pop = tool === 'pen' ? this.palette : this.clearPanel
    const btn = this.toolButton(tool)
    const other = tool === 'pen' ? this.clearPanel : this.palette
    other.hidden = true
    pop.hidden = false
    const r = btn.getBoundingClientRect()
    const w = pop.offsetWidth
    const left = Math.round(Math.min(Math.max(r.left + r.width / 2 - w / 2, 8), window.innerWidth - w - 8))
    pop.style.left = `${left}px`
    pop.style.top = `${Math.round(r.top - pop.offsetHeight - 12)}px`
    if (tool === 'eraser') this.resetKnob()
  }

  /** 某一支笔的面板是不是正开着 —— 用来区分"再点一次是收笔"和"再点一次是把面板找回来" */
  isPopOpenFor(tool: 'pen' | 'eraser') {
    return !(tool === 'pen' ? this.palette : this.clearPanel).hidden
  }

  private toolButton(tool: string) {
    return this.tools.querySelector(`.tool[data-tool="${tool}"]`) as HTMLElement
  }

  closePops() {
    this.palette.hidden = true
    this.clearPanel.hidden = true
  }

  private paintPalette() {
    for (const el of this.palette.querySelectorAll<HTMLElement>('.pc')) {
      el.classList.toggle('on', el.dataset.c?.toUpperCase() === this.color.toUpperCase())
    }
    for (const el of this.palette.querySelectorAll<HTMLElement>('.pw')) {
      el.classList.toggle('on', Number(el.dataset.w) === this.penWidth)
    }
    this.root.style.setProperty('--pen-color', this.color)
    // 笔尖轮廓固定是 2.1，这圈只换最外 0.7 的颜色：
    // 深色时同笔色（等于纯色笔尖），浅色时换深灰（白尖才有边），笔尖大小始终不变
    this.root.style.setProperty(
      '--pen-ring',
      isTooLightForWhite(this.color) ? PEN_RING_ON_LIGHT : this.color,
    )
  }

  // ---------------------------------------------------------------------------
  // 滑动清屏：按住把手横滑到底才触发，中途松手即取消
  // ---------------------------------------------------------------------------

  private knobX = 0
  private dragging = false

  private resetKnob() {
    this.knobX = 0
    const fill = this.clearPanel.querySelector('.cfill') as HTMLElement
    this.clearPanel.style.setProperty('--slide', '0')
    fill.style.width = '0px'
    const knob = this.clearPanel.querySelector('.knob') as HTMLElement
    knob.style.transform = 'translateX(0)'
    knob.style.transition = 'transform .18s ease'
  }

  private bindClearGesture() {
    const knob = () => this.clearPanel.querySelector('.knob') as HTMLElement
    const fill = () => this.clearPanel.querySelector('.cfill') as HTMLElement
    const MAX = 156 // 220 - 64

    const start = (e: PointerEvent) => {
      this.dragging = true
      this.knobX = 0
      knob().style.transition = 'none'
      knob().setPointerCapture(e.pointerId)
    }
    const move = (e: PointerEvent) => {
      if (!this.dragging) return
      const r = this.clearPanel.getBoundingClientRect()
      const x = Math.min(MAX, Math.max(0, e.clientX - r.left - 20 - 32))
      this.knobX = x
      knob().style.transform = `translateX(${x}px)`
      fill().style.width = `${x + 32}px`
    }
    const end = () => {
      if (!this.dragging) return
      this.dragging = false
      if (this.knobX >= MAX * 0.8) {
        this.hooks.clearInk()
        const k = knob()
        k.style.transition = 'transform .12s ease'
        k.style.transform = `translateX(${MAX}px)`
        setTimeout(() => this.resetKnob(), 140)
        return
      }
      this.resetKnob()
    }

    this.clearPanel.addEventListener('pointerdown', (e) => {
      if ((e.target as HTMLElement).closest('.knob')) start(e)
    })
    this.clearPanel.addEventListener('pointermove', move)
    this.clearPanel.addEventListener('pointerup', end)
    this.clearPanel.addEventListener('pointercancel', end)
  }

  // ---------------------------------------------------------------------------
  // 抽屉
  // ---------------------------------------------------------------------------

  setPages(pages: PageRef[]) {
    this.pages = pages
    for (const side of ['left', 'right'] as Side[]) {
      const box = this.drawers[side].querySelector('.thumbs') as HTMLElement
      box.innerHTML = pages
        .map(
          (p, i) =>
            `<button class="thumb" data-i="${i}"><b class="no">${i + 1}</b><span class="frame" data-src="${p.url}"></span></button>`,
        )
        .join('')
      box.addEventListener('click', (e) => {
        const t = (e.target as HTMLElement).closest('.thumb') as HTMLElement | null
        if (!t) return
        // 抽屉不自动关：继续翻页找页面是常见动作
        this.hooks.jump(Number(t.dataset.i))
      })
    }
    this.paintDrawer()
  }

  setPage(i: number) {
    this.page = i
    const label = `${i + 1} / ${Math.max(this.pages.length, 1)}`
    for (const side of ['left', 'right'] as Side[]) this.nums[side].textContent = label
    this.paintDrawer()
    if (this.open !== 'none') this.revealCurrent()
  }

  private paintDrawer() {
    for (const side of ['left', 'right'] as Side[]) {
      const box = this.drawers[side].querySelector('.thumbs') as HTMLElement
      for (const el of box.querySelectorAll<HTMLElement>('.thumb')) {
        el.classList.toggle('cur', Number(el.dataset.i) === this.page)
      }
    }
    document.body.classList.toggle('single', this.pages.length <= 1)
  }

  toggleDrawer(side: Side) {
    if (this.open === side) this.setDrawer('none')
    else this.setDrawer(side)
  }

  setDrawer(side: Side | 'none') {
    this.open = side
    for (const s of ['left', 'right'] as Side[]) {
      this.drawers[s].classList.toggle('open', s === side)
    }
    document.body.classList.toggle('drawer-open', side !== 'none')
    if (side === 'none') {
      // 缩略图 iframe 关闭 300ms 后销毁，避免常驻内存
      clearTimeout(this.thumbTimer)
      this.thumbTimer = window.setTimeout(() => this.dropThumbs(), 300)
      return
    }
    this.revealCurrent()
    this.fillVisibleThumbs()
  }

  private revealCurrent() {
    const side = this.open
    if (side === 'none') return
    const box = this.drawers[side].querySelector('.thumbs') as HTMLElement
    const cur = box.querySelector<HTMLElement>('.thumb.cur')
    if (!cur) return
    // 只滚到"刚好看得见"——居中会把上一页顶出去，翻一页抽屉就整体跳一次
    const top = box.scrollTop
    const bottom = top + box.clientHeight
    const cardTop = cur.offsetTop
    const cardBottom = cardTop + cur.offsetHeight
    if (cardTop < top + 8) box.scrollTop = Math.max(0, cardTop - 18)
    else if (cardBottom > bottom - 8) box.scrollTop = cardBottom - box.clientHeight + 18
  }

  /** 只有进入视口的缩略图才建 iframe —— 100 页的包不能有 100 个 iframe */
  private observer: IntersectionObserver | null = null

  private fillVisibleThumbs() {
    const side = this.open
    if (side === 'none') return
    if (!this.observer) {
      this.observer = new IntersectionObserver(
        (entries) => {
          for (const en of entries) {
            const host = en.target as HTMLElement
            if (en.isIntersecting) this.mountThumb(host)
            else this.unmountThumb(host)
          }
        },
        { root: null, rootMargin: '200px 0px', threshold: 0 },
      )
    }
    const box = this.drawers[side].querySelector('.thumbs') as HTMLElement
    for (const el of box.querySelectorAll<HTMLElement>('.thumb .frame')) {
      this.observer.observe(el)
    }
  }

  private mountThumb(host: HTMLElement) {
    if (host.querySelector('iframe') || !host.dataset.src) return
    const f = document.createElement('iframe')
    f.src = host.dataset.src
    f.setAttribute('tabindex', '-1')
    f.setAttribute('scrolling', 'no')
    host.appendChild(f)
  }

  private unmountThumb(host: HTMLElement) {
    const f = host.querySelector('iframe')
    if (f) f.remove()
  }

  private dropThumbs() {
    for (const side of ['left', 'right'] as Side[]) {
      for (const f of this.drawers[side].querySelectorAll('.frame iframe')) f.remove()
      this.observer?.disconnect()
    }
    this.observer = null
  }

  // ---------------------------------------------------------------------------
  // 状态
  // ---------------------------------------------------------------------------

  /**
   * 收起 / 展开。工具条与结束放映是同一个视觉区块，一起滑走（只留把手）；
   * 两个方向都错开半拍，避免"条在退、把手在进"擦肩而过的糊画面。
   */
  setCollapsed(v: boolean) {
    if (this.collapsed === v) return
    this.collapsed = v
    const body = document.body
    clearTimeout(this.collapseTimer)
    if (v) {
      body.classList.add('bar-out')
      this.collapseTimer = window.setTimeout(() => {
        if (this.collapsed && this.mode !== 'magnifier') body.classList.add('handle-in')
      }, 175)
    } else {
      body.classList.remove('handle-in')
      this.collapseTimer = window.setTimeout(() => {
        if (!this.collapsed) body.classList.remove('bar-out')
      }, 115)
    }
  }

  setMode(m: Mode, boardOn = false) {
    this.mode = m
    this.boardOn = boardOn
    const mag = m === 'magnifier'
    document.body.classList.toggle('mode-magnifier', mag)

    // 放大镜是封闭聚焦态：工具条下滑、浮标各自出侧边，把手也不许冒头。
    // 板中板一开也收抽屉：白板是全屏新画布，抽屉停在它上面既挡视线又错位
    if (mag || m === 'board') {
      if (this.open !== 'none') this.setDrawer('none')
    }
    if (mag) {
      document.body.classList.remove('handle-in')
      this.closePops()
    } else if (this.collapsed) {
      document.body.classList.add('handle-in')
    }

    for (const el of this.tools.querySelectorAll<HTMLElement>('.tool')) {
      const t = el.dataset.tool!
      // 演示态本身就是"选择"这一项选中；白板开着时也一样（白板不当笔用也是有效状态），
      // 笔/橡皮再叠一个亮 —— "白板开着"和"手里拿什么"是两件事，可以同时亮
      const on =
        t === m ||
        (t === 'select' && (m === 'presenting' || m === 'board')) ||
        (t === 'board' && boardOn)
      el.classList.toggle('on', on)
    }
    // 离开笔/橡皮就收弹层。进入时不在这里开 —— 只有"点工具"这一个入口能弹，
    // 否则关掉放大镜退回笔态（mode 从 magReturn 还原）也会弹一次，很突然
    if (m !== 'pen' && m !== 'eraser') this.closePops()
  }

  /** 结束放映的退场：底部条下滑、浮标左右出屏，播完再真的退出 */
  playExit() {
    this.closePops()
    this.setDrawer('none')
    document.body.classList.add('quitting')
  }

  get drawerSide() {
    return this.open
  }

  get isCollapsed() {
    return this.collapsed
  }
}

/** 一个按钮里塞两枚图标，靠 CSS 切换 —— 实心态不是描边态的 fill，几何都不一样 */
function two(off: string, on: string, cls = '') {
  return `<span class="ic off ${cls}">${off}</span><span class="ic on ${cls}">${on}</span>`
}
