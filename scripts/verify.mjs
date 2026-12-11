// 批次校样端到端核验 harness（Playwright + Chromium）。
//
// 严格按题目条件执行：
//   - 720×640 视口、全新持久化 profile（空缓存）
//   - CDP CPU 4× 降速
//   - CDP 网络节流：下载 300 KiB/s、往返 100 ms
//   - 由项目根 serve.py 提供 dist，并对 /fonts/B-* 施加额外 300ms 延时
//   - P03 首次到货记录 delivery/B-2.json 为 active=false，复查走 B-2-retry.json
//
// 场景顺序（与题面一致）：
//   1) 导航后先等 P01/P02 正确版次字形实绘并签认；
//   2) P03 尚不能签时核对前两条结构化记录与签认按钮禁用态；
//   3) 点击“复查到货”，待 P03 正确成形后核对三块实际字形/几何位移/传输字节；
//   4) 签认 P03，断言整批完成与 115KiB 字形预算；
//   5) 关页重开（同 profile 新页面）核对三条记录；
//   6) 关闭浏览器后用同一 profile 重启，再次核对记录持久化。
//
// 用法：
//   node scripts/verify.mjs                 # 自动启动 serve.py
//   VERIFY_BASE_URL=http://127.0.0.1:8765 node scripts/verify.mjs  # 复用已运行服务器
//   PYTHON_BIN=/opt/python-3.12/bin/python3 node scripts/verify.mjs

import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPORT_DIR = join(ROOT, 'reports');
const PROFILE_DIR = join(ROOT, '.verify-profile');
const PYTHON_BIN = process.env.PYTHON_BIN || 'python3';
// 默认使用 Playwright 解析的 Chromium（本容器内为可正常启动的 Headless Shell，
// 同为 Chromium 140，完整支持 CDP 节流/缓存清理/截图）；如环境提供可运行的完整
// Chromium，可用 VERIFY_EXECUTABLE_PATH 指定。
const EXECUTABLE_PATH = process.env.VERIFY_EXECUTABLE_PATH || undefined;
const PLAYWRIGHT_VERSION = JSON.parse(readFileSync(join(ROOT, 'node_modules/playwright/package.json'), 'utf8')).version;

const CFG = {
  viewport: { width: 720, height: 640 },
  deviceScaleFactor: 1,
  cpuRate: 4,
  downloadThroughputBytesPerSec: 300 * 1024, // 300 KiB/s
  uploadThroughputBytesPerSec: 300 * 1024,
  rttMs: 100,
  bFontExtraDelayMs: 300,
  glyphBudgetBytes: 115 * 1024, // 115 KiB
  maxStationShiftPx: 4,
  glyphWidthTolerancePx: 1.5,
  ids: ['P01', 'P02', 'P03'],
  expected: {
    P01: { edition: 'A', area: 0, stationCode: 'B12', widthAt40: 36, font: 'A-0', file: 'A-0.woff2', fileBytes: 18152, record: 'delivery/A-0.json' },
    P02: { edition: 'B', area: 1, stationCode: 'C04', widthAt40: 60, font: 'B-1', file: 'B-1.woff2', fileBytes: 18580, record: 'delivery/B-1.json' },
    P03: { edition: 'B', area: 2, stationCode: 'D09', widthAt40: 60, font: 'B-2', file: 'B-2.woff2', record: 'delivery/B-2.json', retryRecord: 'delivery/B-2-retry.json', fileBytes: 18664 },
  },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

// 在页面文档起点注入：以 50ms 间隔记录站码与槽位的几何数据，
// 用于计算“等待 → 正确出画”期间站码文字的最大横向位移。
const GEOMETRY_INIT_SCRIPT = `
(() => {
  window.__GEOM_SAMPLES__ = [];
  const t0 = performance.now();
  const tick = () => {
    const t = performance.now() - t0;
    for (const id of ['P01','P02','P03']) {
      const card = document.querySelector('article[data-proof="' + id + '"]');
      if (!card) continue;
      const code = card.querySelector('[data-station-code]');
      const slot = card.querySelector('[data-mark-slot]');
      const glyph = card.querySelector('[data-glyph]');
      if (!code) continue;
      const cr = code.getBoundingClientRect();
      const sr = slot ? slot.getBoundingClientRect() : null;
      const gr = glyph ? glyph.getBoundingClientRect() : null;
      window.__GEOM_SAMPLES__.push({
        t: Math.round(t), id,
        codeX: Math.round(cr.x * 1000) / 1000,
        codeW: Math.round(cr.width * 1000) / 1000,
        slotW: sr ? Math.round(sr.width * 1000) / 1000 : null,
        glyphBoxW: gr ? Math.round(gr.width * 1000) / 1000 : null,
        state: card.getAttribute('data-state'),
        family: glyph ? getComputedStyle(glyph).fontFamily : null,
      });
    }
  };
  tick();
  setInterval(tick, 50);
})();
`;

const checkResults = [];
function check(name, pass, detail = '') {
  checkResults.push({ name, pass: !!pass, detail: typeof detail === 'string' ? detail : JSON.stringify(detail) });
  const tag = pass ? 'PASS' : 'FAIL';
  console.log(`[${tag}] ${name}${detail ? ' — ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''}`);
  if (!pass) throw new Error(`断言失败：${name} ${detail}`);
}

async function applyEmulation(cdp) {
  await cdp.send('Network.enable');
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: CFG.cpuRate });
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: CFG.rttMs,
    downloadThroughput: CFG.downloadThroughputBytesPerSec,
    uploadThroughput: CFG.uploadThroughputBytesPerSec,
  });
}

