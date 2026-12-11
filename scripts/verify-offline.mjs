// B 版离线交接端到端核验（Playwright + Chromium）。
//
// 场景：
//   1) 启动项目服务器（serve.py），以全新持久化 profile 打开校样台；
//   2) 等 B 版三区预检 ready（三区实测成对宽 60px 均通过），核对面板展示；
//   3) 通过真实下载三件：入口单区（B-0）、服务柜台单区（B-2）、三区合册（0/1/2），
//      记录每件磁盘实收字节；
//   4) 彻底关闭首批浏览器，用**全新 profile、断网（offline）**的 Chromium 逐件打开
//      本地下载文件（file://），断言：
//        - 0 外部请求、0 页面错误，能独立呈现；
//        - 自检脚本报告每个区域写在 60px（B 版契约，非 A 版 36px）；
//        - 字形码位与区域一一对应（入口 E100/E105、换乘 E300/E305、柜台 E500/E505）；
//        - 单区件正文只含该区一处；合册依次包含 0/1/2 三区；
//        - 中阿文案 RTL、站码 LTR（方向正确）；
//        - 每件实收 ≤ 75 KiB；
//   5) 用全新离线页面把每件内嵌的 B 版字形与 A 版同号字形逐像素比对，
//      断言离线件字形**不等于** A 版旧字形（防“同号显示成旧字形”）；
//   6) 写出 reports/offline-handoff-report.json 与 reports/OFFLINE-HANDOFF.md。
//
// 用法：
//   node scripts/verify-offline.mjs
//   VERIFY_BASE_URL=http://127.0.0.1:8765 node scripts/verify-offline.mjs
//   PYTHON_BIN=/opt/python-3.12/bin/python3 node scripts/verify-offline.mjs

import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { createWriteStream, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
import { hash as sha256Hash } from 'node:crypto';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPORT_DIR = join(ROOT, 'reports');
const DOWNLOAD_DIR = join(REPORT_DIR, 'offline-downloads');
const PROFILE_ONLINE = join(ROOT, '.verify-offline-online-profile');
const PROFILE_OFFLINE = join(ROOT, '.verify-offline-offline-profile');
const PYTHON_BIN = process.env.PYTHON_BIN || 'python3';
const EXECUTABLE_PATH = process.env.VERIFY_EXECUTABLE_PATH || undefined;

const MAX_BYTES = 75 * 1024; // 75 KiB 上限
const B_WIDTH = 60;
const WIDTH_TOL = 1.5;

const CFG = {
  viewport: { width: 720, height: 640 },
  edition: 'B',
  maxBytes: MAX_BYTES,
  // 三件作物：key -> { kind, areas, stationCodes, stems, expectedFile }
  exports: {
    'single-0': {
      kind: 'single',
      areas: [0],
      stems: ['B-0'],
      codes: ['B12'],
      codepoints: [['U+E100', 'U+E105']],
      filename: 'offline-B-entry-area0.html',
      role: '入口值班员单区',
    },
    'single-2': {
      kind: 'single',
      areas: [2],
      stems: ['B-2'],
      codes: ['D09'],
      codepoints: [['U+E500', 'U+E505']],
      filename: 'offline-B-counter-area2.html',
      role: '服务柜台单区',
    },
    combined: {
      kind: 'combined',
      areas: [0, 1, 2],
      stems: ['B-0', 'B-1', 'B-2'],
      codes: ['B12', 'C04', 'D09'],
      codepoints: [['U+E100', 'U+E105'], ['U+E300', 'U+E305'], ['U+E500', 'U+E505']],
      filename: 'offline-B-all-regions.html',
      role: '巡查员三区合册',
    },
  },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const checkResults = [];
function check(name, pass, detail = '') {
  checkResults.push({ name, pass: !!pass, detail: typeof detail === 'string' ? detail : JSON.stringify(detail) });
  console.log(`[${pass ? 'PASS' : 'FAIL'}] ${name}${detail ? ' — ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''}`);
  if (!pass) throw new Error(`断言失败：${name} ${detail}`);
}

function getFreePort() {
  return new Promise((resolvePort, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolvePort(port));
    });
    server.on('error', reject);
  });
}

