// 调 Inno Setup 编译安装包。build.mjs --release 已生成 build/app 与 installer/_version.iss。
// 版本号不在这里决定：唯一来源是 package.json，经 build.mjs 写进 _version.iss。
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))

if (!existsSync(path.join(root, 'build', 'app', 'HCSPPlayer.exe'))) {
  console.error('缺少 build/app：先跑 node scripts/build.mjs --release')
  process.exit(1)
}
if (!existsSync(path.join(root, 'installer', '_version.iss'))) {
  console.error('缺少 installer/_version.iss：先跑 node scripts/build.mjs --release')
  process.exit(1)
}

/** Inno 装哪儿都有可能，按常见位置找一遍，再退回 PATH */
const candidates = [
  path.join(process.env.ProgramFiles || '', 'Inno Setup 7', 'ISCC.exe'),
  path.join(process.env['ProgramFiles(x86)'] || '', 'Inno Setup 7', 'ISCC.exe'),
  path.join(process.env.ProgramFiles || '', 'Inno Setup 6', 'ISCC.exe'),
  path.join(process.env['ProgramFiles(x86)'] || '', 'Inno Setup 6', 'ISCC.exe'),
  path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Inno Setup 7', 'ISCC.exe'),
  path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Inno Setup 6', 'ISCC.exe'),
]

const iscc = candidates.find((p) => p && existsSync(p)) || 'ISCC.exe'

console.log(`版本 ${pkg.version} → 用 ${iscc} 编译`)

// cwd 必须是 installer：iss 里的 #include 与相对 Source 路径都相对它解析
const r = spawnSync(iscc, ['hcsp.iss'], {
  cwd: path.join(root, 'installer'),
  stdio: 'inherit',
})

if (r.error) {
  console.error('\n没找到 Inno Setup（ISCC.exe）。装一个 6 或 7 都行，或把它加进 PATH。')
  process.exit(1)
}
process.exit(r.status ?? 1)
