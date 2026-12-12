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
