import type { ProofDef } from '../domain';

// 每块牌的核验遥测：等待时长、字形请求数、实收字节、实绘宽度。
// 同时挂到 window.__PROOF_TELEMETRY__ 供 Playwright 核验脚本读取，
// 页面内的遥测面板也展示同一份数据。

export type CheckPhase =
  | 'record-loading'
  | 'incomplete'
  | 'font-loading'
  | 'verifying'
  | 'ready'
  | 'error';

export interface ProofTelemetry {
  id: string;
  attempt: number;
  phase: CheckPhase;
  /** 本次检查开始的 performance.now() */
  startedAt: number;
  recordPath: string;
  recordActive: boolean | null;
  recordAt: number | null;
  fontUrl: string | null;
  /** 本牌实际发起的字形请求次数（同一 URL 去重后为 1） */
  fontRequests: number;
  /** 字形响应体实收字节（Resource Timing encodedBodySize） */
  fontBytes: number;
  fontLoadedAt: number | null;
  /** Canvas/DOM 实测成对符号宽度（CSS px @40） */
  measuredWidth: number | null;
  verifiedAt: number | null;
  /** 正确版次符号实际画出的时刻 */
  paintedAt: number | null;
  /** 从导航到正确出画的等待毫秒 */
  waitMs: number | null;
  message: string;
}

type Listener = (snapshot: Record<string, ProofTelemetry>) => void;

class TelemetryStore {
  private items = new Map<string, ProofTelemetry>();
  private listeners = new Set<Listener>();

  start(p: ProofDef, attempt: number, recordPath: string): ProofTelemetry {
    const t: ProofTelemetry = {
      id: p.id,
      attempt,
      phase: 'record-loading',
      startedAt: performance.now(),
      recordPath,
      recordActive: null,
      recordAt: null,
      fontUrl: null,
      fontRequests: 0,
      fontBytes: 0,
      fontLoadedAt: null,
      measuredWidth: null,
      verifiedAt: null,
      paintedAt: null,
      waitMs: null,
      message: '正在获取本区到货记录',
    };
    this.items.set(p.id, t);
    this.emit();
    return t;
  }

  update(id: string, patch: Partial<ProofTelemetry>): ProofTelemetry | undefined {
    const t = this.items.get(id);
    if (!t) return undefined;
    Object.assign(t, patch);
    this.emit();
    return t;
  }

  get(id: string): ProofTelemetry | undefined {
    return this.items.get(id);
  }

  snapshot(): Record<string, ProofTelemetry> {
    return Object.fromEntries(this.items.entries());
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    const snap = this.snapshot();
    this.listeners.forEach((fn) => fn(snap));
  }
}

export const telemetry = new TelemetryStore();

declare global {
  interface Window {
    __PROOF_TELEMETRY__?: () => Record<string, ProofTelemetry>;
  }
}

if (typeof window !== 'undefined') {
  window.__PROOF_TELEMETRY__ = () => telemetry.snapshot();
}
