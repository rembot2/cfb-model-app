'use client';

import { useMemo, useState } from 'react';
import { MatchupWaterfall } from './MatchupWaterfall';
import { buildMatchupWaterfall } from '@/lib/model/waterfall';
import type { MlFeatureName } from '@/lib/model/ml-predict';

type PredictorData = {
  seasons: number[];
  selectedSeason: number | null;
  teamsBySeason: Record<string, string[]>;
};

type PredictionResponse = {
  ok: boolean;
  error?: string;
  season?: number;
  site?: 'teamA' | 'teamB' | 'neutral';
  teamA?: string;
  teamB?: string;
  homeTeam?: string;
  awayTeam?: string;
  prediction?: {
    isRealMatchupMl: boolean;
    homeFieldPoints: number;
    mlSpread: string | null;
    mlHomeMarginRaw?: number;
    mlTeamAMargin: number | null;
    mlWinProbHome: number | null;
    featureContributions?: Partial<Record<MlFeatureName, number>>;
    openingHomeSpread?: number | null;
    vegasSpread?: string | null;
    spread: string;
    formulaSpread: string;
    formulaTeamAMargin: number;
    predictedWinner: string;
    predictedMargin: number;
    teamAMargin: number;
    teamBMargin: number;
    teamAWinProbability: number;
    teamBWinProbability: number;
    teamAScore: number;
    teamBScore: number;
    passAdv: number;
    rushAdv: number;
    overallAdv: number;
    compositeAdv: number;
    weightedRatingGap: number;
    modelHomeMargin: number;
    scoreProjection: {
      projectedTotal: number;
      paceFactor: number;
      mode: 'preseason' | 'full-season';
    };
  };
  ratings?: Record<string, {
    composite: number;
    offRating: number;
    defRating: number;
    rushOff: number;
    passOff: number;
    rushDef: number;
    passDef: number;
  }>;
};

type DisplayRating = NonNullable<PredictionResponse['ratings']>[string];

export function MatchupPredictor({ data }: { data: PredictorData }) {
  const [season, setSeason] = useState(data.selectedSeason ?? data.seasons[0] ?? 2026);
  const teams = useMemo(() => data.teamsBySeason[String(season)] ?? [], [data.teamsBySeason, season]);
  const [teamA, setTeamA] = useState(teams[0] ?? '');
  const [teamB, setTeamB] = useState(teams[1] ?? '');
  const [site, setSite] = useState<'teamA' | 'teamB' | 'neutral'>('teamA');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [result, setResult] = useState<PredictionResponse | null>(null);

  function changeSeason(nextSeason: number) {
    const nextTeams = data.teamsBySeason[String(nextSeason)] ?? [];
    setSeason(nextSeason);
    setTeamA(nextTeams[0] ?? '');
    setTeamB(nextTeams[1] ?? '');
    setResult(null);
    setStatus('');
  }

  async function predict() {
    setBusy(true);
    setStatus('Running...');
    try {
      const response = await fetch('/api/predict', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ season, teamA, teamB, site })
      });
      const json = await response.json() as PredictionResponse;
      if (!response.ok || !json.ok) throw new Error(json.error || 'Prediction failed');
      setResult(json);
      setStatus('');
    } catch (error) {
      setResult(null);
      setStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="predictor-shell">
      <section className="panel predictor-controls">
        <div className="predictor-grid">
          <label>
            Season
            <select value={season} onChange={event => changeSeason(Number(event.target.value))}>
              {data.seasons.map(option => (
                <option key={option} value={option}>{option}</option>
              ))}
            </select>
          </label>
          <TeamSelect label="Team 1" value={teamA} teams={teams} onChange={setTeamA} />
          <TeamSelect label="Team 2" value={teamB} teams={teams} onChange={setTeamB} />
          <label>
            Site
            <select value={site} onChange={event => setSite(event.target.value as 'teamA' | 'teamB' | 'neutral')}>
              <option value="teamA">{teamA || 'Team 1'} home</option>
              <option value="teamB">{teamB || 'Team 2'} home</option>
              <option value="neutral">Neutral</option>
            </select>
          </label>
        </div>

        <div className="button-row predictor-actions">
          <button disabled={busy || !teamA || !teamB || teamA === teamB} onClick={predict}>
            Predict Matchup
          </button>
          {status ? <span className="status-text">{status}</span> : null}
        </div>
      </section>

      <div className="predictor-stage">
        {result?.prediction ? (
          <PredictionResult result={result} />
        ) : (
          <section className="panel predictor-empty">
            <p className="muted">Select two teams to generate a spread, win probability, and point-by-point breakdown.</p>
          </section>
        )}
      </div>
    </div>
  );
}

function TeamSelect({ label, value, teams, onChange }: { label: string; value: string; teams: string[]; onChange: (value: string) => void }) {
  return (
    <label>
      {label}
      <select value={value} onChange={event => onChange(event.target.value)}>
        {teams.map(team => (
          <option key={team} value={team}>{team}</option>
        ))}
      </select>
    </label>
  );
}

