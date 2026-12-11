import { MARK_FONT_SIZE_PX, PROOFS, type AreaIndex, type ProofDef } from '../domain';
import { assetUrl } from './urls';
import { loadWidthTable, widthFromTable } from './widths';

// B 版离线校样生成。
//
// 交付三件可单独打开的离线 HTML：
//   - 车站入口单区（B-0，仅正文这一处）
//   - 服务柜台单区（B-2，仅正文这一处）
//   - 三区合册（B-0/B-1/B-2，可依次查完全部区域）
//
// “旧件”问题：旧离线件把 A/B 两版整套字形都塞进去，压小时可能按码位取到
// A 版旧轮廓，使同号的新符号显示成旧字形。本实现只内嵌每个区域的**最小 B 版
// 字形子集**（public/offline/glyphs/B-*.woff2，由 scripts/build-offline-fonts.py
// 从 B 版分区字形精确抽取并逐条校验轮廓），不混入 A 版或其它区域字形。
//
// 每件在生成时都会把要内嵌的字体真正加载进 FontFace 并以 canvas 量宽，
// 只有实测成对宽与 B 版契约（40px 下 60px）吻合才产出，确保“真实 B 版符号”。

export interface OfflineRegionSpec {
  area: AreaIndex;
  areaName: string;
  stationCode: string;
  wording: string;
  symbolPair: [string, string];
  /** B 版本区字形子集主干：B-0 / B-1 / B-2 */
  stem: string;
}

export interface OfflineExportDef {
  key: string;
  kind: 'single' | 'combined';
  areas: AreaIndex[];
  filename: string;
  title: string;
}

export interface OfflineRegionResult {
  area: AreaIndex;
  areaName: string;
  stationCode: string;
  stem: string;
  family: string;
  widthFromTable: number;
  measuredWidth: number;
  pairCodepoints: string[];
  fontBytes: number;
}

export interface OfflineArtifact {
  key: string;
  kind: 'single' | 'combined';
  filename: string;
  title: string;
  areas: AreaIndex[];
  html: string;
  bytes: number;
  regions: OfflineRegionResult[];
}

/** B 版字形在 40px 字号下的成对契约宽度；字宽表不可用时兜底 */
const B_PAIR_WIDTH_AT_40 = 60;
const WIDTH_TOLERANCE_PX = 1.5;

const proofByArea = new Map<number, ProofDef>(PROOFS.map((p) => [p.area, p]));

export function bRegionSpec(area: AreaIndex): OfflineRegionSpec {
  const p = proofByArea.get(area);
  if (!p) throw new Error(`未知区域序号 ${area}`);
  return {
    area,
    areaName: p.areaName,
    stationCode: p.stationCode,
    wording: p.wording,
    symbolPair: p.symbolPair,
    stem: `B-${area}`,
  };
}

export const OFFLINE_EXPORTS: readonly OfflineExportDef[] = [
  {
    key: 'single-0',
    kind: 'single',
    areas: [0],
    filename: 'offline-B-entry-area0.html',
    title: 'B 版 · 车站入口单区校样',
  },
  {
    key: 'single-2',
    kind: 'single',
    areas: [2],
    filename: 'offline-B-counter-area2.html',
    title: 'B 版 · 服务柜台单区校样',
  },
  {
    key: 'combined',
    kind: 'combined',
    areas: [0, 1, 2],
    filename: 'offline-B-all-regions.html',
    title: 'B 版 · 三区合册离线校样',
  },
];

const escapeHtml = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

const pairToEntities = (pair: [string, string]): string =>
  pair.map((ch) => `&#x${ch.codePointAt(0)!.toString(16).toUpperCase()};`).join('');

const pairToCodepoints = (pair: [string, string]): string[] =>
  pair.map((ch) => `U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`);

async function loadGlyphSubset(stem: string): Promise<ArrayBuffer> {
  const res = await fetch(assetUrl(`offline/glyphs/${stem}.woff2`));
  if (!res.ok) throw new Error(`缺少 B 版字形子集 offline/glyphs/${stem}.woff2（HTTP ${res.status}）`);
  const buffer = await res.arrayBuffer();
  if (buffer.byteLength === 0) throw new Error(`B 版字形子集 offline/glyphs/${stem}.woff2 为空`);
  return buffer;
}

