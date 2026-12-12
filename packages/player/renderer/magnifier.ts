/**
 * 放大镜层（第 5 层）—— 唯一的真难点。
 *
 * 两条硬规则：
 * 1. 放大的是"当前最上层"，不是"课件层"。板中板开着时最上层是白板，
 *    镜像源就换成白板本身；拿课件页来镜像就是透视，不是放大。
 * 2. 不能是位图放大。页面走镜像 iframe（矢量重栅格化，不糊）；
 *    白板没有 iframe 可镜像，改成让批注引擎按 2× 重绘一遍笔画，
 *    而不是把屏幕位图拉大。
 *
 * 倍率固定 2.0：选区大小只决定"看哪儿"，不决定"放多大"。
 */

const M = 2.0
const MIN_W = 120
const MIN_H = 80

/** 镜像源：课件页 or 白板（白板带一个重绘钩子，避免位图二次放大） */
export type MagSource =
  | { kind: 'page'; url: string }
  | { kind: 'board'; node: HTMLElement; paintInk: (canvas: HTMLCanvasElement, ratio: number) => void }

/** 一块可镜像内容的几何：rect 是它在窗口里占的位置，natW/natH 是元素自身尺寸 */
interface View {
  el: HTMLElement
  natW: number
  natH: number
  rect: { x: number; y: number; width: number; height: number }
}

export class Magnifier {
  readonly root: HTMLElement
  private sel!: HTMLElement
  private mirror!: HTMLElement
  private btns!: HTMLElement
  private dims!: HTMLElement[]
  private view: View | null = null
  private key = ''
  private box = { x: 0, y: 0, w: 0, h: 0 }
  private lamp = false
  private drag: null | {
    kind: 'new' | 'move' | 'nw' | 'ne' | 'sw' | 'se'
    ox: number
    oy: number
    start: { x: number; y: number; w: number; h: number }
  } = null

