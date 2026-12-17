import { app } from 'electron'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

/** 缓存目录里的归属标记；没有它或不是本程序的，一律不碰。 */
export const CACHE_OWNER_FILE = '.hcsp-cache.json'
const APP_TAG = 'hcsp-player'
const STATE_VERSION = 1
const REMOVE_ATTEMPTS = 5
const REMOVE_DELAY_MS = 180
const SCAN_BUDGET_MS = 8000
const SCAN_MAX_DIRS = 60000

const execFileAsync = promisify(execFile)
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const sessionCacheIds = new Set<string>()

export interface CacheEntry {
  cacheDir: string
  tmpDir: string
  cacheId: string
  source: string
  sourceRelativePath: string
  cacheRelativePath: string
  kind: 'adjacent' | 'temp'
  createdAt: string
  fileHash: string
}

interface CacheState {
  version: number
  entries: CacheEntry[]
}

interface OwnerMarker {
  app?: string
  cacheId?: string
  source?: string
  createdAt?: string
}

interface VolumeInfo {
  root: string
  letter: string
  disk: number
  driveType: number
  size: number
}

function localDataBase(): string {
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) return process.env.LOCALAPPDATA
  return app.getPath('temp')
}

/** 本程序自己的本地数据目录；不用 Roaming，避免把临时缓存放进漫游配置。 */
function appLocalDir(): string {
  return path.join(localDataBase(), app.getName())
}

function tempCacheRoot(): string {
  return path.join(appLocalDir(), 'temp')
}

/** 待清理列表放 LocalAppData，不放系统 Temp，避免被系统“磁盘清理”先删掉。 */
function stateFile(): string {
  return path.join(appLocalDir(), 'pending-cleanup.json')
}

/** 旧版永久缓存：userData/cache/<整包 sha256>（Windows 上就是 Chromium 的 Cache 目录）。 */
function legacyCacheDir(): string {
  return path.join(app.getPath('userData'), 'cache')
}

function relativeToVolume(p: string): string {
  return path.relative(path.parse(p).root, p)
}

export function cacheOwnerMarker(entry: CacheEntry): string {
  return JSON.stringify({
    app: APP_TAG,
    cacheId: entry.cacheId,
    source: entry.source,
    createdAt: entry.createdAt,
  })
}

async function exists(p: string): Promise<boolean> {
  try {
    await stat(p)
    return true
  } catch {
    return false
  }
}

async function fileExists(p: string): Promise<boolean> {
  try {
    const st = await stat(p)
    return st.isFile()
  } catch {
    return false
  }
}

async function removeWithRetry(p: string): Promise<boolean> {
  for (let i = 0; i < REMOVE_ATTEMPTS; i++) {
    try {
      await rm(p, { recursive: true, force: true })
      return true
    } catch {
      if (!(await exists(p))) return true
      if (i < REMOVE_ATTEMPTS - 1) await sleep(REMOVE_DELAY_MS + i * 120)
    }
  }
  return !(await exists(p))
}

async function readOwner(root: string): Promise<OwnerMarker | null> {
  try {
    const raw = await readFile(path.join(root, CACHE_OWNER_FILE), 'utf8')
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? (parsed as OwnerMarker) : null
  } catch {
    return null
  }
}

export async function markCacheHidden(root: string): Promise<void> {
  if (process.platform !== 'win32') return
  try {
    // Windows 上点前缀不隐藏，必须显式设置 Hidden 属性。
    const systemRoot = process.env.SystemRoot || 'C:\\Windows'
    await execFileAsync(path.join(systemRoot, 'System32', 'attrib.exe'), ['+h', root])
  } catch {
    /* 隐藏只是视觉效果，设置失败不应影响播放 */
  }
}

function isCacheEntry(value: unknown): value is CacheEntry {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  return (
    typeof v.cacheDir === 'string' &&
    typeof v.tmpDir === 'string' &&
    typeof v.cacheId === 'string' &&
    typeof v.source === 'string' &&
    typeof v.sourceRelativePath === 'string' &&
    typeof v.cacheRelativePath === 'string' &&
    (v.kind === 'adjacent' || v.kind === 'temp') &&
    typeof v.createdAt === 'string' &&
    typeof v.fileHash === 'string'
  )
}

async function readState(): Promise<CacheState> {
  try {
    const raw = await readFile(stateFile(), 'utf8')
    const parsed = JSON.parse(raw) as { entries?: unknown }
    if (Array.isArray(parsed.entries)) {
      return { version: STATE_VERSION, entries: parsed.entries.filter(isCacheEntry) }
    }
  } catch {
    /* 没有或损坏的列表当作空 */
  }
  return { version: STATE_VERSION, entries: [] }
}

