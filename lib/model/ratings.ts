import type { CoachInfluence, Rating } from './types';
import type { CoachVotRating } from './coach-vot';
import { fitWeightedRidge, type RidgeObservation } from './ridge';

export type RawTeamGameStat = {
  season: number;
  week: number;
  team: string;
  opponent: string;
  cfbd_game_id?: number | string | null;
  is_home?: boolean | null;
  neutral_site?: boolean | null;
  ppa_off: number | null;
  ppa_def: number | null;
  success_off: number | null;
  success_def: number | null;
  pts_per_drive_off: number | null;
  pts_per_drive_def: number | null;
  rush_ppa_off: number | null;
  rush_ppa_def: number | null;
  pass_ppa_off: number | null;
  pass_ppa_def: number | null;
  rush_rate_off?: number | null;
  pass_rate_off?: number | null;
};

export type RawRosterPlayer = {
  team: string;
  position: string | null;
  rating: number | string | null;
};

export type RawCoachConfig = {
  team: string;
  coach_name?: string | null;
  hire_year?: number | string | null;
  offense_rating?: number | string | null;
  defense_rating?: number | string | null;
  development_rating?: string | null;
};

type PositionGroup = 'QB' | 'RB' | 'WR' | 'TE' | 'OL' | 'DL' | 'LB' | 'CB' | 'S' | 'K' | 'P';
type PositionRatings = Record<PositionGroup, number>;

const POSITION_GROUPS: PositionGroup[] = ['QB', 'RB', 'WR', 'TE', 'OL', 'DL', 'LB', 'CB', 'S', 'K', 'P'];
const POSITION_DEPTH_WEIGHTS: Record<PositionGroup, number[]> = {
  QB: [1],
  RB: [0.55, 0.35, 0.10],
  WR: [0.30, 0.25, 0.20, 0.15, 0.10],
  TE: [0.45, 0.40, 0.15],
  OL: [0.16, 0.15, 0.14, 0.13, 0.12, 0.10, 0.10, 0.10],
  DL: [0.22, 0.20, 0.18, 0.16, 0.12, 0.12],
  LB: [0.28, 0.24, 0.20, 0.14, 0.14],
  CB: [0.28, 0.24, 0.20, 0.14, 0.14],
  S: [0.45, 0.40, 0.15],
  K: [1],
  P: [1]
};

type DevelopmentRating = 'Elite' | 'Good' | 'Average' | 'Poor' | 'Terrible';
type CoachRatingConfig = {
  hireYear: number;
  offenseRating: number;
  defenseRating: number;
  developmentRating: DevelopmentRating;
};

const DEFAULT_COACH_INFLUENCE: CoachInfluence = {
  offenseBoost: 0.6,
  defenseBoost: 0.6,
  developmentBoost: 1.0
};

const DEVELOPMENT_SCORE: Record<DevelopmentRating, number> = {
  Elite: 2,
  Good: 1,
  Average: 0,
  Poor: -1,
  Terrible: -2
};

export type RatingOptions = {
  season: number;
  recencyWeight?: number;
  iterations?: number;
  talentWeight?: number;
  seasons?: number[];
  requireTalent?: boolean;
  rosterPlayers?: RawRosterPlayer[];
  historicalPositionTalentWeight?: number;
  preseasonPositionTalentWeight?: number;
  talentRampWeeks?: number;
  ratingEvaluationWeek?: number;
  performanceTrust?: number;
  coaches?: RawCoachConfig[];
  coachInfluence?: CoachInfluence;
  /** Phase 2A: use weighted Ridge Regression opponent adjustment instead of iterative adjustment. */
  useRidge?: boolean;
  /** Ridge L2 penalty (lambda) applied to team Off/Def coefficients (intercept & HFA unpenalized). */
  ridgeLambda?: number;
  /** Phase 2A: objective point-in-time Coach VOT ratings keyed by team (replaces manual coach boosts when provided). */
  coachVot?: Record<string, CoachVotRating>;
  /** Scaling multipliers from VOT z-score residuals to rating points. */
  coachVotScale?: {
    offScale: number;
    defScale: number;
    netScale: number;
  };
  /** Phase 3: optional CFBD Player Engine position grades keyed by team (overrides On3 roster-derived position ratings). */
  positionRatingsOverride?: Record<string, Partial<PositionRatings>>;
  /** Phase 3 v3.6: optional standardized unit-level talent overrides keyed by team. */
  unitTalentOverride?: Record<string, { rushOff?: number; passOff?: number; rushDef?: number; passDef?: number }>;
  returningProduction?: Record<string, {
  ret_prod: number;
  off_ret:  number;
  def_ret:  number;
  }>;
};

type RawRating = {
  ppaOff: number;
  ppaDef: number;
  sucOff: number;
  sucDef: number;
  ppdOff: number;
  ppdDef: number;
  rushOff: number;
  rushDef: number;
  passOff: number;
  passDef: number;
  passRate: number;
  games: number;
};

