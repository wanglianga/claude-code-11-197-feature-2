import { useCallback, useEffect, useMemo, useState } from 'react';
import { PROOFS, type ProofDef, type SignRecord } from '../domain';
import { telemetry, type CheckPhase } from '../lib/telemetry';
import { fetchArrivalRecord } from '../lib/delivery';
import { loadBoardFont } from '../lib/fontLoader';
import { verifyCorrectGlyph } from '../lib/glyphVerify';
import { resolveMarkWidth } from '../lib/widths';
import { clearAllRecords, loadRecords, upsertRecord } from '../lib/records';
import {
  buildOfflineProof,
  OFFLINE_EXPORTS,
  probeOfflineMaterials,
  type OfflineArtifact,
  type OfflineExportDef,
  type OfflineRegionResult,
} from '../lib/offlineProof';
import { wallClockIso } from '../lib/urls';

export interface CardRuntime {
  phase: CheckPhase;
  message: string;
  /** 首帧即预留的符号槽宽度（CSS px） */
  markWidth: number;
  /** 校验通过后实际应用的字体族 */
  family: string | null;
  /** 本次检查实际使用的到货记录路径 */
  recordPath: string;
  active: boolean | null;
  signedAt: string | null;
}

function initialCards(): Record<string, CardRuntime> {
  return Object.fromEntries(
    PROOFS.map((p) => [
      p.id,
      {
        phase: 'record-loading' as CheckPhase,
        message: '排队等待本区到货记录…',
        markWidth: p.markWidthAt40,
        family: null,
        recordPath: p.recordPath,
        active: null,
        signedAt: null,
      },
    ]),
  );
}

/** 离线交接（B 版三区）总体可用态 */
export type HandoffStatus = 'checking' | 'ready' | 'blocked' | 'busy' | 'error';

export interface HandoffState {
  status: HandoffStatus;
  message: string;
  /** B 版三区预检结果：入口 B-0、换乘 B-1、服务柜台 B-2，含实测宽度与字节 */
  bRegions: OfflineRegionResult[];
  /** 各件最后生成结果（字节、区域、字宽），按 key 索引 */
  artifacts: Record<string, OfflineArtifact>;
  currentKey: string | null;
}

const HANDOFF_INITIAL: HandoffState = {
  status: 'checking',
  message: '正在预检 B 版三区字形材料…',
  bRegions: [],
  artifacts: {},
  currentKey: null,
};

export interface BatchProofApi {
  cards: Record<string, CardRuntime>;
  records: SignRecord[];
  telemetrySnapshot: ReturnType<typeof telemetry.snapshot>;
  signedIds: Set<string>;
  complete: boolean;
  totalGlyphBytes: number;
  totalGlyphRequests: number;
  handoff: HandoffState;
  sign: (p: ProofDef) => void;
  retry: (p: ProofDef) => void;
  resetAll: () => void;
  downloadHandoff: (key: string) => Promise<void>;
}