async function writeState(state: CacheState): Promise<void> {
  const file = stateFile()
  await mkdir(path.dirname(file), { recursive: true })
  if (state.entries.length === 0) {
    await rm(file, { force: true })
    return
  }
  const tmp = `${file}.tmp`
  await writeFile(
    tmp,
    JSON.stringify({ version: STATE_VERSION, entries: state.entries }, null, 2),
    'utf8',
  )
  await rename(tmp, file)
}

let stateQueue: Promise<unknown> = Promise.resolve()

function stateTask<T>(task: () => Promise<T>): Promise<T> {
  const run = stateQueue.then(task, task)
  stateQueue = run.then(
    () => undefined,
    () => undefined,
  )
  return run
}

async function addEntry(entry: CacheEntry): Promise<void> {
  await stateTask(async () => {
    const state = await readState()
    if (!state.entries.some((item) => item.cacheId === entry.cacheId)) state.entries.push(entry)
    await writeState(state)
  })
}

async function dropEntry(cacheId: string): Promise<void> {
  await stateTask(async () => {
    const state = await readState()
    const entries = state.entries.filter((item) => item.cacheId !== cacheId)
    if (entries.length !== state.entries.length) {
      await writeState({ version: STATE_VERSION, entries })
    }
  })
}

async function snapshotEntries(): Promise<CacheEntry[]> {
  return stateTask(async () => (await readState()).entries)
}

function isUnderTempRoot(cacheDir: string): boolean {
  const rel = path.relative(tempCacheRoot(), cacheDir)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
}

function isValidEntry(entry: CacheEntry): boolean {
  if (!path.isAbsolute(entry.cacheDir) || !path.isAbsolute(entry.tmpDir) || !path.isAbsolute(entry.source)) {
    return false
  }
  if (entry.tmpDir !== `${entry.cacheDir}.tmp`) return false
  if (entry.kind === 'adjacent') {
    return entry.cacheDir === path.join(path.dirname(entry.source), `.cache_hcsp_${path.basename(entry.source)}`)
  }
  if (entry.kind === 'temp') {
    return isUnderTempRoot(entry.cacheDir) && path.basename(entry.cacheDir) === entry.cacheId
  }
  return false
}

type CleanupResult = 'done' | 'keep' | 'absent' | 'drop'

/**
 * 清理一个已知缓存条目。
 * 只删“有归属标记且 cacheId 匹配”的缓存目录；同目录遇到不属于本程序的目录不删。
 */
async function cleanupEntry(entry: CacheEntry): Promise<CleanupResult> {
  if (!isValidEntry(entry)) return 'drop'

  const cacheExists = await exists(entry.cacheDir)
  const tmpExists = await exists(entry.tmpDir)
  if (!cacheExists && !tmpExists) return 'absent'

  if (cacheExists) {
    try {
      const st = await stat(entry.cacheDir)
      if (!st.isDirectory()) return 'drop'
    } catch {
      return 'keep'
    }
    const owner = await readOwner(entry.cacheDir)
    if (!owner || owner.app !== APP_TAG || owner.cacheId !== entry.cacheId) return 'drop'
  }

  const rootOk = await removeWithRetry(entry.cacheDir)
  const tmpOk = await removeWithRetry(entry.tmpDir)
  return rootOk && tmpOk ? 'done' : 'keep'
}

async function tryPreferredRoot(root: string): Promise<boolean> {
  try {
    const existing = await stat(root).catch(() => null)
    if (existing) {
      if (!existing.isDirectory()) return false
      const owner = await readOwner(root)
      if (!owner || owner.app !== APP_TAG) return false
      if (!(await removeWithRetry(root)) || !(await removeWithRetry(`${root}.tmp`))) return false
    }

    // 先探测目录是否可写；只读目录、写保护 U 盘、无权限共享目录都在这里失败。
    const probe = `${root}.tmp`
    await mkdir(probe, { recursive: false })
    await rm(probe, { recursive: true, force: true })
    return true
  } catch {
    return false
  }
}

async function makeTempCacheRoot(cacheId: string): Promise<string> {
  const dir = tempCacheRoot()
  await mkdir(dir, { recursive: true })
  return path.join(dir, cacheId)
}

/**
 * 为本次打开准备一个全新的解压目录：
 *  1) 优先 .hcsp 同目录 `.cache_hcsp_<文件名>`（可写 U 盘也用它）；
 *  2) 同目录不可写、写保护、同名目录不属于本程序时，回退到 LocalAppData temp。
 * 条目在解压前写入待清理列表：即使进程被强杀，下次启动也能找到。
 */