function PredictionResult({ result }: { result: PredictionResponse }) {
  const prediction = result.prediction!;
  const teamA = result.teamA || 'Team 1';
  const teamB = result.teamB || 'Team 2';
  const homeTeam = result.homeTeam || teamA;
  const awayTeam = result.awayTeam || teamB;
  const ratingA = result.ratings?.[teamA];
  const ratingB = result.ratings?.[teamB];

  const wpHome = prediction.mlWinProbHome !== null
    ? Math.max(0, Math.min(1, prediction.mlWinProbHome))
    : (homeTeam === teamA ? prediction.teamAWinProbability : prediction.teamBWinProbability);
  const homePct = Math.round(wpHome * 100);
  const awayPct = 100 - homePct;

  const waterfallBuckets = prediction.featureContributions
    ? buildMatchupWaterfall(prediction.featureContributions, false)
    : [];
  const totalMargin = prediction.mlHomeMarginRaw ?? (homeTeam === teamA ? prediction.teamAMargin : -prediction.teamAMargin);

  return (
    <div className="predictor-results">
      <section className="grid kpi-grid predictor-kpis">
        <Kpi
          label="Projected Spread"
          value={prediction.spread}
          detail={prediction.vegasSpread ? `Close: ${prediction.vegasSpread}` : `${fmt(prediction.homeFieldPoints)} pt HFA`}
        />
        <Kpi
          label="Projected Score"
          value={`${teamA} ${prediction.teamAScore} – ${teamB} ${prediction.teamBScore}`}
          detail={`Total ${fmt(prediction.scoreProjection.projectedTotal)}`}
        />
        <Kpi
          label={`${homeTeam} Win %`}
          value={`${homePct}%`}
          detail={`${awayTeam}: ${awayPct}%`}
        />
        <Kpi
          label="Open → Close"
          value={prediction.openingHomeSpread != null ? `${homeTeam} ${signed(prediction.openingHomeSpread)}` : '—'}
          detail={prediction.vegasSpread ? `Close: ${prediction.vegasSpread}` : 'No line on file'}
        />
      </section>

      <section className="panel winprob-meter-panel">
        <div className="v2-prob-labels">
          <strong>{awayTeam} {awayPct}%</strong>
          <span className="muted">Win Probability</span>
          <strong>{homePct}% {homeTeam}</strong>
        </div>
        <div className="v2-prob-bar winprob-tall">
          <div className="v2-prob-away" style={{ width: `${awayPct}%` }} />
          <div className="v2-prob-home" style={{ width: `${homePct}%` }} />
        </div>
      </section>

      {waterfallBuckets.length ? (
        <MatchupWaterfall
          buckets={waterfallBuckets}
          homeTeam={homeTeam}
          awayTeam={awayTeam}
          totalMargin={totalMargin}
        />
      ) : null}

      <section className="grid predictor-detail-grid">
        <div className="panel">
          <div className="panel-header">
            <h3>Matchup Edges</h3>
            <span className="muted">+ favors {homeTeam}</span>
          </div>
          <EdgeBar label="Pass Edge" value={prediction.passAdv} />
          <EdgeBar label="Rush Edge" value={prediction.rushAdv} />
          <EdgeBar label="Overall Edge" value={prediction.overallAdv} />
          <EdgeBar label="Composite Edge" value={prediction.compositeAdv} />
        </div>

        <div className="panel">
          <div className="panel-header">
            <h3>Team Ratings</h3>
            <span className="muted">{result.season}</span>
          </div>
          <RatingCompare team={teamA} rating={ratingA} />
          <RatingCompare team={teamB} rating={ratingB} />
        </div>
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

function EdgeBar({ label, value }: { label: string; value: number }) {
  const width = Math.min(100, Math.abs(value) * 8);
  const positive = value >= 0;
  return (
    <div className="edge-row">
      <div className="edge-meta">
        <span>{label}</span>
        <strong>{value >= 0 ? '+' : ''}{fmt(value)}</strong>
      </div>
      <div className="edge-track">
        <div className={positive ? 'edge-fill positive' : 'edge-fill negative'} style={{ width: `${width}%` }} />
      </div>
    </div>
  );
}

function RatingCompare({ team, rating }: { team: string; rating?: DisplayRating }) {
  if (!rating) return null;
  return (
    <div className="rating-compare">
      <strong>{team}</strong>
      <div>
        <span>Comp {fmt(rating.composite)}</span>
        <span>Off {fmt(rating.offRating)}</span>
        <span>Def {fmt(rating.defRating)}</span>
      </div>
      <small>Pass {fmt(rating.passOff)} / Rush {fmt(rating.rushOff)}</small>
    </div>
  );
}

function fmt(value: unknown) {
  const n = Number(value);
  return Number.isFinite(n) ? n.toFixed(2).replace(/\.00$/, '') : '-';
}

function signed(value: number) {
  return value > 0 ? `+${value}` : `${value}`;
}
