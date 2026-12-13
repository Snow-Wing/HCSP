import * as esbuild from 'esbuild'
import { cp, copyFile, mkdir, readFile, rm, writeFile, readdir, stat } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import * as ResEdit from 'resedit'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const dist = path.join(root, 'dist')
const out = path.join(root, 'build', 'app')
const release = process.argv.includes('--release')

const watch = process.argv.includes('--watch')

/** 版本号只有 package.json 一个来源：splash 与安装包都从这里取，避免两处各写一个 */
const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))

await rm(dist, { recursive: true, force: true })
await mkdir(dist, { recursive: true })

/** @type {import('esbuild').BuildOptions} */
const common = {
  bundle: true,
  sourcemap: release ? false : 'inline',
  minify: release,
  logLevel: 'info',
  target: 'node20',
}

const jobs = [
  esbuild.build({
    ...common,
    entryPoints: [path.join(root, 'electron/main.ts')],
    outfile: path.join(dist, 'main.js'),
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
  }),
  esbuild.build({
    ...common,
    entryPoints: [path.join(root, 'electron/preload.ts')],
    outfile: path.join(dist, 'preload.js'),
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
  }),
  esbuild.build({
    ...common,
    entryPoints: [path.join(root, 'electron/splash-preload.ts')],
    outfile: path.join(dist, 'splash-preload.js'),
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
  }),
  esbuild.build({
    ...common,
    entryPoints: [path.join(root, 'renderer/app.ts')],
    outfile: path.join(dist, 'renderer.js'),
    platform: 'browser',
    format: 'iife',
    target: 'chrome120',
  }),
]

await Promise.all(jobs)

// 静态资源
await copyFile(path.join(root, 'renderer/index.html'), path.join(dist, 'index.html'))
await copyFile(path.join(root, 'renderer/styles.css'), path.join(dist, 'styles.css'))
await writeFile(
  path.join(dist, 'splash.html'),
  (await readFile(path.join(root, 'splash/splash.html'), 'utf8')).replaceAll('{{VERSION}}', pkg.version),
)
await copyFile(path.join(root, '../icons/png/app-icon-256.png'), path.join(dist, 'icon.png'))

// 安装包版本号：Inno 读不了 JSON，构建时生成一小段 #define，iss 再 include 它
await writeFile(
  path.join(root, 'installer/_version.iss'),
  `; 自动生成，不要手改（来源 package.json）\n#define AppVersion "${pkg.version}"\n`,
)

/** 只留中文与英文语言包 —— 每个 locale 约 40KB，几十个加起来不难看 */
const KEEP_LOCALES = new Set(['zh-CN.pak', 'en-US.pak', 'zh-TW.pak'])

/**
 * 可裁剪的运行时文件。课件页面只用 HTML / CSS / Canvas2D / WebGL2 与音视频：
 * - WebGPU/Dawn 的着色器编译器（dxcompiler.dll，24.6MB）用不到；
 * - Vulkan / SwiftShader 软件光栅（vk_swiftshader + vulkan-1，6.1MB）用不到，
 *   没有独显的机器会走系统的 D3D11 路径，普通课件不受影响。
 * 刻意保留的：d3dcompiler_47（ANGLE/D3D11 编译 WebGL 着色器要用）、ffmpeg（音视频）。
 */
const PRUNE_RUNTIME = [
  ['dxcompiler.dll', 'WebGPU/Dawn 着色器编译器，课件不使用 WebGPU'],
  ['vk_swiftshader.dll', 'Vulkan 软件光栅兜底，课件不使用 Vulkan'],
  ['vk_swiftshader_icd.json', '同上，SwiftShader 的 Vulkan ICD 描述'],
  ['vulkan-1.dll', 'Vulkan loader，课件不使用 Vulkan'],
]

/** Chromium 的第三方许可全文有 5.5MB，换成精简声明（体积换合规成本，需自行确认） */
const PRUNE_LICENSE = 'LICENSES.chromium.html'
const THIRD_PARTY_NOTICE = `HCSP Player 第三方组件说明
==============================

本程序基于 Electron 构建，内含 Chromium、V8、Node.js 等开源组件。

- Electron — MIT License
  https://github.com/electron/electron/blob/main/LICENSE
- Chromium — BSD 3-Clause License
  https://www.chromium.org/
- Node.js — MIT License
  https://nodejs.org/
- Chromium 全部第三方组件与许可
  https://chromium.googlesource.com/chromium/src/+/main/third_party/

Electron 自身的许可全文随包提供（LICENSE）。
`