/**
 * 离线交接预检：把三个 B 版最小字形子集逐一真正加载并以 canvas 量宽，
 * 全部命中 60px B 版契约才视为“B 版三区材料可用”。此预检不依赖牌卡到货记录，
 * 只验证“内嵌进离线件的字形确实是 B 版轮廓、宽度正确”。
 */
export async function probeOfflineMaterials(): Promise<OfflineRegionResult[]> {
  const table = await loadWidthTable('B').catch(() => null);
  const results: OfflineRegionResult[] = [];
  for (const area of [0, 1, 2] as AreaIndex[]) {
    const spec = bRegionSpec(area);
    const buffer = await loadGlyphSubset(spec.stem);
    const base64 = toBase64(buffer);
    const measuredWidth = await verifyEmbeddedGlyph(spec, base64);
    results.push({
      area,
      areaName: spec.areaName,
      stationCode: spec.stationCode,
      stem: spec.stem,
      family: `Offline-${spec.stem}`,
      widthFromTable: table ? Math.round(widthFromTable(table, area, MARK_FONT_SIZE_PX) * 100) / 100 : 60,
      measuredWidth: Math.round(measuredWidth * 100) / 100,
      pairCodepoints: pairToCodepoints(spec.symbolPair),
      fontBytes: buffer.byteLength,
    });
  }
  return results;
}

/** 生成前的硬校验：把待内嵌字形真正加载并以 canvas 量宽，必须是 B 版 60px 契约 */
async function verifyEmbeddedGlyph(spec: OfflineRegionSpec, base64: string): Promise<number> {
  const family = `Offline-verify-${spec.stem}`;
  const face = new FontFace(family, `url(data:font/woff2;base64,${base64})`);
  await face.load();
  document.fonts.add(face);
  const pair = spec.symbolPair.join('');
  try {
    await document.fonts.load(`${MARK_FONT_SIZE_PX}px "${family}"`, pair);
  } catch {
    // 某些环境不接受 font shorthand，量宽仍继续
  }
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建 canvas 上下文，不能校验字形宽度');
  ctx.font = `${MARK_FONT_SIZE_PX}px "${family}", monospace`;
  const measured = ctx.measureText(pair).width;
  if (!Number.isFinite(measured) || Math.abs(measured - B_PAIR_WIDTH_AT_40) > WIDTH_TOLERANCE_PX) {
    throw new Error(
      `B 版字形校验未通过（${spec.stem}）：实测成对宽 ${Number.isFinite(measured) ? measured.toFixed(1) : 'NaN'}px，` +
      `期望 ${B_PAIR_WIDTH_AT_40}px。若显示为 36px 则说明取到了 A 版旧字形。`,
    );
  }
  return measured;
}

function sectionHtml(
  spec: OfflineRegionSpec,
  region: OfflineRegionResult,
  order: number,
  total: number,
): string {
  const idx = spec.wording.indexOf(spec.stationCode);
  const before = idx >= 0 ? spec.wording.slice(0, idx) : spec.wording;
  const after = idx >= 0 ? spec.wording.slice(idx + spec.stationCode.length) : '';
  return [
    `  <section id="area-${spec.area}" class="proof-section" data-area="${spec.area}"`,
    `    data-area-name="${escapeHtml(spec.areaName)}" data-station-code="${escapeHtml(spec.stationCode)}"`,
    `    data-font-stem="${spec.stem}" data-edition="B" data-order="${order}/${total}" data-mark-width="${region.measuredWidth}">`,
    `    <h2><span class="area-index">${order}/${total}</span> ${escapeHtml(spec.areaName)} <span class="edition-badge">B 版</span></h2>`,
    `    <p class="proof-line">`,
    `      <span class="mark-slot" data-mark-slot="true" style="width:${region.measuredWidth}px">`,
    `        <span class="glyph" data-glyph="true" data-font="${region.family}" data-expected-width="${region.measuredWidth}"`,
    `          aria-label="${escapeHtml(spec.areaName)}成对导向符号" role="img">${pairToEntities(spec.symbolPair)}</span>`,
    `      </span>`,
    `      <bdi class="wording" dir="rtl">${escapeHtml(before)}<span class="station-code" dir="ltr"`,
    `        data-station-code="${escapeHtml(spec.stationCode)}">${escapeHtml(spec.stationCode)}</span>${escapeHtml(after)}</bdi>`,
    `    </p>`,
    `    <p class="meta">站码 <strong>${escapeHtml(spec.stationCode)}</strong> · 版次 <strong>B</strong> · 区域序号 ${spec.area}</p>`,
    `  </section>`,
  ].join('\n');
}

