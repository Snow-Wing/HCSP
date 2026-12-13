---
name: hcsp
description: 生成或转换 HCSP 课件（.hcsp 包 + 可双击打开的预览文件夹）。三种入口——从零创作、把 HTML 网页归档成分页课件、把 PPTX 全原生转成课件。用于"做一份课件 / 把这个网页变成能翻页的课件 / 把 PPT 转成课件 / 生成 .hcsp"这类请求。
---

# HCSP 课件生成

## 这是什么

HCSP 是一种**单文件课件格式**：一个 `.hcsp` 包（本质 ZIP），里面是 `index.html` + `pages/*.html` + `resource/`，由 HCSP Player 全屏播放。

你的职责不是"写一堆网页"，而是**按规范产出可播放的课件，并让确定性数据全部由脚本算**。

## 三条全局红线（违反任何一条，产物即废）

| 红线 | 含义 | 检验方式 |
|---|---|---|
| **全原生** | 位图只能承载内容（照片、插画、OLE 渲染图），**不得承载版式**（整页截图、区域版式图） | 人眼过一遍预览 |
| **文字逐字不改** | 不改写、不润色、不概括、不补标点、不换同义词。转换是搬运不是创作 | 与源逐字比对，误差必须为 0 |
| **不碰确定性数据** | `manifest.json`、`pageCount`、`resources[]`、坐标换算——**一律脚本产出，你只读不算** | 你从没手写过这些字段 |

第三条最容易犯。你要时刻记住：**你只写 `pages/*.html`、`resource/` 和 `hcsp.config.json`。**

## 路由：先判断在哪条路上

| 用户给你什么 | 走哪个工作流 | 读哪份细则 |
|---|---|---|
| 一个主题 / 一句需求 | **A 从零生成** | `workflows/create.md` |
| 一个本地 HTML 文件或网址 | **B HTML 转换** | `workflows/convert-html.md` |
| 一个 `.pptx` 文件 | **C PPTX 转换** | `workflows/convert-pptx.md` |

三条路的前提完全不同，不要混：

| 工作流 | 一句话前提 | 页数由谁定 | 内容 |
|---|---|---|---|
| A 从零生成 | 按需求创作 | 我们（大纲决定） | 新增 |
| B HTML 转换 | **内容不变，按原顺序，分页重排** | 我们（重排），页数可变 | 不增不减 |
| C PPTX 转换 | **资源内容提取，矢量内容重绘，分页按原 PPT** | 原件（1:1），页数不变 | 不增不减 |

## 工具链：一个 CLI，六个子命令

```bash
python scripts/hcsp.py new      --title "标题" --subject "数学" --pages cover,bullets,summary --out src
python scripts/hcsp.py manifest src              # 打印算出的 manifest（--write 写回）
python scripts/hcsp.py validate src              # 校验，error 阻断
python scripts/hcsp.py pack     src --out dist/课件.hcsp
python scripts/hcsp.py preview  src --out dist/课件
python scripts/hcsp.py build    src --out dist   # preview + pack 一次出齐
```

**顺序是死的**：`new` → 写页面 → `validate`（修到 0 error）→ `build`。不要跳过 validate 直接 pack。

`pack` 与 `preview` 各自从同一份 `src/` 出发，**互不依赖、可任意顺序**。它们都不会改写你的页面。

## 双输出：每次都是两件东西

```
dist/
├── 课件名.hcsp                 ← 给播放器
└── 课件名/                      ← 给人看，也能给 agent 看
    ├── preview.html            ← 双击即可看：多页纵向平铺、上下滚动连续浏览（对齐手机微信打开 PPT 的长图效果），无需服务器
    ├── manifest.json
    ├── resource/               ← 原样，路径不改
    └── thumbnail.png（可选）
```

**为什么预览必须是一个文件夹而不是一个孤立 HTML**：`preview.html` 里的资源全是相对路径（`resource/picture/x.png`），只有和 `resource/` 待在同一个文件夹里才能显示。单独把 `preview.html` 发出去，图会全破。

所以交付时说清楚：**要发就整个文件夹一起发。**

## 页面契约（写页面时必须遵守）

