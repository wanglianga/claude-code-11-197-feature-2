// 静态资源 URL 解析。构建使用相对基址（base './'），开发态 BASE_URL 为 '/'；
// 统一按当前文档目录解析，保证根路径与子路径托管都能取到 delivery/fonts。

export function assetUrl(relativePath: string): string {
  const base = import.meta.env.BASE_URL || '/';
  if (/^https?:\/\//.test(base)) {
    return new URL(relativePath, base).href;
  }
  // 相对基址（如 './'）：以当前页面所在目录为基准
  const baseHref = base === '/' ? window.location.origin + '/' : new URL(base, window.location.href).href;
  return new URL(relativePath, baseHref).href;
}

/** 页面导航起点（performance 时间轴原点），用于等待时长计量 */
export const navigationStartMs = (): number => performance.timeOrigin;

export function nowPerf(): number {
  return performance.now();
}

export function wallClockIso(): string {
  return new Date().toISOString();
}
