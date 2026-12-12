#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""HCSP 工具链 — 单一 CLI，六个子命令

    python scripts/hcsp.py new       --title 标题 --pages cover,bullets --out src
    python scripts/hcsp.py manifest  src
    python scripts/hcsp.py validate  src
    python scripts/hcsp.py preview   src --out dist/课件名
    python scripts/hcsp.py pack      src --out dist/课件名.hcsp
    python scripts/hcsp.py build     src --out dist          # preview + pack 一起出

设计约束（与 HCSP-项目规划方案 一致）：
  * 页序只有一个来源 —— pages/ 下 p*.html 的文件名升序
  * manifest 由本脚本纯函数算出，AI 永不手写
  * pack 与 preview 各自调用同一函数，互不依赖对方产物
  * 打包确定性：条目排序固定、时间戳固定、压缩级别固定
"""

import argparse
import hashlib
import json
import os
import re
import shutil
import sys
import zipfile
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass

HERE = Path(__file__).resolve().parent
SKILL = HERE.parent
TPL = SKILL / "templates"

SPEC_VERSION = "1.0"
MIN_PLAYER = "0.1.0"
MIME = "application/vnd.hcsp+zip"
ZIP_DATE = (1980, 1, 1, 0, 0, 0)
RES_DIRS = ["video", "audio", "picture", "font", "lib"]

# 这些扩展名不压缩：媒体与字体本身已压缩，再压只浪费 CPU，且 MP4 需要稳定字节范围
STORE_EXT = {
    ".mp4", ".webm", ".mov", ".m4v", ".mp3", ".m4a", ".aac", ".ogg", ".wav", ".flac",
    ".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif",
    ".woff", ".woff2", ".ttf", ".otf",
}

TEMPLATE_KINDS = [
    "cover", "statement", "bullets", "media",
    "compare", "diagram", "formula", "quiz", "summary",
]

DEFAULT_CONFIG = {
    "title": "未命名课件",
    "author": "",
    "subject": "",
    "grade": "",
    "language": "zh-CN",
    "description": "",
    "cover": "",
    "nav": {"transitions": ["fade"], "allowJump": True, "loop": False},
    "security": {"allowExternalNetwork": False},
}


# ---------------------------------------------------------------- 基础工具

def read_text(p: Path) -> str:
    return p.read_text(encoding="utf-8-sig")


def write_text(p: Path, s: str) -> None:
    p.parent.mkdir(parents=True, exist_ok=True)
    with open(p, "w", encoding="utf-8", newline="\n") as f:
        f.write(s)


def sha256_file(p: Path) -> str:
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def json_bytes(obj) -> bytes:
    # 键序由 dict 插入顺序决定；缩进 2、不转义非 ASCII、末尾换行 —— 三者都是确定性的一部分
    return (json.dumps(obj, ensure_ascii=False, indent=2) + "\n").encode("utf-8")


def die(msg: str, code: int = 1):
    print(f"[hcsp] 错误：{msg}", file=sys.stderr)
    sys.exit(code)


def load_config(src: Path) -> dict:
    cfg_path = src / "hcsp.config.json"
    cfg = json.loads(json.dumps(DEFAULT_CONFIG))  # 深拷贝
    if cfg_path.exists():
        user = json.loads(read_text(cfg_path))
        for k, v in user.items():
            if isinstance(v, dict) and isinstance(cfg.get(k), dict):
                cfg[k].update(v)
            else:
                cfg[k] = v
    else:
        die(f"缺少 {cfg_path}（用 `hcsp.py new` 生成，或手写一份）")
    return cfg


def extract_title(html: str) -> str:
    m = re.search(r"<title[^>]*>(.*?)</title>", html, re.S | re.I)
    if not m:
        return ""
    t = re.sub(r"\s+", " ", m.group(1)).strip()
    return "" if t.startswith("{{") else t


def list_pages(src: Path) -> list:
    d = src / "pages"
    if not d.is_dir():
        return []
    return sorted([p for p in d.glob("p*.html") if p.is_file()], key=lambda p: p.name)


def check_page_naming(files: list) -> list:
    """页序唯一来源：文件名 p001.html … 必须从 1 开始且连续。返回问题列表。"""
    problems = []
    expect = 1
    for f in files:
        m = re.fullmatch(r"p(\d{3,})\.html", f.name)
        if not m:
            problems.append(f"pages/{f.name} 命名不合规，应为 p001.html 形式")
            continue
        n = int(m.group(1))
        if n != expect:
            problems.append(f"pages/{f.name} 编号跳号：期望 p{expect:03d}.html")
        expect = n + 1
    return problems


# ---------------------------------------------------------------- manifest

def compute_manifest(src: Path) -> dict:
    cfg = load_config(src)
    files = list_pages(src)
    if not files:
        die(f"{src}/pages 下没有任何 p*.html 页面")

    pages = []
    for i, f in enumerate(files, start=1):
        html = read_text(f)
        pid = f.stem
        title = extract_title(html) or f"{cfg['title']} — {i}"
        steps = [int(x) for x in re.findall(r'data-step\s*=\s*"(\d+)"', html)]
        notes_path = f.with_name(pid + ".notes.md")
        notes = read_text(notes_path).strip() if notes_path.exists() else ""
        pages.append({
            "id": pid,
            "index": i,
            "title": title,
            "path": f"pages/{f.name}",
            "steps": max(steps) if steps else 0,
            "notes": notes,
        })

    resources = []
    rroot = src / "resource"
    if rroot.is_dir():
        for p in sorted(rroot.rglob("*"), key=lambda x: x.as_posix()):
            if not p.is_file() or p.name == ".gitkeep":
                continue
            rel = p.relative_to(src).as_posix()
            parts = p.relative_to(rroot).parts
            rtype = parts[0] if len(parts) > 1 else "misc"
            resources.append({
                "path": rel,
                "type": rtype,
                "bytes": p.stat().st_size,
                "sha256": sha256_file(p),
            })

    total_steps = sum(p["steps"] for p in pages)
    cover = cfg.get("cover") or ""
    if not cover:
        for p in sorted((rroot / "picture").glob("cover.*")) if (rroot / "picture").is_dir() else []:
            cover = p.relative_to(src).as_posix()
            break

    return {
        "format": "hcsp",
        "specVersion": SPEC_VERSION,
        "minPlayer": MIN_PLAYER,
        "pageCount": len(pages),
        "totalSteps": total_steps,
        "stage": {"width": 1280, "height": 720},
        "nav": {
            "transitions": list(cfg["nav"].get("transitions") or []),
            "allowJump": bool(cfg["nav"].get("allowJump", True)),
            "loop": bool(cfg["nav"].get("loop", False)),
        },
        "pages": pages,
        "resources": resources,
        "security": {
            "allowExternalNetwork": bool(cfg["security"].get("allowExternalNetwork", False)),
        },
        "meta": {
            "title": cfg.get("title", ""),
            "author": cfg.get("author", ""),
            "subject": cfg.get("subject", ""),
            "grade": cfg.get("grade", ""),
            "language": cfg.get("language", "zh-CN"),
            "description": cfg.get("description", ""),
            "cover": cover,
            # createdAt 不写当前时间：时间会让同内容两次打包字节不同（违反 P4）
            "createdAt": cfg.get("createdAt", ""),
        },
    }


# ---------------------------------------------------------------- validate

REF_RE = re.compile(r'(?:src|href)\s*=\s*"([^"]*)"', re.I)
URL_CSS_RE = re.compile(r"url\(\s*['\"]?([^'\")]+)['\"]?\s*\)", re.I)


def classify_refs(html: str) -> list:
    refs = [(m.group(1), "attr") for m in REF_RE.finditer(html)]
    refs += [(m.group(1), "css") for m in URL_CSS_RE.finditer(html)]
    return refs


def is_remote(u: str) -> bool:
    return u.startswith(("http://", "https://", "//"))


def validate_src(src: Path) -> dict:
    cfg = load_config(src)
    errors, warns = [], []
    files = list_pages(src)

    if not files:
        errors.append("pages/ 下没有任何页面")
        return {"ok": False, "errors": errors, "warns": warns, "stats": {}}

    for msg in check_page_naming(files):
        errors.append(msg)

    if not (src / "index.html").exists():
        errors.append("缺少 index.html（引导壳）")

    resource_files = set()
    rroot = src / "resource"
    if rroot.is_dir():
        for p in rroot.rglob("*"):
            if p.is_file() and p.name != ".gitkeep":
                resource_files.add(p.relative_to(src).as_posix())
    missing_dirs = [d for d in RES_DIRS if not (rroot / d).is_dir()]
    if missing_dirs:
        warns.append(f"resource/ 缺少子目录：{', '.join(missing_dirs)}")

    referenced = set()
    total_chars = 0
    for i, f in enumerate(files, start=1):
        html = read_text(f)
        tag = f"pages/{f.name}"

        plain = re.sub(r"<[^>]+>", "", re.sub(r"<(script|style)[^>]*>.*?</\1>", " ", html, flags=re.S | re.I))
        chars = len(re.sub(r"\s+", "", plain))
        total_chars += chars
        if chars > 420:
            warns.append(f"{tag} 正文 {chars} 字，偏多（建议 ≤420，教室后排读不清就拆页）")

        if not extract_title(html):
            warns.append(f"{tag} 缺 <title>")

        if not re.search(r'<base\s+href\s*=\s*"\.\./"', html, re.I):
            errors.append(f"{tag} 缺 <base href=\"../\">（资源路径需以包根为基准）")

        if not re.search(r"HCSP\s*\.\s*ready\s*\(", html):
            errors.append(f"{tag} 未调用 HCSP.ready()")

        if re.search(r"window\s*\.\s*(top|parent)", html):
            errors.append(f"{tag} 访问了 window.top / window.parent（禁止）")
        if re.search(r"\beval\s*\(", html):
            errors.append(f"{tag} 使用了 eval（禁止）")

        for m in re.finditer(r"\d(?:\.\d+)?\s*(vw|vh|vmin|vmax)\b", html, re.I):
            errors.append(f"{tag} 使用了视口单位 {m.group(0)}（规范禁止，按 1280 折算为 px）")
            break

        if re.search(r"overflow\s*:\s*(auto|scroll)", html, re.I):
            warns.append(f"{tag} 出现 overflow:auto/scroll，确认不是为了在页内滚动内容")

        if re.search(r"\.\./resource/", html):
            errors.append(f"{tag} 用了 ../resource/ ，应写 resource/（配合 <base href=\"../\">）")

        for url, kind in classify_refs(re.sub(r"<base\b[^>]*>", "", html, flags=re.I)):
            u = url.strip()
            if not u or u.startswith(("data:", "#", "mailto:", "javascript:")):
                continue
            if is_remote(u):
                if cfg["security"].get("allowExternalNetwork"):
                    warns.append(f"{tag} 引用外链（已放行）：{u}")
                elif kind == "attr" and u.startswith(("http://", "https://")) and re.search(
                    r'<a[^>]+href\s*=\s*"%s"' % re.escape(u), html, re.I
                ):
                    warns.append(f"{tag} 文本超链接指向外网：{u}（不阻断播放，但点击会离开课件）")
                else:
                    errors.append(f"{tag} 引用外链资源：{u}")
                continue
            if u.startswith("/"):
                errors.append(f"{tag} 绝对路径引用：{u}（包内必须相对）")
                continue
            if ".." in u.split("/"):
                if not u.startswith("../resource/") and not u.startswith("..\\resource\\"):
                    errors.append(f"{tag} 路径越界：{u}")
                continue
            target = (src / u).resolve()
            try:
                target.relative_to(src.resolve())
            except ValueError:
                errors.append(f"{tag} 路径跳出包外：{u}")
                continue
            if not target.exists():
                errors.append(f"{tag} 引用的文件不存在：{u}")
            else:
                referenced.add(u)

        for tag_name in ("video", "audio"):
            for m in re.finditer(r"<%s\b[^>]*>" % tag_name, html, re.I):
                if not re.search(r"\bposter\s*=", m.group(0), re.I) and tag_name == "video":
                    warns.append(f"{tag} <video> 没有 poster（切页瞬间会闪黑）")

    unused = sorted(resource_files - referenced)
    for u in unused:
        warns.append(f"资源未被任何页面引用：{u}")

    stats = {
        "pages": len(files),
        "resources": len(resource_files),
        "refs": len(referenced),
        "chars": total_chars,
    }
    return {"ok": not errors, "errors": errors, "warns": warns, "stats": stats}


# ---------------------------------------------------------------- pack

def zip_entry(name: str, data: bytes, store: bool) -> zipfile.ZipInfo:
    zi = zipfile.ZipInfo(name, date_time=ZIP_DATE)
    zi.compress_type = zipfile.ZIP_STORED if store else zipfile.ZIP_DEFLATED
    zi.create_system = 3           # 固定为 Unix，避免跨平台字节差异
    zi.external_attr = 0o644 << 16
    zi.flag_bits = 0
    return zi


def build_entries(src: Path, manifest: dict) -> list:
    entries = [("mimetype", MIME.encode("ascii"), True)]
    entries.append(("manifest.json", json_bytes(manifest), False))

    for rel in ("index.html", "thumbnail.png"):
        p = src / rel
        if p.exists():
            store = p.suffix.lower() in STORE_EXT
            entries.append((rel, p.read_bytes(), store))

    for page in manifest["pages"]:
        p = src / page["path"]
        entries.append((page["path"], p.read_bytes(), False))

    for res in manifest["resources"]:
        p = src / res["path"]
        store = p.suffix.lower() in STORE_EXT
        entries.append((res["path"], p.read_bytes(), store))

    # 固定排序：mimetype 必须在最前（偏移 38 的魔数依赖它），其余按名字排序
    head = entries[0]
    rest = sorted(entries[1:], key=lambda e: e[0])
    return [head] + rest


def verify_mimetype_offset(path: Path) -> dict:
    with open(path, "rb") as f:
        head = f.read(64)
    return {
        "sig": head[0:4] == b"PK\x03\x04",
        "name": head[30:38].decode("ascii", "replace"),
        "mime": head[38:62].decode("ascii", "replace"),
        "ok": head[0:4] == b"PK\x03\x04"
              and head[30:38] == b"mimetype"
              and head[38:62] == MIME.encode("ascii"),
    }


def cmd_pack(src: Path, out: Path, skip_validate: bool = False) -> dict:
    if not skip_validate:
        r = validate_src(src)
        if not r["ok"]:
            print("\n".join("  ✗ " + e for e in r["errors"]), file=sys.stderr)
            die("校验未通过，拒绝打包（先跑 validate 并修复）")

    manifest = compute_manifest(src)
    entries = build_entries(src, manifest)

    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_suffix(out.suffix + ".tmp")
    with open(tmp, "wb") as fh:
        with zipfile.ZipFile(fh, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
            for name, data, store in entries:
                z.writestr(zip_entry(name, data, store), data)
    if out.exists():
        out.unlink()
    tmp.rename(out)

    chk = verify_mimetype_offset(out)
    info = {
        "path": str(out),
        "bytes": out.stat().st_size,
        "sha256": sha256_file(out),
        "entries": len(entries),
        "pages": manifest["pageCount"],
        "resources": len(manifest["resources"]),
        "mimetype": chk,
    }
    if not chk["ok"]:
        die(f"魔数写入失败，前 64 字节不符合规范：{chk}")
    return info


# ---------------------------------------------------------------- preview

PREVIEW_SHIM = (
    "<script>window.HCSP={ready:function(){"
    "var n=document.querySelectorAll('[data-step]');"
    "for(var i=0;i<n.length;i++){n[i].classList.add('step-on');}"
    "},on:function(){},go:function(){},pageIndex:0,stepIndex:0,preview:true};</script>"
)

PREVIEW_CSS = """
/* 预览壳：纵向平铺、上下滚动连续浏览（对齐手机微信里打开 PPT 的长图效果）。
   覆盖页面基线里 html,body 的 1280×720 固定尺寸，让壳铺满视口、可整页滚动。 */
