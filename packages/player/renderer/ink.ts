/**
 * 批注引擎 —— 一份引擎，两个挂载点（课件页批注 / 板中板）。
 *
 * 三条硬规则（UI 规范 3.3 / 3.4）：
 * 1. 只在内存里。不落盘、不写 .hcsp、退出即弃。
 * 2. 笔迹归属 pageKey：翻页不跟随，翻回来还在。
 * 3. 橡皮是"块擦"：只有橡皮矩形盖住的那一段墨迹消失，笔画被切成几段，
 *    不是整笔删除。没有撤销。
 */

/** 橡皮的物理尺寸（屏幕 CSS 像素）—— 光标画多大，擦多大，两者永远同一个数 */
const ERASER_W = 38
const ERASER_H = 56

export interface Stroke {
  color: string
  width: number
  /** 元素本地坐标（舞台层是 0..1280，板中板是窗口像素） */
  points: number[][]
  /**
   * 每点的线宽系数（1 = 调色板选的那档笔宽）。缺省 = 等宽。
   * 存系数而不是像素：板中板的 widthFactor、放大镜的矢量重绘都要再乘一次。
   */
  widths?: number[]
}

/** 笔锋：慢重快轻。系数围绕 1 上下浮动，最粗不至于糊、最细仍不断墨 */
const W_SLOW = 1.18
const W_FAST = 0.42
/** 入锋：第一笔从半宽起，随后按速度自然长开 */
const W_START = 0.55
/** 出锋：抬笔时末尾渐细到这个系数，形成尖收 */
const W_END = 0.16

export class InkLayer {
  readonly host: HTMLElement
  private base: HTMLCanvasElement
  private live: HTMLCanvasElement
  private bctx: CanvasRenderingContext2D
  private lctx: CanvasRenderingContext2D
  private store = new Map<string, Stroke[]>()
  private current: Stroke | null = null
  private key = ''

  /** 本地坐标 → 显示像素的比例。舞台层随窗口变，板中板恒为 1 */
  private scale = 1
  /** 线宽倍数：板中板用的是窗口像素，要和舞台层视觉等粗 */
  widthFactor = 1

  color = '#FF1200'
  width = 4

  private _tool: 'pen' | 'eraser' = 'pen'
  private _enabled = false
  /** 橡皮光标（body 级，不受画布裁剪） */
  private cursor: HTMLDivElement
  /** 上一次落橡皮的位置（本地坐标）：快速拖动时按路径补点，不然会漏擦 */
  private lastErase: number[] | null = null
  /** 笔锋：上一个采样点的时间戳，用来算行笔速度 */
  private lastT = 0
  /** 笔锋：低通滤波后的当前宽度系数。速度的噪声很大，不滤波宽度会一抖一抖 */
  private smoothW = W_START

  get enabled() {
    return this._enabled
  }

  set enabled(v: boolean) {
    this._enabled = v
    if (!v) this.hideCursor()
    this.host.classList.toggle('erasing', v && this._tool === 'eraser')
  }

  get tool() {
    return this._tool
  }

  set tool(v: 'pen' | 'eraser') {
    this._tool = v
    this.host.classList.toggle('erasing', this._enabled && v === 'eraser')
    if (v !== 'eraser') this.hideCursor()
  }

  constructor(host: HTMLElement, private localW: number, private localH: number) {
    this.host = host
    this.base = document.createElement('canvas')
    this.live = document.createElement('canvas')
    for (const c of [this.base, this.live]) {
      c.className = 'ink-canvas'
      host.appendChild(c)
    }
    this.bctx = this.base.getContext('2d')!
    this.lctx = this.live.getContext('2d')!
    this.cursor = document.createElement('div')
    this.cursor.className = 'eraser-cursor'
    this.cursor.hidden = true
    this.cursor.innerHTML = '<i></i><i></i>'
    document.body.appendChild(this.cursor)
    this.bind()
    this.resize()
  }

  /** 舞台层用：本地坐标系 1280×720，随窗口缩放 */
  setScale(k: number) {
    this.scale = k
    this.resize()
  }

  /** 板中板用：画布尺寸跟着白板区域走 */
  setSize(w: number, h: number) {
    if (this.localW === w && this.localH === h) return
    this.localW = w
    this.localH = h
    this.resize()
  }