一页一份完整独立 HTML，放在 `src/pages/p001.html`、`p002.html`…（**文件名即页序，编号必须连续**）。

```html
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>这一页讲什么</title>
<base href="../">                          <!-- 必需：让 resource/ 以包根为基准 -->
<style data-hcsp="base">…基线样式…</style>   <!-- 必需：模板已内联，别删 -->
<style data-hcsp="page">…本页样式…</style>
</head>
<body>
<div class="page" data-page-id="p001">
  …
</div>
<script>
  HCSP.ready();                            <!-- 必需：不调用则播放器认为页面没准备好 -->
  HCSP.on('leave', function () {           <!-- 必需：切页时停媒体 -->
    document.querySelectorAll('video, audio').forEach(function (m) { m.pause(); });
  });
</script>
</body>
</html>
```

**`<base href="../">` 是关键**：页面在 `pages/` 子目录里，但资源引用统一写 `resource/...`（不写 `../resource/`）。这样同一份页面既能被播放器从 `pages/` 加载，也能被合并进根目录的 `preview.html` 而**路径一个字都不用改**。

**运行时 API 只有四个**：`HCSP.ready()`、`HCSP.pageIndex` / `HCSP.stepIndex`、`HCSP.on('enter'|'leave'|'step')`、`HCSP.go(n)`。

## 禁止清单

| 禁止 | 为什么 |
|---|---|
| `vw` / `vh` / `vmin` / `vmax` | 舞台固定 1280×720，视口单位会随窗口变 |
| 外链（`http://`、`https://`、`//`） | 课件必须完全离线自足 |
| CDN、外部字体 | 断网即崩 |
| 页面内部滚动、缩放 | 一页必须完整落在舞台内，否则批注层坐标全乱 |
| `eval`、访问 `window.top` / `window.parent` | 安全边界 |
| 手写 `manifest.json` / `pageCount` / `resources[]` | 脚本算，你只读 |
| 自己翻页 / 自己写分步动画 | 分步只标 `data-step="1|2|3"`，由运行时驱动 |
| 用整页截图当版式 | 全原生红线 |

## 分步揭示怎么写

只在元素上标 `data-step`，**不写任何 JS**：

```html
<li data-step="1">第一条</li>
<li data-step="2">第二条</li>
```

基线样式已提供 `[data-step]{opacity:0}` 与 `[data-step].step-on{opacity:1}`，运行时负责点亮。每页 1–4 步；超过 4 步说明该拆页。

**按键语义由播放器负责**：按一次「下一页」（↓ / PageDown / →）只点亮下一步，**步数走完再按才翻页**；「上一页」先退步，退到 0 再回上一页。页面里不写按键逻辑。

要让某一步才开始播视频（或做别的动作），用 `HCSP.on('step')` —— 它拿到的 `n` 是当前步号，从 0 起：

```html
<div data-step="1"><video id="v" src="resource/video/demo.mp4" poster="resource/picture/poster.png" controls></video></div>
<script>
  HCSP.ready();
  HCSP.on('step', function (n) { if (n >= 1) document.getElementById('v').play(); });
  HCSP.on('leave', function () { document.getElementById('v').pause(); });
</script>
```

## 修复循环

`validate` 报错时按报告改，**最多 3 轮**。3 轮仍不过，停下来把阻塞原因如实写进报告，不要硬凑、不要绕过校验改数据。

常见错误与处置：

| 报错 | 真实原因 | 怎么改 |
|---|---|---|
| `pageCount` 不符 | 你动了页数或手改了 manifest | 删掉 `manifest.json`，重跑 `build-manifest` |
| 引用的文件不存在 | 路径写错 / 图没放进 `resource/` | 按报告给出的页与路径修 |
| 用了视口单位 | 从网页复制来的样式 | 按 1280 宽折算成 px |
| 未调用 `HCSP.ready()` | 漏了脚本块 | 补上 |
| 预览内引用的文件不在文件夹里 | 用了 `../` 或绝对路径 | 改成 `resource/...` |

## 交付话术

交付时给三样：**`.hcsp` 路径**、**预览文件夹路径**（说明整目录一起发）、**自检报告**（页数、资源数、体积、未决项）。有未决项就明说，不要藏在"已完成"里。