export function calculateTeamRatings(
  stats: RawTeamGameStat[],
  talentScores: Record<string, number>,
  options: RatingOptions
): Rating[] {
  const season = options.season;
  const seasons = options.seasons?.length
    ? options.seasons.filter((s) => s <= season).sort()
    : [...new Set(stats.map((row) => row.season).filter((s) => s <= season))].sort();

  const seasonSet = new Set(seasons);
  const rows = stats.filter((row) => row.team && seasonSet.has(row.season) && asNumber(row.ppa_off) !== null);
  if (!rows.length) return [];

  const maxSeason = Math.max(...seasons);
  const recency = options.recencyWeight ?? 2.5;
  const iterations = options.iterations ?? 20;
  const coachMap = buildCoachMap(options.coaches || []);
  const coachInfluence = options.coachInfluence || DEFAULT_COACH_INFLUENCE;
  const seasonBaseWeight = new Map<number, number>();
  for (const s of seasons) {
    seasonBaseWeight.set(s, Math.pow(1 / recency, maxSeason - s));
  }

  const rawRatings0 = buildRawOpponentBaseline(rows, seasonBaseWeight);
  const leagueAvgOff = mean(Object.values(rawRatings0).map((row) => row.off));
  const leagueStdOff = stdDev(Object.values(rawRatings0).map((row) => row.off)) || 1;
  const maxWeekBySeason = getMaxWeekBySeason(rows);
  const teamStats = accumulateTeamStats(
    rows,
    seasonBaseWeight,
    rawRatings0,
    leagueAvgOff,
    leagueStdOff,
    maxSeason,
    maxWeekBySeason
  );
  const rawRatings = finalizeRawRatings(teamStats);
  const teams = Object.keys(rawRatings).filter(
    (team) => !options.requireTalent || talentScores[team] !== undefined
  );
  if (!teams.length) return [];

  const adjusted = options.useRidge
    ? ridgeAdjust(teams, rows, seasonBaseWeight, maxSeason, maxWeekBySeason, options.ridgeLambda ?? 10)
    : opponentAdjust(rawRatings, rows, seasonBaseWeight, iterations);
  const talentZ = zScoreByTeam(teams, talentScores);

  const zPpaOff = zScore(teams.map((team) => adjusted.off[team]));
  const zPpaDef = zScore(teams.map((team) => adjusted.def[team])).map((z) => -z);
  const zSucOff = zScore(teams.map((team) => adjusted.sucOff[team]));
  const zSucDef = zScore(teams.map((team) => adjusted.sucDef[team])).map((z) => -z);
  const zPpdOff = zScore(teams.map((team) => adjusted.ppdOff[team]));
  const zPpdDef = zScore(teams.map((team) => adjusted.ppdDef[team])).map((z) => -z);
  const zRushOff = zScore(teams.map((team) => adjusted.rushOff[team]));
  const zRushDef = zScore(teams.map((team) => adjusted.rushDef[team])).map((z) => -z);
  const zPassOff = zScore(teams.map((team) => adjusted.passOff[team]));
  const zPassDef = zScore(teams.map((team) => adjusted.passDef[team])).map((z) => -z);
  const positionModel = options.rosterPlayers
    ? buildPositionGroupRatings(teams, options.rosterPlayers)
    : null;
  return teams.map((team, index) => {
    const override = options.positionRatingsOverride?.[team];
    const basePos = positionModel?.ratings[team];
    const positions = override
      ? ({
          QB: override.QB ?? basePos?.QB ?? 75,
          RB: override.RB ?? basePos?.RB ?? 75,
          WR: override.WR ?? basePos?.WR ?? 75,
          TE: override.TE ?? basePos?.TE ?? 75,
          OL: override.OL ?? basePos?.OL ?? 75,
          DL: override.DL ?? basePos?.DL ?? 75,
          LB: override.LB ?? basePos?.LB ?? 75,
          CB: override.CB ?? basePos?.CB ?? 75,
          S: override.S ?? basePos?.S ?? 75,
          K: override.K ?? basePos?.K ?? 75,
          P: override.P ?? basePos?.P ?? 75
        } as PositionRatings)
      : basePos;
    const coach = coachMap[team] || defaultCoachConfig();
    const coachYears = coach.hireYear > 0 ? season - coach.hireYear : 99;
    const targetTalentSplit = season >= 2026
      ? clamp(options.historicalPositionTalentWeight ?? 0.30, 0, 1)
      : clamp(options.historicalPositionTalentWeight ?? 0.30, 0, 0.60);
    const earlyTalentSplit = season >= 2026
      ? coachYears <= 0
        ? 0.90
        : coachYears === 1
          ? 0.75
          : clamp(options.preseasonPositionTalentWeight ?? 0.70, 0, 1)
      : clamp(options.preseasonPositionTalentWeight ?? 0.70, 0, 1);
    const ratingWeek = options.ratingEvaluationWeek ?? maxWeekBySeason[season] ?? 0;
    const positionTalentSplit = calculateTalentSplitForWeek(
      ratingWeek,
      earlyTalentSplit,
      targetTalentSplit,
      options.talentRampWeeks ?? 8
    );
    const isPreseasonProjection = season >= 2026 && ratingWeek <= 0;

    // RETURNING PRODUCTION ADJUSTMENT
    // rpData drives a post-blend rating adjustment for preseason projections.
    // performanceSplit and offPerfSplit/defPerfSplit remain as before —
    // the RP effect is applied after the talent blend via getPreseasonRpAdjustment.
    const rpData    = options.returningProduction?.[team]
    const offRpData = rpData?.off_ret  ?? rpData?.ret_prod ?? null
    const defRpData = rpData?.def_ret  ?? rpData?.ret_prod ?? null
    const performanceSplit = isPreseasonProjection ? 0 : 1 - positionTalentSplit
    const offPerfSplit     = performanceSplit
    const defPerfSplit     = performanceSplit
    const positionRatings = positions || null;
    const unitOverride = options.unitTalentOverride?.[team];
    const fallbackTalentRating = zToRating(talentZ[team] || 0);
    const rushOffTalent = unitOverride?.rushOff ?? (positionRatings
      ? positionRatings.RB * 0.45 + positionRatings.OL * 0.55
      : fallbackTalentRating);
    const passOffTalent = unitOverride?.passOff ?? (positionRatings
      ? positionRatings.QB * 0.40 + positionRatings.WR * 0.25 + positionRatings.TE * 0.10 + positionRatings.OL * 0.25
      : fallbackTalentRating);
    const rushDefTalent = unitOverride?.rushDef ?? (positionRatings
      ? positionRatings.DL * 0.55 + positionRatings.LB * 0.45
      : fallbackTalentRating);
    const passDefTalent = unitOverride?.passDef ?? (positionRatings
      ? positionRatings.DL * 0.30 + positionRatings.CB * 0.40 + positionRatings.S * 0.30
      : fallbackTalentRating);

    const hasPositionTalent = Boolean(positionRatings || unitOverride);
    const rushOffBase = blendTalentWithPerformance(
      rushOffTalent,
      zToRating(zRushOff[index]),
      offPerfSplit,
      hasPositionTalent,
      season,
      ratingWeek
    );
    const passOffBase = blendTalentWithPerformance(
      passOffTalent,
      zToRating(zPassOff[index]),
      offPerfSplit,
      hasPositionTalent,
      season,
      ratingWeek
    );
    const rushDefBase = blendTalentWithPerformance(
      rushDefTalent,
      zToRating(zRushDef[index]),
      defPerfSplit,
      hasPositionTalent,
      season,
      ratingWeek
    );
    const passDefBase = blendTalentWithPerformance(
      passDefTalent,
      zToRating(zPassDef[index]),
      defPerfSplit,
      hasPositionTalent,
      season,
      ratingWeek
    );
    const coachActive = isCoachActiveForSeason(coach, season);
    const vot = options.coachVot?.[team];
    const votScale = options.coachVotScale;
    const offenseCoachBoost = vot && votScale
      ? vot.offVot * votScale.offScale
      : coachActive
        ? coachScaleBoost(coach.offenseRating, coachInfluence.offenseBoost)
        : 0;
    const defenseCoachBoost = vot && votScale
      ? vot.defVot * votScale.defScale
      : coachActive
        ? coachScaleBoost(coach.defenseRating, coachInfluence.defenseBoost)
        : 0;
    const developmentBoost = vot && votScale
      ? vot.netVot * votScale.netScale
      : coachActive
        ? DEVELOPMENT_SCORE[coach.developmentRating] * coachInfluence.developmentBoost
        : 0;
    const rawRushOff = rushOffBase + offenseCoachBoost;
    const rawPassOff = passOffBase + offenseCoachBoost;
    const rawRushDef = rushDefBase + defenseCoachBoost;
    const rawPassDef = passDefBase + defenseCoachBoost;
    const rushOff = clampRating(rawRushOff);
    const passOff = clampRating(rawPassOff);
    const rushDef = clampRating(rawRushDef);
    const passDef = clampRating(rawPassDef);
    const schemePassRate = normalizeRate(rawRatings[team].passRate);

    // Overall offense/defense blend: 50% PPA + 30% Success Rate + 20% Pts/Drive
    const overallOffPerfZ = 0.50 * zPpaOff[index] + 0.30 * zSucOff[index] + 0.20 * zPpdOff[index];
    const overallDefPerfZ = 0.50 * zPpaDef[index] + 0.30 * zSucDef[index] + 0.20 * zPpdDef[index];
    const overallOffTalent = isPreseasonProjection
      ? rushOffTalent * (1 - schemePassRate) + passOffTalent * schemePassRate
      : (rushOffTalent + passOffTalent) / 2;
    const overallDefTalent = (rushDefTalent + passDefTalent) / 2;
    const offRatingBase = blendTalentWithPerformance(
      overallOffTalent,
      zToRating(overallOffPerfZ),
      offPerfSplit,
      hasPositionTalent,
      season,
      ratingWeek
    );
    const defRatingBase = blendTalentWithPerformance(
      overallDefTalent,
      zToRating(overallDefPerfZ),
      defPerfSplit,
      hasPositionTalent,
      season,
      ratingWeek
    );
    const offRatingRaw = offRatingBase + offenseCoachBoost;
    const defRatingRaw = defRatingBase + defenseCoachBoost;

    // Apply returning production adjustment for preseason projections
    // This nudges ratings toward or away from league mean based on
    // how much production is returning from the previous season
    const offRpAdj  = isPreseasonProjection
      ? getPreseasonRpAdjustment(offRatingRaw, offRpData)
      : 0
    const defRpAdj  = isPreseasonProjection
      ? getPreseasonRpAdjustment(defRatingRaw, defRpData)
      : 0

    const rawOffRating = offRatingRaw + offRpAdj;
    const rawDefRating = defRatingRaw + defRpAdj;
    const rawComposite = (rawOffRating + rawDefRating) / 2 + developmentBoost;
    const offRating = clampRating(rawOffRating);
    const defRating = clampRating(rawDefRating);
    const composite = clampRating((offRating + defRating) / 2 + developmentBoost);

    return {
      team,
      composite,
      offRating,
      defRating,
      rushOff,
      passOff,
      rushDef,
      passDef,
      rawComposite,
      rawOffRating,
      rawDefRating,
      rawRushOff,
      rawPassOff,
      rawRushDef,
      rawPassDef,
      qbRating: positionRatings?.QB ?? null,
      rbRating: positionRatings?.RB ?? null,
      wrRating: positionRatings?.WR ?? null,
      teRating: positionRatings?.TE ?? null,
      olRating: positionRatings?.OL ?? null,
      dlRating: positionRatings?.DL ?? null,
      lbRating: positionRatings?.LB ?? null,
      cbRating: positionRatings?.CB ?? null,
      sRating: positionRatings?.S ?? null,
      kRating: positionRatings?.K ?? null,
      pRating: positionRatings?.P ?? null,
      passRate: round2(schemePassRate),
      games: rawRatings[team].games
    };
  })
    .sort((a, b) => b.composite - a.composite);
}