  private resize() {
    const dpr = window.devicePixelRatio || 1
    const w = Math.max(1, Math.round(this.localW * this.scale * dpr))
    const h = Math.max(1, Math.round(this.localH * this.scale * dpr))
    for (const [c, ctx] of [
      [this.base, this.bctx],
      [this.live, this.lctx],
    ] as const) {
      c.width = w
      c.height = h
      c.style.width = '100%'
      c.style.height = '100%'
      const f = w / this.localW
      ctx.setTransform(f, 0, 0, h / this.localH, 0, 0)
    }
    this.redraw()
  }

  setKey(key: string) {
    if (this.key === key) return
    this.key = key
    this.current = null
    this.lctx.clearRect(0, 0, this.localW, this.localH)
    this.redraw()
  }

  private list(): Stroke[] {
    let arr = this.store.get(this.key)
    if (!arr) {
      arr = []
      this.store.set(this.key, arr)
    }
    return arr
  }

  /** 清屏：当前页全清，不可撤销 */
  clear() {
    this.store.set(this.key, [])
    this.redraw()
  }

  hasInk(): boolean {
    return this.list().length > 0
  }

  /**
   * 放大镜镜像用：把当前页按 ratio 倍率矢量重绘到外部 canvas。
   * 直接复制已渲染的位图再放大就是糊的，重绘一遍笔画才是真放大。
   */
  paintTo(canvas: HTMLCanvasElement, ratio: number) {
    const px = ratio * (window.devicePixelRatio || 1)
    canvas.width = Math.max(1, Math.round(this.localW * px))
    canvas.height = Math.max(1, Math.round(this.localH * px))
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(px, 0, 0, px, 0, 0)
    for (const s of this.list()) this.trace(ctx, s)
  }

  // ---------------------------------------------------------------------------
  // 绘制
  // ---------------------------------------------------------------------------

  private trace(ctx: CanvasRenderingContext2D, s: Stroke) {
    const p = s.points
    const base = s.width * this.widthFactor
    ctx.strokeStyle = s.color
    ctx.fillStyle = s.color
    if (p.length === 1) {
      // 单击：一个点也要看得见。点不能跟着入锋缩没，给它一个下限
      const w = Math.max(s.widths?.[0] ?? 1, 0.7)
      ctx.beginPath()
      ctx.arc(p[0][0], p[0][1], (base * w) / 2, 0, Math.PI * 2)
      ctx.fill()
      return
    }
    if (p.length < 2) return
    if (s.widths && s.widths.length === p.length) {
      this.traceBrush(ctx, s, base)
      return
    }
    // 等宽回退：没有宽度信息的笔画（或被切丢宽度的段）仍按老画法
    ctx.lineWidth = base
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.beginPath()
    ctx.moveTo(p[0][0], p[0][1])
    for (let i = 1; i < p.length - 1; i++) {
      const mx = (p[i][0] + p[i + 1][0]) / 2
      const my = (p[i][1] + p[i + 1][1]) / 2
      ctx.quadraticCurveTo(p[i][0], p[i][1], mx, my)
    }
    const last = p[p.length - 1]
    ctx.lineTo(last[0], last[1])
    ctx.stroke()
  }

