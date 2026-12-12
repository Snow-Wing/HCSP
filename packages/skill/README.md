# HCSP Skill

把"一份课件"变成可播放的 `.hcsp` 包，外加一个双击就能翻页的预览文件夹。

```
hcsp-skill/
├── SKILL.md                  入口：定位、红线、路由、契约、禁止清单
├── spec/
│   └── HCSP-SPEC.md          唯一契约：容器、manifest、页面、资源、校验规则
├── workflows/
│   ├── create.md             A 从零生成
│   ├── convert-html.md       B HTML 转换
│   └── convert-pptx.md       C PPTX 转换
├── templates/
│   ├── shell/index.html      引导壳
│   ├── css/hcsp-base.css     基线样式（生成时内联进每页）
│   └── pages/*.html          9 种页面模板
├── scripts/
│   └── hcsp.py               单一 CLI：new / manifest / validate / pack / preview / build
└── examples/
    ├── demo-src/             一份 8 页的示例源码
    └── dist/                 已生成好的 .hcsp 与预览文件夹
```

---

## 30 秒跑通

```bash
cd hcsp-skill

# 1. 从模板建一份 8 页骨架
python scripts/hcsp.py new \
  --title "分数的初步认识" --subject "数学" --grade "三年级" \
  --pages cover,bullets,media,diagram,formula,compare,quiz,summary \
  --out /tmp/demo

# 2. 校验（改页面后反复跑）
python scripts/hcsp.py validate /tmp/demo

# 3. 一次出齐两个产物
python scripts/hcsp.py build /tmp/demo --out /tmp/dist
```

产物：

```
/tmp/dist/
├── 分数的初步认识.hcsp          # 31 KB，用 HCSP Player 打开
└── 分数的初步认识/
    ├── preview.html             # 双击即翻页，不需要服务器
    ├── manifest.json
    └── resource/
```

`examples/dist/` 里已经有跑好的一份，可以直接双击 `preview.html` 看效果。

---

## 六个子命令

| 命令 | 作用 | 关键点 |
|---|---|---|
| `new` | 从模板建 `src/` | 页清单由 `--pages` 决定，模板名见 `SKILL.md` |
| `manifest` | 算出 `manifest.json` | `--write` 写回；**永远不要手写这个文件** |
| `validate` | 静态校验 | 12 条 error + 7 条 warn，见 `spec` 第 5 节 |
| `preview` | 生成分发文件夹 | 末尾自检：预览内每处引用必须能在文件夹里命中 |
| `pack` | 打包 `.hcsp` | 打包前自动跑 validate；写魔数并校验偏移 38 |
| `build` | preview + pack | 两条路各自从 `src/` 出发，互不依赖 |

---

## 三个设计决定，值得知道为什么

**1. 页面用 `<base href="../">` + `resource/...` 写路径。**
页面在 `pages/` 子目录，但资源引用统一以包根为基准。这样同一份 HTML 既能在播放器里从 `pages/` 加载，也能被合并进根目录的 `preview.html`——**路径一个字都不用改**。这是"预览与包同源"能成立的物理基础。

**2. 预览用 `<iframe srcdoc>` 承载每一页。**
样式与脚本天然隔离，不需要给 CSS 做前缀化、不需要给多页脚本包 IIFE。相对路径仍按父文档解析，所以 `resource/...` 照旧命中。关掉 JS 时所有页依次纵向排列，依然读得完。

**3. `manifest.json` 是纯函数的输出，不是某一方的私产。**
`pack` 与 `preview` 各自调用同一个函数算一遍，谁也不读谁的产物，所以没有先后顺序、可以并行。因为算法确定（条目排序、时间戳固定、hash 命名），两次结果逐字节相同——"同源"是可验证的结果，不是靠拷贝维持的约定。

---

## 确定性怎么验

```bash
python scripts/hcsp.py pack examples/demo-src --out /tmp/a.hcsp
python scripts/hcsp.py pack examples/demo-src --out /tmp/b.hcsp
sha256sum /tmp/a.hcsp /tmp/b.hcsp      # 两个必须完全相同
```

固定了三处：条目顺序（`mimetype` 第一、其余按名字升序）、时间戳（1980-01-01）、压缩级别（deflate 9，媒体与字体 STORED）。

---

## 环境

- Python 3.9+，只用标准库（`zipfile` / `hashlib` / `json`）
- 不需要 Node、不需要浏览器即可打包；`validate` 是静态检查
- 需要人眼复核溢出时，打开 `preview.html` 逐页看即可

---

## 作为 WorkBuddy Skill 安装

把整个 `hcsp-skill/` 目录放到 `~/.workbuddy/skills/hcsp/`，`SKILL.md` 的 frontmatter 已就绪。之后说"做一份关于 XX 的课件"即可触发。
