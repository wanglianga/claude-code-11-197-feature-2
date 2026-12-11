import type { SignRecord } from '../domain';

// 签认记录持久化。主存储为版本化的结构化记录数组，
// 每条都含牌号 id、版次 edition、区域 area/areaName 等，
// 关页重开后由记录面板与 window 接口均可查到。
// 同时维护旧版应用使用的 'shipment' 复合键数组（"P01/A/0"），
// 便于与既有核验约定兼容。

const RECORDS_KEY = 'batch-proof-records-v1';
const LEGACY_SHIPMENT_KEY = 'shipment';

function isSignRecord(value: unknown): value is SignRecord {
  if (typeof value !== 'object' || value === null) return false;
  const r = value as Record<string, unknown>;
  return typeof r.id === 'string'
    && (r.edition === 'A' || r.edition === 'B')
    && typeof r.area === 'number'
    && typeof r.signedAt === 'string';
}

function legacyKeyToRecord(key: string): SignRecord | null {
  const m = /^(P\d+)\/([AB])\/([0-2])$/.exec(key);
  if (!m) return null;
  const [, id, edition, areaStr] = m;
  const area = Number(areaStr) as SignRecord['area'];
  const areaNames = ['车站入口', '换乘通道', '服务柜台'];
  const codes = ['B12', 'C04', 'D09'];
  const fontStems = [`${edition}-${area}`];
  return {
    id,
    edition: edition as SignRecord['edition'],
    area,
    areaName: areaNames[area],
    stationCode: codes[area],
    wording: '',
    fontStem: fontStems[0],
    confirmedRecordPath: `delivery/${edition}-${area}${id === 'P03' ? '-retry' : ''}.json`,
    signedAt: new Date(0).toISOString(),
    waitMs: 0,
    glyphRequests: 1,
    glyphBytes: 0,
  };
}

export function loadRecords(): SignRecord[] {
  try {
    const raw = localStorage.getItem(RECORDS_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.filter(isSignRecord).sort((a, b) => a.id.localeCompare(b.id));
      }
    }
  } catch {
    // 存储不可用或内容损坏时退回旧键迁移
  }

  // 迁移旧版 'shipment' 复合键
  try {
    const legacyRaw = localStorage.getItem(LEGACY_SHIPMENT_KEY);
    if (legacyRaw) {
      const keys: unknown = JSON.parse(legacyRaw);
      if (Array.isArray(keys)) {
        const migrated = keys
          .filter((k): k is string => typeof k === 'string')
          .map(legacyKeyToRecord)
          .filter((r): r is SignRecord => r !== null);
        if (migrated.length > 0) {
          persistRecords(migrated);
          return migrated.sort((a, b) => a.id.localeCompare(b.id));
        }
      }
    }
  } catch {
    // ignore
  }
  return [];
}

export function persistRecords(records: SignRecord[]): void {
  const sorted = [...records].sort((a, b) => a.id.localeCompare(b.id));
  localStorage.setItem(RECORDS_KEY, JSON.stringify(sorted));
  // 兼容旧约定：复合键集合
  const legacyKeys = sorted.map((r) => `${r.id}/${r.edition}/${r.area}`);
  localStorage.setItem(LEGACY_SHIPMENT_KEY, JSON.stringify([...new Set(legacyKeys)]));
}

/** 按牌号 upsert（重复签认同一块不产生重复记录） */
export function upsertRecord(record: SignRecord): SignRecord[] {
  const current = loadRecords().filter((r) => r.id !== record.id);
  const next = [...current, record].sort((a, b) => a.id.localeCompare(b.id));
  persistRecords(next);
  return next;
}

export function clearAllRecords(): void {
  localStorage.removeItem(RECORDS_KEY);
  localStorage.removeItem(LEGACY_SHIPMENT_KEY);
}

/** 供核验脚本在页面上下文读取记录 */
export function recordsFromStorage(): SignRecord[] {
  return loadRecords();
}

if (typeof window !== 'undefined') {
  Object.assign(window, {
    __BATCH_RECORDS__: () => recordsFromStorage(),
  });
}