  /**
   * 笔锋渲染：把"中心线 + 每点半径"变成一条填充轮廓。
   * 等宽描边（lineWidth）画不出粗细变化，必须自己算两侧包络。
   *
   * 三步：Catmull-Rom 细分中心线并插值宽度 → 每点取切线的法线、向两侧各偏一个半径
   * → 左侧正走、末端半圆、右侧反走、起端半圆，闭合成一个 fill。
   * 起收两端用半圆帽：出锋时半径已收到很小，半圆自然就是尖。
   */
  private traceBrush(ctx: CanvasRenderingContext2D, s: Stroke, base: number) {
    const pts = s.points
    const ws = s.widths!
    const n = pts.length
    if (n < 2) return

    const xs: number[] = []
    const ys: number[] = []
    const rs: number[] = []
    const emit = (x: number, y: number, w: number) => {
      xs.push(x)
      ys.push(y)
      rs.push(Math.max(0.1, (base * w) / 2))
    }
    for (let i = 0; i < n - 1; i++) {
      const p0 = pts[Math.max(0, i - 1)]
      const p1 = pts[i]
      const p2 = pts[i + 1]
      const p3 = pts[Math.min(n - 1, i + 2)]
      const d = Math.hypot(p2[0] - p1[0], p2[1] - p1[1])
      const steps = Math.max(1, Math.min(12, Math.ceil(d / 2.5)))
      for (let j = 0; j < steps; j++) {
        const t = j / steps
        emit(
          catmull(p0[0], p1[0], p2[0], p3[0], t),
          catmull(p0[1], p1[1], p2[1], p3[1], t),
          ws[i] + (ws[i + 1] - ws[i]) * t,
        )
      }
    }
    emit(pts[n - 1][0], pts[n - 1][1], ws[n - 1])

    const m = xs.length
    if (m < 2) return
    const lx: number[] = []
    const ly: number[] = []
    const rx: number[] = []
    const ry: number[] = []
    for (let i = 0; i < m; i++) {
      const a = Math.max(0, i - 1)
      const b = Math.min(m - 1, i + 1)
      let dx = xs[b] - xs[a]
      let dy = ys[b] - ys[a]
      const len = Math.hypot(dx, dy) || 1
      dx /= len
      dy /= len
      const r = rs[i]
      // 法线 = 切线转 90°；两侧各偏一个半径
      lx.push(xs[i] - dy * r)
      ly.push(ys[i] + dx * r)
      rx.push(xs[i] + dy * r)
      ry.push(ys[i] - dx * r)
    }

    ctx.beginPath()
    ctx.moveTo(lx[0], ly[0])
    for (let i = 1; i < m; i++) ctx.lineTo(lx[i], ly[i])
    // 末端帽：从左点绕半圆到右点，中点落在前进方向上
    capTo(ctx, xs[m - 1], ys[m - 1], rs[m - 1], Math.atan2(ly[m - 1] - ys[m - 1], lx[m - 1] - xs[m - 1]))
    for (let i = m - 2; i >= 0; i--) ctx.lineTo(rx[i], ry[i])
    // 起端帽：从右点绕回左点，中点落在起笔的反方向上
    capTo(ctx, xs[0], ys[0], rs[0], Math.atan2(ry[0] - ys[0], rx[0] - xs[0]))
    ctx.closePath()
    ctx.fill()
  }

  private redraw() {
    this.bctx.clearRect(0, 0, this.localW, this.localH)
    for (const s of this.list()) this.trace(this.bctx, s)
  }

  // ---------------------------------------------------------------------------
  // 输入
  // ---------------------------------------------------------------------------

  private toLocal(e: PointerEvent): number[] {
    const r = this.base.getBoundingClientRect()
    const s = r.width / this.localW
    return [(e.clientX - r.left) / s, (e.clientY - r.top) / s]
  }

  private bind() {
    this.host.addEventListener('pointerdown', (e) => {
      if (!this.enabled || e.button !== 0) return
      e.preventDefault()
      try {
        this.host.setPointerCapture(e.pointerId)
      } catch {
        /* 合成事件没有活动指针，捕获失败不影响落笔 */
      }
      const p = this.toLocal(e)
      if (this.tool === 'eraser') {
        this.showCursor(e.clientX, e.clientY)
        this.lastErase = null
        this.eraseAt(p)
        return
      }
      this.lastT = e.timeStamp || performance.now()
      this.smoothW = W_START
      this.current = { color: this.color, width: this.width, points: [p], widths: [W_START] }
      this.lctx.clearRect(0, 0, this.localW, this.localH)
      this.trace(this.lctx, this.current)
    })

    this.host.addEventListener('pointermove', (e) => {
      if (!this.enabled) return
      if (this.tool === 'eraser') {
        this.showCursor(e.clientX, e.clientY)
        if (e.buttons === 1) this.eraseAt(this.toLocal(e))
        else this.lastErase = null
        return
      }
      const cur = this.current
      if (!cur) return
      const pts = cur.points
      const ws = cur.widths!
      // 触摸屏/数位笔的采样率远高于帧率：合并事件里藏着这一帧内的全部轨迹，
      // 只取最后一个点会把快速行笔压成几段直线，笔锋也跟着丢
      const coalesced = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : null
      const batch = coalesced && coalesced.length ? coalesced : [e]
      for (const ev of batch) {
        const p = this.toLocal(ev)
        const last = pts[pts.length - 1]
        const d = Math.hypot(p[0] - last[0], p[1] - last[1])
        // 采样压缩：间距太小的点直接丢掉。丢点时**不要动 lastT** ——
        // 位移和时间必须一起累计，否则分母变小、速度被算快，笔锋会莫名其细
        if (d < 1.2) continue
        const t = ev.timeStamp || performance.now()
        const dt = Math.max(1, t - this.lastT)
        this.lastT = t
        this.smoothW += (this.widthTarget(ev, d / dt) - this.smoothW) * 0.32
        pts.push(p)
        ws.push(this.smoothW)
      }
      this.lctx.clearRect(0, 0, this.localW, this.localH)
      this.trace(this.lctx, cur)
    })

    const finish = (e: Event) => {
      this.lastErase = null
      // 拖到画布外才松手：光标不能冻在边上
      if (e instanceof PointerEvent && !this.inHost(e.clientX, e.clientY)) this.hideCursor()
      if (!this.current) return
      this.taperTail(this.current)
      this.list().push(this.current)
      this.lctx.clearRect(0, 0, this.localW, this.localH)
      this.current = null
      this.redraw()
    }
    this.host.addEventListener('pointerup', finish)
    this.host.addEventListener('pointercancel', finish)
    this.host.addEventListener('pointerleave', (e) => {
      if (e.buttons === 0) {
        this.hideCursor()
        finish(e)
      }
    })
  }