function buildPositionGroupRatings(teams: string[], players: RawRosterPlayer[]) {
  const grouped: Record<string, Partial<Record<PositionGroup, number[]>>> = {};

  for (const player of players) {
    const group = normalizePositionGroup(player.position);
    const rating = asNumber(player.rating);
    if (!player.team || !group || rating === null) continue;

    grouped[player.team] ||= {};
    grouped[player.team][group] ||= [];
    grouped[player.team][group]!.push(rating);
  }

  const ratings = Object.fromEntries(teams.map((team) => [team, {}])) as Record<string, PositionRatings>;
  for (const team of teams) {
    for (const group of POSITION_GROUPS) {
      const weights = POSITION_DEPTH_WEIGHTS[group];
      const values = [...(grouped[team]?.[group] || [])]
        .sort((a, b) => b - a)
        .slice(0, weights.length);
      ratings[team][group] = values.length ? weightedDepthRating(values, weights) : 75;
    }
  }

  return { ratings };
}

function weightedDepthRating(values: number[], weights: number[]) {
  let weightedSum = 0;
  let weightSum = 0;
  for (let index = 0; index < values.length; index++) {
    const weight = weights[index] ?? 0;
    weightedSum += values[index] * weight;
    weightSum += weight;
  }
  return round2(weightSum > 0 ? weightedSum / weightSum : values[0]);
}