async function stageApp() {
  const electronDist = path.join(root, 'node_modules/electron/dist')
  await rm(out, { recursive: true, force: true })
  await mkdir(out, { recursive: true })
  await cp(electronDist, out, { recursive: true, dereference: true })

  // 默认 app 是 Electron 的欢迎程序，必须去掉
  await rm(path.join(out, 'resources/default_app.asar'), { force: true })

  const localesDir = path.join(out, 'locales')
  for (const f of await readdir(localesDir)) {
    if (!KEEP_LOCALES.has(f)) await rm(path.join(localesDir, f), { force: true })
  }

  // 裁掉用不到的运行时文件（见 PRUNE_RUNTIME）
  for (const [file, why] of PRUNE_RUNTIME) {
    const p = path.join(out, file)
    const size = await stat(p).then((s) => s.size).catch(() => 0)
    await rm(p, { force: true })
    if (size) console.log(`prune ${file}  ${(size / 1024 / 1024).toFixed(1)} MB  (${why})`)
  }

  // 5.5MB 的第三方许可全文换成精简声明
  const licensePath = path.join(out, PRUNE_LICENSE)
  const licenseSize = await stat(licensePath).then((s) => s.size).catch(() => 0)
  await rm(licensePath, { force: true })
  await writeFile(path.join(out, 'THIRD-PARTY-NOTICES.txt'), THIRD_PARTY_NOTICE)
  if (licenseSize) console.log(`prune ${PRUNE_LICENSE}  ${(licenseSize / 1024 / 1024).toFixed(1)} MB  (换成 THIRD-PARTY-NOTICES.txt)`)

  const appDir = path.join(out, 'resources', 'app')
  await mkdir(path.join(appDir, 'dist'), { recursive: true })
  await cp(dist, path.join(appDir, 'dist'), { recursive: true })

  await writeFile(
    path.join(appDir, 'package.json'),
    JSON.stringify(
      {
        name: 'hcsp-player',
        productName: 'HCSP Player',
        version: pkg.version,
        main: 'dist/main.js',
      },
      null,
      2,
    ),
  )

  // exe 改名。Electron 允许改名，它按自身路径找 resources
  const exe = path.join(out, 'HCSPPlayer.exe')
  await cp(path.join(out, 'electron.exe'), exe)
  await rm(path.join(out, 'electron.exe'), { force: true })

  // 工作区里的文件带"低完整性"标签，写 exe 元数据的工具常被拒（rcedit 就是因此报
  // Unable to commit changes）。staged 出来的 exe 先提到 Medium 再处理，后面换工具也不踩坑。
  if (process.platform === 'win32') {
    try {
      execFileSync('icacls', [exe, '/setintegritylevel', 'Medium'], { stdio: 'ignore' })
    } catch {
      /* 不在工作区或没有 icacls 时忽略 */
    }
  }

  // 文件图标：资源管理器要看的那个 .ico
  await copyFile(path.join(root, '../icons/file-icon.ico'), path.join(out, 'hcsp-file.ico'))

  // 不刷 exe 图标，任务栏和开始菜单上会是一个 Electron 原子
  await stampExe(exe, pkg.version, path.join(root, '../icons/app-icon.ico'))

  console.log(`\nstaged → ${out}`)
}

/**
 * 写 exe 的版本号、版本字符串与图标。
 *
 * 不用 rcedit：这台机器上 rcedit 的 UpdateResource 会被拦（连 notepad.exe 都报
 * "Unable to commit changes"）。resedit 是纯 JS 的 PE 资源编辑器，直接改字节，稳定。
 */
async function stampExe(exePath, version, iconPath) {
  const exe = ResEdit.NtExecutable.from(await readFile(exePath), { ignoreCert: true })
  const res = ResEdit.NtExecutableResource.from(exe)

  const versions = ResEdit.Resource.VersionInfo.fromEntries(res.entries)
  if (versions.length) {
    const vi = versions[0]
    vi.setFileVersion(version)
    vi.setProductVersion(version)
    const lang = vi.getAllLanguagesForStringValues()[0] || { lang: 1033, codepage: 1200 }
    vi.setStringValues(lang, {
      ProductName: 'HCSP Player',
      FileDescription: 'HCSP 课件播放器',
      CompanyName: 'HCSP',
      LegalCopyright: 'HCSP',
      OriginalFilename: 'HCSPPlayer.exe',
    })
    vi.outputToResourceEntries(res.entries)
  }

  const iconFile = ResEdit.Data.IconFile.from(await readFile(iconPath))
  for (const group of ResEdit.Resource.IconGroupEntry.fromEntries(res.entries)) {
    ResEdit.Resource.IconGroupEntry.replaceIconsForResource(
      res.entries,
      group.id,
      group.lang,
      iconFile.icons.map((i) => i.data),
    )
  }

  res.outputResource(exe)
  await writeFile(exePath, Buffer.from(exe.generate()))
}

if (release) await stageApp()

if (watch) {
  console.log('watching…')
}
