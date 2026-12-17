# HCSP Player

HCSP 课件格式的桌面播放器。Electron + TypeScript，只读课件、全屏演示、触摸一体机优先。

- 格式规范：`../hcsp-skill/spec/HCSP-SPEC.md`
- 界面规范（层级 / 状态 / 行为）：`../HCSP-播放器-UI规范.md`
- 实现路线（选型 / 难点 / 里程碑）：`../HCSP-播放器-技术路线.md`
- 加载窗设计稿：`../ui/splash.html`

## 现状：控件层与批注已落地（M2–M6 主要部分）

**已经能做的事**：双击 `.hcsp` → 加载窗（四段进度、可取消、失败就地变脸）→ 校验 / 解压 / 缓存 → 无边框全屏 → **底部工具条 6 项（选择 / 笔 / 橡皮 / 放大镜 / 板中板 / 收起）+ 结束放映** → **页面抽屉（左右各一，悬浮卡片，真 iframe 缩略图）** → **笔与橡皮（内存态、按页归属、橡皮为 38×56 方块按覆盖范围块擦、滑动清屏）** → **放大镜（镜像当前最上层：课件页 iframe / 白板 2.0× 矢量重绘，四角可拖、关灯）** → **板中板（独立白板页、深色笔）** → **页内分步（`data-step` 逐步点亮；翻页键先走步，走完才翻页；页面可用 `HCSP.on('step')` 联动媒体）** → 三路翻页 → `Esc` 结束 → 安装包。

**还没做**：双屏 / 多窗口、批注落盘（按设计永不落盘）。

## 跑起来

```bash
npm install
npm run build
npm start -- "C:\path\to\课件.hcsp"
```

两个只在开发时用的环境变量：

| 变量 | 作用 |
|---|---|
| `HCSP_WINDOWED=1` | 窗口化 1280×720，不占满全屏 |
| `HCSP_LOG=<路径>` | 把打开步骤写到文件里 |

> 从某些终端启动时，环境里若有 `ELECTRON_RUN_AS_NODE=1`，Electron 会退化成纯 Node 跑不起来。用 `env -u ELECTRON_RUN_AS_NODE` 去掉。

## 打包

```bash
npm run package      # → build/app/，可直接双击 HCSPPlayer.exe
npm run installer    # → release/HCSP-Player-Setup-x.y.z.exe
```

安装包用 Inno Setup 7 编译：`ISCC.exe installer/hcsp.iss`。

## 目录

```
electron/
  main.ts              单实例仲裁、加载窗、舞台窗、翻页、退出
  preload.ts           contextBridge → window.hcsp（顶层）/ 装页面运行时（子 frame）
  page-runtime.ts      页面主世界的 HCSP 运行时（自包含，序列化后注入）
  splash-preload.ts    加载窗只收一条 splash:stage
  lib/
    sniff.ts           读前 64 字节判魔数
    manifest.ts        manifest 校验 + 版本判定
    unzip.ts           sha256、解压防护、原子落盘
    cache.ts           同目录隐藏缓存（不可写回退 temp）+ 待清理列表 + 非系统物理盘找回
    open.ts            串起整条打开流程
renderer/
  index.html           舞台 iframe + 批注层 + 遮罩 + 控件宿主
  app.ts               状态机（presenting ⇄ pen/eraser/magnifier/board）与装配
  ui.ts                控件层：浮标、抽屉、工具条、结束放映、调色板、滑动清屏
  icons.ts             6 枚工具图标的两态矢量（路径取自设计文件）
  ink.ts               批注引擎：笔画模型、单 canvas 重绘、块擦、橡皮光标；两个挂载点共用
  magnifier.ts         放大镜：镜像源（页面 iframe / 白板克隆）+ 选区 + 关灯
  board.ts             板中板：白板画布 + 白板分页
  styles.css           全部材质与尺寸（唯一视觉真源）
splash/splash.html     加载窗（420×264 那一屏）
shared/types.ts        manifest 类型、阶段文案与进度
installer/hcsp.iss     安装包脚本
```

## 实现顺序

```
sniff → unzip → cache → stage（一个 iframe + 翻页）→ 全屏 →
控件层骨架 → 批注 → 放大镜 → 板中板 → 输入层打磨
```

前两步已经走完。M2 之前不碰控件层——播放器能不能用取决于翻页是否顺，不取决于按钮好不好看。

