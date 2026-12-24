import { SeasonSelect } from '@/components/SeasonSelect';
import { fetchRatingTeam } from '@/lib/db/queries';
import Link from 'next/link';
import type { CSSProperties } from 'react';

export const dynamic = 'force-dynamic';

type TeamRatingPageProps = {
  params: { team: string };
  searchParams?: { season?: string };
};

const matchupRatings = [
  ['Pass Offense', 'pass_off_rating'],
  ['Rush Offense', 'rush_off_rating'],
  ['Pass Defense', 'pass_def_rating'],
  ['Rush Defense', 'rush_def_rating']
] as const;

const positionRatings = [
  ['QB', 'qb_rating'],
  ['RB', 'rb_rating'],
  ['WR', 'wr_rating'],
  ['TE', 'te_rating'],
  ['OL', 'ol_rating'],
  ['DL', 'dl_rating'],
  ['LB', 'lb_rating'],
  ['CB', 'cb_rating'],
  ['S', 's_rating']
] as const;

export default async function TeamRatingPage({ params, searchParams }: TeamRatingPageProps) {
  const requestedSeason = Number(searchParams?.season);
  const { row, rank, seasons, season, roster, coachVot } = await fetchRatingTeam(
    Number.isFinite(requestedSeason) ? requestedSeason : undefined,
    params.team
  );
  const team = decodeURIComponent(params.team);

  if (!row) {
    return (
      <>
        <header className="topbar">
          <div>
            <div className="eyebrow">Ratings</div>
            <h2>{team}</h2>
            <p className="page-subtitle">No rating found for this season.</p>
          </div>
          <SeasonSelect seasons={seasons} selected={season} />
        </header>
        <Link className="back-link" href={`/ratings?season=${season ?? ''}`}>Back to ratings</Link>
      </>
    );
  }

  const ocList = Array.isArray(coachVot?.oc_names) ? (coachVot.oc_names as string[]).join(' / ') : '';
  const dcList = Array.isArray(coachVot?.dc_names) ? (coachVot.dc_names as string[]).join(' / ') : '';

  return (
    <>
      <header className="page-hero">
        <div>
          <div className="eyebrow">Team Profile · v2 Zero-On3</div>
          <h2>{team}</h2>
          <p className="page-subtitle">
            {season} season{rank ? ` · National rank #${rank}` : ''}. Custom 9-position unit grades, point-in-time coaching VOT, and projected depth chart.
          </p>
        </div>
        <div className="page-hero-actions">
          <SeasonSelect seasons={seasons} selected={season} />
        </div>
      </header>

      <Link className="back-link" href={`/ratings?season=${season ?? ''}`}>Back to ratings</Link>

      <section className="page-summary-grid">
        <SummaryTile label="Rank" value={rank ? `#${rank}` : '-'} detail={`${season ?? '-'} national board`} />
        <SummaryTile label="Pass Rate" value={fmtPct(row.pass_rate)} detail="Offensive tendency" />
        <SummaryTile label="Best Room" value={bestUnit(row)} detail="Highest custom unit" />
        <SummaryTile label="Depth Chart" value={String(roster.length)} detail="Custom-rated players" />
      </section>

      <section className="rating-rings">
        <RatingRing label="Composite" value={row.composite} delta={row.composite_delta} />
        <RatingRing label="Offense" value={row.off_rating} delta={row.off_rating_delta} />
        <RatingRing label="Defense" value={row.def_rating} delta={row.def_rating_delta} />
      </section>

      {coachVot ? (
        <section className="detail-section panel">
          <div className="panel-header">
            <div>
              <h3>Coaching Staff — Objective VOT</h3>
              <p className="page-subtitle">Strictly point-in-time Value Over Talent (Wikipedia + CFBD, service-academy adjusted).</p>
            </div>
          </div>
          <div className="rating-card-grid">
            <VotCard label="Head Coach" name={String(coachVot.hc_name ?? '-')} value={coachVot.hc_net_vot} sub={`Off ${fmtSigned(coachVot.hc_off_vot)} · Def ${fmtSigned(coachVot.hc_def_vot)}`} />
            <VotCard label="Offensive Coord." name={ocList || 'HC / Unlisted'} value={coachVot.oc_off_vot} sub={`Unit Off ${fmtSigned(coachVot.off_coach_vot)}`} />
            <VotCard label="Defensive Coord." name={dcList || 'HC / Unlisted'} value={coachVot.dc_def_vot} sub={`Unit Def ${fmtSigned(coachVot.def_coach_vot)}`} />
            <VotCard label="Sample" name={`${fmt(coachVot.games_used)} wtd games`} value={null} sub="4-yr rolling window" />
          </div>
        </section>
      ) : null}

      <section className="detail-section panel">
        <div className="panel-header">
          <div>
            <h3>Matchup Splits</h3>
            <p className="page-subtitle">Weighted Ridge efficiency blended with custom v3.6 unit priors.</p>
          </div>
        </div>
        <div className="rating-card-grid">
          {matchupRatings.map(([label, key]) => (
            <RatingCard key={key} label={label} value={row[key]} />
          ))}
        </div>
      </section>

      <section className="detail-section panel">
        <div className="panel-header">
          <div>
            <h3>9 Custom Position Rooms + Projected Depth Chart</h3>
            <p className="page-subtitle">Bayesian player ratings from CFBD counting stats, PPA, usage, transfers, and recruiting priors — zero On3.</p>
          </div>
        </div>
        <div className="position-roster-grid">
          {positionRatings.map(([label, key]) => (
            <PositionRosterCard
              key={key}
              label={label}
              value={row[key]}
              players={roster.filter(player => normalizePosition(player.position) === label)}
            />
          ))}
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

function VotCard({ label, name, value, sub }: { label: string; name: string; value: unknown; sub: string }) {
  const n = Number(value);
  const cls = Number.isFinite(n) && value !== null ? (n >= 0 ? 'vot-pos' : 'vot-neg') : '';
  return (
    <div className="rating-detail-card">
      <div>
        <span>{label}</span>
        {value !== null ? <strong className={cls}>{fmtSigned(value)}</strong> : <strong>{name}</strong>}
      </div>
      {value !== null ? <div className="v2-vot-name">{name}</div> : null}
      <small className="muted">{sub}</small>
    </div>
  );
}

function PositionRosterCard({
  label,
  value,
  players
}: {
  label: string;
  value: unknown;
  players: Array<Record<string, unknown>>;
}) {
  return (
    <div className="rating-detail-card position-roster-card">
      <div>
        <span>{label}</span>
        <strong>{fmt(value)}</strong>
      </div>
      <div className="mini-meter">
        <div style={{ width: `${Math.max(0, Math.min(100, numberValue(value)))}%` }} />
      </div>
      <div className="position-player-list">
        {players.length ? players.map((player, index) => (
          <div key={`${player.player_name}-${index}`} className="position-player-row">
            <span className="v2-player-label">
              {String(player.player_name ?? '')}
              {player.is_transfer ? (
                <em className="v2-tr-tag" title={player.prev_team ? `Transfer from ${player.prev_team}` : 'Transfer'}>
                  TR
                </em>
              ) : null}
            </span>
            <strong>{fmt(player.rating)}</strong>
          </div>
        )) : (
          <div className="position-player-empty">Unit-level rating (no individual stat rows)</div>
        )}
      </div>
    </div>
  );
}

function RatingRing({ label, value, delta }: { label: string; value: unknown; delta?: unknown }) {
  const n = numberValue(value);
  const pct = Math.max(0, Math.min(100, n));
  return (
    <div className="rating-ring-card">
      <div className="rating-ring" style={{ '--rating-pct': `${pct}%` } as CSSProperties}>
        <div className="rating-ring-inner">{fmt(n)}</div>
      </div>
      <div className="rating-ring-label">
        {label}
        <RatingDeltaArrow delta={delta} />
      </div>
    </div>
  );
}

function RatingDeltaArrow({ delta }: { delta: unknown }) {
  const n = Number(delta);
  const direction = Number.isFinite(n) && Math.abs(n) >= 0.01
    ? n > 0 ? 'up' : 'down'
    : '';
  return direction ? <span className={`rating-change ${direction}`} title={`${direction === 'up' ? '+' : ''}${fmt(n)}`} /> : null;
}

function RatingCard({ label, value }: { label: string; value: unknown }) {
  const n = numberValue(value);
  const pct = Math.max(0, Math.min(100, n));
  return (
    <div className="rating-detail-card">
      <div>
        <span>{label}</span>
        <strong>{fmt(n)}</strong>
      </div>
      <div className="mini-meter">
        <div style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

function numberValue(value: unknown) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function fmt(value: unknown) {
  const n = Number(value);
  return Number.isFinite(n) ? n.toFixed(2).replace(/\.00$/, '') : '';
}

function fmtSigned(value: unknown) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '-';
  return `${n >= 0 ? '+' : ''}${n.toFixed(2)}`;
}

function fmtPct(value: unknown) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '-';
  const pct = n <= 1 ? n * 100 : n;
  return `${fmt(pct)}%`;
}

function bestUnit(row: Record<string, unknown>) {
  const best = positionRatings
    .map(([label, key]) => ({ label, value: Number(row[key]) }))
    .filter(item => Number.isFinite(item.value))
    .sort((a, b) => b.value - a.value)[0];
  return best ? best.label : '-';
}

function normalizePosition(value: unknown) {
  const position = String(value || '').toUpperCase().trim();
  if (position === 'QB') return 'QB';
  if (['RB', 'HB', 'FB'].includes(position)) return 'RB';
  if (position === 'WR') return 'WR';
  if (position === 'TE') return 'TE';
  if (['OL', 'OT', 'IOL', 'OG', 'C'].includes(position)) return 'OL';
  if (['DL', 'EDGE', 'DE', 'DT', 'NT'].includes(position)) return 'DL';
  if (['LB', 'ILB', 'OLB'].includes(position)) return 'LB';
  if (position === 'CB') return 'CB';
  if (['S', 'SAF'].includes(position)) return 'S';
  return position;
}
