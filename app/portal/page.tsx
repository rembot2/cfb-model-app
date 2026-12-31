import { SeasonSelect } from '@/components/SeasonSelect';
import { PortalTracker } from '@/components/PortalTracker';
import { fetchPortalSeason } from '@/lib/db/queries';

export const dynamic = 'force-dynamic';

export default async function PortalPage({ searchParams }: { searchParams?: { season?: string } }) {
  const req = Number(searchParams?.season);
  const { seasons, season, rows, fbsTeams, confByTeam } = await fetchPortalSeason(Number.isFinite(req) ? req : undefined);

  const normalized = rows.map(r => ({
    id: Number(r.id),
    season: Number(r.season),
    player_name: String(r.player_name ?? ''),
    position: r.position ? String(r.position) : null,
    origin_team: r.origin_team ? String(r.origin_team) : null,
    destination_team: r.destination_team ? String(r.destination_team) : null,
    stars: r.stars != null ? Number(r.stars) : null,
    rating: r.rating != null ? Number(r.rating) : null,
    eligibility: r.eligibility ? String(r.eligibility) : null,
    transfer_date: r.transfer_date ? String(r.transfer_date) : null,
    player_rating: r.player_rating != null ? Number(r.player_rating) : null
  }));

  return (
    <>
      <header className="page-hero compact-hero">
        <div>
          <h2>Transfer Portal</h2>
          <p className="page-subtitle">Net team roster impact and matched player ratings.</p>
        </div>
        <div className="page-hero-actions">
          <SeasonSelect seasons={seasons} selected={season} />
        </div>
      </header>
      <PortalTracker rows={normalized} fbsTeams={fbsTeams} confByTeam={confByTeam} season={season} />
    </>
  );
}
