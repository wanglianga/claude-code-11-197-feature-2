import type { SignRecord } from '../domain';

interface RecordTableProps {
  records: SignRecord[];
}

export function RecordTable({ records }: RecordTableProps) {
  return (
    <section className="panel records-panel" aria-labelledby="records-title">
      <h2 id="records-title">签认记录（关页重开仍可查到版次 / 区域 / 牌号）</h2>
      {records.length === 0 ? (
        <p className="empty-hint" data-records-empty="true">尚无签认记录：三块牌均通过本区核验后即可签认。</p>
      ) : (
        <div className="table-wrap">
          <table className="record-table" id="record-table">
            <thead>
              <tr>
                <th scope="col">牌号</th>
                <th scope="col">版次</th>
                <th scope="col">区域</th>
                <th scope="col">站码</th>
                <th scope="col">字形材料</th>
                <th scope="col">等待(ms)</th>
                <th scope="col">字形请求</th>
                <th scope="col">实收字节</th>
                <th scope="col">签认时间</th>
              </tr>
            </thead>
            <tbody>
              {records.map((r) => (
                <tr key={r.id} data-record-id={r.id} data-edition={r.edition} data-area={r.area}>
                  <td data-field="id" className="cell-id">{r.id}</td>
                  <td data-field="edition"><span className={`edition-tag edition-${r.edition.toLowerCase()}`}>{r.edition}</span></td>
                  <td data-field="area">{r.area} · {r.areaName}</td>
                  <td data-field="stationCode" className="cell-code">{r.stationCode}</td>
                  <td data-field="fontStem">{r.fontStem}.woff2</td>
                  <td data-field="waitMs" className="num">{r.waitMs}</td>
                  <td data-field="glyphRequests" className="num">{r.glyphRequests}</td>
                  <td data-field="glyphBytes" className="num">{r.glyphBytes}</td>
                  <td data-field="signedAt" className="cell-time">{new Date(r.signedAt).toLocaleString('zh-CN', { hour12: false })}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <output id="receipts" className="receipts-line">
        {records.map((r) => `${r.id}/${r.edition}/${r.area}`).join(' · ')}
      </output>
    </section>
  );
}