const BASE_CSS = `
:root{color-scheme:light}
*{box-sizing:border-box}
body{margin:0;padding:24px;background:#edf2f0;color:#17302d;font-family:system-ui,-apple-system,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei","WenQuanYi Zen Hei","DejaVu Sans",sans-serif;line-height:1.55}
.artifact-head{max-width:760px;margin:0 auto 16px}
.artifact-head h1{margin:0 0 4px;font-size:22px}
.subtitle{margin:0;color:#5c746f;font-size:13px}
.toc{max-width:760px;margin:0 auto 14px;display:flex;gap:10px;flex-wrap:wrap}
.toc a{padding:4px 12px;border:1px solid #c4d2ce;border-radius:999px;background:#fff;color:#0a4f4c;text-decoration:none;font-size:13px}
.proof-section{max-width:760px;margin:0 auto 14px;background:#fff;border:1px solid #c4d2ce;border-radius:12px;padding:16px 18px}
.proof-section h2{margin:0 0 12px;font-size:16px;display:flex;align-items:center;gap:8px}
.area-index{font-family:ui-monospace,monospace;font-size:12px;font-weight:700;color:#fff;background:#0a4f4c;border-radius:6px;padding:2px 8px}
.edition-badge{font-size:12px;font-weight:700;color:#c2410c;background:#fff1e3;border:1px solid #f6b98a;border-radius:999px;padding:1px 9px}
.proof-line{display:flex;align-items:center;gap:14px;margin:0;min-height:64px}
.mark-slot{display:inline-flex;justify-content:flex-start;flex:0 0 auto;overflow:hidden}
.glyph{font-size:40px;line-height:1;display:inline-block;white-space:pre}
.wording{font-size:22px;line-height:1.4}
.station-code{font-family:ui-monospace,SFMono-Regular,"DejaVu Sans Mono",Menlo,Consolas,monospace;font-weight:700;direction:ltr;unicode-bidi:isolate;background:#e3edff;color:#1d4ed8;border-radius:4px;padding:0 4px}
.meta{margin:10px 0 0;color:#5c746f;font-size:12.5px}
.artifact-foot{max-width:760px;margin:8px auto 0;color:#5c746f;font-size:12px;line-height:1.7}
`;

const SELF_CHECK_SCRIPT = `
(function () {
  function measure() {
    var sections = [].slice.call(document.querySelectorAll('section[data-area]'));
    var canvas = document.createElement('canvas');
    var ctx = canvas.getContext('2d');
    var result = { areas: [], widths: {}, families: {}, checks: {} };
    sections.forEach(function (section) {
      var area = section.getAttribute('data-area');
      var stem = section.getAttribute('data-font-stem');
      var family = 'Offline-' + stem;
      var glyph = section.querySelector('[data-glyph]');
      var pair = glyph ? glyph.textContent : '';
      if (ctx) {
        ctx.font = '40px "' + family + '", monospace';
        var w = ctx.measureText(pair).width;
        result.widths[area] = Math.round(w * 100) / 100;
        if (glyph) glyph.setAttribute('data-measured-width', String(Math.round(w * 100) / 100));
      }
      result.areas.push(Number(area));
      result.families[area] = family;
      try { result.checks[area] = document.fonts.check('40px "' + family + '"', pair); } catch (e) { result.checks[area] = false; }
    });
    document.documentElement.setAttribute('data-offline-selfcheck', JSON.stringify(result));
    document.documentElement.setAttribute('data-offline-ready', 'true');
  }
  function start() {
    var fonts = [].slice.call(document.querySelectorAll('section[data-area]')).map(function (s) {
      return s.getAttribute('data-font-stem');
    });
    Promise.all(fonts.map(function (stem) {
      return document.fonts.load('40px "Offline-' + stem + '", monospace', '\\uE100\\uE300\\uE500').catch(function () {});
    }))
      .then(function () { return document.fonts.ready; })
      .then(measure, measure);
  }
  if (document.readyState === 'complete') start();
  else window.addEventListener('load', start);
})();
`;