async function attachTraffic(page) {
  const requests = new Map();
  const responses = [];
  const bodyJobs = [];
  page.on('request', (req) => {
    const u = req.url();
    if (u.includes('/fonts/') && /\.woff2(\?|$)/.test(u)) {
      requests.set(u, (requests.get(u) || 0) + 1);
    }
  });
  page.on('response', (res) => {
    const u = res.url();
    if (u.includes('/fonts/') && /\.woff2(\?|$)/.test(u)) {
      const job = res
        .body()
        .then((buf) => responses.push({ url: u, status: res.status(), bytes: buf.length }))
        .catch((err) => responses.push({ url: u, status: res.status(), bytes: 0, error: String(err) }));
      bodyJobs.push(job);
    }
  });
  return {
    requests,
    responses,
    async settle() {
      await Promise.allSettled(bodyJobs);
    },
  };
}

function startStateTrace(page) {
  const changes = [];
  let last = '';
  const timer = setInterval(async () => {
    try {
      const snap = await page.evaluate((ids) => {
        const out = {};
        for (const id of ids) {
          const card = document.querySelector(`article[data-proof="${id}"]`);
          const btn = document.querySelector(`[data-sign="${id}"]`);
          out[id] = {
            state: card?.getAttribute('data-state') || null,
            signed: card?.getAttribute('data-signed') || null,
            disabled: btn ? btn.disabled : null,
            status: card?.querySelector('[data-status]')?.textContent?.trim().slice(0, 120) || null,
          };
        }
        return out;
      }, CFG.ids);
      const key = JSON.stringify(snap);
      if (key !== last) {
        changes.push({ t: Date.now(), snap });
        last = key;
      }
    } catch {
      // 导航期间执行上下文可能重建，忽略本轮
    }
  }, 150);
  return {
    changes,
    stop() {
      clearInterval(timer);
    },
  };
}