export async function beginCache(file: string, hash: string): Promise<CacheEntry> {
  const source = path.resolve(file)
  const cacheId = randomUUID()
  const createdAt = new Date().toISOString()
  const preferred = path.join(path.dirname(source), `.cache_hcsp_${path.basename(source)}`)

  let cacheDir: string
  let kind: CacheEntry['kind'] = 'adjacent'
  if (await tryPreferredRoot(preferred)) {
    cacheDir = preferred
  } else {
    kind = 'temp'
    cacheDir = await makeTempCacheRoot(cacheId)
  }
  const entry: CacheEntry = {
    cacheDir,
    tmpDir: `${cacheDir}.tmp`,
    cacheId,
    source,
    sourceRelativePath: relativeToVolume(source),
    cacheRelativePath: kind === 'adjacent' ? relativeToVolume(cacheDir) : '',
    kind,
    createdAt,
    fileHash: hash,
  }
  await addEntry(entry)
  sessionCacheIds.add(entry.cacheId)
  return entry
}

/** 本次打开失败（解压失败、manifest 不合法、取消）时回收。 */
export async function abortCache(entry: CacheEntry): Promise<void> {
  const result = await cleanupEntry(entry)
  if (result !== 'keep') {
    await dropEntry(entry.cacheId)
    sessionCacheIds.delete(entry.cacheId)
  }
}

/**
 * 结束放映/切换文件时清理本次进程创建的缓存。
 * 只处理本次打开产生的条目，不碰上次崩溃留下、还在等待外部盘的记录。
 */
export async function cleanupCurrentCaches(): Promise<void> {
  const entries = await snapshotEntries()
  for (const entry of entries) {
    if (!sessionCacheIds.has(entry.cacheId)) continue
    const result = await cleanupEntry(entry)
    if (result !== 'keep') await dropEntry(entry.cacheId)
  }
  sessionCacheIds.clear()
}

/**
 * 启动清理：先处理旧版永久缓存；再清理待清理列表中的条目。
 * 原路径在就直接删；不存在时尝试在非系统物理磁盘上按相对路径/前缀找回；
 * 找不到就保留，等待下次；没有待清理条目时不扫描磁盘。
 */
export async function cleanupOnStartup(): Promise<void> {
  try {
    await cleanupLegacyCaches()
  } catch {
    /* 旧缓存清理失败不影响打开 */
  }

  const entries = await snapshotEntries()
  const unresolved: CacheEntry[] = []
  for (const entry of entries) {
    const result = await cleanupEntry(entry)
    if (result === 'done' || result === 'drop') {
      await dropEntry(entry.cacheId)
      continue
    }
    if (result === 'absent') {
      if (entry.kind === 'temp' || (await fileExists(entry.source))) {
        await dropEntry(entry.cacheId)
        continue
      }
      unresolved.push(entry)
      continue
    }
    /* keep：目录还在但删不掉，保留记录，下次再试 */
  }

  if (unresolved.length === 0) return
  await resolveAcrossVolumes(unresolved)
}

async function resolveAcrossVolumes(entries: CacheEntry[]): Promise<void> {
  const targets = new Map(entries.map((entry) => [entry.cacheId, entry]))
  const volumes = await getCandidateVolumes()
  if (volumes.length === 0) return

  // 优先用记录的卷内相对路径，避免递归扫描大容量移动硬盘。
  for (const volume of volumes) {
    for (const entry of [...targets.values()]) {
      if (entry.kind !== 'adjacent' || !entry.cacheRelativePath) continue
      const target = path.join(volume.root, entry.cacheRelativePath)
      if (await removeIfOwned(target, entry.cacheId)) {
        await dropEntry(entry.cacheId)
        targets.delete(entry.cacheId)
      }
    }
  }
  if (targets.size === 0) return

  const deadline = Date.now() + SCAN_BUDGET_MS
  let dirs = 0
  for (const volume of volumes) {
    if (targets.size === 0 || Date.now() > deadline || dirs > SCAN_MAX_DIRS) break
    dirs = await scanVolumeForCaches(volume.root, targets, deadline, dirs)
  }
}

async function removeIfOwned(cacheDir: string, cacheId: string): Promise<boolean> {
  try {
    const st = await stat(cacheDir)
    if (!st.isDirectory()) return false
  } catch {
    return false
  }
  const owner = await readOwner(cacheDir)
  if (!owner || owner.app !== APP_TAG || owner.cacheId !== cacheId) return false
  const ok = (await removeWithRetry(cacheDir)) && (await removeWithRetry(`${cacheDir}.tmp`))
  if (ok) await dropEntry(cacheId)
  return ok
}

