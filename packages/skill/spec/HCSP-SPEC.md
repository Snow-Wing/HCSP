# HCSP 规范 v1.0

> 本文是写页面、写校验器、写播放器的唯一契约。
> 出现歧义时以本文为准；本文没写的，按「更严的那一种」实现。

---

## 1. 容器

### 1.1 魔数

标准 ZIP，**首条目**为 `mimetype`：

| 属性 | 值 |
|---|---|
| 文件名 | `mimetype`（8 字节，无目录） |
| 压缩方式 | `STORED`（不压缩） |
| extra field | 无 |
| 内容 | 24 字节 ASCII：`application/vnd.hcsp+zip` |
| 落位 | 偏移 38–61（30 字节本地头 + 8 字节文件名） |

嗅探只需读前 64 字节：

```
偏移 0–3    PK\x03\x04
偏移 30–37  mimetype
偏移 38–61  application/vnd.hcsp+zip
```

冗余校验：内容为常量，其 CRC32 亦为常量，位于偏移 14–17。

**为什么要这么设计**：不引入自定义文件头，`manifest.json` 保持纯 JSON；任何标 ZIP 工具都能打开，`mimetype` 只用来做"这是不是 hcsp"的廉价判定。

### 1.2 包内结构

```
课件.hcsp
├── mimetype          首条目 · STORED · 魔数
├── manifest.json     元数据
├── index.html        引导壳
├── pages/            正文，一页一文件 p001.html
├── resource/
│   ├── video/
│   ├── audio/
│   ├── picture/
│   ├── font/
│   └── lib/
└── thumbnail.png     可选，建议 640×360
```

**除以上条目外不得有其他文件**。`base.css` 这类共享样式一律内联进页面，避免多一个必须同步的依赖。

### 1.3 命名

全小写、纯 ASCII、kebab-case。禁止中文、空格、大写、`..`、绝对路径、反斜杠。

---

## 2. manifest.json

### 2.1 顶层字段

```json
{
  "format": "hcsp",
  "specVersion": "1.0",
  "minPlayer": "0.1.0",
  "pageCount": 8,
  "totalSteps": 12,
  "stage": { "width": 1280, "height": 720 },
  "nav": {
    "transitions": ["fade"],
    "allowJump": true,
    "loop": false
  },
  "pages": [ … ],
  "resources": [ … ],
  "security": { "allowExternalNetwork": false },
  "meta": {
    "title": "分数的初步认识",
    "author": "张老师",
    "subject": "数学",
    "grade": "三年级",
    "language": "zh-CN",
    "description": "",
    "cover": "resource/picture/cover.png",
    "createdAt": ""
  }
}
```

| 字段 | 规则 |
|---|---|
| `format` | 恒 `"hcsp"` |
| `specVersion` | 当前 `"1.0"` |
| `minPlayer` | 能播放本课件的最低播放器版本 |
| `pageCount` | **必须 === `pages.length`**，由脚本算 |
| `totalSteps` | 所有页 `steps` 之和 |
| `stage` | 固定 1280×720，v1 不允许改 |
| `nav.transitions` | 过渡白名单，播放器只认这里列出的 |
| `nav.allowJump` | 是否允许通过抽屉直接跳页 |
| `nav.loop` | 到末页是否回到第 1 页 |
| `security.allowExternalNetwork` | 默认 `false`；为 `true` 时播放器才放行外链 |

**`meta.createdAt` 故意留空可用**。不要自动填当前时间——那会让"同内容两次打包字节一致"这条确定性要求失效。

### 2.2 pages[]

```json
{
  "id": "p001",
  "index": 1,
  "title": "分数的初步认识",
  "path": "pages/p001.html",
  "steps": 2,
  "notes": "开场先问：一块饼分给两个人怎么分？"
}
```

| 字段 | 规则 |
|---|---|
| `id` | 全包唯一，**内容小改时不许变**（批注锚点依赖它）。v1 直接用文件名去扩展名 |
| `index` | 从 1 起，严格等于下标 +1 |
| `title` | 取自页面 `<title>`；缺省时脚本补 `课件名 — 序号` |
| `path` | 恒为 `pages/<id>.html` |
| `steps` | 本页 `data-step` 的最大值，无分步为 `0` |
| `notes` | 演讲者备注，来自同目录 `<id>.notes.md`，可为空串 |

**页序只有一个来源**：`pages/` 目录下 `p*.html` 的文件名升序。`hcsp.config.json` 不声明页序——一个来源就没有两个说法。

### 2.3 resources[]

```json
{ "path": "resource/picture/a1b2c3.png", "type": "picture", "bytes": 48120, "sha256": "…" }
```

`type` 取自 `resource/` 下的一级子目录名。清单必须与磁盘**双向一致**：磁盘有而清单无 → 未引用，报 warn；清单有而磁盘无 → error。

---

## 3. 页面契约

### 3.1 骨架

```html
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>页面标题</title>
<base href="../">
<style data-hcsp="base">/* 基线，模板已内联 */</style>
<style data-hcsp="page">/* 本页样式 */</style>
</head>
<body>
<div class="page" data-page-id="p001">…</div>
<script>
  HCSP.ready();
  HCSP.on('leave', function () {
    document.querySelectorAll('video, audio').forEach(function (m) { m.pause(); });
  });
</script>
</body>
</html>
```

### 3.2 生命周期

```
mount → load → ready → enter → step* → leave → destroy
```