  private inHost(x: number, y: number) {
    const r = this.host.getBoundingClientRect()
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom
  }

  /**
   * 这一点的目标宽度系数。
   * 有真压感（主动笔/数位笔，pressure 是 0..1 的连续值）就直接用压力；
   * 鼠标与普通触摸的 pressure 是常量（0.5 / 1），给不了笔锋，只能看行笔速度：
   * 慢 = 顿笔 = 粗，快 = 行笔 = 细。
   * speed 是本地坐标 / 毫秒；映射用 smoothstep，中段变化最自然。
   */
  private widthTarget(e: PointerEvent, speed: number): number {
    if (e.pointerType === 'pen' && e.pressure > 0) return 0.3 + e.pressure * 0.9
    const t = Math.min(1, Math.max(0, (speed - 0.1) / (1.05 - 0.1)))
    const eased = t * t * (3 - 2 * t)
    return W_SLOW + (W_FAST - W_SLOW) * eased
  }

  /**
   * 收笔出锋。书写时无法预知哪一点是末点，只能在抬笔时回头处理：
   * 末点直接收到 W_END，前面一小段（约 2.6 倍笔宽）按弧长线性放开，形成尖收。
   * 不这样做，每一笔的结尾都是一个圆墩，中文字尤其难看。
   *
   * 注意末点必须先单独处理：在循环里"先累加距离再算比例"会让末点拿到 t>0，
   * 快笔的末段甚至比整段 taper 还长，于是出锋整个失效。
   */
  private taperTail(s: Stroke) {
    const ws = s.widths
    const pts = s.points
    if (!ws || pts.length < 3) return
    const last = pts.length - 1
    const len = Math.max(9, s.width * this.widthFactor * 2.6)
    ws[last] *= W_END
    let acc = 0
    for (let i = last; i > 0; i--) {
      acc += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])
      if (acc >= len) break
      const t = acc / len
      ws[i - 1] *= W_END + (1 - W_END) * t
    }
  }

  private showCursor(x: number, y: number) {
    this.cursor.style.transform = `translate3d(${x}px, ${y}px, 0)`
    this.cursor.hidden = false
  }

  private hideCursor() {
    this.cursor.hidden = true
    this.lastErase = null
  }

  /**
   * 橡皮：只有矩形盖住的那一段墨迹消失。
   * 拖动时沿 pointer 路径按 1/4 个橡皮宽补点 —— 60Hz 的快拖一次能跳 30px，
   * 不补点就会擦成一串断续的小洞。
   */
  private eraseAt(p: number[]) {
    const s = this.base.getBoundingClientRect().width / this.localW || 1
    const from = this.lastErase
    if (from) {
      const d = Math.hypot(p[0] - from[0], p[1] - from[1])
      const step = ERASER_H / 4 / s
      const n = Math.max(1, Math.ceil(d / step))
      for (let i = 1; i <= n; i++) {
        const t = i / n
        this.cutAt([from[0] + (p[0] - from[0]) * t, from[1] + (p[1] - from[1]) * t], s)
      }
    } else this.cutAt(p, s)
    this.lastErase = p
  }

  private cutAt(c: number[], s: number) {
    const hw = ERASER_W / 2 / s
    const hh = ERASER_H / 2 / s
    const arr = this.list()
    let changed = false
    for (let i = arr.length - 1; i >= 0; i--) {
      const st = arr[i]
      // 墨迹是以中心线为轴、两侧各半个线宽的实体，所以矩形要按线宽外扩。
      // 笔锋最粗到 1.18 倍，外扩要按最粗的那一处算，否则会留下一圈毛边
      const runs = cutStroke(st, c[0] - hw, c[1] - hh, c[0] + hw, c[1] + hh, (st.width * this.widthFactor * W_SLOW) / 2)
      if (!runs) continue
      changed = true
      if (runs.length) arr.splice(i, 1, ...runs.map((r) => ({ ...st, points: r.points, widths: r.widths })))
      else arr.splice(i, 1)
    }
    if (changed) this.redraw()
  }
}