## 几个已定的实现决定

1. **舞台是自己的渲染页，不是包里的 `index.html`。** iframe 直接挂 `pages/p001.html`；页面里写了 `<base href="../">`，所以 `resource/...` 这类相对路径天然可用，一个字都不用改写。
2. **缓存不是永久缓存**：每次打开解压到 `.hcsp` 同目录的 `.cache_hcsp_<文件名>`（目录不可写/写保护则回退 `%LOCALAPPDATA%\HCSP Player\temp\<cacheId>`），解压前先把路径写入 `%LOCALAPPDATA%\HCSP Player\pending-cleanup.json`。结束放映销毁窗口后重试删除，删不掉或崩溃则留在列表中；下次启动主实例清理，U 盘换盘符时在非系统物理磁盘上按相对路径/前缀找回。旧版 `userData/cache` 下的 64 位 hash 目录首次启动迁移清理。
3. **单实例用本机端口仲裁**（127.0.0.1:47311）。`app.requestSingleInstanceLock()` 在 Electron 45 上实测两次启动都返回 `true`，等于没有锁；端口不会骗人。第二个实例把文件路径通过端口递过去就退出，不建窗口。
4. **翻页笔走主进程 `before-input-event`**，不靠渲染进程监听 —— 焦点在课件 iframe 里时主文档收不到 `keydown`，这是最容易被漏掉的一点。
5. **加载窗等首帧才消失**：渲染进程在 iframe 的 `load` 之后再等两个 `requestAnimationFrame` 才发 `hcsp:first-frame`，主进程收到才淡出加载窗。顺序反了就是先黑一下再出画面。
6. **抽屉是悬浮卡片，不是贴边抽拉面板**：设计 01 基准屏里它是 254×1034、距本侧 62、上下各 23、圆角 9 的卡片，停在浮标右侧 11px。既然与浮标并排不重叠，浮标就一直保持浅色（原来那套深色变体删掉了）。
7. **工具条距底 5px**：规范写 12，设计稿实际是 y=1019（1080−56−5）。收回态柄是"从底边长出来"的，贴底才成立，以设计稿为准。
8. **抽屉底色用设计值 `#12161C` 10% + blur 24**：早期按规范 2.8 的 82% 深色做过一版，与 01 的霜面观感不符，已改回设计值。深色课件上这层会很淡，要加深只改 `--drawer` 一处。
9. **放大镜放的是"最上层"**：板中板开着时镜像源换成白板（克隆白板 DOM + 笔画按 2× 矢量重绘），不是继续镜像课件页——后者等于隔着白板透视到底下的页面。白板没有 iframe 可镜像，用 canvas 位图拉大会糊，所以让批注引擎按倍率重画一遍。
10. **分步是宿主的责任，页面只声明**：`data-step` 只标"这几块按顺序出现"，点亮、按键路由、步数记账全在播放器。翻页笔的 PageDown 与方向键同义，一次一步；步数用尽才翻页。页面若要联动媒体（如按到某步再播视频），写 `HCSP.on('step', n => …)` 即可——运行时在页面自己的脚本之前就装好了。
11. **换页的"延迟置空"必须可取消**：旧帧 300ms 后置空是为了停媒体/定时器，但如果这期间又翻页、同一帧被复用来加载新页，置空会把新页的导航取消，随后 `done()` 会把一帧 `about:blank` 当新页切上去——表现就是翻着翻着整页突然全白。现在每帧的置空定时器记在 `WeakMap` 里，复用前取消，切换前再校验一次 `src`。

## 安装之后

- 装进 `Program Files\HCSP Player`，安装时可改目录；**不创建桌面快捷方式**。
- 开始菜单有 `HCSP Player`，但**点它不会有任何反应** —— 无参数启动直接退出，这是设计，不是装坏了。
- 双击 `.hcsp` 即播；资源管理器里显示为白纸蓝 H 的文件图标。

## 测试包

`../hcsp-skill/examples/dist/分数的初步认识.hcsp`（8 页、31KB、含图片 / SVG / MathML / 互动页）。

## 三条前提

1. **只读**：`.hcsp` 包永不写入，批注只在内存里活，退出即弃
2. **控件是辅助工具**：没有窗口态编辑器、没有云、没有导出
3. **触摸与翻页笔优先**：键盘是兜底，且不为键盘设计专属功能
