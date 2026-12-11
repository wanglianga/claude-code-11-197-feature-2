import { assetUrl } from './urls';

export interface ArrivalRecord {
  /** 本区字形材料是否已获准用于本批校样 */
  active: boolean;
  /** 服务端原始字段，保留以便排查 */
  raw: unknown;
  url: string;
  bytes: number;
}

/**
 * 获取某块牌的到货记录。约定与题给附件一致：
 * 首次取 delivery/<版次>-<区域>.json；P03 首次为 active=false，
 * 复查时取 delivery/B-2-retry.json（active=true）。
 */
export async function fetchArrivalRecord(relativePath: string): Promise<ArrivalRecord> {
  const url = assetUrl(relativePath);
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) {
    throw new Error(`到货记录不可用（HTTP ${res.status}）：${relativePath}`);
  }
  const text = await res.text();
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(`到货记录格式错误：${relativePath}`);
  }
  const active = typeof (raw as { active?: unknown })?.active === 'boolean'
    ? (raw as { active: boolean }).active
    : false;
  return { active, raw, url, bytes: new TextEncoder().encode(text).length };
}
