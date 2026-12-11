import type { CSSProperties } from 'react';
import type { ProofDef, SignRecord } from '../domain';
import type { CardRuntime } from '../hooks/useBatchProof';

interface ProofCardProps {
  proof: ProofDef;
  card: CardRuntime;
  record?: SignRecord;
  onSign: (p: ProofDef) => void;
  onRetry: (p: ProofDef) => void;
}

/** 把完整中阿文案在站码处拆开，仅给站码包一层可测量的 span；文本逐字不变 */
function splitWording(wording: string, code: string): [string, string] {
  const idx = wording.indexOf(code);
  if (idx < 0) return [wording, ''];
  return [wording.slice(0, idx), wording.slice(idx + code.length)];
}

export function ProofCard({ proof: p, card, record, onSign, onRetry }: ProofCardProps) {
  const [beforeCode, afterCode] = splitWording(p.wording, p.stationCode);
  const canSign = card.phase === 'ready';

  return (
    <article
      className={`proof-card phase-${card.phase}${record ? ' is-signed' : ''}`}
      data-proof={p.id}
      data-edition={p.edition}
      data-area={p.area}
      data-state={card.phase}
      data-signed={record ? 'true' : 'false'}
    >
      <header className="card-head">
        <h2>
          <span className="proof-id">{p.id}</span>
          <span className="area-name">{p.areaName}</span>
          <span className={`edition-tag edition-${p.edition.toLowerCase()}`}>{p.edition} 版符号</span>
        </h2>
        {record && (
          <span className="signed-badge" data-signed-at={record.signedAt} title={`签认时间 ${record.signedAt}`}>
            ✓ 已签认
          </span>
        )}
      </header>

      <p className="proof-line">
        <span
          className="mark-slot"
          data-mark-slot="true"
          style={{ ['--mark-w' as string]: `${card.markWidth}px` } as CSSProperties}
        >
          <span
            className="glyph"
            data-glyph={p.id}
            data-expected-width={p.markWidthAt40}
            style={card.family ? { fontFamily: `"${card.family}", "WenQuanYi Zen Hei", "DejaVu Sans", monospace` } : undefined}
            aria-label={`${p.id} ${p.edition} 版${p.areaName}成对导向符号`}
            role="img"
          >
            {p.symbolPair.join('')}
          </span>
        </span>
        <bdi className="wording" dir="rtl">
          {beforeCode}
          <span className="station-code" data-station-code={p.stationCode} dir="ltr">
            {p.stationCode}
          </span>
          {afterCode}
        </bdi>
      </p>

      <div className="card-foot">
        <span className={`status status-${card.phase}`} data-status role="status" aria-live="polite">
          <span className="status-dot" aria-hidden="true" />
          {card.message}
        </span>
        <div className="actions">
          {card.phase === 'incomplete' && p.retryRecordPath && (
            <button type="button" className="retry" data-retry={p.id} onClick={() => onRetry(p)}>
              复查到货
            </button>
          )}
          <button
            type="button"
            className="sign"
            data-sign={p.id}
            disabled={!canSign}
            aria-disabled={!canSign}
            title={canSign ? `签认 ${p.id}` : '本区材料可用且正确版次符号实绘后方可签认'}
            onClick={() => onSign(p)}
          >
            签认 {p.id}
          </button>
        </div>
      </div>

      {record && (
        <div className="card-record" data-card-record={p.id}>
          记录：{record.id} / {record.edition} 版 / 区域{record.area}·{record.areaName} / {record.stationCode}
          {' '}· {new Date(record.signedAt).toLocaleString('zh-CN', { hour12: false })}
        </div>
      )}
    </article>
  );
}
