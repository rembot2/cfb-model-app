import { SeasonSelect } from '@/components/SeasonSelect';
import { SimulatorClient } from '@/components/SimulatorClient';
import { fetchSimulatorData } from '@/lib/db/queries';

export const dynamic = 'force-dynamic';

export default async function SimulatorPage({ searchParams }: { searchParams?: { season?: string } }) {
  const req = Number(searchParams?.season);
  const { seasons, season, teams, games } = await fetchSimulatorData(Number.isFinite(req) ? req : undefined);

  return (
    <>
      <header className="page-hero compact-hero">
        <div>
          <h2>Season &amp; CFP Simulator</h2>
          <p className="page-subtitle">10,000 Monte Carlo runs across regular-season schedules and 12/24-team CFP brackets.</p>
        </div>
        <div className="page-hero-actions">
          <SeasonSelect seasons={seasons} selected={season} />
        </div>
      </header>
      <SimulatorClient season={season} teams={teams} games={games} />
    </>
  );
}
