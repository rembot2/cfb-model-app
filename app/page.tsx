import { fetchDashboardData } from '@/lib/db/queries';
import Link from 'next/link';

export const dynamic = 'force-dynamic';

export default async function DashboardPage() {
  const data = await fetchDashboardData();
  const latestSeason = Math.max(0, ...data.ratings.map(row => Number(row.season) || 0));
  const ratings = data.ratings
    .filter(row => Number(row.season) === latestSeason)
    .sort((a, b) => Number(b.composite || 0) - Number(a.composite || 0));

  const votByTeam = new Map<string, Record<string, unknown>>();
  for (const v of data.coachVot) votByTeam.set(String(v.team), v);

  // Live validation KPIs directly from Supabase backtest_summary
  const sum26 = data.backtestSummary.find(r => String(r.season) === '2026' && String(r.week) === 'TOTAL');
  const games26W14 = data.backtestGames.filter(g => Number(g.season) === 2026 && Number(g.week) <= 4);
  const w14Mae = avg(games26W14.map(g => Number(g.margin_error)));
  const w14Pick = pctOf(
    games26W14.filter(g => String(g.pick_result).toUpperCase() === 'CORRECT').length,
    games26W14.filter(g => ['CORRECT', 'WRONG'].includes(String(g.pick_result).toUpperCase())).length
  );

  // Featured 2026 matchups: games with largest model vs. Vegas edge or top-ranked teams
  const featured = data.predictions
    .filter(p => Number(p.season) === latestSeason && p.ml_win_prob_home != null && p.vegas_spread != null)
    .sort((a, b) => Math.abs(Number(b.model_vegas_diff || 0)) - Math.abs(Number(a.model_vegas_diff || 0)))
    .slice(0, 6);

  // Top 5 Coaches / Coordinators by Objective VOT (hc_net_vot)
  const topCoaches = data.coachVot
    .slice()
    .sort((a, b) => Number(b.hc_net_vot || 0) - Number(a.hc_net_vot || 0))
    .slice(0, 5);

  // Top 5 Custom-Rated 2026 QBs (from player_ratings)
  const topQbs = data.topQbs.slice(0, 5);

  return (
    <div className="v2-home">
      <header className="hero-panel v2-hero">
        <div>
          <div className="eyebrow">Phillips-David Model · v2 Zero-On3 Engine</div>
          <h2>College football ratings, built from scratch without hype.</h2>
          <p className="hero-copy">
            Four leak-free layers — Weighted Ridge efficiency, Wikipedia + CFBD coaching Value Over Talent, a custom 9-position Bayesian player engine, and an anti-symmetric ElasticNet spread &amp; win-probability model.
          </p>
          <div className="v2-trust-row">
            <span className="v2-badge-pill">Zero On3 Ratings</span>
            <span className="v2-badge-pill">Zero Hindsight Leakage</span>
            <span className="v2-badge-pill">Exact Neutral-Site Symmetry</span>
          </div>
          <div className="hero-actions">
            <Link className="button-link primary" href="/ratings">Explore Power Ratings</Link>
            <Link className="button-link" href="/predict">Open Matchup Lab</Link>
            <Link className="button-link" href="/backtest">Audit Backtest</Link>
          </div>
        </div>
        <div className="hero-badge">
          <img src="/brand/pd-logo.png" alt="Phillips-David Model" />
        </div>
      </header>

      <section className="grid kpi-grid v2-kpi-strip">
        <Kpi
          label="2026 Out-of-Sample MAE"
          value={fmt(sum26?.avg_margin_error)}
          detail={`0.60 behind Vegas · Wks 1–4: ${fmt(w14Mae)}`}
        />
        <Kpi
          label="2026 Straight-Up Pick %"
          value={pct(sum26?.pick_pct)}
          detail={`Wks 1–4: ${w14Pick} · n=${sum26?.games ?? 785}`}
        />
        <Kpi
          label="2022–2025 LOSO OOF"
          value="12.85 MAE"
          detail="70.14% pick rate · 3,138 games"
        />
        <Kpi
          label="No. 1 Rated Team"
          value={String(ratings[0]?.team ?? '-')}
          detail={`${latestSeason} Composite ${fmt(ratings[0]?.composite)}`}
        />
      </section>

      <section className="panel table-panel national-board-panel v2-top10-panel">
        <div className="panel-header">
          <div>
            <h3>Top 10 National Power Board</h3>
            <p className="page-subtitle">{latestSeason} FBS standings powered by Ridge efficiency, v3.6 unit priors, and objective coaching VOT.</p>
          </div>
          <Link className="team-link" href={`/ratings?season=${latestSeason}`}>Full board →</Link>
        </div>
        <div className="table-shell">
          <table className="v2-compact-table">
            <thead>
              <tr>
                <th className="num">Rk</th>
                <th>Team</th>
                <th className="num">Comp</th>
                <th className="num">Off</th>
                <th className="num">Def</th>
                <th className="num hide-sm">Coach VOT</th>
              </tr>
            </thead>
            <tbody>
              {ratings.slice(0, 10).map((row, idx) => {
                const team = String(row.team ?? '');
                const vot = votByTeam.get(team);
                return (
                  <tr key={team}>
                    <td className="num">{idx + 1}</td>
                    <td>
                      <Link className="team-link" href={`/ratings/${encodeURIComponent(team)}?season=${latestSeason}`}>
                        {team}
                      </Link>
                    </td>
                    <td className="num"><strong>{fmt(row.composite)}</strong></td>
                    <td className="num">{fmt(row.off_rating)}</td>
                    <td className="num">{fmt(row.def_rating)}</td>
                    <td className={`num hide-sm ${votClass(vot?.hc_net_vot)}`}>{vot ? fmtSigned(vot.hc_net_vot) : '-'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="panel v2-matchups-panel">
        <div className="panel-header">
          <div>
            <h3>Featured Matchups &amp; Win Probability</h3>
            <p className="page-subtitle">Top {latestSeason} model-vs-Vegas spreads with calibrated anti-symmetric win probability.</p>
          </div>
          <Link className="team-link" href="/backtest-results">Game log →</Link>
        </div>
        <div className="v2-matchup-grid">
          {featured.length ? featured.map((m, idx) => {
            const wpHome = clamp01(Number(m.ml_win_prob_home ?? 0.5));
            const homePct = Math.round(wpHome * 100);
            const awayPct = 100 - homePct;
            const edge = Number(m.model_vegas_diff);
            return (
              <article className="v2-matchup-card" key={`${m.home_team}-${m.away_team}-${idx}`}>
                <div className="v2-matchup-meta">
                  <span>Week {String(m.week)}</span>
                  <span className="v2-edge-tag">Edge {Number.isFinite(edge) ? `${edge >= 0 ? '+' : ''}${edge.toFixed(1)}` : '-'}</span>
                </div>
                <div className="v2-matchup-teams">
                  <strong>{String(m.away_team)}</strong>
                  <span className="muted">at</span>
                  <strong>{String(m.home_team)}</strong>
                </div>
                <div className="v2-prob-bar" aria-label={`Home win probability ${homePct}%`}>
                  <div className="v2-prob-away" style={{ width: `${awayPct}%` }} />
                  <div className="v2-prob-home" style={{ width: `${homePct}%` }} />
                </div>
                <div className="v2-prob-labels">
                  <span>{awayPct}% {String(m.away_team)}</span>
                  <span>{String(m.home_team)} {homePct}%</span>
                </div>
                <div className="v2-matchup-lines">
                  <span>Model: <strong>{String(m.model_spread ?? '-')}</strong></span>
                  <span className="muted">Vegas: {String(m.vegas_spread ?? '-')}</span>
                </div>
              </article>
            );
          }) : (
            <p className="muted">No featured matchups loaded yet.</p>
          )}
        </div>
      </section>

      <section className="v2-leaders-grid">
        <div className="panel">
          <div className="panel-header">
            <div>
              <h3>Top 5 Custom QBs (2026)</h3>
              <p className="page-subtitle">CFBD counting stats + PPA + recruiting priors</p>
            </div>
            <span className="v2-badge-pill">v3.6 Engine</span>
          </div>
          <div className="v2-leader-list">
            {topQbs.map((q, i) => (
              <div className="v2-leader-row" key={`${q.team}-${q.player_name}`}>
                <span className="v2-rank">{i + 1}</span>
                <div className="v2-leader-main">
                  <strong>
                    {String(q.player_name)}
                    {q.is_transfer ? <em className="v2-tr-tag">TR</em> : null}
                  </strong>
                  <small className="muted">{String(q.team)} · {Math.round(Number(q.weighted_vol || 0))} wtd vol</small>
                </div>
                <strong className="v2-score">{fmt(q.rating)}</strong>
              </div>
            ))}
          </div>
        </div>

        <div className="panel">
          <div className="panel-header">
            <div>
              <h3>Top 5 Coaches by Objective VOT</h3>
              <p className="page-subtitle">4-year rolling Value Over Talent (HC / OC / DC)</p>
            </div>
            <span className="v2-badge-pill">Phase 2B</span>
          </div>
          <div className="v2-leader-list">
            {topCoaches.map((c, i) => (
              <div className="v2-leader-row" key={`${c.team}-${c.hc_name}`}>
                <span className="v2-rank">{i + 1}</span>
                <div className="v2-leader-main">
                  <strong>{String(c.hc_name)}</strong>
                  <small className="muted">
                    {String(c.team)} · Off {fmtSigned(c.hc_off_vot)} / Def {fmtSigned(c.hc_def_vot)}
                  </small>
                </div>
                <strong className="v2-score vot-pos">{fmtSigned(c.hc_net_vot)}</strong>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="panel v2-explainer-panel">
        <div className="panel-header">
          <div>
            <h3>How the v2 Engine Works</h3>
            <p className="page-subtitle">Leak-free benchmark progression: v1.5 Baseline 13.30 MAE → v2 Anti-Symmetric ElasticNet 12.85 OOF / 12.20 (2026).</p>
          </div>
        </div>
        <div className="v2-layer-grid">
          <article className="v2-layer-card">
            <span>01 · Efficiency</span>
            <strong>Weighted Ridge (λ = 2.0)</strong>
            <p>Simultaneously solves opponent-adjusted PPA (50%), Success Rate (30%), and Pts/Drive (20%) with rush/pass splits.</p>
          </article>
          <article className="v2-layer-card">
            <span>02 · Coaching</span>
            <strong>HC / OC / DC VOT</strong>
            <p>1,062 Wikipedia + CFBD coaching staffs graded strictly point-in-time on efficiency over talent, academy-adjusted.</p>
          </article>
          <article className="v2-layer-card">
            <span>03 · Personnel</span>
            <strong>9-Position Player Engine</strong>
            <p>Bayesian player grades across QB–S using true CFBD counting stats, transfer tier shifts, and OL continuity — zero On3.</p>
          </article>
          <article className="v2-layer-card">
            <span>04 · Calibration</span>
            <strong>Anti-Symmetric ElasticNet</strong>
            <p>15 regularized weights with zero-intercept symmetry, 2.21-pt learned HFA, and calibrated win probabilities.</p>
          </article>
        </div>
      </section>

      <section className="feature-strip">
        <Link href="/ratings">
          <span>Power Ratings</span>
          <strong>Browse all FBS teams, unit grades, and coaching VOT.</strong>
        </Link>
        <Link href="/predict">
          <span>Matchup Lab</span>
          <strong>Build custom head-to-head projections for any two teams.</strong>
        </Link>
        <Link href="/backtest">
          <span>Backtest Summary</span>
          <strong>Weekly accuracy, margin error, and push-excluded ATS records.</strong>
        </Link>
        <Link href="/backtest-results">
          <span>Game Audit</span>
          <strong>Inspect every game prediction, ML win %, and closing spread.</strong>
        </Link>
      </section>
    </div>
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

function fmt(value: unknown) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '-';
  return n.toFixed(2).replace(/\.00$/, '');
}

function fmtSigned(value: unknown) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '-';
  return `${n >= 0 ? '+' : ''}${n.toFixed(2)}`;
}

function pct(value: unknown) {
  const n = Number(value);
  return Number.isFinite(n) ? `${n.toFixed(2)}%` : '-';
}

function pctOf(wins: number, total: number) {
  return total ? `${((wins / total) * 100).toFixed(2)}%` : '-';
}

function avg(vals: number[]) {
  const ok = vals.filter(Number.isFinite);
  return ok.length ? ok.reduce((s, v) => s + v, 0) / ok.length : null;
}

function clamp01(v: number) {
  return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0.5;
}

function votClass(v: unknown) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '';
  return n >= 0 ? 'vot-pos' : 'vot-neg';
}
