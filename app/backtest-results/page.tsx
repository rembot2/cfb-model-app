import { SeasonSelect } from '@/components/SeasonSelect';
import { Table } from '@/components/Table';
import { fetchBacktestResultsSeason } from '@/lib/db/queries';
import { computeGameClv, formatHomeSpread, parseHomeSpreadFromText } from '@/lib/model/clv';

export const dynamic = 'force-dynamic';

export default async function BacktestResultsPage({ searchParams }: { searchParams?: { season?: string } }) {
  const requestedSeason = Number(searchParams?.season);
  const data = await fetchBacktestResultsSeason(Number.isFinite(requestedSeason) ? requestedSeason : undefined);
  const vegasWins = data.games.filter(row => String(row.model_vegas_result ?? '').toUpperCase() === 'WIN').length;
  const vegasLosses = data.games.filter(row => String(row.model_vegas_result ?? '').toUpperCase() === 'LOSS').length;
  const modelCorrect = data.games.filter(row => String(row.pick_result ?? '').toUpperCase() === 'CORRECT').length;

  return (
    <>
      <header className="page-hero compact-hero">
        <div>
          <h2>Game Log</h2>
          <p className="page-subtitle">{data.season ?? ''} opening lines, closing lines, model spreads, and CLV.</p>
        </div>
        <div className="page-hero-actions">
          <SeasonSelect seasons={data.seasons} selected={data.season} />
        </div>
      </header>

      <section className="page-summary-grid">
        <SummaryTile label="Games" value={String(data.games.length)} detail={`${data.season ?? ''}`} />
        <SummaryTile label="Pick %" value={pct(modelCorrect, data.games.length)} detail={`${modelCorrect} correct`} />
        <SummaryTile label="ATS %" value={pct(vegasWins, vegasWins + vegasLosses)} detail={`${vegasWins}-${vegasLosses}`} />
        <SummaryTile
          label="CLV Beat %"
          value={data.clv.clvBeatPct != null ? `${data.clv.clvBeatPct.toFixed(1)}%` : '—'}
          detail={data.clv.avgClv != null ? `Avg ${signed(data.clv.avgClv)}` : 'No open lines'}
        />
      </section>

      <section className="panel table-panel compact-ledger">
        <Table
          rows={data.games}
          columns={[
            { label: 'Wk', className: 'num', render: row => String(row.week ?? '') },
            { label: 'Away', className: 'wrap-cell', render: row => String(row.away_team ?? '') },
            { label: 'Home', className: 'wrap-cell', render: row => String(row.home_team ?? '') },
            {
              label: 'Open',
              className: 'wrap-cell',
              render: row => formatHomeSpread(
                row.opening_home_spread != null ? Number(row.opening_home_spread) : null,
                String(row.home_team ?? ''),
                String(row.away_team ?? '')
              )
            },
            { label: 'Close', className: 'wrap-cell', render: row => String(row.vegas_spread ?? '—') },
            { label: 'Model', className: 'wrap-cell', render: row => String(row.model_spread ?? '—') },
            {
              label: 'CLV',
              className: 'num',
              render: row => {
                const close = parseHomeSpreadFromText(row.vegas_spread, String(row.home_team ?? ''));
                const clv = computeGameClv(row.opening_home_spread, close, row.ml_home_margin ?? row.model_home_margin);
                if (!clv) return '—';
                return (
                  <span className={clv.clvPoints > 0 ? 'vot-pos' : clv.clvPoints < 0 ? 'vot-neg' : 'muted'}>
                    {signed(clv.clvPoints)}
                  </span>
                );
              }
            },
            { label: 'Score', className: 'num', render: row => `${row.away_pts ?? ''}-${row.home_pts ?? ''}` },
            { label: 'Err', className: 'num', render: row => fmt(row.margin_error) },
            { label: 'Pick', render: row => <Pill value={String(row.pick_result ?? '')} /> },
            { label: 'ATS', render: row => <Pill value={String(row.model_vegas_result ?? '')} /> }
          ]}
        />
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

function Pill({ value }: { value: string }) {
  const normalized = value.toUpperCase();
  const cls = ['WIN', 'CORRECT'].includes(normalized)
    ? 'win'
    : ['LOSS', 'WRONG', 'INCORRECT'].includes(normalized)
      ? 'loss'
      : '';
  return value ? <span className={`pill ${cls}`}>{value}</span> : null;
}

function fmt(value: unknown) {
  const n = Number(value);
  return Number.isFinite(n) ? n.toFixed(2).replace(/\.00$/, '') : '';
}

function signed(v: number) {
  return `${v > 0 ? '+' : ''}${v.toFixed(1)}`;
}

function pct(wins: number, total: number) {
  return total ? `${fmt((wins / total) * 100)}%` : '—';
}
