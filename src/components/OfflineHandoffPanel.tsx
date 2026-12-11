import type { HandoffState } from '../hooks/useBatchProof';
import { OFFLINE_EXPORTS } from '../lib/offlineProof';

interface OfflineHandoffPanelProps {
  handoff: HandoffState;
  onDownload: (key: string) => void;
}

const KIND_LABEL: Record<string, string> = {
  'single-0': '入口值班员单区件',
  'single-2': '服务柜台单区件',
  combined: '巡查员三区合册',
};

export function OfflineHandoffPanel({ handoff, onDownload }: OfflineHandoffPanelProps) {
  const ready = handoff.status === 'ready' || handoff.status === 'busy';

  return (
    <section className="panel handoff-panel" aria-labelledby="handoff-title" data-handoff-status={handoff.status}>
      <h2 id="handoff-title">B 版离线交接（断网可单独打开的三份校样）</h2>
      <p className="handoff-hint" data-handoff-message>
        入口值班员只带走自己的入口单区件；服务柜台带走服务柜台单区件；巡查员取三区合册，依次查完全部区域。
        每件内嵌的均为 B 版最小字形子集（不混入 A 版旧字形），中阿混排站码方向固定。
      </p>

      <table className="handoff-table" aria-label="B 版三区字形预检">
        <thead>
          <tr>
            <th scope="col">区域</th>
            <th scope="col">B 版字形子集</th>
            <th scope="col">实测成对宽</th>
            <th scope="col">字形字节</th>
            <th scope="col">码位</th>
          </tr>
        </thead>
        <tbody>
          {handoff.bRegions.length === 0 ? (
            <tr data-handoff-pending="true">
              <td colSpan={5}>{handoff.message}</td>
            </tr>
          ) : (
            handoff.bRegions.map((r) => (
              <tr key={r.area} data-handoff-area={r.area} data-measured-width={r.measuredWidth}>
                <td>{r.areaName}（区域 {r.area}）</td>
                <td className="cell-code">{r.stem}.woff2</td>
                <td className="num">{r.measuredWidth.toFixed(1)} px</td>
                <td className="num">{r.fontBytes}</td>
                <td className="cell-code">{r.pairCodepoints.join(' ')}</td>
              </tr>
            ))
          )}
        </tbody>
      </table>

      <div className="handoff-actions">
        {OFFLINE_EXPORTS.map((def) => {
          const artifact = handoff.artifacts[def.key];
          const busy = handoff.status === 'busy' && handoff.currentKey === def.key;
          return (
            <button
              key={def.key}
              type="button"
              className={`handoff-btn ${def.kind === 'combined' ? 'is-combined' : ''}`}
              data-handoff={def.key}
              data-filename={def.filename}
              disabled={!ready || busy}
              onClick={() => onDownload(def.key)}
              title={ready ? `下载 ${def.filename}` : 'B 版三区字形预检通过后方可导出'}
            >
              <span className="handoff-kind">{KIND_LABEL[def.key] ?? def.kind}</span>
              <span className="handoff-file">{busy ? '生成中…' : def.filename}</span>
              {artifact && (
                <span className="handoff-bytes" data-artifact-bytes={def.key}>
                  {artifact.bytes} B · 区域 {artifact.areas.join('/')}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <p className="handoff-status" role="status" aria-live="polite" data-handoff-state={handoff.status}>
        {handoff.message}
      </p>
    </section>
  );
}
