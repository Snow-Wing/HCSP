import type { OpenResult, StageName } from '../../shared/types'
import {
  abortCache,
  beginCache,
  cacheOwnerMarker,
  CACHE_OWNER_FILE,
  markCacheHidden,
  type CacheEntry,
} from './cache'
import { ManifestError, readManifest } from './manifest'
import { sniff } from './sniff'
import { assertPackageShape, ExtractError, extract, hashFile } from './unzip'

export interface OpenOptions {
  onStage: (stage: StageName) => void
  signal?: AbortSignal
}

/**
 * 打开一个 .hcsp：嗅探 → 校验 → 准备本次解压目录 → 解压 → 读 manifest。
 * 每次解压到同目录隐藏缓存（不可写时回退 LocalAppData temp），结束放映由主进程删除。
 */
export async function openPackage(file: string, opts: OpenOptions): Promise<OpenResult> {
  opts.onStage('read')
  const sn = await sniff(file)
  if (!sn.ok) {
    return {
      ok: false,
      error: {
        stage: 'read',
        title: '这不是一个 HCSP 课件',
        detail: sn.reason || '文件类型对不上，或者它被其他程序改写过',
      },
    }
  }

  opts.onStage('verify')
  let hash: string
  try {
    hash = await hashFile(file)
  } catch {
    return { ok: false, error: { stage: 'verify', title: '这个课件打不开', detail: '文件读不完，可能正在被其他程序占用' } }
  }
  if (opts.signal?.aborted) return cancelled()

  let entry: CacheEntry | null = null
  try {
    entry = await beginCache(file, hash)
  } catch {
    return {
      ok: false,
      error: {
        stage: 'extract',
        title: '这个课件打不开',
        detail: '无法准备解压目录，磁盘可能已满或没有写权限',
      },
    }
  }
  if (!entry) {
    return { ok: false, error: { stage: 'extract', title: '这个课件打不开', detail: '无法准备解压目录' } }
  }
  const cache = entry

  opts.onStage('extract')
  try {
    await extract(file, cache.cacheDir, opts.signal, {
      name: CACHE_OWNER_FILE,
      content: cacheOwnerMarker(cache),
    })
    await assertPackageShape(cache.cacheDir)
    await markCacheHidden(cache.cacheDir)
  } catch (e) {
    await abortCache(cache)
    if (opts.signal?.aborted) return cancelled()
    const msg = e instanceof ExtractError ? e.message : '解压失败，磁盘可能已满'
    return { ok: false, error: { stage: 'extract', title: '这个课件打不开', detail: msg } }
  }

  try {
    const manifest = await readManifest(cache.cacheDir)
    return { ok: true, root: cache.cacheDir, manifest }
  } catch (e) {
    await abortCache(cache)
    if (e instanceof ManifestError) {
      return { ok: false, error: { stage: 'verify', title: e.message, detail: e.detail } }
    }
    return { ok: false, error: { stage: 'verify', title: '这个课件打不开', detail: '包内容读取失败' } }
  }
}

function cancelled(): OpenResult {
  return { ok: false, error: { stage: 'read', title: '已取消', detail: '' } }
}