function calculateTalentSplitForWeek(week: number, earlyTalentSplit: number, targetTalentSplit: number, rampWeeks: number) {
  const safeRampWeeks = Math.max(1, Math.round(rampWeeks || 1));
  const safeWeek = Math.max(0, Number.isFinite(week) ? week : 0);
  if (safeWeek <= 1) return clamp(earlyTalentSplit, 0, 1);
  if (safeWeek >= safeRampWeeks) return clamp(targetTalentSplit, 0, 1);
  const progress = (safeWeek - 1) / (safeRampWeeks - 1);
  return clamp(earlyTalentSplit + (targetTalentSplit - earlyTalentSplit) * progress, 0, 1);
}

function isCoachActiveForSeason(coach: CoachRatingConfig, season: number) {
  return !coach.hireYear || coach.hireYear <= season;
}

function normalizePositionGroup(position: unknown): PositionGroup | null {
  const value = String(position || '').toUpperCase().trim();
  if (value === 'QB') return 'QB';
  if (['RB', 'HB', 'FB'].includes(value)) return 'RB';
  if (value === 'WR') return 'WR';
  if (value === 'TE') return 'TE';
  if (['OL', 'OT', 'IOL', 'OG', 'C'].includes(value)) return 'OL';
  if (['DL', 'EDGE', 'DE', 'DT', 'NT'].includes(value)) return 'DL';
  if (['LB', 'ILB', 'OLB'].includes(value)) return 'LB';
  if (value === 'CB') return 'CB';
  if (['S', 'SAF'].includes(value)) return 'S';
  if (['K', 'PK'].includes(value)) return 'K';
  if (value === 'P') return 'P';
  return null;
}

function buildCoachMap(rows: RawCoachConfig[]) {
  const map: Record<string, CoachRatingConfig> = {};
  for (const row of rows) {
    if (!row.team) continue;
    map[row.team] = {
      hireYear: Math.trunc(asNumber(row.hire_year) || 0),
      offenseRating: clamp(asNumber(row.offense_rating) ?? 5, 1, 10),
      defenseRating: clamp(asNumber(row.defense_rating) ?? 5, 1, 10),
      developmentRating: normalizeDevelopmentRating(row.development_rating)
    };
  }
  return map;
}

function defaultCoachConfig(): CoachRatingConfig {
  return {
    hireYear: 0,
    offenseRating: 5,
    defenseRating: 5,
    developmentRating: 'Average'
  };
}

