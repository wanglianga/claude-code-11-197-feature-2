import { assetUrl } from './urls';

// 按牌加载“本区字形子集”（fonts/<Edition>-<area>.woff2）。
// 每张牌只请求自己区域的子集：P01→A-0、P02→B-1、P03→B-2，
// 不跨版次加载 full 字体，从根上避免慢料/缺料拖住其他牌，
// 也把字形响应体总量压在 115 KiB 预算以内。
// 同一 URL 的加载Promise去重；字节数取 Resource Timing 的
// encodedBodySize（woff2 未经额外内容编码时即响应体实际字节）。

export interface LoadedBoardFont {
  family: string;
  url: string;
  bytes: number;
  requestCount: number;
}

const inflight = new Map<string, Promise<LoadedBoardFont>>();

export function boardFontFamily(fontStem: string): string {
  return `Board-${fontStem}`;
}

export function loadBoardFont(fontStem: string): Promise<LoadedBoardFont> {
  const url = assetUrl(`fonts/${fontStem}.woff2`);
  const existing = inflight.get(url);
  if (existing) return existing;

  const pending = (async (): Promise<LoadedBoardFont> => {
    const face = new FontFace(boardFontFamily(fontStem), `url("${url}")`);
    await face.load();
    document.fonts.add(face);
    // 等待字体进入排版可用状态，再做实绘校验
    await document.fonts.ready;

    const entries = performance.getEntriesByName(url, 'resource');
    const entry = entries[entries.length - 1] as PerformanceResourceTiming | undefined;
    const bytes = entry?.encodedBodySize ?? 0;
    return { family: boardFontFamily(fontStem), url, bytes, requestCount: 1 };
  })();

  inflight.set(url, pending);
  pending.catch(() => {
    // 失败后允许复查时重新发起
    inflight.delete(url);
  });
  return pending;
}
