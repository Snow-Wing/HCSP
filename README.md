# HCSP — HTML Course Slide Package

**HCSP** —  **H**TML **C**ourse **S**lide **P**ackage ，是一套面向 AI 时代的课件格式与播放生态：把一份课件打包成单个 `.hcsp` 文件（标准 ZIP），由桌面播放器打开、全屏演示、触摸一体机批注。文件后缀 `.hcsp`，MIME 类型 `application/vnd.hcsp+zip`。

> 本仓库是一个 monorepo，包含三个部分：格式与规范、桌面播放器（`packages/player/`）、AI 生成/转换 Skill（`packages/skill/`）。

---

## 目录

- [文件格式（摘要）](#文件格式摘要)
- [播放器](#播放器)
- [AI Skill](#ai-skill)
- [仓库结构](#仓库结构)
- [License](#license)

---

## 文件格式（摘要）

> 完整字段定义与校验规则见 `packages/skill/spec/HCSP-SPEC.md`，此处列播放器与 Skill 共同依赖的骨架。

### 项目四块构成

| 块   | 内容                                   |
| ---- | -------------------------------------- |
| A 格式 | `.hcsp` 容器、`manifest.json`、页面契约、资源规范 |
| B 播放器 | Electron 播放、翻页、批注（覆盖层）       |
| C Skill | 从零生成 / HTML 转换 / PPTX 转换       |
| D 工具链 | pack / validate 等确定性脚本            |

### 容器与魔数

标准 ZIP，首条目 `mimetype`（STORED、无 extra field、文件名固定 8 字节），内容为 24 字节 ASCII `application/vnd.hcsp+zip`，落在偏移 38–61。

嗅探只需读前 64 字节：`PK\x03\x04` → 偏移 30–37 为 `mimetype` → 偏移 38–61 为魔数串。附加冗余校验：该内容为常量，其 CRC32 亦为常量，位于偏移 14–17。

### 包内结构

```
课件.hcsp
├── mimetype          首条目 · STORED · 魔数（文件头）
├── manifest.json     元数据 · 页数/页序/资源清单
├── index.html        主入口（引导壳）
├── pages/            正文 · 一页一文件 p001.html
├── resource/
│   ├── video/  audio/  picture/  font/  lib/
└── thumbnail.png     可选
```

命名强制：全小写、纯 ASCII、kebab-case；禁止中文、空格、大写、`..`、绝对路径、反斜杠。

### manifest.json 关键字段

| 组   | 字段                                       | 规则                          |
| ---- | ------------------------------------------ | ----------------------------- |
| 标识 | `format` / `specVersion` / `minPlayer`     | 恒 `"hcsp"` / `"1.0"` / 版本号 |
| 页   | `pageCount` / `totalSteps` / `pages[]`     | `pageCount === pages.length`，脚本生成 |
| 舞台 | `stage.width` / `height`                   | 固定 `1280 × 720`             |
| 导航 | `nav.transitions` / `allowJump` / `loop`   | 过渡效果白名单                |
| 资源 | `resources[]`                              | `{path, type, bytes, sha256}` 全量清单 |
| 安全 | `security.allowExternalNetwork`            | 默认 `false`                  |
| 元信息 | `meta`                                     | 标题、作者、学科、语言、封面、创建时间 |

### 页面契约

- 每页一份完整独立 HTML，由播放器挂进固定舞台内的 iframe
- 生命周期：`mount → load → ready → enter → step → leave → destroy`
- 必须调用 `HCSP.ready()`；必须在离开时暂停媒体、清理定时器
- 运行时 API 只有四个：`ready()`、`pageIndex`/`stepIndex`、`on(enter|leave|step)`、`go(n)`
- 分步揭示由运行时驱动：页面只标 `data-step="1|2|3"`，不写动画逻辑
- 禁止：自行翻页、页面内滚动/缩放、外网请求、`vw/vh/vmin/vmax`、`eval`、访问 `window.top`

---

## 播放器

使用Electron构建，HCSP格式的专属播放器，是集播放、批注、翻页功能于一身的新型播放器。

### 打开流程

嗅探前 64 字节 → 解析并校验 `manifest.json` → 流式计算包 hash → 每次都解压到 `.hcsp` 同目录的隐藏 `.cache_hcsp_<文件名>/`（防 zip-slip、限条目数与总大小；目录不可写或写保护 U 盘则回退到 `%LOCALAPPDATA%\HCSP Player\temp\<cacheId>/`）→ 结束放映后删除，删不掉或崩溃则记入 `%LOCALAPPDATA%\HCSP Player\pending-cleanup.json`，下次启动清理（U 盘换盘符时在非系统物理磁盘上找回）→ 载入 `index.html` → 按 `pages[]` 挂载第一页。

解压到磁盘而非自定义协议直读 ZIP 的原因：`<video>` 拖动进度条依赖 Range 请求，协议不支持会踩「视频不能快进」；解压后相对路径、ES Module、字体、Worker 全是原生语义。

---

## AI Skill

`packages/skill/` 是一个 AI Skill 包，包含三条工作流，共用同一套规范、红线与校验器：

| 工作流        | 入口文件                    | 一句话前提                              |
| ------------- | --------------------------- | --------------------------------------- |
| A 从零生成    | `workflows/create.md`       | 输入一句需求，输出可播放的 `.hcsp`       |
| B HTML 转换   | `workflows/convert-html.md` | 内容不变，按原顺序，分页重排             |
| C PPTX 转换   | `workflows/convert-pptx.md` | 资源内容提取，矢量内容重绘，分页按原 PPT |

- 统一入口与全局红线：`SKILL.md`
- 格式规范（字段、页面契约、校验规则）：`spec/HCSP-SPEC.md`
- 单一 CLI（`new / manifest / validate / pack / preview / build`）：`scripts/hcsp.py`
- 页面模板库（封面/要点/对比/图示/公式/互动等 9 种）：`templates/`

三条全局红线：**全原生**（位图只承载内容，不承载版式）、**文字逐字不改**、**不让 AI 碰确定性数据**（页数、清单、hash、坐标一律脚本生成）。

---

## 仓库结构

```
HCSP/
├── README.md
│
├── plan/
│   └── HCSP-项目规划方案-v1.1.md   # 格式 / 播放器 / Skill 的完整规划方案
│
├── packages/
│   ├── player/                  # HCSP Player：Electron + TypeScript 桌面播放器
│   └── skill/                   # HCSP Skill：生成 / 转换 Skill 包
└── LICENSE
```

---

## License

代码：Apache-2.0。规范与文档：CC BY 4.0。

---

## 下载

播放器安装包见本仓库的 [Releases](https://github.com/Snow-Wing/HCSP/releases)：`HCSP-Player-Setup-0.1.11.exe`。安装后双击任意 `.hcsp` 即可播放。