function normalizeDevelopmentRating(value: unknown): DevelopmentRating {
  const normalized = String(value || 'Average').trim().toLowerCase();
  if (normalized === 'elite') return 'Elite';
  if (normalized === 'good') return 'Good';
  if (normalized === 'poor') return 'Poor';
  if (normalized === 'terrible') return 'Terrible';
  return 'Average';
}

function coachScaleBoost(rating: number, multiplier: number) {
  return (rating - 5.5) * multiplier;
}

function clampRating(value: number) {
  return round2(clamp(value, 0, 100));
}

function buildRawOpponentBaseline(
  rows: RawTeamGameStat[],
  seasonBaseWeight: Map<number, number>
) {
  const rawAvg: Record<string, { off: number; def: number; w: number }> = {};
  for (const row of rows) {
    const ppaOff = asNumber(row.ppa_off);
    const ppaDef = asNumber(row.ppa_def);
    if (ppaOff === null || ppaDef === null) continue;
    const sw = seasonBaseWeight.get(row.season) || 1;
    rawAvg[row.team] ||= { off: 0, def: 0, w: 0 };
    rawAvg[row.team].off += ppaOff * sw;
    rawAvg[row.team].def += ppaDef * sw;
    rawAvg[row.team].w += sw;
  }

  const out: Record<string, { off: number; def: number }> = {};
  for (const [team, row] of Object.entries(rawAvg)) {
    if (row.w > 0) out[team] = { off: row.off / row.w, def: row.def / row.w };
  }
  return out;
}

function accumulateTeamStats(
  rows: RawTeamGameStat[],
  seasonBaseWeight: Map<number, number>,
  rawRatings0: Record<string, { off: number; def: number }>,
  leagueAvgOff: number,
  leagueStdOff: number,
  maxSeason: number,
  maxWeekBySeason: Record<number, number>
) {
  const teamStats: Record<string, any> = {};

  for (const row of rows) {
    const ppaOff = asNumber(row.ppa_off);
    const ppaDef = asNumber(row.ppa_def);
    if (ppaOff === null || ppaDef === null) continue;

    const sw = seasonBaseWeight.get(row.season) || 1;
    const oppRating = rawRatings0[row.opponent];
    const oppQuality = oppRating
      ? Math.max(0.25, Math.min(2.5, Math.pow(2, (oppRating.off - leagueAvgOff) / leagueStdOff)))
      : 1.0;
    const maxWeek = maxWeekBySeason[row.season] || 1;
    const momentumW = row.season === maxSeason && maxWeek > 1 ? 1 + ((row.week - 1) / (maxWeek - 1)) : 1;
    const gameWeight = sw * oppQuality * momentumW;

    teamStats[row.team] ||= {
      sumPpaOff: 0,
      sumPpaDef: 0,
      wPpa: 0,
      sumSucOff: 0,
      sumSucDef: 0,
      wSuc: 0,
      sumPpdOff: 0,
      sumPpdDef: 0,
      wPpd: 0,
      sumRushOff: 0,
      sumRushDef: 0,
      wRush: 0,
      sumPassOff: 0,
      sumPassDef: 0,
      wPass: 0,
      sumPassRate: 0,
      wRate: 0,
      games: 0
    };

    const t = teamStats[row.team];
    t.sumPpaOff += ppaOff * gameWeight;
    t.sumPpaDef += ppaDef * gameWeight;
    t.wPpa += gameWeight;

    addWeighted(t, 'sumSucOff', 'sumSucDef', 'wSuc', row.success_off, row.success_def, gameWeight);
    addWeighted(t, 'sumPpdOff', 'sumPpdDef', 'wPpd', row.pts_per_drive_off, row.pts_per_drive_def, gameWeight);
    addWeighted(t, 'sumRushOff', 'sumRushDef', 'wRush', row.rush_ppa_off, row.rush_ppa_def, gameWeight);
    addWeighted(t, 'sumPassOff', 'sumPassDef', 'wPass', row.pass_ppa_off, row.pass_ppa_def, gameWeight);

    const passRate = normalizeRate(row.pass_rate_off ?? (row.rush_rate_off == null ? null : 1 - row.rush_rate_off));
    t.sumPassRate += passRate * gameWeight;
    t.wRate += gameWeight;
    t.games += 1;
  }

  return teamStats;
}

function finalizeRawRatings(teamStats: Record<string, any>) {
  const out: Record<string, RawRating> = {};
  for (const [team, t] of Object.entries(teamStats)) {
    if (!t.wPpa) continue;
    out[team] = {
      ppaOff: t.sumPpaOff / t.wPpa,
      ppaDef: t.sumPpaDef / t.wPpa,
      sucOff: t.wSuc > 0 ? t.sumSucOff / t.wSuc : 0,
      sucDef: t.wSuc > 0 ? t.sumSucDef / t.wSuc : 0,
      ppdOff: t.wPpd > 0 ? t.sumPpdOff / t.wPpd : 0,
      ppdDef: t.wPpd > 0 ? t.sumPpdDef / t.wPpd : 0,
      rushOff: t.wRush > 0 ? t.sumRushOff / t.wRush : t.sumPpaOff / t.wPpa,
      rushDef: t.wRush > 0 ? t.sumRushDef / t.wRush : t.sumPpaDef / t.wPpa,
      passOff: t.wPass > 0 ? t.sumPassOff / t.wPass : t.sumPpaOff / t.wPpa,
      passDef: t.wPass > 0 ? t.sumPassDef / t.wPass : t.sumPpaDef / t.wPpa,
      passRate: t.wRate > 0 ? t.sumPassRate / t.wRate : 0.5,
      games: t.games
    };
  }
  return out;
}

