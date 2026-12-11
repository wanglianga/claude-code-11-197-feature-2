#!/usr/bin/env python3
"""生成 B 版离线校样用的最小字形子集，并产出字形来源证明。

背景与“旧件”问题
-------------------
随题字形有 A、B 两版，同一区域使用**相同的私用区码位**（如入口区都是
U+E100/U+E105），但轮廓不同。旧离线件把另一版整套字形也塞了进去，压小
（子集化）时又可能按码位取到旧版轮廓，于是“同号的新符号显示成旧字形”。

本脚本从**B 版分区字形** `public/fonts/B-{0,1,2}.woff2` 精确抽取该区成对
符号的两个码位，生成 `public/offline/glyphs/B-{0,1,2}.woff2`。子集化只
保留这两个码位，**不混入任何其他区域或 A 版字形**。脚本随后用记录笔逐条
比较轮廓指令与前进宽度，断言子集轮廓与 B 版源字形**完全一致**（并可与
A 版同号字形不同），否则以非零码退出。

用法：
    /opt/python-3.12/bin/python3 scripts/build-offline-fonts.py
输出：
    public/offline/glyphs/B-{0,1,2}.woff2
    reports/offline-font-provenance.json
"""

from __future__ import annotations

import hashlib
import json
import os
import sys

from fontTools import subset
from fontTools.pens.recordingPen import RecordingPen
from fontTools.ttLib import TTFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC_DIR = os.path.join(ROOT, "public", "fonts")
OUT_DIR = os.path.join(ROOT, "public", "offline", "glyphs")
REPORT = os.path.join(ROOT, "reports", "offline-font-provenance.json")

# 区域 -> (B 版源子集主干, 该区成对符号的两个码位)
REGIONS = {
    0: ("B-0", [0xE100, 0xE105]),
    1: ("B-1", [0xE300, 0xE305]),
    2: ("B-2", [0xE500, 0xE505]),
}

# 用于演示“同号旧字形”的可选 A 版对照（入口区 A-0 随工程提供）
A_CONTRAST = {0: "A-0"}


def glyph_signature(font: TTFont, codepoint: int) -> dict:
    """返回某码位字形的规范轮廓签名：解卷后的绘制指令 + 前进宽度。"""
    cmap = font.getBestCmap()
    if codepoint not in cmap:
        raise KeyError(f"{os.path.basename(font.reader.file.name)} 缺少码位 U+{codepoint:04X}")
    glyph_name = cmap[codepoint]
    glyph_set = font.getGlyphSet()
    pen = RecordingPen()
    glyph_set[glyph_name].draw(pen)  # 解卷组合字形
    ops = [[op, _norm_args(args)] for op, args in pen.value]
    advance = font["hmtx"][glyph_name][0]
    payload = json.dumps([ops, advance], separators=(",", ":"), ensure_ascii=True)
    return {
        "glyphName": glyph_name,
        "advance": advance,
        "ops": len(ops),
        "signature": hashlib.sha256(payload.encode("utf-8")).hexdigest(),
    }


def _norm_args(args):
    out = []
    for item in args:
        if isinstance(item, tuple):
            out.append([round(float(v), 4) for v in item])
        elif item is None:
            out.append(None)
        else:
            out.append(item)
    return out


def subset_region(stem: str, codepoints: list[int], out_path: str) -> None:
    options = subset.Options()
    options.flavor = "woff2"
    options.layout_features = []          # 不含排版特性，只留字形轮廓
    options.name_IDs = [1, 2, 3, 4, 5, 6]
    options.name_legacy = True
    options.name_languages = ["en"]
    options.notdef_outline = True
    options.recommended_glyphs = True
    options.glyph_names = True

    font = subset.load_font(os.path.join(SRC_DIR, f"{stem}.woff2"), options)
    subsetter = subset.Subsetter(options=options)
    subsetter.populate(unicodes=codepoints)
    subsetter.subset(font)
    font.save(out_path)


def file_sha256(path: str) -> str:
    with open(path, "rb") as fh:
        return hashlib.sha256(fh.read()).hexdigest()


def main() -> int:
    os.makedirs(OUT_DIR, exist_ok=True)
    os.makedirs(os.path.dirname(REPORT), exist_ok=True)

    report = {"generatedBy": "scripts/build-offline-fonts.py", "regions": {}}
    failures: list[str] = []

    for area, (stem, codepoints) in REGIONS.items():
        src_path = os.path.join(SRC_DIR, f"{stem}.woff2")
        out_path = os.path.join(OUT_DIR, f"{stem}.woff2")
        if not os.path.exists(src_path):
            failures.append(f"缺少 B 版源字形 {src_path}")
            continue

        subset_region(stem, codepoints, out_path)

        src_font = TTFont(src_path)
        out_font = TTFont(out_path)
        out_cmap = out_font.getBestCmap()

        glyphs = []
        for cp in codepoints:
            src_sig = glyph_signature(src_font, cp)
            if cp not in out_cmap:
                failures.append(f"{stem}: 子集缺少 U+{cp:04X}")
                continue
            out_sig = glyph_signature(out_font, cp)
            equal = src_sig["signature"] == out_sig["signature"]
            if not equal:
                failures.append(
                    f"{stem}: U+{cp:04X} 子集轮廓与 B 版源不一致"
                    f"（src={src_sig['signature'][:12]} out={out_sig['signature'][:12]}）"
                )
            entry = {
                "codepoint": f"U+{cp:04X}",
                "advance": out_sig["advance"],
                "outlineEqualsB": equal,
                "bSourceSignature": src_sig["signature"],
                "subsetSignature": out_sig["signature"],
            }
            if area in A_CONTRAST:
                a_path = os.path.join(SRC_DIR, f"{A_CONTRAST[area]}.woff2")
                if os.path.exists(a_path):
                    a_sig = glyph_signature(TTFont(a_path), cp)
                    entry["aContrast"] = {
                        "source": A_CONTRAST[area],
                        "signature": a_sig["signature"],
                        "differsFromB": a_sig["signature"] != src_sig["signature"],
                        "advance": a_sig["advance"],
                    }
            glyphs.append(entry)

        report["regions"][str(area)] = {
            "stem": stem,
            "source": f"public/fonts/{stem}.woff2",
            "subset": f"public/offline/glyphs/{stem}.woff2",
            "sourceBytes": os.path.getsize(src_path),
            "subsetBytes": os.path.getsize(out_path),
            "sourceSha256": file_sha256(src_path),
            "subsetSha256": file_sha256(out_path),
            "glyphCount": len(out_font.getGlyphOrder()),
            "glyphs": glyphs,
        }
        print(
            f"[ok] 区域{area} {stem}: 源 {os.path.getsize(src_path)}B -> 子集 "
            f"{os.path.getsize(out_path)}B，字形 {len(out_font.getGlyphOrder())} 个，"
            f"轮廓与 B 版一致={all(g['outlineEqualsB'] for g in glyphs)}"
        )

    report["failures"] = failures
    report["ok"] = not failures
    with open(REPORT, "w", encoding="utf-8") as fh:
        json.dump(report, fh, ensure_ascii=False, indent=2)

    if failures:
        print("[FAIL] 字形子集校验未通过：", file=sys.stderr)
        for f in failures:
            print("  -", f, file=sys.stderr)
        return 1
    print(f"[done] 字形来源证明写入 {os.path.relpath(REPORT, ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