  constructor(onClose: () => void) {
    this.root = document.createElement('div')
    this.root.className = 'mag'
    this.root.hidden = true
    this.root.innerHTML = `
      <div class="dim t"></div><div class="dim b"></div><div class="dim l"></div><div class="dim r"></div>
      <div class="sel">
        <div class="mirror"></div>
        <i class="hg nw"></i><i class="hg ne"></i><i class="hg sw"></i><i class="hg se"></i>
        <div class="selbadge">拖动框选</div>
      </div>
      <div class="magbtns">
        <button class="mbtn" data-a="lamp" aria-label="关灯">${lampIcon()}<span>关灯</span></button>
        <button class="mbtn" data-a="close" aria-label="关闭">${closeIcon()}<span>关闭</span></button>
      </div>
    `
    this.sel = this.root.querySelector('.sel') as HTMLElement
    this.mirror = this.root.querySelector('.mirror') as HTMLElement
    this.btns = this.root.querySelector('.magbtns') as HTMLElement
    this.dims = [...this.root.querySelectorAll<HTMLElement>('.dim')]

    this.root.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('[data-a]') as HTMLElement | null
      if (!b) return
      if (b.dataset.a === 'close') onClose()
      else this.toggleLamp()
    })

    this.root.addEventListener('pointerdown', (e) => this.down(e))
    window.addEventListener('pointermove', (e) => this.move(e))
    window.addEventListener('pointerup', () => this.up())
  }

  get isLamp() {
    return this.lamp
  }

  /** 打开（或换源）。同一个源重复调用只刷新镜像，不重置选区 —— 否则拖一半会跳回中央 */
  open(src: MagSource) {
    const key = src.kind === 'page' ? `page:${src.url}` : `board:${src.node.className}`
    const fresh = this.root.hidden
    this.root.hidden = false
    if (fresh) {
      this.lamp = false
      this.root.classList.remove('lamp')
    }
    if (!fresh && key === this.key) return
    this.key = key
    this.build(src)
    if (fresh) {
      const w = window.innerWidth
      const h = window.innerHeight
      const side = Math.max(240, Math.min(w, h) * 0.7)
      this.box = {
        x: Math.round((w - side) / 2),
        y: Math.round((h - side) / 2),
        w: Math.round(side),
        h: Math.round(side),
      }
      this.sel.classList.add('fresh')
    }
    this.paint()
  }

  close() {
    this.root.hidden = true
    this.sel.classList.remove('dragging')
    this.drag = null
    // 白板克隆不小，关掉就丢，别留在内存里
    this.mirror.innerHTML = ''
    this.view = null
    this.key = ''
  }

  /** 翻页时只换镜像源，选区保持不变 —— 换个页面不该把选区也重置了 */
  sync(url: string) {
    if (this.root.hidden) return
    const f = this.view?.el as HTMLIFrameElement | undefined
    if (!f || f.tagName !== 'IFRAME') return
    if (f.getAttribute('src') === url) return
    f.src = url
    this.key = `page:${url}`
  }

  // ---------------------------------------------------------------------------
  // 镜像源
  // ---------------------------------------------------------------------------

  private build(src: MagSource) {
    this.mirror.innerHTML = ''
    if (src.kind === 'page') {
      const f = document.createElement('iframe')
      f.title = '放大视图'
      f.tabIndex = -1
      f.style.width = '1280px'
      f.style.height = '720px'
      f.style.opacity = '0'
      f.src = src.url
      f.addEventListener('load', () => (f.style.opacity = '1'), { once: true })
      this.mirror.classList.remove('paper')
      this.mirror.appendChild(f)
      this.view = { el: f, natW: 1280, natH: 720, rect: this.stageRect() }
      return
    }

    // 白板：克隆整块（含收起条与白板页码），只把笔迹换成本层按 2× 重绘的结果
    const rect = src.node.getBoundingClientRect()
    const clone = src.node.cloneNode(true) as HTMLElement
    clone.classList.add('mclone')
    clone.setAttribute('aria-hidden', 'true')
    clone.style.width = `${rect.width}px`
    clone.style.height = `${rect.height}px`

    const inkHost = clone.querySelector('.board-ink')
    if (inkHost) {
      inkHost.innerHTML = ''
      const c = document.createElement('canvas')
      c.className = 'ink-canvas'
      src.paintInk(c, M)
      inkHost.appendChild(c)
    }
    this.mirror.classList.add('paper')
    this.mirror.appendChild(clone)
    this.view = {
      el: clone,
      natW: rect.width,
      natH: rect.height,
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
    }
  }

  private toggleLamp() {
    this.lamp = !this.lamp
    this.root.classList.toggle('lamp', this.lamp)
  }

  // ---------------------------------------------------------------------------
  // 几何
  // ---------------------------------------------------------------------------

  private stageRect() {
    const k = Math.min(window.innerWidth / 1280, window.innerHeight / 720)
    return {
      x: (window.innerWidth - 1280 * k) / 2,
      y: (window.innerHeight - 720 * k) / 2,
      width: 1280 * k,
      height: 720 * k,
    }
  }

  private paint() {
    const { x, y, w, h } = this.box
    const W = window.innerWidth
    const H = window.innerHeight
    // 四块遮罩围边，而不是 box-shadow 9999px —— 后者在超大分辨率下有边缘伪影，也没法单独描边
    const [t, b, l, r] = this.dims
    t.style.cssText = `left:0;top:0;width:${W}px;height:${y}px`
    b.style.cssText = `left:0;top:${y + h}px;width:${W}px;height:${Math.max(0, H - y - h)}px`
    l.style.cssText = `left:0;top:${y}px;width:${x}px;height:${h}px`
    r.style.cssText = `left:${x + w}px;top:${y}px;width:${Math.max(0, W - x - w)}px;height:${h}px`

    this.sel.style.cssText = `left:${x}px;top:${y}px;width:${w}px;height:${h}px`

    // 镜像内容：先在自身尺寸下摆到源的原点，再整体放大 ratio·M，
    // 并平移到选区左上角 —— ratio 是"源在屏幕上的显示比例"，页面是 k，白板是 1
    const v = this.view
    if (v) {
      const ratio = v.rect.width / v.natW
      const s = ratio * M
      const tx = -(x - v.rect.x) / ratio
      const ty = -(y - v.rect.y) / ratio
      v.el.style.transformOrigin = '0 0'
      v.el.style.transform = `scale(${s}) translate(${tx}px, ${ty}px)`
    }

    // 两颗按钮：水平对齐选区中心，默认在下方 16；下面没地方就翻到上面
    const bw = this.btns.offsetWidth || 136
    let by = y + h + 16
    if (by + 64 > H - 12) by = Math.max(12, y - 16 - 64)
    this.btns.style.cssText = `left:${Math.round(Math.max(8, Math.min(W - bw - 8, x + w / 2 - bw / 2)))}px;top:${Math.round(by)}px`
  }

  private down(e: PointerEvent) {
    if (this.root.hidden) return
    const t = e.target as HTMLElement
    if (t.closest('.magbtns')) return
    e.preventDefault()
    const px = e.clientX
    const py = e.clientY
    const handle = t.classList.contains('hg') ? ([...t.classList].find((c) => c !== 'hg') as string) : null
    const kind = handle ?? (t.closest('.sel') ? 'move' : 'new')
    this.drag = {
      kind: kind as never,
      ox: px,
      oy: py,
      start: { ...this.box },
    }
    if (kind === 'new') {
      this.box = { x: px, y: py, w: 0, h: 0 }
      this.sel.classList.add('dragging')
      this.sel.classList.remove('fresh')
      this.paint()
    }
  }

  private move(e: PointerEvent) {
    const d = this.drag
    if (!d) return
    const dx = e.clientX - d.ox
    const dy = e.clientY - d.oy
    const W = window.innerWidth
    const H = window.innerHeight
    const s = d.start

    if (d.kind === 'new') {
      this.box = {
        x: Math.min(d.ox, e.clientX),
        y: Math.min(d.oy, e.clientY),
        w: Math.abs(e.clientX - d.ox),
        h: Math.abs(e.clientY - d.oy),
      }
    } else if (d.kind === 'move') {
      this.box = {
        x: Math.max(0, Math.min(W - s.w, s.x + dx)),
        y: Math.max(0, Math.min(H - s.h, s.y + dy)),
        w: s.w,
        h: s.h,
      }
    } else {
      let { x, y, w, h } = s
      if (d.kind.includes('n')) {
        const ny = Math.max(0, y + dy)
        h += y - ny
        y = ny
      }
      if (d.kind.includes('s')) h = Math.min(H - y, h + dy)
      if (d.kind.includes('w')) {
        const nx = Math.max(0, x + dx)
        w += x - nx
        x = nx
      }
      if (d.kind.includes('e')) w = Math.min(W - x, w + dx)
      this.box = { x, y, w: Math.max(MIN_W, w), h: Math.max(MIN_H, h) }
    }
    this.paint()
  }

  private up() {
    if (!this.drag) return
    const d = this.drag
    this.drag = null
    this.sel.classList.remove('dragging')
    if (this.box.w < MIN_W || this.box.h < MIN_H) {
      // 低于下限就回到拖拽前的选区，不留一个 3px 的缝
      this.box = d.kind === 'new' ? this.box : d.start
      if (d.kind === 'new') {
        const side = Math.max(240, Math.min(window.innerWidth, window.innerHeight) * 0.7)
        this.box = {
          x: Math.round((window.innerWidth - side) / 2),
          y: Math.round((window.innerHeight - side) / 2),
          w: side,
          h: side,
        }
      }
    }
    this.paint()
  }
}

