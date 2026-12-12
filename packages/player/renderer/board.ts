/**
 * 板中板层（第 3 / 4 层）—— 临时白板，与课件及批注都无关。
 *
 * 它不是新引擎，是批注引擎的第二个挂载点：同一套笔画模型、同一个橡皮、
 * 同一种生命周期（活在内存里、退出即弃）。只换背景（纯白）与页源（白板页）。
 *
 * 白板的分页是它自己的账本（page / count 两个数，活在内存），与课件页毫无关系：
 * 课件 12 页不影响白板几页，白板加到第 5 页也不会写回 .hcsp —— 播放器不改文件。
 */

import { InkLayer } from './ink'

export class Board {
  readonly root: HTMLElement
  private host: HTMLElement
  private pager!: HTMLElement
  private label!: HTMLElement
  private ink: InkLayer
  private page = 0
  private count = 1
  private foldTimer = 0
  /** 第几次展开：rAF 回来时用它确认这次展开还有效（中途 close 过就作废） */
  private openToken = 0

  constructor(onClose: () => void) {
    this.root = document.createElement('div')
    this.root.className = 'board folded'
    this.root.hidden = true
    this.root.innerHTML = `
      <div class="board-canvas"><div class="board-ink"></div>
        <div class="board-pager">
          <button class="bp" data-a="bprev" aria-label="上一白板页">${left()}</button>
          <span class="bnum">1 / 1</span>
          <button class="bp" data-a="bnext" aria-label="下一白板页">${right()}</button>
        </div>
      </div>
      <div class="board-strip"><button class="board-fold" aria-label="收起板中板">${chev()}</button></div>
    `
    this.host = this.root.querySelector('.board-ink') as HTMLElement
    this.pager = this.root.querySelector('.board-pager') as HTMLElement
    this.label = this.root.querySelector('.bnum') as HTMLElement
    this.ink = new InkLayer(this.host, 1, 1)
    this.ink.color = '#1F2328' // 白板是白底，沿课件页的亮色会写了看不见

    // 整条灰边都是收起热区，不只是那个小箭头
    this.root.querySelector('.board-strip')!.addEventListener('click', onClose)

    this.pager.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('[data-a]') as HTMLElement | null
      if (!b || (b as HTMLButtonElement).disabled) return
      if (b.dataset.a === 'bprev') this.go(this.page - 1)
      else this.go(this.page + 1)
    })

    window.addEventListener('resize', () => {
      if (this.root.hidden) return
      this.layout()
    })
  }

  /**
   * 像窗帘从上往下垂下来：起点是高度 0 的顶边，终点铺满。
   *
   * 第一帧必须先把"卷起"钉成静态值，再放开过渡。板子刚从 display:none 变可见，
   * 量高度只能在可见之后，于是 --fold 与"变可见"落在同一帧：卷轴的 translateY 会从 0
   * 起一段过渡，下一帧撤掉 folded 又把它拉回 0 —— 灰条先躺在底部不动、只有白布往下铺。
   * 只有"第一次打开"会这样（之后 folded/--fold 已经是现成值）。no-anim 期间关掉过渡，
   * 让卷起态成为本帧的计算样式，之后再做 0 → 1 的过渡。
   */
  open() {
    clearTimeout(this.foldTimer)
    const root = this.root
    const token = ++this.openToken
    root.hidden = false
    root.classList.add('folded', 'no-anim')
    this.layout() // 量高度 → 写 --fold
    this.syncPager()
    void root.getBoundingClientRect() // 让"卷起"以静态值落地（此帧过渡是关的）
    root.classList.remove('no-anim')
    requestAnimationFrame(() => {
      if (token !== this.openToken || root.hidden) return
      root.classList.remove('folded')
    })
  }

  /** 收起是反向卷回去。墨迹立即停笔，视觉上还在收的时候不能再落笔 */
  close() {
    this.openToken++ // 作废还没跑的那次展开回调
    this.ink.enabled = false
    this.root.classList.add('folded')
    clearTimeout(this.foldTimer)
    this.foldTimer = window.setTimeout(() => {
      if (this.root.classList.contains('folded')) this.root.hidden = true
    }, 360)
  }

  get isOpen() {
    return !this.root.hidden
  }

  setTool(tool: 'pen' | 'eraser') {
    this.ink.tool = tool
  }

  /** 白板开着但不是落笔态（点了"选择"）：画布留着，笔不响应 */
  setActive(v: boolean) {
    this.ink.enabled = v && !this.root.hidden
  }

  setPen(color: string, width: number) {
    this.ink.color = color
    this.ink.width = width
  }

  clear() {
    this.ink.clear()
  }

  /** 放大镜镜像用：把当前白板页的笔迹按倍率重绘到外部 canvas */
  paintInkTo(canvas: HTMLCanvasElement, ratio: number) {
    this.ink.paintTo(canvas, ratio)
  }

  /**
   * 白板自己的分页：在末页按"下一页"就长出一张新的空白页。
   * 只动内存里的 count / page，永远不碰课件页，也不碰 .hcsp 文件。
   */
  private go(i: number) {
    if (i < 0) return
    if (i >= this.count) {
      this.count = i + 1
      this.page = i
    } else {
      this.page = i
    }
    this.ink.setKey(`board:${this.page}`)
    this.syncPager()
  }

  /**
   * 右侧按钮是两副面孔：后面还有页时是"下一页"箭头，站在末页时变成"＋"。
   * 因为白板可以无限往后长，末页的那个动作不是翻页，是新增。
   */
  private syncPager() {
    this.label.textContent = `${this.page + 1} / ${this.count}`
    const prev = this.pager.querySelector('[data-a="bprev"]') as HTMLButtonElement
    const next = this.pager.querySelector('[data-a="bnext"]') as HTMLButtonElement
    const atLast = this.page >= this.count - 1
    next.innerHTML = atLast ? plus() : right()
    next.setAttribute('aria-label', atLast ? '新增白板页' : '下一白板页')
    prev.disabled = this.page === 0
  }

  private layout() {
    const r = this.host.getBoundingClientRect()
    // 展开用的是 clip-path，不改布局尺寸，所以这里量到的就是最终高度
    this.ink.setSize(Math.max(1, Math.round(r.width)), Math.max(1, Math.round(r.height)))
    // 底杆跟着布的下沿走：收起时它要升到板子顶边，行程 = 布的高度（不含杆本身）
    this.root.style.setProperty('--fold', `${Math.round(r.height)}px`)
    // 板中板用窗口像素，线宽要按舞台缩放倍数放大，才和课件页上的笔迹一样粗
    this.ink.widthFactor = Math.min(window.innerWidth / 1280, window.innerHeight / 720)
    this.syncPager()
  }
}

