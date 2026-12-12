export interface ManifestPage {
  id: string
  index: number
  title?: string
  path: string
  steps?: number
  notes?: string
}

export interface Manifest {
  format: string
  specVersion: string
  minPlayer?: string
  pageCount: number
  totalSteps?: number
  stage?: { width: number; height: number }
  nav?: { transitions?: string[]; allowJump?: boolean; loop?: boolean }
  pages: ManifestPage[]
  security?: { allowExternalNetwork?: boolean }
  meta?: { title?: string; createdAt?: string }
}

export type StageName = 'read' | 'verify' | 'extract' | 'mount'

/** 加载窗四段进度：只表达阶段，不表达百分比 */
export const STAGE_PROGRESS: Record<StageName, number> = {
  read: 10,
  verify: 34,
  extract: 68,
  mount: 92,
}

export const STAGE_TEXT: Record<StageName, string> = {
  read: '正在读取',
  verify: '正在校验',
  extract: '正在解压',
  mount: '正在准备第 1 页',
}

export interface OpenResult {
  ok: boolean
  root?: string
  manifest?: Manifest
  error?: { stage: StageName | 'mount'; title: string; detail: string }
}
