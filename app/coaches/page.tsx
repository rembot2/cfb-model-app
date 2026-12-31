import { SeasonSelect } from '@/components/SeasonSelect';
import { CoachesLeaderboard } from '@/components/CoachesLeaderboard';
import { fetchCoachesSeason } from '@/lib/db/queries';

export const dynamic = 'force-dynamic';

export default async function CoachesPage({ searchParams }: { searchParams?: { season?: string } }) {
  const req = Number(searchParams?.season);
  const { seasons, season, rows } = await fetchCoachesSeason(Number.isFinite(req) ? req : undefined);

  const normalized = rows.map(r => ({
    season: Number(r.season),
    team: String(r.team ?? ''),
    conference: String(r.conference ?? ''),
    hc_name: String(r.hc_name ?? ''),
    oc_names: Array.isArray(r.oc_names) ? (r.oc_names as string[]) : null,
    dc_names: Array.isArray(r.dc_names) ? (r.dc_names as string[]) : null,
    hc_off_vot: Number(r.hc_off_vot ?? 0),
    hc_def_vot: Number(r.hc_def_vot ?? 0),
    hc_net_vot: Number(r.hc_net_vot ?? 0),
    oc_off_vot: Number(r.oc_off_vot ?? 0),
    dc_def_vot: Number(r.dc_def_vot ?? 0),
    games_used: Number(r.games_used ?? 0)
  }));

  return (
    <>
      <header className="page-hero compact-hero">
        <div>
          <h2>Coaching Ratings</h2>
          <p className="page-subtitle">Head coaches, offensive coordinators, and defensive coordinators ranked by VOT.</p>
        </div>
        <div className="page-hero-actions">
          <SeasonSelect seasons={seasons} selected={season} />
        </div>
      </header>
      <CoachesLeaderboard rows={normalized} season={season} />
    </>
  );
}