export async function buildOfflineProof(def: OfflineExportDef): Promise<OfflineArtifact> {
  const table = await loadWidthTable('B').catch(() => null);
  const regions: OfflineRegionResult[] = [];
  const fontFacesCss: string[] = [];

  for (const area of def.areas) {
    const spec = bRegionSpec(area);
    const widthFromTableValue = table
      ? widthFromTable(table, area, MARK_FONT_SIZE_PX)
      : B_PAIR_WIDTH_AT_40;
    const buffer = await loadGlyphSubset(spec.stem);
    const base64 = toBase64(buffer);
    const measuredWidth = await verifyEmbeddedGlyph(spec, base64);
    const family = `Offline-${spec.stem}`;
    fontFacesCss.push(
      `@font-face{font-family:"${family}";src:url(data:font/woff2;base64,${base64}) format("woff2");font-display:block;}`,
    );
    regions.push({
      area,
      areaName: spec.areaName,
      stationCode: spec.stationCode,
      stem: spec.stem,
      family,
      widthFromTable: Math.round(widthFromTableValue * 100) / 100,
      measuredWidth: Math.round(measuredWidth * 100) / 100,
      pairCodepoints: pairToCodepoints(spec.symbolPair),
      fontBytes: buffer.byteLength,
    });
  }

  const total = regions.length;
  const sections = regions
    .map((region, i) => sectionHtml(bRegionSpec(region.area), region, i + 1, total))
    .join('\n');

  const toc = def.kind === 'combined'
    ? `  <nav class="toc" aria-label="区域索引">\n${regions
        .map((r, i) => `    <a href="#area-${r.area}">${i + 1} · ${escapeHtml(r.areaName)}</a>`)
        .join('\n')}\n  </nav>\n`
    : '';

  const footText = def.kind === 'combined'
    ? '本件为 B 版三区合册离线校样：可依次查完车站入口、换乘通道、服务柜台三个区域，全部导向符号为 B 版字形轮廓，中阿混排站码方向固定，资源已全部内嵌，断网可单独打开。'
    : `本件为 B 版单区离线校样：正文仅含「${escapeHtml(regions[0].areaName)}」这一处，导向符号为 B 版字形轮廓，中阿混排站码方向固定，资源已全部内嵌，断网可单独打开。`;

  const html = [
    '<!doctype html>',
    `<html lang="zh-CN" data-artifact="${def.kind}" data-areas="${def.areas.join(',')}" data-edition="B">`,
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(def.title)}</title>`,
    '<style>',
    fontFacesCss.join('\n'),
    BASE_CSS.trim(),
    '</style>',
    '</head>',
    '<body>',
    '  <header class="artifact-head">',
    `    <h1>${escapeHtml(def.title)}</h1>`,
    '    <p class="subtitle">印制班批次 BATCH-197 · B 版字形实绘 · 断网可单独打开的离线校样</p>',
    '  </header>',
    toc,
    '  <main>',
    sections,
    '  </main>',
    `  <footer class="artifact-foot"><p>${footText}</p></footer>`,
    `<script>${SELF_CHECK_SCRIPT}</script>`,
    '</body>',
    '</html>',
    '',
  ].join('\n');

  const bytes = new TextEncoder().encode(html).byteLength;

  return {
    key: def.key,
    kind: def.kind,
    filename: def.filename,
    title: def.title,
    areas: def.areas,
    html,
    bytes,
    regions,
  };
}

/** 在浏览器内生成并触发下载，返回产物元数据（供页面面板与核验脚本读取） */
export async function downloadOfflineProof(def: OfflineExportDef): Promise<OfflineArtifact> {
  const artifact = await buildOfflineProof(def);
  const blob = new Blob([artifact.html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = artifact.filename;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return artifact;
}