async function scanVolumeForCaches(
  root: string,
  targets: Map<string, CacheEntry>,
  deadline: number,
  dirs: number,
): Promise<number> {
  const stack = [root]
  while (stack.length > 0) {
    if (targets.size === 0 || Date.now() > deadline || dirs > SCAN_MAX_DIRS) break
    const dir = stack.pop() as string
    let items
    try {
      items = await readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    dirs += 1
    for (const item of items) {
      if (!item.isDirectory() || item.isSymbolicLink()) continue
      const full = path.join(dir, item.name)
      if (item.name.startsWith('.cache_hcsp_')) {
        const owner = await readOwner(full)
        if (owner && owner.app === APP_TAG && owner.cacheId && targets.has(owner.cacheId)) {
          if (await removeIfOwned(full, owner.cacheId)) targets.delete(owner.cacheId)
        }
        continue
      }
      if (item.name === '$RECYCLE.BIN' || item.name === 'System Volume Information') continue
      stack.push(full)
    }
  }
  return dirs
}

function powershellPath(): string {
  const root = process.env.SystemRoot || 'C:\\Windows'
  return path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}

/**
 * 枚举“非系统物理磁盘”上的卷（排除系统盘所在物理盘的所有分区）。
 * 用 WMI 映射逻辑盘→物理盘，不需要管理员权限；失败时返回空数组，调用方跳过扫描。
 */
async function getCandidateVolumes(): Promise<VolumeInfo[]> {
  if (process.platform !== 'win32') return []
  const script = [
    "$ProgressPreference='SilentlyContinue'",
    "$ErrorActionPreference='Stop'",
    '$map=@{}',
    "Get-CimInstance Win32_LogicalDiskToPartition | ForEach-Object { if($_.Dependent -and $_.Antecedent -and $_.Antecedent.DeviceID -match 'Disk #(\\d+)'){ $map[$_.Dependent.DeviceID] = [int]$Matches[1] } }",
    '$sys = $env:SystemDrive',
    '$sysDisk = $map[$sys]',
    '$out = @()',
    'foreach($ld in Get-CimInstance Win32_LogicalDisk){',
    '  if($ld.DriveType -ne 2 -and $ld.DriveType -ne 3){ continue }',
    '  if(-not $ld.Size -or $ld.Size -le 0){ continue }',
    '  $disk = $map[$ld.DeviceID]',
    '  if($null -eq $disk){ continue }',
    '  if($null -eq $sysDisk -or $disk -eq $sysDisk){ continue }',
    '  $out += [pscustomobject]@{ root = ($ld.DeviceID + \'\\\'); letter = $ld.DeviceID.TrimEnd(\':\'); disk = [int]$disk; driveType = [int]$ld.DriveType; size = [int64]$ld.Size }',
    '}',
    'ConvertTo-Json -InputObject @($out) -Compress',
  ].join('\n')
  try {
    const encoded = Buffer.from(script, 'utf16le').toString('base64')
    const { stdout } = await execFileAsync(
      powershellPath(),
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { windowsHide: true, timeout: 8000 },
    )
    const text = String(stdout).replace(/^\uFEFF/, '').trim()
    if (!text) return []
    const parsed: unknown = JSON.parse(text)
    const list = Array.isArray(parsed) ? parsed : [parsed]
    return list
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map((item) => ({
        root: String(item.root || ''),
        letter: String(item.letter || ''),
        disk: Number(item.disk),
        driveType: Number(item.driveType),
        size: Number(item.size),
      }))
      .filter((item) => item.root && Number.isFinite(item.disk) && (item.driveType === 2 || item.driveType === 3))
  } catch {
    return []
  }
}

/** 一次性清理旧版本留在 userData/cache 下的永久缓存；只认 64 位 hash + hcsp manifest，不碰 Chromium 的 Cache_Data。 */
export async function cleanupLegacyCaches(): Promise<void> {
  const dir = legacyCacheDir()
  let names: string[]
  try {
    names = await readdir(dir)
  } catch {
    return
  }
  for (const name of names) {
    if (!/^[0-9a-f]{64}(?:\.tmp)?$/.test(name)) continue
    const target = path.join(dir, name)
    if (name.endsWith('.tmp')) {
      await removeWithRetry(target)
      continue
    }
    try {
      const raw = await readFile(path.join(target, 'manifest.json'), 'utf8')
      const parsed = JSON.parse(raw) as { format?: string }
      if (parsed.format === 'hcsp') await removeWithRetry(target)
    } catch {
      /* 不是旧版解压缓存，保持原样 */
    }
  }
}
