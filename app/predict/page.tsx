import { MatchupPredictor } from '@/components/MatchupPredictor';
import { fetchPredictorData } from '@/lib/db/queries';

export const dynamic = 'force-dynamic';

export default async function PredictPage() {
  const data = await fetchPredictorData();

  return (
    <>
      <header className="page-hero compact-hero">
        <div>
          <h2>Matchup Lab</h2>
          <p className="page-subtitle">Projected spreads, win probabilities, and point-by-point breakdowns.</p>
        </div>
      </header>
      <MatchupPredictor data={data} />
    </>
  );
}