| 阶段 | 谁触发 | 页面要做什么 |
|---|---|---|
| `ready` | 页面调 `HCSP.ready()` | 告诉宿主"我准备好了，可以显示" |
| `enter` | 宿主 | 开始播放入场类媒体（可选） |
| `step` | 宿主（下一页按键） | 无需处理，基线样式自动点亮 `data-step` |
| `leave` | 宿主 | **暂停所有媒体、清定时器与动画帧** |

### 3.3 运行时 API

| API | 说明 |
|---|---|
| `HCSP.ready()` | 必需，页面准备好时调用一次 |
| `HCSP.pageIndex` | 当前页序号（1 起） |
| `HCSP.stepIndex` | 当前步序号（0 起，0 = 全部未点亮） |
| `HCSP.on(event, fn)` | `enter` / `leave` / `step` |
| `HCSP.go(n)` | 请求跳页，仅 `allowJump` 为真时生效 |

**只有这四个**。不要发明 `HCSP.setTitle`、`HCSP.next` 之类——宿主不认。

### 3.4 硬约束

| 约束 | 判据 |
|---|---|
| 不滚动 | `html, body` 的 `overflow` 不得是 `auto`/`scroll`；一页必须完整落在 1280×720 内 |
| 不缩放 | 不得用 `transform: scale()` 缩放根容器来"塞下"内容 |
| 视口单位禁用 | 无 `vw/vh/vmin/vmax` |
| 零外链 | 无 `http://`、`https://`、`//` |
| 沙箱 | 不访问 `window.top` / `window.parent`，不用 `eval` |
| 资源以包根为基准 | 写 `resource/...`，配 `<base href="../">` |

### 3.5 分步

```html
<li data-step="1">…</li>
```

- 值域 `1–4`；超过 4 步应拆页
- 只标注，不写 JS、不写动画（动画由基线 CSS 提供，且尊重 `prefers-reduced-motion`）
- 由宿主点亮：按一次「下一页」（↓ / PageDown / →）点亮下一步，**步数走完再按才翻页**
- 「上一页」（↑ / PageUp / ←）先退步，退到 0 再回上一页；重新进入某页时从第 0 步开始
- 需要联动媒体（例如某一步才开始播视频）用 `HCSP.on('step', n => …)`，n 从 0 起

---

## 4. 资源

### 4.1 落位

| 目录 | 放什么 | 建议格式 |
|---|---|---|
| `resource/picture/` | 照片、插画、截图（内容） | WebP / PNG / JPEG |
| `resource/video/` | 视频 | MP4（H.264 + AAC） |
| `resource/audio/` | 音频 | MP3 / M4A |
| `resource/font/` | 字体 | WOFF2 |
| `resource/lib/` | 极少数必要的本地 JS | 单个 `.js` |

### 4.2 规则

- 文件名按内容 hash 命名（`img-a1b2c3.png`），跨页复用的图自动去重
- 视频必须有 `poster`，否则切页瞬间闪黑
- 位图只承载**内容**，不承载版式
- 单页正文建议 ≤ 420 字；超了拆页，不缩字号

---

## 5. 校验规则

### 5.1 error（阻断打包）

| # | 规则 |
|---|---|
| E1 | `pages/` 至少一页；文件名形如 `p001.html`，从 1 起连续，不跳号 |
| E2 | `index.html` 存在 |
| E3 | 每页有 `<base href="../">` |
| E4 | 每页调用 `HCSP.ready()` |
| E5 | 每页无 `window.top` / `window.parent` / `eval` |
| E6 | 每页无视口单位 `vw/vh/vmin/vmax` |
| E7 | 每页无 `../resource/`（应写 `resource/`） |
| E8 | 所有 `src` / `href` / `url()` 指向的本地文件确实存在 |
| E9 | 无绝对路径、无 `..` 越界、无跳出包外 |
| E10 | 无外链资源（`allowExternalNetwork=false` 时） |
| E11 | `pageCount === pages.length`，`index` 连续 |
| E12 | 预览自检：`preview.html` 里每处引用都能在分发文件夹里命中 |

### 5.2 warn（放行，但要写进报告）

| # | 规则 |
|---|---|
| W1 | 正文 > 420 字 |
| W2 | 缺 `<title>` |
| W3 | `resource/` 下存在未被引用的文件 |
| W4 | `<video>` 缺 `poster` |
| W5 | 出现 `overflow: auto/scroll` |
| W6 | `<a href>` 指向外网（不阻断，但点击会离开课件） |
| W7 | 缺 `resource/` 的某些子目录 |

### 5.3 不做的检查（需要浏览器渲染，交给后续阶段）

- 内容是否真的溢出舞台（需按 1280 渲染测高）
- 字体缺失导致的换行变化
- 视觉相似度

v1 的 `validate` 是**静态检查**，把能静态判定的全部拦下；溢出交给预览人眼复核。

---

## 6. 确定性

同内容两次打包，`.hcsp` 字节必须完全一致。为此三处固定：

| 项 | 固定值 |
|---|---|
| 条目顺序 | `mimetype` 第一，其余按名字升序 |
| 时间戳 | `1980-01-01 00:00` |
| 压缩级别 | deflate level 9；媒体与字体用 STORED |
| 额外字段 | 文件权限固定 `0644`，`create_system` 固定为 Unix |

`manifest.json` 的键序、缩进（2 空格）、`ensure_ascii=False`、末尾换行，都算在确定性里。

---

## 7. 版本

| 版本 | 变更 |
|---|---|
| 1.0 | 首版。魔数、六层结构、页面契约、分步、资源五目录、双输出 |
