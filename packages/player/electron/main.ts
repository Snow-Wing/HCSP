import { app, BrowserWindow, ipcMain, screen } from 'electron'
import { appendFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import net from 'node:net'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Manifest, StageName } from '../shared/types'
import { STAGE_TEXT } from '../shared/types'
import { cleanupCurrentCaches, cleanupOnStartup } from './lib/cache'
import { openPackage } from './lib/open'

const APP_TITLE = 'HCSP Player'

interface StagePage {
  index: number
  title: string
  url: string
  /** 本页的步数（data-step 的最大值），0 = 不分步 */
  steps: number
}

interface StageInit {
  pages: StagePage[]
  index: number
  title: string
}

/** 只认 .hcsp 结尾的参数。开发时的 "." 与各种开关都会被滤掉。 */
function findTarget(argv: string[]): string | null {
  for (let i = argv.length - 1; i >= 0; i--) {
    const a = argv[i]
    if (!a || a.startsWith('-')) continue
    if (/\.hcsp$/i.test(a)) return a
  }
  return null
}

const logFile = process.env.HCSP_LOG
function log(m: string) {
  if (logFile) appendFileSync(logFile, `${new Date().toISOString()} [${process.pid}] ${m}\n`)
}

let splash: BrowserWindow | null = null
let stageWin: BrowserWindow | null = null
let abort: AbortController | null = null
let manifest: Manifest | null = null
let currentIndex = 0
let finished = false
let startFile: string | null = null
/** 放大镜是封闭聚焦态：翻页笔与键盘在这一态里翻不动页 */
let navLocked = false
let quitting = false
let shutdownQueued = false
let handoffInProgress = false
let bootTask: Promise<void> | null = null

function moveTo(index: number) {
  if (!manifest) return
  const total = manifest.pages.length
  const next = Math.min(Math.max(index, 0), total - 1)
  if (next === currentIndex) return
  currentIndex = next
  stageWin?.webContents.send('hcsp:navigate', { index: next, total })
}

function registerIpc() {
  ipcMain.on('hcsp:quit', () => requestShutdown())
  ipcMain.on('hcsp:next', () => moveTo(currentIndex + 1))
  ipcMain.on('hcsp:prev', () => moveTo(currentIndex - 1))
  ipcMain.on('hcsp:goto', (_e, i: number) => moveTo(i))
  ipcMain.on('hcsp:lock-nav', (_e, v: boolean) => {
    navLocked = !!v
  })
  ipcMain.on('splash:cancel', () => abort?.abort())
}