export function useBatchProof(): BatchProofApi {
  const [cards, setCards] = useState<Record<string, CardRuntime>>(initialCards);
  const [records, setRecords] = useState<SignRecord[]>(() => loadRecords());
  const [telemetrySnapshot, setTelemetrySnapshot] = useState(() => telemetry.snapshot());
  const [handoff, setHandoff] = useState<HandoffState>(HANDOFF_INITIAL);

  useEffect(() => telemetry.subscribe(setTelemetrySnapshot), []);

  const patchCard = useCallback((id: string, patch: Partial<CardRuntime>) => {
    setCards((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }));
  }, []);

  /**
   * 单牌核验流水线：到货记录 active 检查 → 字宽表定槽 →
   * 只加载本区字形子集 → 客观校验正确版次符号实绘 → ready。
   * 各牌独立运行，任一牌缺料/失败都不影响其他牌。
   */
  const runCheck = useCallback(
    async (p: ProofDef, options?: { recordPath?: string }) => {
      const recordPath = options?.recordPath ?? p.recordPath;
      const isRetry = recordPath !== p.recordPath;
      telemetry.start(p, isRetry ? 1 : 0, recordPath);
      patchCard(p.id, {
        phase: 'record-loading',
        message: isRetry ? '正在复查到货记录…' : '正在获取本区到货记录…',
        recordPath,
        family: null,
      });

      try {
        const arrival = await fetchArrivalRecord(recordPath);
        telemetry.update(p.id, {
          recordAt: performance.now(),
          recordActive: arrival.active,
        });

        if (!arrival.active) {
          telemetry.update(p.id, {
            phase: 'incomplete',
            message: '到货记录标记 active=false：本区字形材料未到齐',
          });
          patchCard(p.id, {
            phase: 'incomplete',
            active: false,
            message: '本区字形材料尚未到齐（首次到货记录 active=false），不能签认；可复查到货',
          });
          return;
        }

        patchCard(p.id, {
          phase: 'font-loading',
          active: true,
          message: '本区材料已到齐，正在加载本区正确版次字形…',
        });

        // 槽宽先按字宽表数据确定（首帧渲染前也可用契约常量兜底）
        const markWidth = await resolveMarkWidth(p.edition, p.area, p.markWidthAt40);
        patchCard(p.id, { markWidth });

        const font = await loadBoardFont(p.fontStem);
        telemetry.update(p.id, {
          phase: 'font-loading',
          fontUrl: font.url,
          fontRequests: 1,
          fontBytes: font.bytes,
          fontLoadedAt: performance.now(),
        });

        patchCard(p.id, { phase: 'verifying', message: '字形已响应，正在校验实际画出的版次符号…' });
        const result = await verifyCorrectGlyph(p, font.family);
        telemetry.update(p.id, {
          phase: 'verifying',
          measuredWidth: result.measuredWidth,
          verifiedAt: performance.now(),
        });

        if (!result.ok) {
          throw new Error(
            `版次符号校验未通过：实测成对宽 ${Number.isFinite(result.measuredWidth)
              ? result.measuredWidth.toFixed(1)
              : 'NaN'}px，期望 ${p.markWidthAt40}px（${p.edition} 版 @40px）`,
          );
        }

        const paintedAt = performance.now();
        telemetry.update(p.id, {
          phase: 'ready',
          paintedAt,
          waitMs: Math.round(paintedAt),
          message: `正确${p.edition}版符号已实际画出（实测成对宽 ${result.measuredWidth.toFixed(1)}px），可以签认`,
        });
        patchCard(p.id, {
          phase: 'ready',
          family: font.family,
          message: `正确${p.edition}版符号已按字宽实际出画（成对宽 ${result.measuredWidth.toFixed(1)}px），核对无误后可签认`,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : '未知核验错误';
        telemetry.update(p.id, { phase: 'error', message });
        patchCard(p.id, { phase: 'error', message: `校样核验失败：${message}` });
      }
    },
    [patchCard],
  );

  // 首次挂载：逐牌独立核验；若本地已有签认记录（关页重开），
  // 按记录中“当时生效的到货记录”恢复，使正确字形重新实绘。
  useEffect(() => {
    const existing = loadRecords();
    setRecords(existing);
    PROOFS.forEach((p) => {
      const rec = existing.find((r) => r.id === p.id);
      if (rec) patchCard(p.id, { signedAt: rec.signedAt });
      void runCheck(p, rec ? { recordPath: rec.confirmedRecordPath } : undefined);
    });
    // 仅在挂载时执行一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 离线交接预检：把三个 B 版最小字形子集真正加载并量宽（不依赖牌卡到货记录）。
  useEffect(() => {
    let cancelled = false;
    void probeOfflineMaterials().then(
      (bRegions) => {
        if (!cancelled) {
          setHandoff((prev) => ({ ...prev, status: 'ready', bRegions, message: 'B 版三区字形已就绪，可导出离线校样' }));
        }
      },
      (err: unknown) => {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : '未知错误';
          setHandoff((prev) => ({ ...prev, status: 'blocked', message: `B 版字形预检失败：${msg}` }));
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const sign = useCallback(
    (p: ProofDef) => {
      const card = cards[p.id];
      // 硬闸门：只有本牌记录可用且正确版次符号已实绘校验通过才接受签认
      if (card.phase !== 'ready' || !card.family) return;
      const t = telemetry.get(p.id);
      const record: SignRecord = {
        id: p.id,
        edition: p.edition,
        area: p.area,
        areaName: p.areaName,
        stationCode: p.stationCode,
        wording: p.wording,
        fontStem: p.fontStem,
        confirmedRecordPath: card.recordPath,
        signedAt: wallClockIso(),
        waitMs: t?.waitMs ?? 0,
        glyphRequests: t?.fontRequests ?? 1,
        glyphBytes: t?.fontBytes ?? 0,
      };
      const next = upsertRecord(record);
      setRecords(next);
      patchCard(p.id, { signedAt: record.signedAt });
    },
    [cards, patchCard],
  );

  const retry = useCallback(
    (p: ProofDef) => {
      if (!p.retryRecordPath) return;
      void runCheck(p, { recordPath: p.retryRecordPath });
    },
    [runCheck],
  );

  const resetAll = useCallback(() => {
    clearAllRecords();
    setRecords([]);
    setCards(initialCards());
    PROOFS.forEach((p) => void runCheck(p));
  }, [runCheck]);

  const downloadHandoff = useCallback(
    async (key: string) => {
      const def: OfflineExportDef | undefined = OFFLINE_EXPORTS.find((d) => d.key === key);
      if (!def) return;
      setHandoff((prev) => ({ ...prev, status: 'busy', currentKey: key, message: `正在生成 ${def.title}…` }));
      try {
        const artifact = await buildOfflineProof(def);
        // 触发浏览器下载（文件名由 download 属性决定，便于核验脚本按名取证）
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
        setHandoff((prev) => ({
          ...prev,
          status: 'ready',
          currentKey: key,
          artifacts: { ...prev.artifacts, [key]: artifact },
          message: `${def.title} 已生成并下载（${artifact.bytes} 字节）`,
        }));
      } catch (err) {
        const msg = err instanceof Error ? err.message : '未知错误';
        setHandoff((prev) => ({ ...prev, status: 'error', currentKey: key, message: `离线校样生成失败：${msg}` }));
      }
    },
    [],
  );

  const signedIds = useMemo(() => new Set(records.map((r) => r.id)), [records]);
  const complete = useMemo(() => PROOFS.every((p) => signedIds.has(p.id)), [signedIds]);
  const totalGlyphBytes = useMemo(
    () => Object.values(telemetrySnapshot).reduce((sum, t) => sum + (t.fontBytes || 0), 0),
    [telemetrySnapshot],
  );
  const totalGlyphRequests = useMemo(
    () => Object.values(telemetrySnapshot).reduce((sum, t) => sum + (t.fontRequests || 0), 0),
    [telemetrySnapshot],
  );

  return {
    cards,
    records,
    telemetrySnapshot,
    signedIds,
    complete,
    totalGlyphBytes,
    totalGlyphRequests,
    handoff,
    sign,
    retry,
    resetAll,
    downloadHandoff,
  };
}