function opponentAdjust(
  rawRatings: Record<string, RawRating>,
  rows: RawTeamGameStat[],
  seasonBaseWeight: Map<number, number>,
  iterations: number
) {
  const teams = Object.keys(rawRatings);
  const teamOpponents: Record<string, Array<{ opp: string; w: number }>> = {};

  for (const row of rows) {
    if (!rawRatings[row.team] || !rawRatings[row.opponent]) continue;
    teamOpponents[row.team] ||= [];
    teamOpponents[row.team].push({
      opp: row.opponent,
      w: seasonBaseWeight.get(row.season) || 1
    });
  }

  let off = fromTeams(teams, (team) => rawRatings[team].ppaOff);
  let def = fromTeams(teams, (team) => rawRatings[team].ppaDef);
  let sucOff = fromTeams(teams, (team) => rawRatings[team].sucOff);
  let sucDef = fromTeams(teams, (team) => rawRatings[team].sucDef);
  let ppdOff = fromTeams(teams, (team) => rawRatings[team].ppdOff);
  let ppdDef = fromTeams(teams, (team) => rawRatings[team].ppdDef);
  let rushOff = fromTeams(teams, (team) => rawRatings[team].rushOff);
  let rushDef = fromTeams(teams, (team) => rawRatings[team].rushDef);
  let passOff = fromTeams(teams, (team) => rawRatings[team].passOff);
  let passDef = fromTeams(teams, (team) => rawRatings[team].passDef);

  const avgOff = mean(teams.map((team) => rawRatings[team].ppaOff));
  const avgDef = mean(teams.map((team) => rawRatings[team].ppaDef));
  const avgSucOff = mean(teams.map((team) => rawRatings[team].sucOff));
  const avgSucDef = mean(teams.map((team) => rawRatings[team].sucDef));
  const avgPpdOff = mean(teams.map((team) => rawRatings[team].ppdOff));
  const avgPpdDef = mean(teams.map((team) => rawRatings[team].ppdDef));
  const avgRushOff = mean(teams.map((team) => rawRatings[team].rushOff));
  const avgRushDef = mean(teams.map((team) => rawRatings[team].rushDef));
  const avgPassOff = mean(teams.map((team) => rawRatings[team].passOff));
  const avgPassDef = mean(teams.map((team) => rawRatings[team].passDef));

  for (let iter = 0; iter < iterations; iter++) {
    const nOff: Record<string, number> = {};
    const nDef: Record<string, number> = {};
    const nSucOff: Record<string, number> = {};
    const nSucDef: Record<string, number> = {};
    const nPpdOff: Record<string, number> = {};
    const nPpdDef: Record<string, number> = {};
    const nRushOff: Record<string, number> = {};
    const nRushDef: Record<string, number> = {};
    const nPassOff: Record<string, number> = {};
    const nPassDef: Record<string, number> = {};

    for (const team of teams) {
      const opps = teamOpponents[team] || [];
      if (!opps.length) {
        nOff[team] = rawRatings[team].ppaOff;
        nDef[team] = rawRatings[team].ppaDef;
        nSucOff[team] = rawRatings[team].sucOff;
        nSucDef[team] = rawRatings[team].sucDef;
        nPpdOff[team] = rawRatings[team].ppdOff;
        nPpdDef[team] = rawRatings[team].ppdDef;
        nRushOff[team] = rawRatings[team].rushOff;
        nRushDef[team] = rawRatings[team].rushDef;
        nPassOff[team] = rawRatings[team].passOff;
        nPassDef[team] = rawRatings[team].passDef;
        continue;
      }

      const sums = opps.reduce(
        (acc, { opp, w }) => {
          acc.def += (def[opp] ?? 0) * w;
          acc.off += (off[opp] ?? 0) * w;
          acc.sucDef += (sucDef[opp] ?? 0) * w;
          acc.sucOff += (sucOff[opp] ?? 0) * w;
          acc.ppdDef += (ppdDef[opp] ?? 0) * w;
          acc.ppdOff += (ppdOff[opp] ?? 0) * w;
          acc.rushDef += (rushDef[opp] ?? 0) * w;
          acc.rushOff += (rushOff[opp] ?? 0) * w;
          acc.passDef += (passDef[opp] ?? 0) * w;
          acc.passOff += (passOff[opp] ?? 0) * w;
          acc.w += w;
          return acc;
        },
        { def: 0, off: 0, sucDef: 0, sucOff: 0, ppdDef: 0, ppdOff: 0, rushDef: 0, rushOff: 0, passDef: 0, passOff: 0, w: 0 }
      );
      const w = sums.w || 1;
      nOff[team] = rawRatings[team].ppaOff + (avgDef - sums.def / w) * 0.5;
      nDef[team] = rawRatings[team].ppaDef + (avgOff - sums.off / w) * 0.5;
      nSucOff[team] = rawRatings[team].sucOff + (avgSucDef - sums.sucDef / w) * 0.5;
      nSucDef[team] = rawRatings[team].sucDef + (avgSucOff - sums.sucOff / w) * 0.5;
      nPpdOff[team] = rawRatings[team].ppdOff + (avgPpdDef - sums.ppdDef / w) * 0.5;
      nPpdDef[team] = rawRatings[team].ppdDef + (avgPpdOff - sums.ppdOff / w) * 0.5;
      nRushOff[team] = rawRatings[team].rushOff + (avgRushDef - sums.rushDef / w) * 0.5;
      nRushDef[team] = rawRatings[team].rushDef + (avgRushOff - sums.rushOff / w) * 0.5;
      nPassOff[team] = rawRatings[team].passOff + (avgPassDef - sums.passDef / w) * 0.5;
      nPassDef[team] = rawRatings[team].passDef + (avgPassOff - sums.passOff / w) * 0.5;
    }

    off = nOff;
    def = nDef;
    sucOff = nSucOff;
    sucDef = nSucDef;
    ppdOff = nPpdOff;
    ppdDef = nPpdDef;
    rushOff = nRushOff;
    rushDef = nRushDef;
    passOff = nPassOff;
    passDef = nPassDef;
  }

  return { off, def, sucOff, sucDef, ppdOff, ppdDef, rushOff, rushDef, passOff, passDef };
}