function createSplash(file: string): BrowserWindow {
  const cursor = screen.getCursorScreenPoint()
  const area = screen.getDisplayNearestPoint(cursor).workArea
  const win = new BrowserWindow({
    width: 420,
    height: 264,
    x: Math.round(area.x + (area.width - 420) / 2),
    y: Math.round(area.y + (area.height - 264) / 2),
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    backgroundColor: '#FFFFFF',
    alwaysOnTop: true,
    webPreferences: {
      preload: path.join(__dirname, 'splash-preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  })

  win.loadFile(path.join(__dirname, 'splash.html'))

  win.once('ready-to-show', () => {
    if (!finished) win.show()
    const shot = process.env.HCSP_SHOT_SPLASH
    if (shot) {
      setTimeout(async () => {
        if (win.isDestroyed()) return
        const img = await win.webContents.capturePage()
        await writeFile(shot, img.toPNG())
      }, 120)
    }
  })

  win.webContents.once('did-finish-load', () => {
    win.webContents.send('splash:stage', {
      stage: 'read',
      text: STAGE_TEXT.read,
      fileName: path.basename(file),
    })
  })

  return win
}

function createStageWindow(init: StageInit): BrowserWindow {
  const win = new BrowserWindow({
    show: false,
    frame: false,
    fullscreen: !process.env.HCSP_WINDOWED,
    width: 1280,
    height: 720,
    backgroundColor: '#000000',
    title: APP_TITLE,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // 让 preload 也跑进课件 iframe：页面里的 HCSP 运行时必须在页面自己的
      // <script> 之前就位，否则 HCSP.ready() 还是会抛 ReferenceError。
      // 顶层 preload 会按 isMainFrame 分支，课件页拿不到播放器 API。
      nodeIntegrationInSubFrames: true,
      backgroundThrottling: false,
    },
  })

  // 必须先挂监听再 loadFile：本地壳页可能在下一次 tick 就加载完，
  // 事后再 once('did-finish-load') 会永远等不到，页面收不到 init（白屏）。
  win.webContents.once('did-finish-load', () => {
    win.webContents.send('hcsp:init', init)
  })

  win.loadFile(path.join(__dirname, 'index.html'))
  if (!process.env.HCSP_WINDOWED) win.setFullScreen(true)

  // 翻页笔就是一个键盘。监听必须在窗口级，才能穿透课件 iframe 的焦点。
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return
    const key = input.key
    if (key === 'Escape') {
      event.preventDefault()
      requestShutdown()
      return
    }
    // 空格不再算"下一页"：课件（例如游戏）要把它当普通按键用。
    // 翻页仍可用 PageDown / → / ↓
    const next = ['PageDown', 'ArrowRight', 'ArrowDown'].includes(key)
    const prev = ['PageUp', 'ArrowLeft', 'ArrowUp'].includes(key)
    if (navLocked) {
      // 放大镜里只有关闭按钮是出口；Esc 仍然是结束放映
      event.preventDefault()
      return
    }
    if (next) {
      event.preventDefault()
      // 交给渲染进程判断：本页还有步就先走一步，走完了才翻页
      win.webContents.send('hcsp:intent', { delta: 1 })
    } else if (prev) {
      event.preventDefault()
      win.webContents.send('hcsp:intent', { delta: -1 })
    } else if (key === 'Home') {
      event.preventDefault()
      moveTo(0)
    } else if (key === 'End' && manifest) {
      event.preventDefault()
      moveTo(manifest.pages.length - 1)
    }
  })

  return win
}

function delay(ms: number) {
  return new Promise((r) => setTimeout(r, ms))
}

async function fadeOut(win: BrowserWindow, ms = 140) {
  const steps = 8
  for (let i = steps - 1; i >= 0; i--) {
    if (win.isDestroyed()) return
    win.setOpacity(i / steps)
    await delay(ms / steps)
  }
}

function destroyWindows() {
  if (stageWin && !stageWin.isDestroyed()) stageWin.destroy()
  if (splash && !splash.isDestroyed()) splash.destroy()
}

async function finishShutdown() {
  try {
    await bootTask?.catch(() => {})
  } catch {
    /* 继续清理 */
  }
  await delay(120)
  try {
    await cleanupCurrentCaches()
  } catch (e) {
    log(`cleanup fail ${String(e)}`)
  }
  app.quit()
}

function requestShutdown() {
  if (quitting) return
  quitting = true
  abort?.abort()
  destroyWindows()
  void finishShutdown()
}

function queueShutdown() {
  if (quitting || shutdownQueued) return
  shutdownQueued = true
  setImmediate(() => {
    shutdownQueued = false
    requestShutdown()
  })
}

function startBoot(file: string) {
  bootTask = boot(file).catch((e) => {
    log(`boot fail ${String(e)}`)
  })
}

async function boot(file: string) {
  log(`boot ${file}`)
  currentIndex = 0
  manifest = null
  finished = false
  abort = new AbortController()

  splash = createSplash(file)

  // 调试：给加载窗截图留出时间，正常运行时这行不生效
  if (process.env.HCSP_SHOT_SPLASH) await delay(700)

  const result = await openPackage(file, {
    signal: abort.signal,
    onStage: (stage) => {
      splash?.webContents.send('splash:stage', {
        stage,
        text: STAGE_TEXT[stage],
        fileName: path.basename(file),
      })
    },
  })

  if (!result.ok || !result.manifest || !result.root) {
    const err = result.error
    if (err?.title === '已取消') {
      queueShutdown()
      return
    }
    splash?.webContents.send('splash:stage', {
      error: { title: err?.title || '这个课件打不开', detail: err?.detail || '' },
    })
    log(`fail ${err?.stage} ${err?.title} / ${err?.detail}`)

    // 失败态留在原地等用户点 ✕，不自己关
    if (process.env.HCSP_TEST_FAILURE) {
      await delay(500)
      if (splash && !splash.isDestroyed() && process.env.HCSP_SHOT_SPLASH) {
        const img = await splash.webContents.capturePage()
        await writeFile(process.env.HCSP_SHOT_SPLASH, img.toPNG())
      }
      queueShutdown()
    }
    return
  }

  manifest = result.manifest
  const root = result.root
  splash?.webContents.send('splash:stage', {
    stage: 'mount',
    text: STAGE_TEXT.mount,
    fileName: path.basename(file),
  })

  const pages = manifest.pages.map((p) => ({
    index: p.index,
    title: p.title || '',
    url: pathToFileURL(path.join(root, ...p.path.split('/'))).href,
    steps: p.steps ?? 0,
  }))

  const init: StageInit = {
    pages,
    index: 0,
    title: manifest.meta?.title || path.basename(file, '.hcsp'),
  }

  // 先挂首帧监听再建窗口：壳页可能加载得比 Promise 构造还快
  const firstFrame = new Promise<void>((resolve) => {
    const timer = setTimeout(() => resolve(), 1800)
    ipcMain.once('hcsp:first-frame', () => {
      clearTimeout(timer)
      resolve()
    })
  })

  stageWin = createStageWindow(init)
  await firstFrame

  if (!stageWin || stageWin.isDestroyed()) return

  finished = true
  stageWin.show()
  if (!process.env.HCSP_WINDOWED) stageWin.setFullScreen(true)

  const s = splash
  if (s) {
    await fadeOut(s)
    if (!s.isDestroyed()) s.destroy()
  }
  splash = null

  // 自动化验证：截一张画面就退出
  if (process.env.HCSP_SHOT) {
    await delay(900)
    const n = Number(process.env.HCSP_TEST_NEXT || 0)
    if (n > 0) {
      moveTo(currentIndex + n)
      await delay(800)
    }
    // 调试钩子：在渲染进程里跑一段脚本，用来把界面点开再截图
    if (process.env.HCSP_INPUT) {
      // 走真实输入管线注入鼠标事件（页面收到的是真正的 pointerdown/move/up，
      // 而不是合成 DOM 事件）。注意：touchStart/touchMove 在 Windows 上会让
      // sendInputEvent 内部抛错并把进程挂住 —— 触摸只能靠页内合成事件验逻辑。
      const steps = JSON.parse(process.env.HCSP_INPUT) as Array<Record<string, unknown>>
      for (const s of steps) {
        if (stageWin.isDestroyed() || stageWin.webContents.isCrashed()) {
          log(`input 中止：窗口已不可用（上一步 ${String(s.type)}）`)
          break
        }
        // 步骤里可以插一段脚本：造测试元素、读页码
        if (s.type === '__script') {
          const out = await stageWin.webContents
            .executeJavaScript(String(s.code))
            .catch((e) => `ERR ${e}`)
          log(`input.script → ${typeof out === 'string' ? out : JSON.stringify(out)}`)
          await delay(Number(process.env.HCSP_INPUT_GAP || 70))
          continue
        }
        try {
          stageWin.webContents.sendInputEvent(s as never)
        } catch (e) {
          log(`input ${String(s.type)} 注入失败：${String(e)}`)
          break
        }
        await delay(Number(process.env.HCSP_INPUT_GAP || 70))
      }
      await delay(300)
    }
    if (process.env.HCSP_SCRIPT) {
      const out = await stageWin.webContents
        .executeJavaScript(process.env.HCSP_SCRIPT)
        .catch((e) => `ERR ${e}`)
      log(`script → ${typeof out === 'string' ? out : JSON.stringify(out)}`)
      await delay(Number(process.env.HCSP_SCRIPT_WAIT || 700))
    }
    const img = await stageWin.webContents.capturePage()
    await writeFile(process.env.HCSP_SHOT, img.toPNG())
    queueShutdown()
  }
}

/** 已有实例收到新文件：丢掉当前放映，开新的那个 */
function handoff(file: string) {
  log(`handoff ${file}`)
  if (quitting || handoffInProgress) return
  handoffInProgress = true
  if (stageWin && !stageWin.isDestroyed()) stageWin.destroy()
  stageWin = null
  void (async () => {
    try {
      await delay(120)
      await cleanupCurrentCaches()
    } catch (e) {
      log(`handoff cleanup fail ${String(e)}`)
    }
    handoffInProgress = false
    if (!quitting) startBoot(file)
  })()
}

function start() {
  app.setAppUserModelId('com.hcsp.player')
  app.on('window-all-closed', () => {
    if (quitting || handoffInProgress) return
    requestShutdown()
  })
  registerIpc()
  app.whenReady().then(async () => {
    try {
      await cleanupOnStartup()
    } catch (e) {
      log(`startup cleanup fail ${String(e)}`)
    }
    if (quitting) return
    if (startFile) startBoot(startFile)
  })
}

// ---------------------------------------------------------------------------
// 单实例：本机回环端口仲裁
//
// 不用 app.requestSingleInstanceLock()：实测在 Electron 45 上，两次启动都会
// 返回 true（锁根本没建立），第二个实例会照常开一扇全屏窗口，两个实例抢同一
// 个缓存目录。改为占端口：listen 成功的是主实例；listen 不上的把文件路径通过
// 端口递过去，然后立刻退出 —— 这一份进程不建窗口、不加载课件。
// ---------------------------------------------------------------------------
const PORT = 47311

const target = findTarget(process.argv)
log(`argv=${JSON.stringify(process.argv)} target=${target}`)

if (!target) {
  // 没有文件就没有程序：不建窗口、不进托盘、不弹提示（技术路线 §3）
  app.quit()
} else {
  startFile = target

  const server = net.createServer((socket) => {
    let buf = ''
    socket.setEncoding('utf8')
    socket.on('data', (d) => {
      buf += d
    })
    socket.on('end', () => {
      socket.destroy()
      const f = buf.trim()
      if (f && /\.hcsp$/i.test(f)) handoff(f)
    })
  })

  server.once('error', (e: NodeJS.ErrnoException) => {
    if (e.code !== 'EADDRINUSE') {
      start()
      return
    }
    log('port busy → hand off, exit')
    const client = net.connect(PORT, '127.0.0.1', () => {
      client.write(target)
      client.end()
    })
    const bye = () => process.exit(0)
    client.on('close', bye)
    client.on('error', bye)
    setTimeout(bye, 800)
  })

  server.listen(PORT, '127.0.0.1', () => start())

  app.on('will-quit', () => server.close())
}
