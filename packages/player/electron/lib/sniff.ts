import { open } from 'node:fs/promises'

export const HCSP_MAGIC = 'application/vnd.hcsp+zip'

/**
 * 只读前 64 字节判断"这是不是一个 HCSP 包"。
 * 不解析整个 ZIP —— 嗅探要能在 1ms 内否掉一个 200MB 的假文件。
 */
export async function sniff(file: string): Promise<{ ok: boolean; reason?: string }> {
  let fh
  try {
    fh = await open(file, 'r')
  } catch {
    return { ok: false, reason: '读不到这个文件' }
  }
  try {
    const buf = Buffer.alloc(64)
    const { bytesRead } = await fh.read(buf, 0, 64, 0)
    if (bytesRead < 62) return { ok: false, reason: '文件类型对不上，或者它被其他程序改写过' }
    if (buf.subarray(0, 4).toString('latin1') !== 'PK\x03\x04') {
      return { ok: false, reason: '文件类型对不上，或者它被其他程序改写过' }
    }
    if (buf.subarray(30, 38).toString('latin1') !== 'mimetype') {
      return { ok: false, reason: '文件类型对不上，或者它被其他程序改写过' }
    }
    if (buf.subarray(38, 62).toString('latin1') !== HCSP_MAGIC) {
      return { ok: false, reason: '文件类型对不上，或者它被其他程序改写过' }
    }
    return { ok: true }
  } finally {
    await fh.close()
  }
}