/** 收起：向上。灰条是"把白板卷回去"的把手，箭头必须指回它要去的方向 */
function chev() {
  return `<svg viewBox="0 0 22 22" width="22" height="22"><g transform="translate(5.5 8.2)"><path d="M 0 5.5 L 5.5 0 L 11 5.5" fill="none" stroke="#FFFFFF" stroke-width="1.56" stroke-linecap="round" stroke-linejoin="round"/></g></svg>`
}

function left() {
  return `<svg viewBox="0 0 20 20" width="20" height="20"><g transform="translate(5 4.5)"><path d="M 5 0 L 0 5.5 L 5 11" fill="none" stroke="#2F353C" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></g></svg>`
}

/** 下一页：朝右（原来是朝下的折线，看着像"展开菜单"而不是"往后翻"） */
function right() {
  return `<svg viewBox="0 0 20 20" width="20" height="20"><g transform="translate(6.5 4.5)"><path d="M 0 0 L 5.5 5.5 L 0 11" fill="none" stroke="#2F353C" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></g></svg>`
}

/** 末页的"＋"：增页，不是翻页 */
function plus() {
  return `<svg viewBox="0 0 20 20" width="20" height="20"><g transform="translate(4.5 4.5)"><path d="M 5.5 0 L 5.5 11 M 0 5.5 L 11 5.5" fill="none" stroke="#2F353C" stroke-width="1.5" stroke-linecap="round"/></g></svg>`
}