async function glyphAudit(page) {
  // 不能从 getComputedStyle().fontFamily 用正则取“第一个引号族”：
  // Chromium 会把不含空格的自定义族名（Board-A-0）序列化为不带引号，
  // 正则反而抓到回退栈里第一个带引号的系统族（WenQuanYi Zen Hei 也覆盖
  // 部分 PUA 码位，会量出错误宽度）。直接用工程约定族名 Board-<fontStem>
  // 做独立 canvas 审计，并核对卡片计算样式确实应用了该 Board 族。
  return page.evaluate((expected) => {
    const out = {};
    for (const id of ['P01', 'P02', 'P03']) {
      const e = expected[id];
      const family = `Board-${e.font}`;
      const card = document.querySelector(`article[data-proof="${id}"]`);
      const glyphEl = card?.querySelector('[data-glyph]');
      const pair = glyphEl?.textContent || '';
      const computedFamily = glyphEl ? getComputedStyle(glyphEl).fontFamily : '';
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      let canvasWidth = NaN;
      let checkPassed = false;
      if (ctx) {
        ctx.font = `40px "${family}", monospace`;
        canvasWidth = ctx.measureText(pair).width;
        try {
          checkPassed = document.fonts.check(`40px "${family}"`, pair);
        } catch {
          checkPassed = false;
        }
      }
      const tele = window.__PROOF_TELEMETRY__?.()[id] || null;
      out[id] = {
        family,
        computedFamily,
        boardApplied: computedFamily.includes(family),
        pairCodepoints: Array.from(pair).map((c) => 'U+' + c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')),
        canvasWidth: Math.round(canvasWidth * 100) / 100,
        checkPassed,
        expectedWidth: e.widthAt40,
        telemetry: tele,
      };
    }
    return out;
  }, CFG.expected);
}

function analyzeGeometry(samples) {
  const result = {};
  for (const id of CFG.ids) {
    const rows = samples.filter((s) => s.id === id);
    if (rows.length === 0) {
      result[id] = { samples: 0, maxShiftPx: null, baselineX: null };
      continue;
    }
    const baselineX = rows[0].codeX;
    let maxShift = 0;
    let maxShiftAt = null;
    for (const r of rows) {
      const d = Math.abs(r.codeX - baselineX);
      if (d > maxShift) {
        maxShift = d;
        maxShiftAt = r.t;
      }
    }
    result[id] = {
      samples: rows.length,
      baselineX,
      maxShiftPx: Math.round(maxShift * 1000) / 1000,
      maxShiftAtMs: maxShiftAt,
      firstState: rows[0].state,
      lastState: rows[rows.length - 1].state,
      slotWidths: [...new Set(rows.map((r) => r.slotW))],
    };
  }
  return result;
}

function renderMarkdown(report) {
  const lines = [];
  lines.push('# 批次校样端到端核验报告');
  lines.push('');
  lines.push(`- 生成时间：${report.generatedAt}`);
  lines.push(`- 结论：**${report.ok ? 'ALL CHECKS PASSED' : 'HAS FAILURES'}**`);
  lines.push(`- 环境：${report.environment.browser} / ${report.environment.ua}`);
  lines.push(`- Node：${report.environment.node}；Playwright：${report.environment.playwright}`);
  lines.push('');
  lines.push('## 题设条件');
  lines.push('');
  lines.push(`- 视口：${CFG.viewport.width}×${CFG.viewport.height} CSS px，deviceScaleFactor=${CFG.deviceScaleFactor}，全新 profile 空缓存`);
  lines.push(`- CPU 降速：${CFG.cpuRate}×；网络：下载 ${CFG.downloadThroughputBytesPerSec / 1024} KiB/s、往返 ${CFG.rttMs} ms`);
  lines.push(`- B 版字形服务端额外延时：${CFG.bFontExtraDelayMs} ms（serve.py）`);
  lines.push(`- 字形响应体预算：${CFG.glyphBudgetBytes} 字节（${CFG.glyphBudgetBytes / 1024} KiB）；站码位移上限：${CFG.maxStationShiftPx} CSS px`);
  lines.push('');
  lines.push('## 断言结果');
  lines.push('');
  lines.push('| # | 检查 | 结果 | 细节 |');
  lines.push('| --- | --- | --- | --- |');
  checkResults.forEach((c, i) => {
    lines.push(`| ${i + 1} | ${c.name} | ${c.pass ? '✅ PASS' : '❌ FAIL'} | ${String(c.detail || '').replace(/\|/g, '\\|').slice(0, 220)} |`);
  });
  lines.push('');
  lines.push('## 每牌到达度量');
  lines.push('');
  lines.push('| 牌号 | 版次/区域 | 期望成对宽 | 实测宽(canvas) | 等待 ms | 字形请求 | 实收字节 | 站码最大位移 px |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const id of CFG.ids) {
    const p = report.perProof?.[id];
    const e = CFG.expected[id];
    lines.push(
      `| ${id} | ${e.edition}/${e.area} ${p?.areaName || ''} | ${e.widthAt40} | ${p?.glyph?.canvasWidth ?? '—'} | ${p?.telemetry?.waitMs ?? '—'} | ${p?.network?.requestCount ?? '—'} | ${p?.network?.bytes ?? '—'} | ${p?.geometry?.maxShiftPx ?? '—'} |`,
    );
  }
  lines.push('');
  lines.push('## 字形网络流量（导航 → 三块签齐）');
  lines.push('');
  lines.push(`- 字形响应体合计：**${report.traffic.totalBytes} 字节（${(report.traffic.totalBytes / 1024).toFixed(2)} KiB）**，预算 ${CFG.glyphBudgetBytes} 字节（${CFG.glyphBudgetBytes / 1024} KiB）：${report.traffic.budgetPass ? '✅ 成立' : '❌ 超支'}`);
  lines.push(`- 字形请求总数：${report.traffic.requestCount}`);
  lines.push('');
  lines.push('| URL | 请求次数 | 响应字节 |');
  lines.push('| --- | --- | --- |');
  for (const r of report.traffic.responses) lines.push(`| ${r.url.replace(report.server.baseUrl, '')} | ${r.requestCount} | ${r.bytes} |`);
  lines.push('');
  lines.push('## 记录持久化');
  lines.push('');
  lines.push(`- 签齐后记录：${report.recordsFinal.map((r) => `${r.id}/${r.edition}/${r.area}（${r.areaName}，${r.stationCode}）`).join('；') || '无'}`);
  lines.push(`- 关页重开（同 profile 新页面）：${report.reopen.ok ? '✅ 三条记录与整批完成态恢复' : '❌ ' + report.reopen.error}`);
  lines.push(`- 浏览器重启（同一 profile）：${report.restart.ok ? '✅ 三条记录仍可查到' : '❌ ' + report.restart.error}`);
  lines.push('');
  lines.push('## 证据截图');
  lines.push('');
  for (const s of report.screenshots) lines.push(`- [${s.name}](./${s.name}.png)`);
  lines.push('');
  lines.push('## 复现命令');
  lines.push('');
  lines.push('```bash');
  lines.push('npm install');
  lines.push('npm run build');
  lines.push('npm run verify   # 自动启动 serve.py（含 B 字形 +300ms 延时）并执行本场景');
  lines.push('```');
  lines.push('');
  return lines.join('\n');
}

async function main() {
  mkdirSync(REPORT_DIR, { recursive: true });
  rmSync(PROFILE_DIR, { recursive: true, force: true });

  const screenshots = [];
  const screenshot = async (page, name, opts = {}) => {
    const file = join(REPORT_DIR, `${name}.png`);
    await page.screenshot({ path: file, fullPage: opts.fullPage ?? true });
    screenshots.push({ name, file: `reports/${name}.png` });
    console.log(`[shot] reports/${name}.png`);
  };

  // ---- 启动题给条件服务器（或复用外部 BASE_URL） ----
  const baseUrl = process.env.VERIFY_BASE_URL?.replace(/\/$/, '') || null;
  let serverProc = null;
  let actualBase = baseUrl;
  if (!baseUrl) {
    const port = await getFreePort();
    serverProc = spawn(PYTHON_BIN, ['serve.py', '--port', String(port)], {
      cwd: ROOT,
      env: { ...process.env, PYTHONUNBUFFERED: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const serverLog = [];
    const logStream = createWriteStream(join(REPORT_DIR, 'server.log'));
    serverProc.stdout.on('data', (d) => {
      serverLog.push(d.toString());
      logStream.write(d);
    });
    serverProc.stderr.on('data', (d) => {
      serverLog.push(d.toString());
      logStream.write(d);
    });
    actualBase = `http://127.0.0.1:${port}`;
    // 等待服务器就绪
    const deadline = Date.now() + 20000;
    for (;;) {
      try {
        const res = await fetch(`${actualBase}/`, { signal: AbortSignal.timeout(1000) });
        if (res.ok) break;
      } catch {
        if (Date.now() > deadline) {
          throw new Error('serve.py 启动超时：\n' + serverLog.join(''));
        }
        await sleep(200);
      }
    }
    console.log(`[server] ${actualBase} (serve.py, B-font +${CFG.bFontExtraDelayMs}ms)`);
  } else {
    console.log(`[server] 复用外部服务器 ${actualBase}`);
  }

  const report = {
    generatedAt: new Date().toISOString(),
    ok: false,
    conditions: CFG,
    server: { baseUrl: actualBase, spawned: !!serverProc, bFontExtraDelayMs: CFG.bFontExtraDelayMs },
    environment: {},
    checks: checkResults,
    perProof: {},
    traffic: { responses: [], totalBytes: 0, requestCount: 0, budgetPass: false },
    recordsAfterTwo: [],
    recordsFinal: [],
    reopen: { ok: false },
    restart: { ok: false },
    screenshots,
    consoleErrors: [],
    pageErrors: [],
    failures: [],
  };

  let context = null;
  let page = null;
  let trace = null;

  try {
    // ---- 全新持久化 profile（空缓存）启动完整 Chromium ----
    context = await chromium.launchPersistentContext(PROFILE_DIR, {
      headless: true,
      ...(EXECUTABLE_PATH ? { executablePath: EXECUTABLE_PATH } : {}),
      viewport: CFG.viewport,
      deviceScaleFactor: CFG.deviceScaleFactor,
      args: ['--no-first-run', '--no-default-browser-check'],
    });
    context.on('page', (p) => {
      p.on('pageerror', (e) => report.pageErrors.push(String(e)));
    });
    await context.addInitScript(GEOMETRY_INIT_SCRIPT);

    page = context.pages()[0] || (await context.newPage());
    page.on('pageerror', (e) => report.pageErrors.push(String(e)));
    page.on('console', (m) => {
      if (m.type() === 'error') report.consoleErrors.push(m.text());
    });

    const browserVersion = await page.evaluate(() => navigator.userAgent);
    const chromeVersion = browserVersion.match(/(?:Headless)?Chrome\/([\d.]+)/)?.[1] || 'unknown';
    report.environment = {
      node: process.version,
      playwright: PLAYWRIGHT_VERSION,
      executablePath: EXECUTABLE_PATH || chromium.executablePath(),
      browser: `Chromium ${chromeVersion} (${browserVersion.includes('HeadlessChrome') ? 'headless-shell' : 'full'})`,
      ua: browserVersion,
      platform: process.platform,
    };
    console.log(`[browser] ${report.environment.browser} | ${browserVersion}`);

    const cdp = await context.newCDPSession(page);
    await applyEmulation(cdp);
    await cdp.send('Network.clearBrowserCache').catch(() => {});

    const traffic = await attachTraffic(page);
    trace = startStateTrace(page);

    // ---- 导航（节流条件在导航前已生效） ----
    const navStart = Date.now();
    await page.goto(`${actualBase}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    console.log(`[nav] domcontentloaded after ${Date.now() - navStart}ms`);

    const waitState = (id, state, timeout = 60000) =>
      page.waitForSelector(`article[data-proof="${id}"][data-state="${state}"]`, { timeout });

    // ---- 阶段 1：P01、P02 先到达并正确出画 ----
    await waitState('P01', 'ready', 45000);
    check('P01 在节流条件下到达 ready（本区记录 active + A-0 正确字形实绘）', true,
      `ready 等待 ${(await page.evaluate(() => window.__PROOF_TELEMETRY__().P01.waitMs))}ms`);
    await waitState('P02', 'ready', 45000);
    check('P02 在 B 字形 +300ms 延时下到达 ready（B-1 正确字形实绘，未被 P03 拖住）', true,
      `ready 等待 ${(await page.evaluate(() => window.__PROOF_TELEMETRY__().P02.waitMs))}ms`);

    // P03 首次记录 active=false → incomplete
    await waitState('P03', 'incomplete', 20000);
    const p03State = await page.getAttribute('article[data-proof="P03"]', 'data-state');
    check('P03 首次到货记录显示未到齐（data-state=incomplete，B-2.json active=false）', p03State === 'incomplete', p03State);

    // 等待/缺货时签认按钮状态：从状态轨迹与当前 DOM 双重核对
    const buttonMap = await page.evaluate(() => {
      const out = {};
      for (const id of ['P01', 'P02', 'P03']) {
        out[id] = {
          disabled: document.querySelector(`[data-sign="${id}"]`).disabled,
          state: document.querySelector(`article[data-proof="${id}"]`).getAttribute('data-state'),
        };
      }
      return out;
    });
    check('P01/P02 ready 后签认按钮可用', buttonMap.P01.disabled === false && buttonMap.P02.disabled === false, buttonMap);
    check('P03 缺货（未到齐）时签认按钮禁用', buttonMap.P03.disabled === true, buttonMap.P03);

    const traceHasWaitingDisabled = trace.changes.some((c) => {
      const s = c.snap;
      return (s.P01?.disabled === true && s.P01.state !== 'ready')
        || (s.P02?.disabled === true && s.P02.state !== 'ready');
    });
    check('状态轨迹记录到 P01/P02 等待阶段签认按钮同样禁用', traceHasWaitingDisabled,
      `轨迹变更 ${trace.changes.length} 次`);
    const traceP03Blocked = trace.changes.some((c) => c.snap.P03?.state === 'incomplete' && c.snap.P03?.disabled === true);
    check('状态轨迹记录到 P03 缺货期间持续不可签认', traceP03Blocked);

    // P01/P02 独立字形审计（签认前）
    const auditEarly = await glyphAudit(page);
    for (const id of ['P01', 'P02']) {
      const a = auditEarly[id];
      const e = CFG.expected[id];
      check(`${id} 实际字形为正确 ${e.edition} 版符号（卡片已应用 ${a.family}，canvas 成对宽 ${a.canvasWidth}≈${e.widthAt40}，fonts.check=${a.checkPassed}）`,
        a.boardApplied && a.checkPassed && Math.abs(a.canvasWidth - e.widthAt40) <= CFG.glyphWidthTolerancePx,
        { boardApplied: a.boardApplied, canvasWidth: a.canvasWidth, expected: e.widthAt40, codepoints: a.pairCodepoints });
    }

    await screenshot(page, '01-p01-p02-ready');

    // ---- 阶段 2：先签 P01、P02 ----
    await page.click('[data-sign="P01"]');
    await page.waitForSelector('[data-record-id="P01"]', { timeout: 10000 });
    check('P01 签认后生成结构化记录行', true);

    await page.click('[data-sign="P02"]');
    await page.waitForSelector('[data-record-id="P02"]', { timeout: 10000 });
    check('P02 签认后生成结构化记录行', true);

    await sleep(300);
    await screenshot(page, '02-p01-p02-signed');

    // ---- 阶段 3：P03 尚不能签时核对前两条记录 ----
    const recordsAfterTwo = await page.evaluate(() => window.__BATCH_RECORDS__());
    report.recordsAfterTwo = recordsAfterTwo;
    check('此时恰有 2 条签认记录', recordsAfterTwo.length === 2, recordsAfterTwo.map((r) => `${r.id}/${r.edition}/${r.area}`));
    const r1 = recordsAfterTwo.find((r) => r.id === 'P01');
    const r2 = recordsAfterTwo.find((r) => r.id === 'P02');
    check('前两条记录版次/区域/牌号正确：P01=A/0/车站入口/B12',
      r1 && r1.edition === 'A' && r1.area === 0 && r1.areaName === '车站入口' && r1.stationCode === 'B12', r1);
    check('前两条记录版次/区域/牌号正确：P02=B/1/换乘通道/C04',
      r2 && r2.edition === 'B' && r2.area === 1 && r2.areaName === '换乘通道' && r2.stationCode === 'C04', r2);

    const legacyShipment = await page.evaluate(() => localStorage.getItem('shipment'));
    check('旧约定 shipment 复合键同步写入 P01/A/0 与 P02/B/1',
      legacyShipment && legacyShipment.includes('P01/A/0') && legacyShipment.includes('P02/B/1'), legacyShipment);

    const completeMid = await page.evaluate(() => ({
      text: document.querySelector('#complete')?.textContent?.trim(),
      complete: document.querySelector('#complete')?.getAttribute('data-complete'),
    }));
    check('两块已签但 P03 未签时整批不完成（待签 2/3）',
      completeMid.complete === 'false' && /2\/3/.test(completeMid.text || ''), completeMid);

    // P03 硬闸门：禁用按钮的程序化点击不应产生记录
    const p03DisabledNow = await page.locator('[data-sign="P03"]').isDisabled();
    check('P03 签认按钮仍为禁用', p03DisabledNow);
    await page.evaluate(() => document.querySelector('[data-sign="P03"]').click());
    await sleep(400);
    const recordsAfterForcedClick = await page.evaluate(() => window.__BATCH_RECORDS__().length);
    check('对禁用的 P03 签认按钮执行点击不会新增记录（硬闸门有效）', recordsAfterForcedClick === 2, `records=${recordsAfterForcedClick}`);
    // 已签的 P01/P02 不受 P03 失败影响
    const signedStill = await page.evaluate(() => ['P01', 'P02'].every((id) => document.querySelector(`article[data-proof="${id}"]`)?.getAttribute('data-signed') === 'true'));
    check('P03 缺料/拦截不影响已签 P01、P02 的签认状态', signedStill);

    await screenshot(page, '03-p03-incomplete-guarded');

    // ---- 阶段 4：复查到货 → P03 实际成形 ----
    await page.click('[data-retry="P03"]');
    console.log('[action] 点击“复查到货”，等待 B-2-retry.json + B-2 字形…');
    await waitState('P03', 'ready', 60000);
    check('P03 复查后到达 ready（B-2-retry active=true 且 B 版符号实绘）', true,
      `waitMs=${(await page.evaluate(() => window.__PROOF_TELEMETRY__().P03.waitMs))}`);

    await sleep(500); // 等待若干采样帧与绘制稳定
    await screenshot(page, '04-p03-ready-all-glyphs');
    for (const id of CFG.ids) {
      await page.locator(`article[data-proof="${id}"]`).screenshot({ path: join(REPORT_DIR, `card-${id}.png`) });
      screenshots.push({ name: `card-${id}`, file: `reports/card-${id}.png` });
    }

    // 三块可用时的实际字形独立审计
    const auditAll = await glyphAudit(page);
    report.perProof = report.perProof || {};
    for (const id of CFG.ids) {
      const a = auditAll[id];
      const e = CFG.expected[id];
      const ok = a.boardApplied && a.checkPassed && Math.abs(a.canvasWidth - e.widthAt40) <= CFG.glyphWidthTolerancePx;
      check(`三块可用时 ${id} 实际画出正确 ${e.edition} 版符号（已应用 ${a.family}；实测 ${a.canvasWidth}px / 期望 ${e.widthAt40}px，码位 ${a.pairCodepoints.join(' ')}）`, ok, {
        boardApplied: a.boardApplied, canvasWidth: a.canvasWidth, checkPassed: a.checkPassed, family: a.family, codepoints: a.pairCodepoints,
      });
      report.perProof[id] = { glyph: a, areaName: ({ P01: '车站入口', P02: '换乘通道', P03: '服务柜台' })[id] };
    }

    // 几何位移分析（等待首帧 → 正确出画全过程）
    const samples = await page.evaluate(() => window.__GEOM_SAMPLES__ || []);
    const geometry = analyzeGeometry(samples);
    for (const id of CFG.ids) {
      const g = geometry[id];
      check(`${id} 站码文字从等待到正确出画横向位移 ≤ ${CFG.maxStationShiftPx} CSS px（实测最大 ${g.maxShiftPx}px，基线 x=${g.baselineX}）`,
        g.maxShiftPx !== null && g.maxShiftPx <= CFG.maxStationShiftPx, g);
      report.perProof[id].geometry = g;
      const expectedSlot = CFG.expected[id].widthAt40;
      const slotOk = (g.slotWidths || []).every((w) => w === null || Math.abs(w - expectedSlot) <= 0.6);
      check(`${id} 符号槽宽度始终预留为 ${expectedSlot}px（实测集合 ${JSON.stringify(g.slotWidths)}）`, slotOk, g.slotWidths);
    }

    // ---- 阶段 5：签认 P03，三块签齐 ----
    await page.click('[data-sign="P03"]');
    await page.waitForSelector('[data-record-id="P03"]', { timeout: 10000 });
    await page.waitForSelector('#complete[data-complete="true"]', { timeout: 10000 });
    const completeFinal = await page.evaluate(() => document.querySelector('#complete')?.textContent?.trim());
    check('P03 签认后三块签齐，整批完成显示“整批已签齐（3/3）”', completeFinal.includes('已签齐'), completeFinal);
    await sleep(300);
    await screenshot(page, '05-all-signed');

    const recordsFinal = await page.evaluate(() => window.__BATCH_RECORDS__());
    report.recordsFinal = recordsFinal;
    check('最终持久化 3 条记录且牌号/版次/区域一一对应',
      recordsFinal.length === 3
      && CFG.ids.every((id) => {
        const r = recordsFinal.find((x) => x.id === id);
        const e = CFG.expected[id];
        return r && r.edition === e.edition && r.area === e.area && r.stationCode === e.stationCode && r.signedAt;
      }),
      recordsFinal.map((r) => `${r.id}/${r.edition}/${r.area}/${r.stationCode}`));

    // ---- 传输预算核算（导航 → 三块签齐，会话 1 网络事件） ----
    await traffic.settle();
    const respByUrl = new Map();
    for (const r of traffic.responses) {
      const cur = respByUrl.get(r.url) || { bytes: 0, statuses: [] };
      cur.bytes += r.bytes;
      cur.statuses.push(r.status);
      respByUrl.set(r.url, cur);
    }
    const trafficRows = [];
    let totalBytes = 0;
    let requestCount = 0;
    for (const [url, count] of traffic.requests) {
      const resp = respByUrl.get(url);
      const bytes = resp?.bytes || 0;
      totalBytes += bytes;
      requestCount += count;
      trafficRows.push({ url: url.replace(actualBase, ''), requestCount: count, bytes, status: resp?.statuses?.[0] });
    }
    // 若有响应事件未被 request 映射覆盖（理论上不会），也计入
    for (const r of traffic.responses) {
      if (![...traffic.requests.keys()].some((u) => u === r.url)) {
        totalBytes += r.bytes;
        requestCount += 1;
        trafficRows.push({ url: r.url.replace(actualBase, ''), requestCount: 1, bytes: r.bytes, status: r.status });
      }
    }
    report.traffic = { responses: trafficRows, totalBytes, totalKiB: Math.round((totalBytes / 1024) * 100) / 100, requestCount, budgetPass: totalBytes <= CFG.glyphBudgetBytes };
    check(`导航至三块签齐字形响应体实收 ${totalBytes} 字节（${(totalBytes / 1024).toFixed(2)} KiB）≤ 115 KiB`,
      totalBytes <= CFG.glyphBudgetBytes, { totalBytes, budget: CFG.glyphBudgetBytes, rows: trafficRows });
    check('字形请求恰为 3 个本区子集（A-0/B-1/B-2 各 1 次，无 full 字体、无重复）',
      trafficRows.length === 3 && trafficRows.every((r) => r.requestCount === 1)
      && trafficRows.some((r) => r.url.endsWith('/fonts/A-0.woff2'))
      && trafficRows.some((r) => r.url.endsWith('/fonts/B-1.woff2'))
      && trafficRows.some((r) => r.url.endsWith('/fonts/B-2.woff2')),
      trafficRows);

    // 逐牌网络/遥测归属
    const teleFinal = await page.evaluate(() => window.__PROOF_TELEMETRY__());
    for (const id of CFG.ids) {
      const e = CFG.expected[id];
      const row = trafficRows.find((r) => r.url.endsWith(`/fonts/${e.file}`));
      const t = teleFinal[id];
      report.perProof[id].network = {
        requestCount: row?.requestCount ?? 0,
        bytes: row?.bytes ?? 0,
        fileExpectedBytes: e.fileBytes,
        matchesFixtureFile: (row?.bytes ?? 0) === e.fileBytes,
      };
      report.perProof[id].telemetry = t;
      check(`${id} 字形流量与样本文件一致：${e.file} ${row?.bytes} 字节 / 请求 ${row?.requestCount} 次；等待 ${t?.waitMs}ms`,
        row?.bytes === e.fileBytes && row?.requestCount === 1 && (t?.waitMs ?? 0) > 0,
        { rowBytes: row?.bytes, fileBytes: e.fileBytes, waitMs: t?.waitMs, fontRequests: t?.fontRequests });
    }

    // Resource Timing 交叉核对
    const resourceFonts = await page.evaluate(() =>
      performance.getEntriesByType('resource')
        .filter((e) => e.name.includes('/fonts/') && e.name.endsWith('.woff2'))
        .map((e) => ({ name: e.name.split('/').pop(), encodedBodySize: e.encodedBodySize, transferSize: e.transferSize, durationMs: Math.round(e.duration) })));
    report.resourceTimingFonts = resourceFonts;

    // 控制台/页面错误检查
    check('会话期间无未捕获页面错误', report.pageErrors.length === 0, report.pageErrors);
    const meaningfulConsoleErrors = report.consoleErrors.filter((t) => !/favicon|Failed to load resource.*404/i.test(t));
    check('会话期间无控制台错误（favicon 404 除外）', meaningfulConsoleErrors.length === 0, meaningfulConsoleErrors.slice(0, 5));

    // ---- 阶段 6：关页重开（同一持久化 profile，新页面） ----
    trace.stop();
    await page.close();
    page = await context.newPage();
    page.on('pageerror', (e) => report.pageErrors.push(String(e)));
    const cdp2 = await context.newCDPSession(page);
    await applyEmulation(cdp2); // 重开仍按同一降速/节流条件观察
    await page.goto(`${actualBase}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('#complete[data-complete="true"]', { timeout: 45000 });
    for (const id of CFG.ids) {
      await page.waitForSelector(`article[data-proof="${id}"][data-state="ready"]`, { timeout: 45000 });
    }
    await sleep(500);
    const reopenRecords = await page.evaluate(() => window.__BATCH_RECORDS__());
    const reopenDomRows = await page.evaluate(() =>
      [...document.querySelectorAll('#record-table tbody tr[data-record-id]')].map((tr) => ({
        id: tr.getAttribute('data-record-id'),
        edition: tr.getAttribute('data-edition'),
        area: tr.getAttribute('data-area'),
        cells: [...tr.querySelectorAll('td')].map((td) => td.textContent.trim()),
      })));
    report.reopen = { ok: true, records: reopenRecords, domRows: reopenDomRows };
    check('关页重开后仍查到 3 条记录且版次/区域/牌号完整',
      reopenRecords.length === 3 && reopenDomRows.length === 3
      && CFG.ids.every((id) => {
        const r = reopenRecords.find((x) => x.id === id);
        const e = CFG.expected[id];
        return r && r.edition === e.edition && r.area === e.area;
      }), reopenDomRows.map((r) => `${r.id}:${r.edition}/${r.area}`));
    await screenshot(page, '06-reopen-page-records');

    // ---- 阶段 7：彻底关闭浏览器，同一 profile 重启再查 ----
    await context.close();
    context = null;
    context = await chromium.launchPersistentContext(PROFILE_DIR, {
      headless: true,
      ...(EXECUTABLE_PATH ? { executablePath: EXECUTABLE_PATH } : {}),
      viewport: CFG.viewport,
      deviceScaleFactor: CFG.deviceScaleFactor,
      args: ['--no-first-run', '--no-default-browser-check'],
    });
    page = context.pages()[0] || (await context.newPage());
    const cdp3 = await context.newCDPSession(page);
    await applyEmulation(cdp3);
    await page.goto(`${actualBase}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('#record-table tbody tr[data-record-id="P03"]', { timeout: 30000 });
    await page.waitForSelector('#complete[data-complete="true"]', { timeout: 45000 });
    const restartRecords = await page.evaluate(() => ({
      records: window.__BATCH_RECORDS__(),
      storage: {
        structured: localStorage.getItem('batch-proof-records-v1'),
        legacy: localStorage.getItem('shipment'),
      },
    }));
    report.restart = { ok: true, ...restartRecords };
    check('浏览器重启（同 profile）后 localStorage 中三条记录仍可查到',
      restartRecords.records.length === 3
      && restartRecords.storage.structured?.includes('P03')
      && restartRecords.storage.legacy?.includes('P03/B/2'),
      restartRecords.records.map((r) => `${r.id}/${r.edition}/${r.area}`));
    await screenshot(page, '07-browser-restart-records');
  } catch (err) {
    report.failures.push(String(err?.stack || err));
    console.error('[ERROR] 场景中断：', err?.message || err);
    try {
      if (page && !page.isClosed()) await screenshot(page, 'error-state').catch(() => {});
    } catch {
      // ignore
    }
  } finally {
    report.checks = checkResults;
    report.ok = report.failures.length === 0 && checkResults.every((c) => c.pass);
    try {
      if (trace) trace.stop();
    } catch {
      // ignore
    }
    try {
      if (context) await context.close();
    } catch {
      // ignore
    }
    if (serverProc) {
      serverProc.kill('SIGTERM');
      await sleep(300);
      try {
        serverProc.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
    writeFileSync(join(REPORT_DIR, 'verification-report.json'), JSON.stringify(report, null, 2));
    writeFileSync(join(REPORT_DIR, 'VERIFICATION.md'), renderMarkdown(report));
    console.log('\n================ 核验汇总 ================');
    console.log(`断言 ${checkResults.filter((c) => c.pass).length}/${checkResults.length} 通过；总体 ${report.ok ? 'PASS' : 'FAIL'}`);
    console.log(`报告：reports/verification-report.json / reports/VERIFICATION.md`);
    process.exit(report.ok ? 0 : 1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(2);
});
