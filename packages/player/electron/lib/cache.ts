import { app } from 'electron'
import { mkdir, stat } from 'node:fs/promises'
import path from 'node:path'

/** 解压缓存：userData/cache/<整包 sha256> */
export function cacheDir(hash: string): string {
  return path.join(app.getPath('userData'), 'cache', hash)
}

/** 命中要求目录存在且有 manifest.json —— 只有原子 rename 过的目录才会长这样 */
export async function findCached(hash: string): Promise<string | null> {
  const dir = cacheDir(hash)
  try {
    const st = await stat(path.join(dir, 'manifest.json'))
    return st.isFile() ? dir : null
  } catch {
    return null
  }
}

export async function ensureCacheParent(): Promise<void> {
  await mkdir(path.join(app.getPath('userData'), 'cache'), { recursive: true })
}
