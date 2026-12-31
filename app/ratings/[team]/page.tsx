import { SeasonSelect } from '@/components/SeasonSelect';
import { TeamDepthChartSandbox, type DepthPlayer } from '@/components/TeamDepthChartSandbox';
import { fetchRatingTeam } from '@/lib/db/queries';
import type { EnginePositionGroup } from '@/lib/model/player-engine';
import Link from 'next/link';

export const dynamic = 'force-dynamic';

type TeamRatingPageProps = {
  params: { team: string };
  searchParams?: { season?: string };
};

export default async function TeamRatingPage({ params, searchParams }: TeamRatingPageProps) {
  const requestedSeason = Number(searchParams?.season);
  const { row, rank, seasons, season, conference, roster, coachVot, unitPrior, sandboxPool } = await fetchRatingTeam(
    Number.isFinite(requestedSeason) ? requestedSeason : undefined,
    params.team
  );
  const team = decodeURIComponent(params.team);

  if (!row || !season) {
    return (
      <>
        <header className="page-hero compact-hero">
          <div>
            <h2>{team}</h2>
            <p className="page-subtitle">No rating found for this season.</p>
          </div>
          <SeasonSelect seasons={seasons} selected={season} />
        </header>
        <Link className="back-link" href={`/ratings?season=${season ?? ''}`}>← Back to ratings</Link>
      </>
    );
  }

  const ocArr = Array.isArray(coachVot?.oc_names) ? (coachVot.oc_names as string[]).filter(Boolean) : [];
  const dcArr = Array.isArray(coachVot?.dc_names) ? (coachVot.dc_names as string[]).filter(Boolean) : [];
  const ocLabel = ocArr.length > 1 ? `Co-OCs` : 'Offensive Coordinator';
  const dcLabel = dcArr.length > 1 ? `Co-DCs` : 'Defensive Coordinator';
  const ocName = ocArr.length ? ocArr.join(' / ') : `${String(coachVot?.hc_name ?? 'HC')} (calls plays)`;
  const dcName = dcArr.length ? dcArr.join(' / ') : `${String(coachVot?.hc_name ?? 'HC')} (HC)`;

  const groupRatings: Record<EnginePositionGroup, number> = {
    QB: num(unitPrior?.qb ?? row.qb_rating, 75),
    RB: num(unitPrior?.rb ?? row.rb_rating, 75),
    WR: num(unitPrior?.wr ?? row.wr_rating, 75),
    TE: num(unitPrior?.te ?? row.te_rating, 75),
    OL: num(unitPrior?.ol ?? row.ol_rating, 75),
    DL: num(unitPrior?.dl ?? row.dl_rating, 75),
    LB: num(unitPrior?.lb ?? row.lb_rating, 75),
    CB: num(unitPrior?.cb ?? row.cb_rating, 75),
    S: num(unitPrior?.s ?? row.s_rating, 75)
  };

  const depthPlayers: DepthPlayer[] = roster.map(p => ({
    player_name: String(p.player_name ?? ''),
    position: String(p.position ?? ''),
    sub_position: p.sub_position ? String(p.sub_position) : null,
    rating: Number(p.rating ?? 75),
    preseason_rating: p.preseason_rating != null ? Number(p.preseason_rating) : null,
    class_year: p.class_year != null ? Number(p.class_year) : null,
    weighted_vol: p.weighted_vol != null ? Number(p.weighted_vol) : null,
    is_transfer: Boolean(p.is_transfer),
    prev_team: p.prev_team ? String(p.prev_team) : null,
    depth_rank: Number(p.depth_rank ?? 99),
    is_starter: Boolean(p.is_starter),
    est_snaps_pg: p.est_snaps_pg != null ? Number(p.est_snaps_pg) : null,
    games_played: p.games_played != null ? Number(p.games_played) : null,
    injury_limited: Boolean(p.injury_limited)
  }));

  return (
    <div className="team-profile-page">
      <Link className="back-link" href={`/ratings?season=${season}`}>← Ratings</Link>

      <header className="team-profile-header">
        <div className="team-profile-id">
          <div className="team-profile-meta">
            {rank ? <span className="rank-pill">#{rank}</span> : null}
            {conference ? <span className="conf-pill">{conference}</span> : null}
            <span className="muted">{season}</span>
          </div>
          <h2>{team}</h2>
        </div>

        <div className="team-profile-stats">
          <div className="profile-stat">
            <span>Composite</span>
            <strong>{fmt(row.composite)}</strong>
          </div>
          <div className="profile-stat">
            <span>Offense</span>
            <strong>{fmt(row.off_rating)}</strong>
          </div>
          <div className="profile-stat">
            <span>Defense</span>
            <strong>{fmt(row.def_rating)}</strong>
          </div>
          <SeasonSelect seasons={seasons} selected={season} />
        </div>
      </header>

      {coachVot ? (
        <section className="coach-staff-grid" aria-label="Coaching staff ratings">
          <article className="coach-card">
            <span className="coach-role">Head Coach</span>
            <strong>{String(coachVot.hc_name ?? '—')}</strong>
            <div className="coach-card-rating">
              <span className={votCls(coachVot.hc_net_vot)}>{fmtSigned(coachVot.hc_net_vot)}</span>
              <small className="muted">
                Off {fmtSigned(coachVot.hc_off_vot)} · Def {fmtSigned(coachVot.hc_def_vot)}
              </small>
            </div>
          </article>

          <article className="coach-card">
            <span className="coach-role">{ocLabel}</span>
            <strong>{ocName}</strong>
            <div className="coach-card-rating">
              <span className={votCls(coachVot.oc_off_vot)}>{fmtSigned(coachVot.oc_off_vot)}</span>
              <small className="muted">OC Off VOT</small>
            </div>
          </article>

          <article className="coach-card">
            <span className="coach-role">{dcLabel}</span>
            <strong>{dcName}</strong>
            <div className="coach-card-rating">
              <span className={votCls(coachVot.dc_def_vot)}>{fmtSigned(coachVot.dc_def_vot)}</span>
              <small className="muted">DC Def VOT</small>
            </div>
          </article>
        </section>
      ) : null}

      <TeamDepthChartSandbox
        team={team}
        season={season}
        baseComposite={num(row.composite, 75)}
        groupRatings={groupRatings}
        roster={depthPlayers}
        sandboxPool={sandboxPool}
      />
    </div>
  );
}

function num(v: unknown, fallback: number) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function fmt(v: unknown) {
  const n = Number(v);
  return Number.isFinite(n) ? n.toFixed(1) : '—';
}

function fmtSigned(v: unknown) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  return `${n >= 0 ? '+' : ''}${n.toFixed(2)}`;
}

function votCls(v: unknown) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '';
  return n >= 0 ? 'vot-pos' : 'vot-neg';
}
