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

  const sum26 = data.backtestSummary.find(r => String(r.season) === '2026' && String(r.week) === 'TOTAL');

  const featured = data.predictions
    .filter(p => Number(p.season) === latestSeason && p.ml_win_prob_home != null && p.vegas_spread != null)
    .sort((a, b) => Math.abs(Number(b.model_vegas_diff || 0)) - Math.abs(Number(a.model_vegas_diff || 0)))
    .slice(0, 6);

  const topCoaches = data.coachVot
    .slice()
    .sort((a, b) => Number(b.hc_net_vot || 0) - Number(a.hc_net_vot || 0))
    .slice(0, 5);

  const topQbs = data.topQbs.slice(0, 5);

  return (
    <div className="v2-home">
      <header className="home-hero-clean">
        <div className="home-hero-main">
          <h2>Phillips-David CFB Model</h2>
          <p className="home-hero-sub">
            Live {latestSeason} team power ratings, 9-position depth charts, coaching evaluations, and matchup projections across all 138 FBS teams.
          </p>
          <div className="home-stat-pills">
            <span className="stat-pill">
              <small>2026 MAE</small>
              <strong>{fmt(sum26?.avg_margin_error)}</strong>
            </span>
            <span className="stat-pill">
              <small>Win %</small>
              <strong>{pct(sum26?.pick_pct)}</strong>
            </span>
            <span className="stat-pill">
              <small>CLV Beat</small>
              <strong>{data.clv26.clvBeatPct != null ? `${data.clv26.clvBeatPct.toFixed(1)}%` : '—'}</strong>
            </span>
          </div>
        </div>
        <div className="home-quick-actions">
          <Link className="button-link primary" href="/predict">Matchup Lab</Link>
          <Link className="button-link" href="/portal">Transfer Portal</Link>
          <Link className="button-link" href="/simulator">CFP Simulator</Link>
        </div>
      </header>

      <section className="panel table-panel national-board-panel">
        <div className="panel-header">
          <h3>Top 10 Rankings</h3>
          <Link className="team-link" href={`/ratings?season=${latestSeason}`}>Full board →</Link>
        </div>
        <div className="table-shell">
          <table className="v2-compact-table">
            <thead>
              <tr>
                <th className="num">Rk</th>
                <th>Team</th>
                <th className="hide-sm">Conf</th>
                <th className="num">Comp</th>
                <th className="num">Off</th>
                <th className="num">Def</th>
                <th className="num hide-sm">Coach</th>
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
                    <td className="hide-sm muted">{data.confByTeam[team] || '—'}</td>
                    <td className="num"><strong>{fmt(row.composite)}</strong></td>
                    <td className="num">{fmt(row.off_rating)}</td>
                    <td className="num">{fmt(row.def_rating)}</td>
                    <td className={`num hide-sm ${votClass(vot?.hc_net_vot)}`}>{vot ? fmtSigned(vot.hc_net_vot) : '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="panel">
        <div className="panel-header">
          <h3>Featured Matchups</h3>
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
                  <span className="v2-edge-tag">{Number.isFinite(edge) ? `${edge >= 0 ? '+' : ''}${edge.toFixed(1)} vs close` : '—'}</span>
                </div>
                <div className="v2-matchup-teams">
                  <strong>{String(m.away_team)}</strong>
                  <span className="muted">@</span>
                  <strong>{String(m.home_team)}</strong>
                </div>
                <div className="v2-prob-bar" aria-label={`Home win probability ${homePct}%`}>
                  <div className="v2-prob-away" style={{ width: `${awayPct}%` }} />
                  <div className="v2-prob-home" style={{ width: `${homePct}%` }} />
                </div>
                <div className="v2-prob-labels">
                  <span>{awayPct}%</span>
                  <span>{homePct}%</span>
                </div>
                <div className="v2-matchup-lines">
                  <span><strong>{String(m.model_spread ?? '—')}</strong></span>
                  <span className="muted">Close {String(m.vegas_spread ?? '—')}</span>
                </div>
              </article>
            );
          }) : (
            <p className="muted">No matchups loaded.</p>
          )}
        </div>
      </section>

      <section className="v2-leaders-grid">
        <div className="panel">
          <div className="panel-header">
            <h3>Top QBs</h3>
            <Link className="team-link" href="/players">All players →</Link>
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
                  <small className="muted">
                    <Link className="team-link" href={`/ratings/${encodeURIComponent(String(q.team))}?season=${latestSeason}`}>
                      {String(q.team)}
                    </Link>
                  </small>
                </div>
                <strong className="v2-score">{fmt(q.rating)}</strong>
              </div>
            ))}
          </div>
        </div>

        <div className="panel">
          <div className="panel-header">
            <h3>Top Coaches</h3>
            <Link className="team-link" href="/coaches">All coaches →</Link>
          </div>
          <div className="v2-leader-list">
            {topCoaches.map((c, i) => (
              <div className="v2-leader-row" key={`${c.team}-${c.hc_name}`}>
                <span className="v2-rank">{i + 1}</span>
                <div className="v2-leader-main">
                  <strong>{String(c.hc_name)}</strong>
                  <small className="muted">
                    <Link className="team-link" href={`/ratings/${encodeURIComponent(String(c.team))}?season=${latestSeason}`}>
                      {String(c.team)}
                    </Link>
                    {' · '}Off {fmtSigned(c.hc_off_vot)} / Def {fmtSigned(c.hc_def_vot)}
                  </small>
                </div>
                <strong className="v2-score vot-pos">{fmtSigned(c.hc_net_vot)}</strong>
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}

function fmt(value: unknown) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return n.toFixed(2).replace(/\.00$/, '');
}

function fmtSigned(value: unknown) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return `${n >= 0 ? '+' : ''}${n.toFixed(2)}`;
}

function pct(value: unknown) {
  const n = Number(value);
  return Number.isFinite(n) ? `${n.toFixed(1)}%` : '—';
}

function clamp01(v: number) {
  return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0.5;
}

function votClass(v: unknown) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '';
  return n >= 0 ? 'vot-pos' : 'vot-neg';
}
