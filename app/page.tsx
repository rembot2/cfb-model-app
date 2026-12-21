import { BarList } from '@/components/BarList';
import { fetchDashboardData, summarizeBacktestGames } from '@/lib/db/queries';
import Link from 'next/link';

export const dynamic = 'force-dynamic';

export default async function DashboardPage() {
  const data = await fetchDashboardData();
  const latestSeason = Math.max(0, ...data.ratings.map(row => Number(row.season) || 0));
  const ratings = data.ratings
    .filter(row => Number(row.season) === latestSeason)
    .sort((a, b) => Number(b.composite || 0) - Number(a.composite || 0));
  const top = ratings[0] ?? {};
  const overall = summarizeBacktestGames(data.backtestGames);
  const best = data.optimizer.find(row => String(row.use_this).toUpperCase() === 'BEST') ?? data.optimizer[0] ?? {};
  const spreadBuckets = data.buckets.filter(row => row.bucket_type === 'spread');
  const vegasBuckets = data.buckets.filter(row => row.bucket_type === 'vegas_diff');

  return (
    <>
      <header className="hero-panel">
        <div>
          <div className="eyebrow">Phillips-David Model</div>
          <h2>College football ratings, built to be explored.</h2>
          <p className="hero-copy">
            Independent power ratings, matchup projections, season simulations, and backtest research in one evolving college football model.
          </p>
          <div className="hero-actions">
            <Link className="button-link primary" href="/ratings">View Power Ratings</Link>
            <Link className="button-link" href="/predict">Open Matchup Lab</Link>
          </div>
        </div>
        <div className="hero-badge">
          <img src="/brand/pd-logo.png" alt="Phillips-David Model" />
        </div>
      </header>

      <section className="grid kpi-grid">
        <Kpi label="Top Team" value={String(top.team ?? '-')} detail={`Composite ${format(top.composite)}${latestSeason ? ` · ${latestSeason}` : ''}`} />
        <Kpi label="Vegas Edge Win %" value={pct(overall.vegas_edge_win_pct)} detail={record(overall)} />
        <Kpi label="Backtest Pick %" value={pct(overall.pick_pct)} detail={`Avg margin error ${format(overall.avg_margin_error)}`} />
        <Kpi label="Model Score" value={format(best.final_score)} detail="Refined against historical results" />
      </section>

      <section className="grid dashboard-grid">
        <div className="panel">
          <div className="panel-header">
            <h3>Power Rating Board</h3>
            <Link className="team-link" href="/ratings">Full board →</Link>
          </div>
          <BarList items={ratings.slice(0, 15).map(row => ({ name: String(row.team), value: Number(row.composite) || 0 }))} />
        </div>
        <div className="panel">
          <div className="panel-header">
            <h3>Spread Accuracy</h3>
            <span className="muted">pick rate</span>
          </div>
          <BarList items={spreadBuckets.map(row => ({ name: String(row.bucket), value: Number(row.pick_pct) || 0, suffix: '%' }))} />
        </div>
        <div className="panel">
          <div className="panel-header">
            <h3>Market Edge</h3>
            <span className="muted">pick rate</span>
          </div>
          <BarList items={vegasBuckets.map(row => ({ name: String(row.bucket), value: Number(row.pick_pct) || 0, suffix: '%' }))} />
        </div>
      </section>

      <section className="feature-strip">
        <Link href="/ratings">
          <span>Power Ratings</span>
          <strong>Browse the full national board and open any team profile.</strong>
        </Link>
        <Link href="/predict">
          <span>Matchup Lab</span>
          <strong>Build a custom game projection with any two teams.</strong>
        </Link>
        <Link href="/monte-carlo">
          <span>Monte Carlo</span>
          <strong>Explore 10,000-season win-total distributions and playoff odds.</strong>
        </Link>
        <Link href="/backtest">
          <span>Backtest Summary</span>
          <strong>Review weekly accuracy, error margins, and Vegas edge results.</strong>
        </Link>
        <Link href="/backtest-results">
          <span>Game Results</span>
          <strong>Audit every historical game prediction against final scores.</strong>
        </Link>
        <Link href="/about">
          <span>About Us</span>
          <strong>See the people, data, and thinking behind the PD Model.</strong>
        </Link>
      </section>
    </>
  );
}

function Kpi({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <article className="card">
      <span>{label}</span>
      <strong>{value}</strong>
      <small>{detail}</small>
    </article>
  );
}

function format(value: unknown) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '-';
  return Math.abs(n) >= 100 ? n.toFixed(0) : n.toFixed(2).replace(/\.00$/, '');
}

function pct(value: unknown) {
  const formatted = format(value);
  return formatted === '-' ? '-' : `${formatted}%`;
}

function record(row: ReturnType<typeof summarizeBacktestGames>) {
  const plays = Number(row.vegas_edge_plays || 0);
  if (!plays) return 'No edge plays loaded';
  return `${row.vegas_edge_wins ?? 0}-${row.vegas_edge_losses ?? 0}-${row.vegas_edge_pushes ?? 0}`;
}
