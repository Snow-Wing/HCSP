import type { OpenResult, StageName } from '../../shared/types'
import { cacheDir, ensureCacheParent, findCached } from './cache'
import { ManifestError, readManifest } from './manifest'
import { sniff } from './sniff'
import { assertPackageShape, ExtractError, extract, hashFile } from './unzip'

export interface OpenOptions {
  onStage: (stage: StageName) => void
  signal?: AbortSignal
}

/**
 * 打开一个 .hcsp：嗅探 → 校验 → 命中缓存或解压 → 读 manifest。
 * 每一步都先报阶段再干活 —— 加载窗的文字必须是"正在做什么"，不是"刚做完什么"。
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

  let root = await findCached(hash)
  if (!root) {
    opts.onStage('extract')
    await ensureCacheParent()
    try {
      await extract(file, cacheDir(hash), opts.signal)
      await assertPackageShape(cacheDir(hash))
      root = cacheDir(hash)
    } catch (e) {
      if (opts.signal?.aborted) return cancelled()
      const msg = e instanceof ExtractError ? e.message : '解压失败，磁盘可能已满'
      return { ok: false, error: { stage: 'extract', title: '这个课件打不开', detail: msg } }
    }
  }

  try {
    const manifest = await readManifest(root)
    return { ok: true, root, manifest }
  } catch (e) {
    if (e instanceof ManifestError) {
      return { ok: false, error: { stage: 'verify', title: e.message, detail: e.detail } }
    }
    return { ok: false, error: { stage: 'verify', title: '这个课件打不开', detail: '包内容读取失败' } }
  }
}

function cancelled(): OpenResult {
  return { ok: false, error: { stage: 'read', title: '已取消', detail: '' } }
}