function ridgeAdjust(
  teams: string[],
  rows: RawTeamGameStat[],
  seasonBaseWeight: Map<number, number>,
  maxSeason: number,
  maxWeekBySeason: Record<number, number>,
  lambda: number
) {
  const obsPpa: RidgeObservation[] = [];
  const obsSuc: RidgeObservation[] = [];
  const obsPpd: RidgeObservation[] = [];
  const obsRush: RidgeObservation[] = [];
  const obsPass: RidgeObservation[] = [];
  const seen = new Set<string>();

  for (const row of rows) {
    if (!row.team || !row.opponent) continue;
    const key = row.cfbd_game_id != null
      ? `${row.cfbd_game_id}|${row.team}|${row.opponent}`
      : `${row.season}|${row.week}|${row.team}|${row.opponent}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const sw = seasonBaseWeight.get(row.season) || 1;
    const maxWeek = maxWeekBySeason[row.season] || 1;
    const momentumW = row.season === maxSeason && maxWeek > 1 ? 1 + ((row.week - 1) / (maxWeek - 1)) : 1;
    // Ridge solves opponent strength simultaneously — no ad-hoc oppQuality weight.
    const weight = sw * momentumW;
    const siteIndicator = row.neutral_site ? 0 : row.is_home === true ? 1 : row.is_home === false ? -1 : 0;

    const ppa = asNumber(row.ppa_off);
    if (ppa !== null) obsPpa.push({ offTeam: row.team, defTeam: row.opponent, value: ppa, weight, siteIndicator });

    const suc = asNumber(row.success_off);
    if (suc !== null) obsSuc.push({ offTeam: row.team, defTeam: row.opponent, value: suc, weight, siteIndicator });

    const ppd = asNumber(row.pts_per_drive_off);
    if (ppd !== null) obsPpd.push({ offTeam: row.team, defTeam: row.opponent, value: ppd, weight, siteIndicator });

    const rush = asNumber(row.rush_ppa_off);
    if (rush !== null) obsRush.push({ offTeam: row.team, defTeam: row.opponent, value: rush, weight, siteIndicator });

    const pass = asNumber(row.pass_ppa_off);
    if (pass !== null) obsPass.push({ offTeam: row.team, defTeam: row.opponent, value: pass, weight, siteIndicator });
  }

  const fPpa = fitWeightedRidge(teams, obsPpa, lambda);
  const fSuc = fitWeightedRidge(teams, obsSuc, lambda);
  const fPpd = fitWeightedRidge(teams, obsPpd, lambda);
  const fRush = fitWeightedRidge(teams, obsRush, lambda);
  const fPass = fitWeightedRidge(teams, obsPass, lambda);

  return {
    off: fPpa.off,
    def: fPpa.def,
    sucOff: fSuc.off,
    sucDef: fSuc.def,
    ppdOff: fPpd.off,
    ppdDef: fPpd.def,
    rushOff: fRush.off,
    rushDef: fRush.def,
    passOff: fPass.off,
    passDef: fPass.def
  };
}

function addWeighted(target: any, offKey: string, defKey: string, weightKey: string, offValue: unknown, defValue: unknown, weight: number) {
  const off = asNumber(offValue);
  const def = asNumber(defValue);
  if (off === null || def === null) return;
  target[offKey] += off * weight;
  target[defKey] += def * weight;
  target[weightKey] += weight;
}

function getMaxWeekBySeason(rows: RawTeamGameStat[]) {
  const out: Record<number, number> = {};
  for (const row of rows) {
    out[row.season] = Math.max(out[row.season] || 0, row.week || 0);
  }
  return out;
}

function zScoreByTeam(teams: string[], values: Record<string, number>) {
  const vals = teams.map((team) => values[team]).filter((value) => Number.isFinite(value));
  const m = mean(vals);
  const s = stdDev(vals) || 1;
  const out: Record<string, number> = {};
  for (const team of teams) {
    out[team] = Number.isFinite(values[team]) ? (values[team] - m) / s : 0;
  }
  return out;
}

function zScore(values: Array<number | null | undefined>) {
  const m = mean(values);
  const s = stdDev(values) || 1;
  return values.map((value) => ((asNumber(value) ?? m) - m) / s);
}

function mean(values: Array<number | null | undefined>) {
  const finite = values.map(asNumber).filter((value): value is number => value !== null);
  return finite.length ? finite.reduce((sum, value) => sum + value, 0) / finite.length : 0;
}

function stdDev(values: Array<number | null | undefined>) {
  const finite = values.map(asNumber).filter((value): value is number => value !== null);
  if (finite.length < 2) return 1;
  const m = mean(finite);
  return Math.sqrt(finite.reduce((sum, value) => sum + Math.pow(value - m, 2), 0) / finite.length);
}

function zToRating(value: number) {
  return 75 + value * 15;
}

function blendTalentWithPerformance(
  talentRating: number,
  performanceRating: number,
  performanceSplit: number,
  hasPositionTalent: boolean,
  season: number,
  ratingWeek: number
) {
  if (!hasPositionTalent || ratingWeek > 0) {
    const talentSplit = 1 - performanceSplit;
    return round2(talentRating * talentSplit + performanceRating * performanceSplit);
  }

  const rawAdjustment = (performanceRating - talentRating) * performanceSplit;
  const adjustmentCap = getPerformanceAdjustmentCap(season, ratingWeek, performanceSplit);
  return round2(talentRating + clamp(rawAdjustment, -adjustmentCap, adjustmentCap));
}

function getPerformanceAdjustmentCap(season: number, ratingWeek: number, performanceSplit: number) {
  if (season >= 2026 && ratingWeek <= 0) return 2.5;
  return Math.max(2.5, 10 * clamp(performanceSplit, 0, 1));
}

// ============================================================
// RETURNING PRODUCTION PERFORMANCE TRUST MULTIPLIER
// Controls how much last season's stats are trusted preseason
// High RP → trust performance more (players returning)
// Low RP  → trust talent more (new players, ignore last year)
//
// At ret_prod = 0.50 (national average) → baseline ~0.05
// At ret_prod = 0.70+ → performance split opens to ~0.15
// At ret_prod = 0.30- → performance split near 0
// ============================================================
// ============================================================
// RETURNING PRODUCTION RATING SCALE FACTOR
// Rather than adjusting performanceSplit (too small to matter),
// we apply a direct scale factor to the final preseason rating.
// High RP → team is who their talent says they are
// Low RP  → new roster, pull toward league mean (85.0)
//
// Scale is applied AFTER the talent blend, as a nudge toward
// or away from the league average composite.
//
// Notre Dame  72% → factor = +1.8 pts above talent anchor
// Ole Miss    61% → factor = +0.4 pts (slight boost)
// Average     50% → factor =  0.0 pts (no change)
// Alabama     48% → factor = -0.3 pts (slight pull)
// Vanderbilt  44% → factor = -0.9 pts (meaningful pull)
// So. Miss    22% → factor = -3.5 pts (strong pull toward mean)
// ============================================================
const RP_LEAGUE_MEAN = 85.0   // approximate FBS composite mean
const RP_MAX_BOOST   =  2.5   // max pts added for highest RP teams
const RP_MAX_PENALTY = -4.0   // max pts removed for lowest RP teams

function getPreseasonRpAdjustment(
  currentRating: number,
  retProd: number | null | undefined
): number {
  if (retProd === null || retProd === undefined) return 0.0

  const rp = Math.max(0.0, Math.min(1.0, retProd))

  // How far is this team from the league mean?
  const distanceFromMean = currentRating - RP_LEAGUE_MEAN

  // Above average RP (> 0.50): small boost, scaled by how far above 50%
  if (rp >= 0.50) {
    const boost = ((rp - 0.50) / 0.50) * RP_MAX_BOOST
    return Math.min(boost, RP_MAX_BOOST)
  }

  // Below average RP (< 0.50): pull toward mean, stronger for worse RP
  // Teams far above mean get pulled more (they have more to lose)
  const pullStrength = ((0.50 - rp) / 0.50)   // 0.0 to 1.0
  const penalty = pullStrength * RP_MAX_PENALTY * Math.max(0, distanceFromMean / 10.0)
  return Math.max(penalty, RP_MAX_PENALTY)
}

function normalizeRate(value: unknown) {
  let n = Number(value);
  if (!Number.isFinite(n)) return 0.5;
  if (n > 1) n /= 100;
  return Math.max(0.2, Math.min(0.8, n));
}

function asNumber(value: unknown) {
  if (value === null || value === undefined || value === '') return null;
  const numberValue = Number(value);
  return Number.isFinite(numberValue) ? numberValue : null;
}

function round2(value: number) {
  return Math.round(value * 100) / 100;
}

function clamp(value: number, minimum: number, maximum: number) {
  return Math.max(minimum, Math.min(maximum, value));
}

function fromTeams(teams: string[], selector: (team: string) => number) {
  return Object.fromEntries(teams.map((team) => [team, selector(team)]));
}
