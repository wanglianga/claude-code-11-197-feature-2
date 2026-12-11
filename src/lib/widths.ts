import { MARK_FONT_SIZE_PX, type Edition } from '../domain';
import { assetUrl } from './urls';

// 随题提供的 widths-A.json / widths-B.json 是成对符号的字宽表：
// 键为 "<区域序号>-<档位 n>"，表中宽度随 n 严格线性，且 n 档对应
// 字号 12n CSS px（n=3→36px … n=13→156px）。
// 在本题固定的 40px 字号下线性插值，A 版得到 36px、B 版得到 60px，
// 与 woff2 字体度量（A 每字 450/1000em、B 每字 750/1000em）及题面一致。
// 槽宽在首帧即按该值预留，字体替换前后站码文字位置不发生位移。

type WidthTable = Record<string, number>;

const tableCache = new Map<Edition, Promise<WidthTable>>();

export function loadWidthTable(edition: Edition): Promise<WidthTable> {
  const cached = tableCache.get(edition);
  if (cached) return cached;
  const pending = fetch(assetUrl(`widths-${edition}.json`))
    .then((r) => {
      if (!r.ok) throw new Error(`widths-${edition}.json 不可用`);
      return r.json() as Promise<WidthTable>;
    })
    .catch((err: unknown) => {
      tableCache.delete(edition);
      throw err;
    });
  tableCache.set(edition, pending);
  return pending;
}

/** 由字宽表插值计算指定区域、指定字号下的成对符号前进宽度（CSS px） */
export function widthFromTable(
  table: WidthTable,
  area: number,
  fontSize: number = MARK_FONT_SIZE_PX,
): number {
  const n = fontSize / 12;
  const n0 = Math.floor(n);
  const n1 = n0 + 1;
  const w0 = table[`${area}-${n0}`];
  const w1 = table[`${area}-${n1}`];
  if (typeof w0 === 'number' && typeof w1 === 'number' && n1 !== n0) {
    return w0 + ((w1 - w0) * (n - n0)) / (n1 - n0);
  }
  // 表外或端点：用表内线性斜率外推
  const keys = Object.keys(table)
    .filter((k) => k.startsWith(`${area}-`))
    .map((k) => Number(k.split('-')[1]))
    .filter((v) => Number.isFinite(v))
    .sort((a, b) => a - b);
  if (keys.length >= 2) {
    const na = keys[0];
    const nb = keys[keys.length - 1];
    const wa = table[`${area}-${na}`];
    const wb = table[`${area}-${nb}`];
    const slope = (wb - wa) / (nb - na);
    return wa + slope * (n - na);
  }
  return 0;
}

/**
 * 解析本牌槽位应预留的宽度。优先用随题字宽表（数据驱动），
 * 失败时回退到字体度量契约常量（domain.markWidthAt40）。
 */
export async function resolveMarkWidth(
  edition: Edition,
  area: number,
  fallback: number,
): Promise<number> {
  try {
    const table = await loadWidthTable(edition);
    const w = widthFromTable(table, area);
    if (Number.isFinite(w) && w > 0) return Math.round(w * 100) / 100;
    return fallback;
  } catch {
    return fallback;
  }
}
