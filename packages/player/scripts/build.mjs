import * as esbuild from 'esbuild'
import { cp, copyFile, mkdir, readFile, rm, writeFile, readdir } from 'node:fs/promises'
import { rcedit } from 'rcedit'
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

  // 文件图标：资源管理器要看的那个 .ico
  await copyFile(path.join(root, '../icons/file-icon.ico'), path.join(out, 'hcsp-file.ico'))

  // 不刷 exe 图标，任务栏和开始菜单上会是一个 Electron 原子
  await rcedit(exe, {
    icon: path.join(root, '../icons/app-icon.ico'),
    'file-version': pkg.version,
    'product-version': pkg.version,
    'version-string': {
      ProductName: 'HCSP Player',
      FileDescription: 'HCSP 课件播放器',
      CompanyName: 'HCSP',
      LegalCopyright: 'HCSP',
      OriginalFilename: 'HCSPPlayer.exe',
    },
  })

  console.log(`\nstaged → ${out}`)
}

if (release) await stageApp()

if (watch) {
  console.log('watching…')
}