html, body { width: auto; height: auto; overflow: visible; background: #0B1220; }
/* 隐藏滚动条：纵向平铺靠上下滑动滚动，浅色滚动条会破坏左右对称的深色留白 */
html::-webkit-scrollbar, body::-webkit-scrollbar, ::-webkit-scrollbar{width:0;height:0;display:none}
html, body{scrollbar-width:none;-ms-overflow-style:none}
body.pv{background:#0B1220;color:#E8EDF5;margin:0;
  font-family:"Source Han Sans SC","Noto Sans SC","Microsoft YaHei",system-ui,sans-serif}
/* 一列多页纵向排列：铺满视口宽度，页间留深色间隙，自然形成长图 */
.pv-stack{padding:0;display:flex;flex-direction:column;align-items:center;gap:0}
.pv-pg{position:relative;background:#0B1220;box-sizing:border-box;
  display:flex;flex-direction:column;align-items:center}
/* 页号标签：贴在每页左下角，弱化显示，不干扰版面 */
.pv-lab{position:absolute;left:18px;bottom:2px;font-size:12px;line-height:1;
  color:#5A6B84;font-variant-numeric:tabular-nums;letter-spacing:.3px}
/* frame 的布局尺寸由 JS 设为 W*k × H*k（缩放后的尺寸），iframe 保持 1280×720
   再用 transform:scale 缩到 frame 内；frame 布局尺寸即视觉尺寸，居中天然对称。 */
.pv-frame{display:block;overflow:hidden;background:#fff;border-radius:6px;
  box-shadow:0 6px 26px rgba(0,0,0,.42)}
.pv-frame iframe{width:1280px;height:720px;border:0;display:block;pointer-events:auto;
  transform-origin:top left}
/* 首尾留白，避免贴边 */
.pv-stack::before,.pv-stack::after{content:"";display:block;height:14px;flex:none}
"""

PREVIEW_JS = """
(function(){
  var pages=[].slice.call(document.querySelectorAll('.pv-pg'));
  if(!pages.length) return;
  var W=1280, H=720, GUT=10;   // 画面固有尺寸与两侧留白

  function fit(){
    // 可用宽度 = 内容区宽（不含滚动条）- 左右留白；画面按 16:9 等比缩放。
    // frame 布局宽高直接设为缩放后尺寸（W*k × H*k），iframe 保持 1280×720 再 scale 缩入，
    // 这样 frame 布局尺寸 = 视觉尺寸，.pv-stack 的 center 让每张卡片严格左右对称。
    var availW=document.documentElement.clientWidth-2*GUT;
    var k=Math.max(0.01, availW/W);
    var fw=W*k, fh=H*k;
    pages.forEach(function(pg,idx){
      var fr=pg.querySelector('.pv-frame');
      var ifr=pg.querySelector('iframe');
      if(!fr) return;
      fr.style.width=fw+'px';
      fr.style.height=fh+'px';
      if(ifr){
        ifr.style.width=W+'px';
        ifr.style.height=H+'px';
        ifr.style.transform='scale('+k+')';
      }
      // 页容器高度 = 画面高 + 页号标签区（固定 22px）
      pg.style.height=(fh+22)+'px';
    });
  }

  // 键盘导航：上下/翻页滚动到相邻页，Home/End 到首尾
  document.addEventListener('keydown',function(e){
    var key=e.key;
    if(key==='ArrowDown'||key==='PageDown'||key===' '){
      e.preventDefault(); window.scrollBy({top:window.innerHeight*0.9,behavior:'smooth'});
    } else if(key==='ArrowUp'||key==='PageUp'){
      e.preventDefault(); window.scrollBy({top:-window.innerHeight*0.9,behavior:'smooth'});
    } else if(key==='Home'){ e.preventDefault(); window.scrollTo({top:0,behavior:'smooth'}); }
    else if(key==='End'){ e.preventDefault(); window.scrollTo({top:document.body.scrollHeight,behavior:'smooth'}); }
  });

  window.addEventListener('resize',fit);
  fit();
})();
"""


def page_fragment(html: str) -> str:
    """把 src 页面改造成可放进 srcdoc 的独立文档：去 <base>，注入 shim。"""
    html = re.sub(r"<base\b[^>]*>", "", html, count=1, flags=re.I)
    if re.search(r"<head[^>]*>", html, re.I):
        html = re.sub(r"(<head[^>]*>)", r"\1\n" + PREVIEW_SHIM, html, count=1, flags=re.I)
    else:
        html = PREVIEW_SHIM + html
    return html


def esc_attr(s: str) -> str:
    return (s.replace("&", "&amp;").replace('"', "&quot;")
             .replace("<", "&lt;").replace(">", "&gt;"))


def unescape_attr(s: str) -> str:
    return (s.replace("&lt;", "<").replace("&gt;", ">")
             .replace("&quot;", '"').replace("&#x27;", "'").replace("&amp;", "&"))


def check_preview_assets(outdir: Path) -> list:
    """预览自洽性：srcdoc 里每处资源引用都必须能在分发文件夹里命中。"""
    html = read_text(outdir / "preview.html")
    problems = []
    seen = set()
    for frag in re.findall(r'srcdoc="([^"]*)"', html):
        raw = unescape_attr(frag)
        for url, kind in classify_refs(re.sub(r"<base\b[^>]*>", "", raw, flags=re.I)):
            u = url.strip()
            if not u or u.startswith(("data:", "#", "mailto:", "javascript:")):
                continue
            if is_remote(u):
                if u not in seen:
                    seen.add(u)
                    problems.append(f"预览内出现外链：{u}")
                continue
            if u.startswith("/") or ".." in u.split("/"):
                if u not in seen:
                    seen.add(u)
                    problems.append(f"预览内路径不合规：{u}")
                continue
            if not (outdir / u).exists():
                if u not in seen:
                    seen.add(u)
                    problems.append(f"预览内引用的文件不在文件夹里：{u}")
    return problems


def cmd_preview(src: Path, outdir: Path) -> dict:
    manifest = compute_manifest(src)
    outdir.mkdir(parents=True, exist_ok=True)

    write_text(outdir / "manifest.json", json_bytes(manifest).decode("utf-8"))

    if (src / "resource").is_dir():
        dst = outdir / "resource"
        if dst.exists():
            shutil.rmtree(dst)
        shutil.copytree(src / "resource", dst)

    for name in ("thumbnail.png",):
        p = src / name
        if p.exists():
            shutil.copy2(p, outdir / name)

    sections = []
    for i, page in enumerate(manifest["pages"], start=1):
        frag = page_fragment(read_text(src / page["path"]))
        sections.append(
            f'<section class="pv-pg" data-i="{i}" data-id="{page["id"]}">'
            f'<div class="pv-lab">{i}</div>'
            f'<div class="pv-frame"><iframe title="第 {i} 页 {esc_attr(page["title"])}" '
            f'loading="lazy" scrolling="no" srcdoc="{esc_attr(frag)}"></iframe></div>'
            f'</section>'
        )

    index_html = read_text(src / "index.html")
    base_css = ""
    m = re.search(r'<style[^>]*data-hcsp="base"[^>]*>(.*?)</style>', index_html, re.S | re.I)
    if m:
        base_css = m.group(1)

    title = manifest["meta"]["title"] or "HCSP 课件"
    doc = f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title} · 预览</title>
<style data-hcsp="base">{base_css}</style>
<style data-hcsp="preview">{PREVIEW_CSS}</style>
</head>
<body class="pv">
<main class="pv-stack">
{chr(10).join(sections)}
</main>
<script>{PREVIEW_JS}</script>
</body>
</html>
"""
    write_text(outdir / "preview.html", doc)

    problems = check_preview_assets(outdir)
    if problems:
        for p in problems:
            print(f"  ✗ {p}", file=sys.stderr)
        die("预览自检未通过：资源在文件夹里命不中（preview.html 与 resource/ 必须同级）")

    return {
        "dir": str(outdir),
        "preview": str(outdir / "preview.html"),
        "pages": manifest["pageCount"],
        "bytes": (outdir / "preview.html").stat().st_size,
    }


# ---------------------------------------------------------------- new

def slug_pages(spec: str) -> list:
    kinds = [s.strip() for s in spec.split(",") if s.strip()]
    bad = [k for k in kinds if k not in TEMPLATE_KINDS]
    if bad:
        die(f"未知模板 {bad}；可选：{', '.join(TEMPLATE_KINDS)}")
    return kinds


def render_template(text: str, vars: dict) -> str:
    for k, v in vars.items():
        text = text.replace("{{%s}}" % k, str(v))
    # 未替换的占位一律清空，避免 {{X}} 泄漏进成品
    return re.sub(r"\{\{[A-Z0-9_]+\}\}", "", text)


def cmd_new(args) -> Path:
    out = Path(args.out).resolve()
    if out.exists() and any(out.iterdir()):
        die(f"{out} 已存在且非空，换一个目录或先清空")

    kinds = slug_pages(args.pages)
    base_css = read_text(TPL / "css" / "hcsp-base.css")
    total = len(kinds)
    kicker = args.subject or "HCSP"

    cfg = json.loads(json.dumps(DEFAULT_CONFIG))
    cfg.update({
        "title": args.title,
        "author": args.author or "",
        "subject": args.subject or "",
        "grade": args.grade or "",
        "language": "zh-CN",
        "createdAt": "",       # 留空：填入时间会让打包不再确定
    })
    write_text(out / "hcsp.config.json", json.dumps(cfg, ensure_ascii=False, indent=2) + "\n")

    for d in RES_DIRS:
        (out / "resource" / d).mkdir(parents=True, exist_ok=True)
        (out / "resource" / d / ".gitkeep").write_text("", encoding="utf-8")

    write_text(out / "index.html", render_template(
        read_text(TPL / "shell" / "index.html"),
        {"TITLE": args.title, "BASE_CSS": base_css},
    ))

    common = {
        "BASE_CSS": base_css,
        "KICKER": kicker,
        "AUTHOR": args.author or "",
        "META": " · ".join(x for x in [args.subject, args.grade] if x),
        "TOTAL": str(total),
        "FOOTER": args.title,
    }

    fills = {
        "cover": {
            "TITLE": args.title,
            "SUBTITLE": args.subtitle or "副标题：一句话说明这节课要解决什么",
            "STATEMENT": "先想清楚：学生学完这一页，应该能说出哪一句话。",
            "NOTE": "这是 statement 模板，全篇 1–2 页，用来强调一个论点。",
        },
        "bullets": {
            "TITLE": "这一页的结论写在标题上",
            "ITEM1_T": "要点一：",
            "ITEM1_D": "一句话说清，单条不超过两行。",
            "ITEM2_T": "要点二：",
            "ITEM2_D": "两条之间要有逻辑关系，不是并列堆砌。",
            "ITEM3_T": "要点三：",
            "ITEM3_D": "超过五条就该拆页，而不是缩字号。",
            "ITEM4_T": "要点四：",
            "ITEM4_D": "最后一条可以是过渡，引出下一页。",
        },
        "media": {
            "TITLE": "图主文辅：让图说话",
            "TEXT1": "先把视线引到图上，再解释它说明什么。",
            "TEXT2": "图里的每个标注都应该被讲到，否则删掉。",
            "IMAGE": "resource/picture/placeholder.png",
            "IMAGE_ALT": "示意图",
            "CAPTION": "图注：说明这张图与论点的关系",
        },
        "compare": {
            "TITLE": "两种做法放在一起看",
            "LEFT_TAG": "做法 A",
            "LEFT_TITLE": "先讲规则",
            "LEFT1": "优点：结论明确",
            "LEFT2": "缺点：学生不知道为什么",
            "LEFT3": "适用：复习课",
            "RIGHT_TAG": "做法 B",
            "RIGHT_TITLE": "先给情境",
            "RIGHT1": "优点：动机自然",
            "RIGHT2": "缺点：耗时更长",
            "RIGHT3": "适用：新授课",
        },
        "diagram": {
            "TITLE": "流程：从问题到结论",
            "NODE1": "提出问题",
            "NODE1_CAP": "情境引入",
            "NODE2": "分析条件",
            "NODE2_CAP": "找出关键量",
            "NODE3": "得到结论",
            "NODE3_CAP": "回到问题",
            "LEGEND": "说明：箭头表示推理方向，不是操作顺序。",
        },
        "formula": {
            "TITLE": "先通分，再相加",
        },
        "quiz": {
            "TITLE": "课堂提问",
            "QUESTION": "下面哪一步最容易出错？",
            "OPTION_A": "先通分",
            "OPTION_B": "分子相加",
            "OPTION_C": "约分",
            "OPTION_D": "检查结果是否最简",
            "HINT": "按 → 或 Enter 可直接跳过本页（互动页必须能被越过）",
        },
        "summary": {
            "TITLE": "这节课记住三件事",
            "POINT1": "分母不同，先通分。",
            "POINT2": "分母不变，只把分子相加。",
            "POINT3": "结果要化成最简分数。",
            "POINT4": "下一节：异分母相减。",
        },
    }

    for i, kind in enumerate(kinds, start=1):
        vars = dict(common)
        vars.update(fills.get(kind, {}))
        vars["PAGE_ID"] = f"p{i:03d}"
        vars["INDEX"] = str(i)
        if kind != "cover" and "TITLE" not in fills.get(kind, {}):
            vars["TITLE"] = f"第 {i} 页"
        html = render_template(read_text(TPL / "pages" / f"{kind}.html"), vars)
        write_text(out / "pages" / f"p{i:03d}.html", html)

    return out


# ---------------------------------------------------------------- CLI

def print_report(src: Path, r: dict):
    s = r.get("stats") or {}
    print(f"[hcsp] {src}")
    if s:
        print(f"       页 {s.get('pages', 0)} · 资源 {s.get('resources', 0)} · "
              f"被引用 {s.get('refs', 0)} · 正文 {s.get('chars', 0)} 字")
    for e in r["errors"]:
        print(f"  ✗ {e}")
    for w in r["warns"]:
        print(f"  ! {w}")
    if r["ok"]:
        print(f"  ✓ 校验通过（{len(r['warns'])} 条提示）")
    else:
        print(f"  ✗ {len(r['errors'])} 个错误，{len(r['warns'])} 条提示")


def main():
    ap = argparse.ArgumentParser(prog="hcsp", description="HCSP 工具链")
    sub = ap.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("new", help="从模板生成 src/ 骨架")
    p.add_argument("--title", required=True)
    p.add_argument("--author", default="")
    p.add_argument("--subject", default="")
    p.add_argument("--grade", default="")
    p.add_argument("--subtitle", default="")
    p.add_argument("--pages", default="cover,bullets,summary",
                   help="逗号分隔的模板名，如 cover,bullets,media,summary")
    p.add_argument("--out", default="src")

    p = sub.add_parser("manifest", help="算出 manifest.json 并打印")
    p.add_argument("src")
    p.add_argument("--write", action="store_true", help="同时写回 src/manifest.json")

    p = sub.add_parser("validate", help="校验 src/")
    p.add_argument("src")
    p.add_argument("--json", action="store_true")

    p = sub.add_parser("pack", help="校验并打包成 .hcsp")
    p.add_argument("src")
    p.add_argument("--out", required=True)
    p.add_argument("--skip-validate", action="store_true")

    p = sub.add_parser("preview", help="生成分发文件夹（preview.html + resource/）")
    p.add_argument("src")
    p.add_argument("--out", required=True)

    p = sub.add_parser("build", help="preview + pack 一次出齐")
    p.add_argument("src")
    p.add_argument("--out", default="dist")

    a = ap.parse_args()
    cmd = a.cmd

    if cmd == "new":
        out = cmd_new(a)
        print(f"[hcsp] 已生成 {out}")
        print(f"       下一步：编辑 pages/*.html，然后 hcsp.py validate {a.out}")

    elif cmd == "manifest":
        src = Path(a.src).resolve()
        m = compute_manifest(src)
        if a.write:
            write_text(src / "manifest.json", json_bytes(m).decode("utf-8"))
            print(f"[hcsp] 已写 {src / 'manifest.json'}")
        print(json.dumps(m, ensure_ascii=False, indent=2))

    elif cmd == "validate":
        src = Path(a.src).resolve()
        r = validate_src(src)
        if a.json:
            print(json.dumps(r, ensure_ascii=False, indent=2))
        else:
            print_report(src, r)
        sys.exit(0 if r["ok"] else 1)

    elif cmd == "pack":
        src = Path(a.src).resolve()
        out = Path(a.out).resolve()
        info = cmd_pack(src, out, a.skip_validate)
        print(f"[hcsp] 已打包 {info['path']}")
        print(f"       {info['bytes']:,} 字节 · {info['entries']} 条目 · "
              f"{info['pages']} 页 · {info['resources']} 资源")
        print(f"       sha256 {info['sha256']}")
        print(f"       魔数 {'✓' if info['mimetype']['ok'] else '✗'} "
              f"偏移38={info['mimetype']['mime']}")

    elif cmd == "preview":
        src = Path(a.src).resolve()
        out = Path(a.out).resolve()
        info = cmd_preview(src, out)
        print(f"[hcsp] 已生成 {info['preview']}")
        print(f"       {info['pages']} 页 · preview.html {info['bytes']:,} 字节")

    elif cmd == "build":
        src = Path(a.src).resolve()
        out = Path(a.out).resolve()
        name = (compute_manifest(src)["meta"]["title"] or "course").strip()
        name = re.sub(r'[\\/:*?"<>|\s]+', "-", name) or "course"
        pv = cmd_preview(src, out / name)
        pk = cmd_pack(src, out / f"{name}.hcsp")
        print(f"[hcsp] 预览 {pv['preview']}")
        print(f"[hcsp] 包   {pk['path']}  ({pk['bytes']:,} 字节)")
        print(f"       魔数 {'✓' if pk['mimetype']['ok'] else '✗'} · "
              f"{pk['pages']} 页 · {pk['resources']} 资源")


if __name__ == "__main__":
    main()