/** Catmull-Rom 插值：中心线走一条过所有采样点的平滑曲线，而不是折线 */
function catmull(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t
  const t3 = t2 * t
  return (
    0.5 *
    (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  )
}

/** 笔画的端帽：从当前一侧绕半圆到另一侧。半径收到很小时它就是笔尖 */
function capTo(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, a: number) {
  if (r < 0.05) return
  ctx.arc(cx, cy, r, a, a + Math.PI, false)
}

/** 被橡皮切开后剩下的一段：点与每点宽度必须一起切，否则笔锋会错位 */
interface StrokeRun {
  points: number[][]
  widths?: number[]
}

/**
 * 用一个矩形切一条笔画：返回"还连得起来"的若干段（本地坐标）。
 * 没碰到返回 null（调用方原样保留），全擦掉返回空数组。
 *
 * 只对靠近矩形的线段做加密采样；远离的线段按原点保留，不然每拖一下
 * 都要把整页笔画重新加密一遍。
 */
function cutStroke(st: Stroke, x0: number, y0: number, x1: number, y1: number, pad: number): StrokeRun[] | null {
  const rx0 = x0 - pad
  const rx1 = x1 + pad
  const ry0 = y0 - pad
  const ry1 = y1 + pad
  const inside = (x: number, y: number) => x >= rx0 && x <= rx1 && y >= ry0 && y <= ry1
  const near = (a: number[], b: number[]) =>
    Math.max(a[0], b[0]) >= rx0 &&
    Math.min(a[0], b[0]) <= rx1 &&
    Math.max(a[1], b[1]) >= ry0 &&
    Math.min(a[1], b[1]) <= ry1

  const pts = st.points
  const ws = st.widths
  const runs: StrokeRun[] = []
  let run: StrokeRun | null = null
  let hit = false

  const feed = (x: number, y: number, w: number) => {
    if (inside(x, y)) {
      hit = true
      run = null
      return
    }
    if (run) {
      run.points.push([x, y])
      if (run.widths) run.widths.push(w)
    } else {
      run = { points: [[x, y]], widths: ws ? [w] : undefined }
      runs.push(run)
    }
  }

  for (let i = 0; i < pts.length; i++) {
    if (i > 0) {
      const a = pts[i - 1]
      const b = pts[i]
      if (near(a, b)) {
        const d = Math.hypot(b[0] - a[0], b[1] - a[1])
        const n = Math.min(400, Math.floor(d / 0.8))
        for (let j = 1; j < n; j++) {
          const t = j / n
          // 宽度跟着位置一起插值，切口的粗细才接得上原来的笔锋
          const w = ws ? ws[i - 1] + (ws[i] - ws[i - 1]) * t : 1
          feed(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, w)
        }
      }
    }
    feed(pts[i][0], pts[i][1], ws ? ws[i] : 1)
  }

  if (!hit) return null
  // 只剩一个孤立点的"段"画出来是个点，擦一半留个点是脏东西，直接丢掉
  return runs.filter((r) => r.points.length >= 2)
}

