import { MARK_FONT_SIZE_PX, type ProofDef } from '../domain';

// “实际画出正确版次符号”的两道客观校验：
// 1) document.fonts.check 确认该族能以指定字号覆盖本牌两个码位；
// 2) Canvas 用该族测量成对符号的前进宽度，必须与版次契约宽度
//    （A=36px、B=60px @40px）吻合（容差 1.5 CSS px）。
// 仅设置 fontFamily 而字体未真正生效时，回退字体量出的宽度通常不符，
// 因此无法蒙混签认。

export interface GlyphVerifyResult {
  ok: boolean;
  measuredWidth: number;
  checkPassed: boolean;
}

const WIDTH_TOLERANCE_PX = 1.5;

export async function verifyCorrectGlyph(
  p: ProofDef,
  family: string,
): Promise<GlyphVerifyResult> {
  const pair = p.symbolPair.join('');
  const fontSpec = `${MARK_FONT_SIZE_PX}px "${family}"`;

  let checkPassed = false;
  try {
    checkPassed = document.fonts.check(fontSpec, pair);
  } catch {
    checkPassed = false;
  }

  // 双 rAF，确保使用新字体的字形已经完成一次绘制
  await new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return { ok: false, measuredWidth: Number.NaN, checkPassed };

  ctx.font = `${MARK_FONT_SIZE_PX}px "${family}", "WenQuanYi Zen Hei", "DejaVu Sans", monospace`;
  const measuredWidth = ctx.measureText(pair).width;
  const widthOk = Number.isFinite(measuredWidth)
    && Math.abs(measuredWidth - p.markWidthAt40) <= WIDTH_TOLERANCE_PX;

  return { ok: checkPassed && widthOk, measuredWidth, checkPassed };
}

/** 在 DOM 中用一个不占布局的探测元素量取真实排版宽度（供核验脚本/遥测交叉验证） */
export function measureDomPairWidth(p: ProofDef, family: string): number {
  const probe = document.createElement('span');
  probe.setAttribute('aria-hidden', 'true');
  probe.style.position = 'absolute';
  probe.style.left = '-9999px';
  probe.style.top = '0';
  probe.style.visibility = 'hidden';
  probe.style.whiteSpace = 'pre';
  probe.style.fontSize = `${MARK_FONT_SIZE_PX}px`;
  probe.style.fontFamily = `"${family}", monospace`;
  probe.textContent = p.symbolPair.join('');
  document.body.appendChild(probe);
  const width = probe.getBoundingClientRect().width;
  probe.remove();
  return width;
}