function fileBytes(path) {
  return statSync(path).size;
}

function sha256File(path) {
  return sha256Hash('sha256', readFileSync(path), 'hex');
}

async function startServer() {
  const baseUrlEnv = process.env.VERIFY_BASE_URL?.replace(/\/$/, '') || null;
  if (baseUrlEnv) {
    console.log(`[server] 复用外部服务器 ${baseUrlEnv}`);
    return { baseUrl: baseUrlEnv, proc: null };
  }
  const port = await getFreePort();
  const proc = spawn(PYTHON_BIN, ['serve.py', '--port', String(port)], {
    cwd: ROOT,
    env: { ...process.env, PYTHONUNBUFFERED: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const log = createWriteStream(join(REPORT_DIR, 'offline-server.log'));
  proc.stdout.on('data', (d) => log.write(d));
  proc.stderr.on('data', (d) => log.write(d));
  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 20000;
  for (;;) {
    try {
      const res = await fetch(`${baseUrl}/`, { signal: AbortSignal.timeout(1000) });
      if (res.ok) break;
    } catch {
      if (Date.now() > deadline) throw new Error('serve.py 启动超时');
      await sleep(200);
    }
  }
  console.log(`[server] ${baseUrl} (serve.py)`);
  return { baseUrl, proc };
}

/** 在线：打开校样台，等 B 版三区预检，真实下载三件 */
async function downloadArtifacts(baseUrl) {
  rmSync(PROFILE_ONLINE, { recursive: true, force: true });
  mkdirSync(DOWNLOAD_DIR, { recursive: true });
  const context = await chromium.launchPersistentContext(PROFILE_ONLINE, {
    headless: true,
    ...(EXECUTABLE_PATH ? { executablePath: EXECUTABLE_PATH } : {}),
    viewport: CFG.viewport,
    acceptDownloads: true,
    args: ['--no-first-run', '--no-default-browser-check'],
  });
  const page = context.pages()[0] || (await context.newPage());
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e)));

  await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForSelector('[data-handoff-status="ready"]', { timeout: 60000 });
  const preflight = await page.evaluate(() =>
    [...document.querySelectorAll('[data-handoff-area]')].map((tr) => ({
      area: Number(tr.getAttribute('data-handoff-area')),
      measuredWidth: Number(tr.getAttribute('data-measured-width')),
      text: tr.textContent.trim(),
    })));
  check('B 版三区预检 ready 且列出 0/1/2 三区', preflight.length === 3, preflight);
  check('预检三区实测成对宽均为 60px（B 版契约）',
    preflight.every((r) => Math.abs(r.measuredWidth - B_WIDTH) <= WIDTH_TOL),
    preflight.map((r) => `${r.area}:${r.measuredWidth}`));

  const downloads = {};
  for (const [key, spec] of Object.entries(CFG.exports)) {
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 30000 }),
      page.click(`[data-handoff="${key}"]`),
    ]);
    const suggested = download.suggestedFilename();
    const savePath = join(DOWNLOAD_DIR, suggested);
    await download.saveAs(savePath);
    // 等面板回写产物字节
    await page.waitForSelector(`[data-artifact-bytes="${key}"]`, { timeout: 30000 });
    const panelText = (await page.textContent(`[data-artifact-bytes="${key}"]`)) || '';
    const panelBytes = Number(panelText.match(/(\d+)\s*B\b/)?.[1] ?? NaN);
    downloads[key] = { path: savePath, filename: suggested, bytes: fileBytes(savePath), panelBytes, spec };
    console.log(`[download] ${key} -> ${suggested} ${downloads[key].bytes} B`);
  }

  const pageErrorList = [...pageErrors];
  await context.close();
  return { downloads, preflight, pageErrors: pageErrorList };
}

