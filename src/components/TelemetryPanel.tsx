import { GLYPH_BUDGET_BYTES, PROOFS } from '../domain';
import type { ProofTelemetry } from '../lib/telemetry';

interface TelemetryPanelProps {
  telemetry: Record<string, ProofTelemetry>;
  totalBytes: number;
  totalRequests: number;
}

const KIB = 1024;

export function TelemetryPanel({ telemetry, totalBytes, totalRequests }: TelemetryPanelProps) {
  const budgetOk = totalBytes <= GLYPH_BUDGET_BYTES;
  return (
    <section className="panel telemetry-panel" aria-labelledby="telemetry-title">
      <h2 id="telemetry-title">到达遥测（等待 · 字形请求数 · 实收字节 · 实绘宽度）</h2>
      <div className="table-wrap">
        <table className="telemetry-table" id="telemetry-table">
          <thead>
            <tr>
              <th scope="col">牌号</th>
              <th scope="col">阶段</th>
              <th scope="col">到达等待(ms)</th>
              <th scope="col">字形请求</th>
              <th scope="col">实收字形字节</th>
              <th scope="col">实测成对宽(px)</th>
              <th scope="col">到货记录</th>
            </tr>
          </thead>
          <tbody>
            {PROOFS.map((p) => {
              const t = telemetry[p.id];
              return (
                <tr key={p.id} data-telemetry-id={p.id}>
                  <td className="cell-id">{p.id}（{p.edition}版/{p.areaName}）</td>
                  <td data-tele-field="phase">{t?.phase ?? '—'}</td>
                  <td className="num" data-tele-field="waitMs">{t?.waitMs ?? '—'}</td>
                  <td className="num" data-tele-field="requests">{t?.fontRequests ?? 0}</td>
                  <td className="num" data-tele-field="bytes">{t?.fontBytes ?? 0}</td>
                  <td className="num" data-tele-field="width">
                    {t?.measuredWidth != null && Number.isFinite(t.measuredWidth)
                      ? t.measuredWidth.toFixed(1)
                      : '—'}
                  </td>
                  <td className="cell-record-path">{t?.recordPath ?? p.recordPath}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className={`budget-bar ${budgetOk ? 'budget-ok' : 'budget-over'}`} data-glyph-budget={GLYPH_BUDGET_BYTES}>
        <span>
          字形响应体合计：<strong data-total-glyph-bytes={totalBytes}>{totalBytes}</strong> 字节
          （{(totalBytes / KIB).toFixed(2)} KiB）／预算 {GLYPH_BUDGET_BYTES} 字节（{GLYPH_BUDGET_BYTES / KIB} KiB）
        </span>
        <span className="budget-verdict" data-budget-pass={budgetOk ? 'true' : 'false'}>
          {budgetOk ? '✓ 传输预算成立' : '✗ 超出预算'}；字形请求合计 {totalRequests} 次
        </span>
      </div>
    </section>
  );
}