function lampIcon() {
  return `<svg viewBox="0 0 22 22" width="22" height="22"><g transform="translate(5.3 2.6)"><path d="M 2.938 0.707048 C 2.09646 1.17131 1.38639 1.84142 0.874217 2.65469 C 0.36204 3.46797 0.0644776 4.39785 0.0093557 5.35738 C -0.0457662 6.31692 0.143353 7.27476 0.559028 8.14133 C 0.974704 9.00791 1.60336 9.75492 2.3862 10.3125 L 2.3862 12.2833 L 8.9862 12.2833 L 8.9862 10.3125 C 9.76905 9.75492 10.3977 9.00791 10.8134 8.14134 C 11.229 7.27476 11.4182 6.31692 11.363 5.35738 C 11.3079 4.39785 11.0104 3.46797 10.4982 2.65469 C 9.98601 1.84142 9.27595 1.17131 8.4344 0.707048 C 7.59286 0.242781 6.64732 -0.000484308 5.6862 6.55651e-07 C 4.72509 -0.000484308 3.77955 0.242781 2.938 0.707048 Z" fill="none" stroke="currentColor" stroke-width="1.56" stroke-linejoin="round"/><path d="M 0 0 L 4.4 0" transform="translate(3.5 15)" fill="none" stroke="currentColor" stroke-width="1.56" stroke-linecap="round"/></g></svg>`
}

function closeIcon() {
  return `<svg viewBox="0 0 18 18" width="18" height="18"><g transform="translate(4.5 4.5)"><path d="M 0 0 L 9 9 M 9 0 L 0 9" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></g></svg>`
}