/** 离线：全新 profile 断网逐件打开 */
async function openOffline(downloads) {
  rmSync(PROFILE_OFFLINE, { recursive: true, force: true });
  const context = await chromium.launchPersistentContext(PROFILE_OFFLINE, {
    headless: true,
    ...(EXECUTABLE_PATH ? { executablePath: EXECUTABLE_PATH } : {}),
    viewport: CFG.viewport,
    offline: true,
    args: ['--no-first-run', '--no-default-browser-check'],
  });
  const results = {};
  for (const [key, dl] of Object.entries(downloads)) {
    const page = context.pages()[0] && Object.keys(results).length === 0 ? context.pages()[0] : await context.newPage();
    const external = [];
    const errors = [];
    page.on('request', (req) => {
      const u = req.url();
      if (!u.startsWith('file:') && !u.startsWith('data:') && !u.startsWith('blob:')) external.push(u);
    });
    page.on('requestfailed', (req) => {
      const u = req.url();
      if (!u.startsWith('file:') && !u.startsWith('data:') && !u.startsWith('blob:')) external.push(u + ' (failed)');
    });
    page.on('pageerror', (e) => errors.push(String(e)));

    await page.goto('file://' + dl.path, { waitUntil: 'load', timeout: 30000 });
    await page.waitForSelector('html[data-offline-ready="true"]', { timeout: 20000 });

    const info = await page.evaluate(() => {
      const selfcheck = JSON.parse(document.documentElement.getAttribute('data-offline-selfcheck') || '{}');
      const sections = [...document.querySelectorAll('section[data-area]')].map((s) => {
        const glyph = s.querySelector('[data-glyph]');
        const slot = s.querySelector('[data-mark-slot]');
        const wording = s.querySelector('.wording');
        const code = s.querySelector('.station-code');
        return {
          area: Number(s.getAttribute('data-area')),
          stem: s.getAttribute('data-font-stem'),
          stationCode: s.getAttribute('data-station-code'),
          glyphText: glyph ? glyph.textContent : '',
          codepoints: glyph ? Array.from(glyph.textContent).map((c) => 'U+' + c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')) : [],
          measuredAttr: glyph ? Number(glyph.getAttribute('data-measured-width')) : null,
          slotWidth: slot ? Math.round(slot.getBoundingClientRect().width * 100) / 100 : null,
          wordingDirection: wording ? getComputedStyle(wording).direction : null,
          codeDirection: code ? getComputedStyle(code).direction : null,
          textHasCode: s.textContent.includes(s.getAttribute('data-station-code')),
        };
      });
      return {
        kind: document.documentElement.getAttribute('data-artifact'),
        areasAttr: document.documentElement.getAttribute('data-areas'),
        selfcheck,
        sections,
      };
    });

    results[key] = { path: dl.path, external, errors, info, screenshot: join(REPORT_DIR, `offline-${key}.png`) };
    await page.screenshot({ path: results[key].screenshot, fullPage: true });
    await page.close();
  }
  await context.close();
  return results;
}

/** 离线像素比对：读取每件 HTML 内嵌字形与 A 版同号字形，逐像素比较 */
async function glyphAntiRegression(downloads) {
  const aFonts = {};
  const browser = await chromium.launch({ headless: true });
  const out = {};
  try {
    for (const [key, dl] of Object.entries(downloads)) {
      const html = readFileSync(dl.path, 'utf8');
      const embedded = {};
      for (const m of html.matchAll(/@font-face\{font-family:"(Offline-B-\d)";src:url\(data:font\/woff2;base64,([^)]+)\)/g)) {
        embedded[m[1].replace('Offline-', '')] = m[2];
      }
      const page = await browser.newPage({ viewport: { width: 320, height: 200 } });
      const faces = [];
      for (let area = 0; area < 3; area += 1) {
        const bStem = `B-${area}`;
        if (!embedded[bStem]) continue;
        const aSrc = readFileSync(join(ROOT, 'reference', 'fonts', `A-${area}.woff2`)).toString('base64');
        faces.push(`@font-face{font-family:Bemb;src:url(data:font/woff2;base64,${embedded[bStem]})}`);
        faces.push(`@font-face{font-family:Aref;src:url(data:font/woff2;base64,${aSrc})}`);
      }
      const pairs = Object.keys(embedded).map((stem) => {
        const area = Number(stem.split('-')[1]);
        const cps = CFG.exports[key].codepoints[CFG.exports[key].stems.indexOf(stem)] || [];
        const chars = cps.map((cp) => `&#x${cp.slice(2)};`).join('');
        return `<div class="row" data-stem="${stem}" data-area="${area}">
          <span class="b" style="font-family:Bemb">${chars}</span>
          <span class="a" style="font-family:Aref">${chars}</span>
        </div>`;
      }).join('\n');
      await page.setContent(`<!doctype html><meta charset=utf-8>
        <style>${faces.join('\n')} body{margin:0;background:#fff} .row{font-size:80px;line-height:1;white-space:pre;margin:12px;display:flex;gap:16px} .row span{display:inline-block;padding:4px}</style>
        ${pairs}`, { waitUntil: 'load' });
      await page.evaluate(() => document.fonts.ready);
      // 等一拍，确保自定义字体完成首次绘制
      await sleep(120);

      const cmp = {};
      for (const stem of Object.keys(embedded)) {
        const el = page.locator(`.row[data-stem="${stem}"] .b`);
        const elA = page.locator(`.row[data-stem="${stem}"] .a`);
        const shotB = await el.screenshot();
        const shotA = await elA.screenshot();
        const same = shotB.length === shotA.length && Buffer.compare(shotB, shotA) === 0;
        // 若两侧都渲染为空白像素，截图相等会误判；统计 B 侧是否真的画出了字形（非全白）
        const notBlank = await page.evaluate((sel) => {
          const node = document.querySelector(sel);
          if (!node) return false;
          const rect = node.getBoundingClientRect();
          // 用 canvas 重新布置该字形不可行（跨文档字体已加载，这里只做占用宽度检查）
          return rect.width > 40 && rect.height > 40;
        }, `.row[data-stem="${stem}"] .b`);
        cmp[stem] = { differsFromA: !same, bShotBytes: shotB.length, aShotBytes: shotA.length, bBoxOk: notBlank };
      }
      out[key] = cmp;
      await page.close();
    }
  } finally {
    await browser.close();
  }
  return out;
}

function renderMarkdown(report) {
  const L = [];
  L.push('# B 版离线交接核验报告');
  L.push('');
  L.push(`- 生成时间：${report.generatedAt}`);
  L.push(`- 结论：**${report.ok ? 'ALL CHECKS PASSED（交接成立）' : 'HAS FAILURES（交接未完成）'}**`);
  L.push(`- 环境：${report.environment.browser}`);
  L.push(`- Node：${report.environment.node}；Playwright：${report.environment.playwright}`);
  L.push('');
  L.push('## 交付三件（实收大小 / 出现区域 / 字宽）');
  L.push('');
  L.push('| 用途 | 文件 | 实收字节 | KiB | 区域 | 区域名 | 实测字宽 | 站码 | 字形子集 | 上限 |');
  L.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const row of report.artifacts) {
    L.push(`| ${row.role} | ${row.filename} | ${row.bytes} | ${(row.bytes / 1024).toFixed(2)} | ${row.areas.join('/')} | ${row.areaNames.join('、')} | ${row.widths.join(' / ')} px | ${row.codes.join(' / ')} | ${row.stems.join(', ')} | ≤ 75 KiB |`);
  }
  L.push('');
  L.push('## 断言结果');
  L.push('');
  L.push('| # | 检查 | 结果 | 细节 |');
  L.push('| --- | --- | --- | --- |');
  report.checks.forEach((c, i) => {
    L.push(`| ${i + 1} | ${c.name} | ${c.pass ? '✅ PASS' : '❌ FAIL'} | ${String(c.detail || '').replace(/\|/g, '\\|').slice(0, 200)} |`);
  });
  L.push('');
  L.push('## 与 A 版旧字形的逐像素对照（防“同号显示成旧字形”）');
  L.push('');
  L.push('| 件 | 区域 | B 版子集 vs A 版同号 |');
  L.push('| --- | --- | --- |');
  for (const row of report.glyphContrast) {
    L.push(`| ${row.key} | ${row.area} | ${row.differsFromA ? '✅ 不同（确为 B 版）' : '❌ 相同（误用旧字形）'} |`);
  }
  L.push('');
  L.push('## 复现命令');
  L.push('');
  L.push('```bash');
  L.push('/opt/python-3.12/bin/python3 scripts/build-offline-fonts.py   # 生成/校验 B 版最小字形子集');
  L.push('npm install && npm run build');
  L.push('npm run verify:offline   # 断网 Chromium 实下载并逐件打开');
  L.push('```');
  L.push('');
  return L.join('\n');
}

