// 批次校样的领域模型与题目固定数据。
// 三块导向牌对应同一批印制任务；版次、区域、牌号三者共同决定
// 到货记录、字形子集与符号码位，彼此独立，不跨区等待。

export type Edition = 'A' | 'B';

/** 区域序号：0=入口，1=换乘通道，2=服务柜台 */
export type AreaIndex = 0 | 1 | 2;

export interface ProofDef {
  /** 牌号，如 P01 */
  id: string;
  /** 符号版次：P01 为 A 版，P02/P03 为 B 版 */
  edition: Edition;
  /** 区域序号（同时是符号 PUA 码位段与字形子集编号） */
  area: AreaIndex;
  /** 区域名称（中文） */
  areaName: string;
  /** 站码，如 B12 / C04 / D09 */
  stationCode: string;
  /** 中阿对照完整文案（DOM 文本必须逐字保留） */
  wording: string;
  /** 成对导向符号使用的两个私用区码位字符 */
  symbolPair: [string, string];
  /** 本区字形子集文件名主干，如 A-0 / B-1 / B-2 */
  fontStem: string;
  /** 40 CSS px 字号下，成对符号的规定前进宽度（来自字体度量与题面） */
  markWidthAt40: number;
  /** 首次到货记录（相对 dist 根的路径） */
  recordPath: string;
  /** 复查到货记录（仅 P03 首次 active=false 后使用） */
  retryRecordPath?: string;
}

/** 校样符号的渲染字号（CSS px），与题给样式一致 */
export const MARK_FONT_SIZE_PX = 40;

/** 传输预算：从导航到三块签齐，字形响应体实收上限（字节）= 115 KiB */
export const GLYPH_BUDGET_BYTES = 115 * 1024;

/** 站码文字在“等待 → 正确出画”之间允许的最大横向位移（CSS px） */
export const MAX_STATION_SHIFT_PX = 4;

const pua = (cp: number) => String.fromCharCode(cp);

export const PROOFS: readonly ProofDef[] = [
  {
    id: 'P01',
    edition: 'A',
    area: 0,
    areaName: '车站入口',
    stationCode: 'B12',
    wording: '出口 B12 · المخرج',
    symbolPair: [pua(0xe100), pua(0xe105)],
    fontStem: 'A-0',
    markWidthAt40: 36,
    recordPath: 'delivery/A-0.json',
  },
  {
    id: 'P02',
    edition: 'B',
    area: 1,
    areaName: '换乘通道',
    stationCode: 'C04',
    wording: '换乘 C04 · التحويل',
    symbolPair: [pua(0xe300), pua(0xe305)],
    fontStem: 'B-1',
    markWidthAt40: 60,
    recordPath: 'delivery/B-1.json',
  },
  {
    id: 'P03',
    edition: 'B',
    area: 2,
    areaName: '服务柜台',
    stationCode: 'D09',
    wording: '服务 D09 · الخدمة',
    symbolPair: [pua(0xe500), pua(0xe505)],
    fontStem: 'B-2',
    markWidthAt40: 60,
    recordPath: 'delivery/B-2.json',
    retryRecordPath: 'delivery/B-2-retry.json',
  },
];

export const proofById = (id: string): ProofDef | undefined =>
  PROOFS.find((p) => p.id === id);

/** 签认记录：关页重开后据此查到版次、区域、牌号等全部信息 */
export interface SignRecord {
  id: string;
  edition: Edition;
  area: AreaIndex;
  areaName: string;
  stationCode: string;
  wording: string;
  fontStem: string;
  /** 实际生效（active=true）的到货记录路径，重开时按此恢复正确字形 */
  confirmedRecordPath: string;
  /** ISO 签认时间 */
  signedAt: string;
  /** 从本次导航起点到正确符号实绘的等待毫秒 */
  waitMs: number;
  /** 本牌字形请求数（去重后实际发起的 URL 请求） */
  glyphRequests: number;
  /** 本牌字形响应体实收字节 */
  glyphBytes: number;
}
