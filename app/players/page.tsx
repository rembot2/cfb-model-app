import { SeasonSelect } from '@/components/SeasonSelect';
import { PlayersLeaderboard } from '@/components/PlayersLeaderboard';
import { fetchPlayersSeason } from '@/lib/db/queries';

export const dynamic = 'force-dynamic';

export default async function PlayersPage({ searchParams }: { searchParams?: { season?: string } }) {
  const req = Number(searchParams?.season);
  const { seasons, season, rows } = await fetchPlayersSeason(Number.isFinite(req) ? req : undefined);

  const normalized = rows.map(r => ({
    season: Number(r.season),
    team: String(r.team ?? ''),
    player_name: String(r.player_name ?? ''),
    position: String(r.position ?? ''),
    sub_position: r.sub_position ? String(r.sub_position) : null,
    class_year: r.class_year != null ? Number(r.class_year) : null,
    rating: Number(r.rating ?? 75),
    preseason_rating: r.preseason_rating != null ? Number(r.preseason_rating) : null,
    weighted_vol: r.weighted_vol != null ? Number(r.weighted_vol) : null,
    is_transfer: Boolean(r.is_transfer),
    prev_team: r.prev_team ? String(r.prev_team) : null,
    depth_rank: Number(r.depth_rank ?? 99),
    is_starter: Boolean(r.is_starter),
    conference: r.conference ? String(r.conference) : null,
    est_snaps_pg: r.est_snaps_pg != null ? Number(r.est_snaps_pg) : null,
    games_played: r.games_played != null ? Number(r.games_played) : null,
    injury_limited: Boolean(r.injury_limited)
  }));

  return (
    <>
      <header className="page-hero compact-hero">
        <div>
          <h2>Player Ratings</h2>
          <p className="page-subtitle">All 9 positions across FBS depth charts.</p>
        </div>
        <div className="page-hero-actions">
          <SeasonSelect seasons={seasons} selected={season} />
        </div>
      </header>
      <PlayersLeaderboard rows={normalized} season={season} />
    </>
  );
}