async function main() {
  mkdirSync(REPORT_DIR, { recursive: true });
  rmSync(DOWNLOAD_DIR, { recursive: true, force: true });
  mkdirSync(DOWNLOAD_DIR, { recursive: true });

  const report = {
    generatedAt: new Date().toISOString(),
    ok: false,
    conditions: { maxBytes: MAX_BYTES, expectedWidth: B_WIDTH, widthTolerance: WIDTH_TOL, viewport: CFG.viewport },
    environment: {},
    checks: checkResults,
    artifacts: [],
    glyphContrast: [],
    failures: [],
  };
  let server = { baseUrl: null, proc: null };

  try {
    server = await startServer();
    const online = await downloadArtifacts(server.baseUrl);

    // 逐件断言下载文件名与大小
    for (const [key, dl] of Object.entries(online.downloads)) {
      const spec = CFG.exports[key];
      check(`${spec.role}（${key}）下载文件名正确：${spec.filename}`, dl.filename === spec.filename, dl.filename);
      check(`${spec.role}（${key}）实收 ${dl.bytes} 字节 ≤ 75 KiB`, dl.bytes <= MAX_BYTES, { bytes: dl.bytes, max: MAX_BYTES });
      check(`${spec.role}（${key}）面板回写字节 ${dl.panelBytes} 与磁盘实收一致`, dl.panelBytes === dl.bytes, {
        panelBytes: dl.panelBytes,
        diskBytes: dl.bytes,
      });
      dl.sha256 = sha256File(dl.path);
    }
    check('在线会话无未捕获页面错误', online.pageErrors.length === 0, online.pageErrors);

    // 离线逐件打开
    const offline = await openOffline(online.downloads);
    const glyph = await glyphAntiRegression(online.downloads);

    for (const [key, spec] of Object.entries(CFG.exports)) {
      const r = offline[key];
      const dl = online.downloads[key];
      const info = r.info;
      const sections = info.sections.slice().sort((a, b) => a.area - b.area);

      check(`${spec.role}（${key}）断网打开可独立呈现（就绪自检通过）`, info.selfcheck && info.selfcheck.areas.length === spec.areas.length, info.selfcheck);
      check(`${spec.role}（${key}）断网打开 0 外部请求`, r.external.length === 0, r.external.slice(0, 5));
      check(`${spec.role}（${key}）断网打开无页面错误`, r.errors.length === 0, r.errors.slice(0, 5));
      check(`${spec.role}（${key}）正文区域序列为 ${spec.areas.join('/')}`,
        JSON.stringify(sections.map((s) => s.area)) === JSON.stringify(spec.areas),
        sections.map((s) => s.area));
      if (spec.kind === 'single') {
        check(`${spec.role}（${key}）正文只含该区一处（section 数 = 1）`, sections.length === 1, sections.length);
        check(`${spec.role}（${key}）正文未出现其它区域站码`,
          !sections[0] || spec.codes.every((c) => info.sections.length === 1 && info.sections[0].stationCode === c),
          sections.map((s) => s.stationCode));
      } else {
        check(`${spec.role}（${key}）合册可依次查完全部三区（section 数 = 3）`, sections.length === 3, sections.length);
      }
      check(`${spec.role}（${key}）实测成对宽全部为 60px（B 版，非 A 版 36px）`,
        sections.every((s) => Math.abs((s.measuredAttr ?? NaN) - B_WIDTH) <= WIDTH_TOL),
        sections.map((s) => `${s.area}:${s.measuredAttr}`));
      check(`${spec.role}（${key}）字形码位与区域对应正确`,
        JSON.stringify(sections.map((s) => s.codepoints)) === JSON.stringify(spec.codepoints),
        sections.map((s) => s.codepoints.join(' ')));
      check(`${spec.role}（${key}）B 版字形子集与区域对应（${spec.stems.join(', ')}）`,
        JSON.stringify(sections.map((s) => s.stem)) === JSON.stringify(spec.stems), sections.map((s) => s.stem));
      check(`${spec.role}（${key}）中阿文案 RTL、站码 LTR（方向正确）`,
        sections.every((s) => s.wordingDirection === 'rtl' && s.codeDirection === 'ltr'),
        sections.map((s) => `${s.wordingDirection}/${s.codeDirection}`));
      check(`${spec.role}（${key}）符号槽宽度 = 实测字宽 60px`,
        sections.every((s) => Math.abs(s.slotWidth - B_WIDTH) <= WIDTH_TOL),
        sections.map((s) => s.slotWidth));
      check(`${spec.role}（${key}）站码文本完整出现`, sections.every((s) => s.textHasCode), sections.map((s) => s.stationCode));

      // 防旧字形：每个区域 B 版子集与 A 版同号逐像素不同
      const cmp = glyph[key] || {};
      for (const stem of spec.stems) {
        const differs = cmp[stem]?.differsFromA;
        check(`${spec.role}（${key}）${stem} 字形与 A 版同号字形逐像素不同（确为 B 版轮廓）`, differs === true,
          { differsFromA: differs, detail: cmp[stem] });
        report.glyphContrast.push({ key, area: stem, differsFromA: differs === true });
      }

      report.artifacts.push({
        key,
        role: spec.role,
        filename: dl.filename,
        bytes: dl.bytes,
        sha256: dl.sha256,
        areas: sections.map((s) => s.area),
        areaNames: sections.map((s) => ({ 0: '车站入口', 1: '换乘通道', 2: '服务柜台' })[s.area]),
        widths: sections.map((s) => s.measuredAttr),
        codes: sections.map((s) => s.stationCode),
        stems: sections.map((s) => s.stem),
        externalRequests: r.external.length,
        offlineScreenshot: `reports/offline-${key}.png`,
      });
    }

    report.environment = {
      node: process.version,
      playwright: JSON.parse(readFileSync(join(ROOT, 'node_modules/playwright/package.json'), 'utf8')).version,
      browser: `Chromium ${(await chromium.launch({ headless: true }).then(async (b) => {
        const p = await b.newPage();
        const ua = await p.evaluate(() => navigator.userAgent);
        await b.close();
        return ua.match(/(?:Headless)?Chrome\/([\d.]+)/)?.[1] || 'unknown';
      }))}`,
    };
  } catch (err) {
    report.failures.push(String(err?.stack || err));
    console.error('[ERROR] 场景中断：', err?.message || err);
  } finally {
    if (server.proc) {
      server.proc.kill('SIGTERM');
      await sleep(200);
      try {
        server.proc.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
    report.checks = checkResults;
    report.ok = report.failures.length === 0 && checkResults.every((c) => c.pass);
    writeFileSync(join(REPORT_DIR, 'offline-handoff-report.json'), JSON.stringify(report, null, 2));
    writeFileSync(join(REPORT_DIR, 'OFFLINE-HANDOFF.md'), renderMarkdown(report));
    console.log('\n================ 离线交接核验汇总 ================');
    console.log(`断言 ${checkResults.filter((c) => c.pass).length}/${checkResults.length} 通过；总体 ${report.ok ? 'PASS' : 'FAIL'}`);
    console.log('报告：reports/offline-handoff-report.json / reports/OFFLINE-HANDOFF.md');
    process.exit(report.ok ? 0 : 1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(2);
});
