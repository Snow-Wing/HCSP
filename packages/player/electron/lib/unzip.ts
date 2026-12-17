import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import yauzl from 'yauzl'

const LIMITS = {
  entries: 5000,
  totalBytes: 2 * 1024 * 1024 * 1024,
  ratio: 200,
}

/** 流式算整包 sha256。不整包读入内存 —— 200MB 的包不该占 200MB 堆。 */
export function hashFile(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256')
    createReadStream(file, { highWaterMark: 1024 * 1024 })
      .on('data', (c) => h.update(c))
      .on('error', reject)
      .on('end', () => resolve(h.digest('hex')))
  })
}

function unsafeName(name: string): string | null {
  if (name.includes('\\')) return '反斜杠路径'
  if (name.startsWith('/')) return '绝对路径'
  if (name.split('/').some((p) => p === '..' || p === '.')) return '越界路径'
  return null
}

export class ExtractError extends Error {}

/**
 * 解压到 dest。先写 dest.tmp，全部通过后原子 rename ——
 * 半成品目录永远不会被下一次当成缓存命中。
 */
export async function extract(
  file: string,
  dest: string,
  signal?: AbortSignal,
  marker?: { name: string; content: string },
): Promise<void> {
  const tmp = dest + '.tmp'
  await rm(tmp, { recursive: true, force: true })
  await mkdir(tmp, { recursive: true })

  try {
    await new Promise<void>((resolve, reject) => {
      yauzl.open(file, { lazyEntries: true, autoClose: true }, (err, zip) => {
        if (err || !zip) return reject(new ExtractError('文件已损坏，可能是复制或传输时中断了'))

        let count = 0
        let total = 0
        let settled = false

        const fail = (e: Error) => {
          if (settled) return
          settled = true
          try {
            zip.close()
          } catch {
            /* 已经关了 */
          }
          reject(e)
        }

        zip.on('error', (e) => fail(new ExtractError(e.message)))

        zip.on('entry', (entry: yauzl.Entry) => {
          if (settled) return
          if (signal?.aborted) return fail(new ExtractError('已取消'))

          const name = entry.fileName
          if (++count > LIMITS.entries) return fail(new ExtractError('包内文件数量异常'))

          const bad = unsafeName(name)
          if (bad) return fail(new ExtractError(`包内有一个非法路径（${bad}）`))

          // 符号链接：外部属性高 16 位 == S_IFLNK，直接忽略
          const unixMode = (entry.externalFileAttributes >>> 16) & 0xffff
          if ((unixMode & 0xf000) === 0xa000) return zip.readEntry()

          // 目录条目：mkdir 由文件路径推导，不用单独建
          if (name.endsWith('/')) return zip.readEntry()

          total += entry.uncompressedSize
          if (total > LIMITS.totalBytes) return fail(new ExtractError('课件解压后超过 2 GB，已停止'))
          if (entry.compressedSize > 0 && entry.uncompressedSize / entry.compressedSize > LIMITS.ratio) {
            return fail(new ExtractError('包内文件压缩比异常'))
          }

          const target = path.join(tmp, ...name.split('/'))
          const rel = path.relative(tmp, target)
          if (rel.startsWith('..') || path.isAbsolute(rel)) return fail(new ExtractError('包内有一个越界路径'))

          zip.openReadStream(entry, (e2, stream) => {
            if (e2 || !stream) return fail(new ExtractError('文件已损坏，可能是复制或传输时中断了'))
            mkdir(path.dirname(target), { recursive: true })
              .then(() => {
                const ws = createWriteStream(target)
                stream.on('error', (e) => fail(new ExtractError(e.message)))
                ws.on('error', (e) => fail(e))
                ws.on('close', () => {
                  if (!settled) zip.readEntry()
                })
                stream.pipe(ws)
              })
              .catch((e) => fail(e))
          })
        })

        zip.on('end', () => {
          if (settled) return
          settled = true
          resolve()
        })

        zip.readEntry()
      })
    })

    if (signal?.aborted) throw new ExtractError('已取消')
    if (marker) await writeFile(path.join(tmp, marker.name), marker.content, 'utf8')
    await rm(dest, { recursive: true, force: true })
    await rename(tmp, dest)
  } catch (e) {
    await rm(tmp, { recursive: true, force: true })
    throw e
  }
}

/** 解压出来的东西是不是一个完整课件：有 manifest，且至少一页 p###.html */
export async function assertPackageShape(dir: string): Promise<void> {
  const mf = path.join(dir, 'manifest.json')
  try {
    const st = await stat(mf)
    if (!st.isFile()) throw new Error()
  } catch {
    throw new ExtractError('包里没有 manifest.json，不是完整的课件')
  }
  try {
    const list = await readdir(path.join(dir, 'pages'))
    if (!list.some((f) => /^p\d{3,}\.html$/.test(f))) throw new Error()
  } catch {
    throw new ExtractError('包里没有任何一页正文')
  }
}
