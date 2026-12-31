import { SeasonSelect } from '@/components/SeasonSelect';
import { fetchBacktestSeason, type BacktestWeekSummary } from '@/lib/db/queries';

export const dynamic = 'force-dynamic';

export default async function BacktestPage({ searchParams }: { searchParams?: { season?: string } }) {
  const requestedSeason = Number(searchParams?.season);
  const data = await fetchBacktestSeason(Number.isFinite(requestedSeason) ? requestedSeason : undefined);
  const rows = [...data.weeklyRows, data.seasonTotal];

  return (
    <>
      <header className="page-hero compact-hero">
        <div>
          <h2>Backtest</h2>
          <p className="page-subtitle">Historical accuracy, push-excluded ATS, and opening-to-closing CLV.</p>
        </div>
        <div className="page-hero-actions">
          <SeasonSelect seasons={data.seasons} selected={data.season} />
        </div>
      </header>

      <section className="page-summary-grid">
        <SummaryTile label="MAE" value={fmt(data.seasonTotal.avg_margin_error) || '—'} detail={`${data.season ?? ''} · Overall ${fmt(data.overall.avg_margin_error)}`} />
        <SummaryTile label="Pick %" value={pct(data.seasonTotal.pick_pct) || '—'} detail={`${data.seasonTotal.picks_correct}-${data.seasonTotal.picks_wrong}`} />
        <SummaryTile label="ATS %" value={pct(data.seasonTotal.vegas_edge_win_pct) || '—'} detail={record(data.seasonTotal)} />
        <SummaryTile
          label="CLV Beat %"
          value={data.seasonTotal.clv.clvBeatPct != null ? `${data.seasonTotal.clv.clvBeatPct.toFixed(1)}%` : '—'}
          detail={data.seasonTotal.clv.avgClv != null ? `Avg ${signed(data.seasonTotal.clv.avgClv)} pts · n=${data.seasonTotal.clv.games}` : 'No open lines'}
        />
      </section>

      <section className="panel table-panel backtest-season-panel">
        <div className="table-shell">
          <table>
            <thead>
              <tr>
                <th>Week</th>
                <th className="num">Games</th>
                <th className="num">Pick %</th>
                <th className="num">MAE</th>
                <th className="num hide-sm">W/in 7</th>
                <th className="num">ATS W-L-P</th>
                <th className="num">ATS %</th>
                <th className="num">CLV Beat %</th>
                <th className="num hide-sm">Avg CLV</th>
              </tr>
            </thead>
            <tbody>
              {rows.length ? rows.map(row => (
                <tr key={String(row.week)} className={String(row.week).includes('TOTAL') ? 'summary-total-row' : undefined}>
                  <td>{row.week}</td>
                  <td className="num">{row.games}</td>
                  <td className="num">{pct(row.pick_pct)}</td>
                  <td className="num">{fmt(row.avg_margin_error)}</td>
                  <td className="num hide-sm">{pct(row.within_7_pct)}</td>
                  <td className="num">{record(row)}</td>
                  <td className="num">{pct(row.vegas_edge_win_pct)}</td>
                  <td className="num">
                    {row.clv.clvBeatPct != null ? `${row.clv.clvBeatPct.toFixed(1)}%` : '—'}
                  </td>
                  <td className={`num hide-sm ${row.clv.avgClv != null ? (row.clv.avgClv >= 0 ? 'vot-pos' : 'vot-neg') : ''}`}>
                    {row.clv.avgClv != null ? signed(row.clv.avgClv) : '—'}
                  </td>
                </tr>
              )) : (
                <tr>
                  <td colSpan={9}>No backtest rows loaded.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

function SummaryTile({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <article className="summary-tile">
      <span>{label}</span>
      <strong>{value}</strong>
      <small>{detail}</small>
    </article>
  );
}

function fmt(value: unknown) {
  const n = Number(value);
  return Number.isFinite(n) ? n.toFixed(2).replace(/\.00$/, '') : '';
}

function pct(value: unknown) {
  const f = fmt(value);
  return f ? `${f}%` : '';
}

function signed(v: number) {
  return `${v > 0 ? '+' : ''}${v.toFixed(2)}`;
}

function record(row: BacktestWeekSummary) {
  return `${row.vegas_edge_wins}-${row.vegas_edge_losses}-${row.vegas_edge_pushes}`;
}
