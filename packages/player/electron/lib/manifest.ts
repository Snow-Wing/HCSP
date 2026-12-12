import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { Manifest } from '../../shared/types'

export class ManifestError extends Error {
  constructor(
    message: string,
    public detail: string,
  ) {
    super(message)
  }
}

const bad = (detail: string) => new ManifestError('这不是一个完整的课件', detail)

/** 读 manifest。只校验播放器真的会用到的那几项 —— 全量校验是 skill 里 validate 的活。 */
export async function readManifest(root: string): Promise<Manifest> {
  let raw: string
  try {
    raw = await readFile(path.join(root, 'manifest.json'), 'utf8')
  } catch {
    throw bad('包里没有 manifest.json，不是完整的课件')
  }

  let m: Manifest
  try {
    m = JSON.parse(raw) as Manifest
  } catch {
    throw bad('manifest.json 不是合法的 JSON，包可能被改坏了')
  }

  if (m.format !== 'hcsp') throw bad('manifest.json 里没有 HCSP 标记')
  if (!Array.isArray(m.pages) || m.pages.length === 0) throw bad('manifest.json 里没有任何一页')
  if (typeof m.pageCount !== 'number' || m.pageCount !== m.pages.length) {
    throw bad('页数与页面清单对不上，包可能被改坏了')
  }

  const major = String(m.specVersion || '').split('.')[0]
  if (major !== '1') {
    throw new ManifestError('这个课件打不开', `它需要更新版本的播放器（课件格式 v${m.specVersion || '未知'}）`)
  }

  for (const [i, p] of m.pages.entries()) {
    if (!p || typeof p.path !== 'string' || !p.path.startsWith('pages/')) {
      throw bad(`第 ${i + 1} 页的路径不合法`)
    }
    if (p.index !== i + 1) throw bad(`第 ${i + 1} 页的序号不连续`)
  }

  return m
}
