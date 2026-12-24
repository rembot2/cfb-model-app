import { getServiceSupabase } from '../db/client';
import { CfbdClient, type CfbdGame, type CfbdTeamGameStat } from '../data/cfbd';
import { computeOn3Composite, fetchOn3Roster } from '../data/on3';
import { evaluateRatedGames, summarizeEvaluatedGames, type EvaluatedGame, type RatedGame } from '../model/evaluate';
import { optimizeWeights } from '../model/optimizer';
import { DEFAULT_CALIBRATION, DEFAULT_WEIGHTS, calculateMatchupAdvantages, formatModelSpread, formatSignedSpread, gradeModelVsVegas, predictGame } from '../model/predict';
import { calculateTeamRatings, type RawTeamGameStat } from '../model/ratings';
import { buildMlFeaturesFromRatings, predictMlGame } from '../model/ml-predict';
import { isServiceAcademy, type CoachVotRating } from '../model/coach-vot';
import type { CoachInfluence, ModelCalibration, ModelWeights, Rating, RatingFormula } from '../model/types';

const V2_RIDGE_LAMBDA = 2.0;
const V2_COACH_VOT_SCALE = { offScale: 2.0, defScale: 2.0, netScale: 2.0 };

type UpdateOptions = {
  season: number;
  includeBacktest?: boolean;
  steps?: UpdateStep[];
  rosterLimit?: number | null;
  rosterOffset?: number;
  optimizeBacktest?: boolean;
};

export type UpdateStep = 'teams' | 'games' | 'stats' | 'rosters' | 'coaches' | 'ratings' | 'predictions' | 'backtest' | 'optimizer';

type UnitPriorRow = {
  team: string;
  qb: number;
  rb: number;
  wr: number;
  te: number;
  ol: number;
  dl: number;
  lb: number;
  cb: number;
  s: number;
  rush_off_unit: number;
  pass_off_unit: number;
  rush_def_unit: number;
  pass_def_unit: number;
  composite_unit: number;
};

type CoachVotRow = {
  team: string;
  hc_name: string | null;
  oc_names: string[] | null;
  dc_names: string[] | null;
  hc_off_vot: number;
  hc_def_vot: number;
  hc_net_vot: number;
  oc_off_vot: number;
  dc_def_vot: number;
  off_coach_vot: number;
  def_coach_vot: number;
  games_used: number;
};

type V2SeasonPriors = {
  talentScores: Record<string, number>;
  positionRatingsOverride: Record<string, Record<string, number>>;
  unitTalentOverride: Record<string, { rushOff: number; passOff: number; rushDef: number; passDef: number }>;
  coachVot: Record<string, CoachVotRating>;
  coachVotRaw: Record<string, CoachVotRow>;
  unitPriors: Record<string, UnitPriorRow>;
  returningProduction: Record<string, { ret_prod: number; off_ret: number; def_ret: number; percent_ppa: number }>;
};

type WeeklyRatingSource = {
  rawStats: RawTeamGameStat[];
  priors: V2SeasonPriors;
};

const weeklyRatingSourceCache = new Map<number, Promise<WeeklyRatingSource>>();
const v2PriorsCache = new Map<number, Promise<V2SeasonPriors>>();
const vegasLineCache = new Map<number, Promise<Map<string, number>>>();
const fbsTeamCache = new Map<number, Promise<Set<string>>>();
const gamesRefreshCache = new Map<number, Promise<unknown>>();

export async function runModelUpdate(options: UpdateOptions) {
  const supabase = getServiceSupabase();
  const startedAt = new Date().toISOString();
  const jobName = `model-update-${options.season}`;
  const steps = normalizeSteps(options);

  const { data: run, error: insertError } = await supabase
    .from('job_runs')
    .insert({
      job_name: jobName,
      status: 'running',
      message: 'Model update started',
      metadata: options,
      started_at: startedAt
    })
    .select('id')
    .single();

  if (insertError) throw insertError;

  try {
    const result: Partial<Record<UpdateStep, unknown>> = {};

    if (steps.has('teams'))       result.teams       = await fetchTeams(options.season);
    if (steps.has('games'))       result.games       = await fetchGames(options.season);
    if (steps.has('stats'))       result.stats       = await fetchTeamGameStats(options.season);
    if (steps.has('coaches'))     result.coaches     = await fetchCoaches(options.season);
    if (steps.has('rosters')) {
      result.rosters = await fetchRosters(options.season, {
        limit: options.rosterLimit,
        offset: options.rosterOffset ?? 0
      });
    }
    if (steps.has('ratings'))     result.ratings     = await calculateRatings(options.season);
    if (steps.has('predictions')) result.predictions = await generatePredictions(options.season);
    if (steps.has('optimizer'))   result.optimizer   = await runOptimizerThroughSeason(await getLatestCompletedSeason() ?? options.season);
    if (steps.has('backtest'))    result.backtest    = await runBacktest(options.season, Boolean(options.optimizeBacktest));

    await supabase
      .from('job_runs')
      .update({
        status: 'success',
        message: 'Model update completed',
        metadata: result,
        finished_at: new Date().toISOString()
      })
      .eq('id', run.id);

    return result;
  } catch (error) {
    await supabase
      .from('job_runs')
      .update({
        status: 'error',
        message: errorMessage(error),
        finished_at: new Date().toISOString()
      })
      .eq('id', run.id);
    throw error;
  }
}

function normalizeSteps(options: UpdateOptions) {
  if (options.steps?.length) return new Set(options.steps);
  const defaults: UpdateStep[] = ['teams', 'games', 'stats', 'ratings', 'predictions'];
  if (options.includeBacktest) defaults.push('backtest');
  return new Set(defaults);
}

async function fetchTeams(season: number) {
  const supabase = getServiceSupabase();
  const cfbd = new CfbdClient();
  const teams = await cfbd.getTeams(season);
  const rows = teams
    .filter((team) => team?.school)
    .map((team) => ({
      school: team.school,
      conference: team.conference || null,
      classification: team.classification || team.division || null,
      is_power: ['SEC', 'Big Ten', 'Big 12', 'ACC'].includes(team.conference),
      updated_at: new Date().toISOString()
    }));
  await upsertRows(supabase, 'teams', rows, 'school');
  return { season, status: 'success', count: rows.length };
}

async function fetchCoaches(season: number) {
  const supabase = getServiceSupabase();
  const cfbd = new CfbdClient();
  let coaches = [] as Awaited<ReturnType<CfbdClient['getCoaches']>>;
  let sourceSeason = season;

  try {
    coaches = await cfbd.getCoaches(season);
  } catch (error) {
    if (season <= 2022) throw error;
  }

  if (!coaches.length && season > 2022) {
    sourceSeason = season - 1;
    coaches = await cfbd.getCoaches(sourceSeason);
  }

  const [{ data: existingRows, error: existingError }, { data: teamRows, error: teamError }] = await Promise.all([
    supabase.from('coach_configs').select('*'),
    supabase.from('teams').select('school').order('school', { ascending: true })
  ]);

  if (existingError) throw existingError;
  if (teamError) throw teamError;

  const existing = new Map((existingRows || []).map((row) => [String(row.team), row]));
  const imported = new Map<string, { coachName: string; hireYear: number | null }>();

  for (const coach of coaches) {
    const seasons = Array.isArray(coach.seasons) ? coach.seasons : [];
    const targetSeason =
      seasons.find((row) => Number(row.year ?? row.season) === sourceSeason) ||
      seasons
        .filter((row) => Number(row.year ?? row.season) <= sourceSeason)
        .sort((a, b) => Number(b.year ?? b.season) - Number(a.year ?? a.season))[0];

    const team = String(targetSeason?.school || '').trim();
    if (!team) continue;

    const teamYears = seasons
      .filter((row) => String(row.school || '').trim() === team)
      .map((row) => Number(row.year ?? row.season))
      .filter(Number.isFinite);

    const dateYear = coach.hireDate ? new Date(coach.hireDate).getUTCFullYear() : NaN;
    const hireYear = teamYears.length ? Math.min(...teamYears) : Number.isFinite(dateYear) ? dateYear : null;
    const coachName = `${coach.firstName || ''} ${coach.lastName || ''}`.trim();
    imported.set(team, { coachName, hireYear });
  }

  const rows = (teamRows || []).map((teamRow) => {
    const team = String(teamRow.school);
    const prior = existing.get(team);
    const fromCfbd = imported.get(team);
    const lockIdentity = prior?.source === 'manual' && Boolean(prior?.coach_name);

    return {
      team,
      coach_name: lockIdentity ? prior.coach_name : fromCfbd?.coachName || prior?.coach_name || null,
      tier: prior?.tier || 'Average',
      hire_year: lockIdentity ? prior.hire_year : fromCfbd?.hireYear ?? prior?.hire_year ?? null,
      off_tendency: prior?.off_tendency ?? 3,
      def_tendency: prior?.def_tendency ?? 3,
      offense_rating: prior?.offense_rating ?? 5,
      defense_rating: prior?.defense_rating ?? 5,
      development_rating: prior?.development_rating ?? 'Average',
      preseason_override: prior?.preseason_override ?? null,
      notes: prior?.notes ?? null,
      source: lockIdentity ? 'manual' : fromCfbd ? 'cfbd' : prior?.source || 'manual',
      updated_at: new Date().toISOString()
    };
  });

  await upsertRows(supabase, 'coach_configs', rows, 'team');
  return {
    season,
    sourceSeason,
    status: 'success',
    count: rows.length,
    matched: imported.size
  };
}

async function fetchGames(season: number) {
  const supabase = getServiceSupabase();
  const cfbd = new CfbdClient();
  const games = await cfbd.getSeasonGamesAndPostseason(season);
  const maxRegularWeek = getMaxRegularWeek(games);
  const rows = games
    .filter((game) => game.homeTeam && game.awayTeam)
    .map((game) => mapGameRow(game, maxRegularWeek));
  await upsertRows(supabase, 'games', rows, 'cfbd_game_id');
  return { season, status: 'success', count: rows.length };
}

async function ensureGamesLoaded(season: number) {
  const existing = gamesRefreshCache.get(season);
  if (existing) return existing;
  const promise = fetchGames(season);
  gamesRefreshCache.set(season, promise);
  return promise;
}

async function fetchTeamGameStats(season: number) {
  const supabase = getServiceSupabase();
  const cfbd = new CfbdClient();
  const games = await cfbd.getSeasonGamesAndPostseason(season);
  const maxRegularWeek = getMaxRegularWeek(games);
  const rows: ReturnType<typeof mapTeamGameStatRow>[] = [];

  for (const seasonType of ['regular', 'postseason'] as const) {
    const stats = await cfbd.getAdvancedGameStats(season, seasonType);
    rows.push(...stats.map((stat) => mapTeamGameStatRow(stat, games, season, seasonType, maxRegularWeek)));
  }

  const validRows = rows.filter(row => row.season && row.week && row.team && row.opponent);
  await upsertRows(supabase, 'team_game_stats', validRows, 'season,week,team,opponent');
  return { season, status: 'success', count: validRows.length, skipped: rows.length - validRows.length };
}

async function fetchRosters(
  season: number,
  options: { limit?: number | null; offset?: number } = {}
) {
  const supabase = getServiceSupabase();
  const { data: sources, error } = await supabase
    .from('on3_roster_sources')
    .select('season,team,url')
    .eq('season', season)
    .eq('enabled', true)
    .order('team', { ascending: true });

  if (error) throw error;

  if (!sources?.length) {
    return { season, status: 'skipped', reason: 'No enabled On3 roster sources found', count: 0 };
  }

  const offset = Math.max(0, options.offset ?? 0);
  const selectedSources =
    Number.isFinite(Number(options.limit)) && Number(options.limit) > 0
      ? sources.slice(offset, offset + Number(options.limit))
      : sources.slice(offset);

  let playerCount = 0;
  for (const source of selectedSources) {
    const players = await fetchOn3Roster(source.url, source.team, season);
    const rows = players.map((player) => ({
      season,
      team: source.team,
      player_name: player.name,
      position: player.position,
      rating: player.rating,
      source: player.source,
      raw: player,
      updated_at: new Date().toISOString()
    }));
    if (!rows.length) continue;
    await upsertRows(supabase, 'roster_players', rows, 'season,team,player_name,position');
    playerCount += rows.length;
  }

  return {
    season,
    status: 'success',
    teams: selectedSources.length,
    totalTeams: sources.length,
    offset,
    limit: options.limit ?? null,
    count: playerCount
  };
}

async function loadV2SeasonPriors(season: number): Promise<V2SeasonPriors> {
  const cached = v2PriorsCache.get(season);
  if (cached) return cached;
  const promise = fetchV2SeasonPriors(season);
  v2PriorsCache.set(season, promise);
  return promise;
}

async function fetchV2SeasonPriors(season: number): Promise<V2SeasonPriors> {
  const supabase = getServiceSupabase();
  const [unitRes, votRes, rpRes] = await Promise.all([
    supabase.from('team_unit_priors').select('*').eq('season', season),
    supabase.from('coach_vot_ratings').select('*').eq('season', season),
    supabase.from('returning_production').select('team,ret_prod,off_ret,def_ret,percent_ppa').eq('season', season)
  ]);

  if (unitRes.error) throw unitRes.error;
  if (votRes.error) throw votRes.error;
  if (rpRes.error) throw rpRes.error;

  const talentScores: Record<string, number> = {};
  const positionRatingsOverride: Record<string, Record<string, number>> = {};
  const unitTalentOverride: Record<string, { rushOff: number; passOff: number; rushDef: number; passDef: number }> = {};
  const unitPriors: Record<string, UnitPriorRow> = {};

  for (const row of unitRes.data || []) {
    const team = String(row.team);
    const typed: UnitPriorRow = {
      team,
      qb: numberOrNull(row.qb) ?? 75,
      rb: numberOrNull(row.rb) ?? 75,
      wr: numberOrNull(row.wr) ?? 75,
      te: numberOrNull(row.te) ?? 75,
      ol: numberOrNull(row.ol) ?? 75,
      dl: numberOrNull(row.dl) ?? 75,
      lb: numberOrNull(row.lb) ?? 75,
      cb: numberOrNull(row.cb) ?? 75,
      s: numberOrNull(row.s) ?? 75,
      rush_off_unit: numberOrNull(row.rush_off_unit) ?? 75,
      pass_off_unit: numberOrNull(row.pass_off_unit) ?? 75,
      rush_def_unit: numberOrNull(row.rush_def_unit) ?? 75,
      pass_def_unit: numberOrNull(row.pass_def_unit) ?? 75,
      composite_unit: numberOrNull(row.composite_unit) ?? 75
    };
    unitPriors[team] = typed;
    talentScores[team] = typed.composite_unit;
    positionRatingsOverride[team] = {
      QB: typed.qb,
      RB: typed.rb,
      WR: typed.wr,
      TE: typed.te,
      OL: typed.ol,
      DL: typed.dl,
      LB: typed.lb,
      CB: typed.cb,
      S: typed.s
    };
    unitTalentOverride[team] = {
      rushOff: typed.rush_off_unit,
      passOff: typed.pass_off_unit,
      rushDef: typed.rush_def_unit,
      passDef: typed.pass_def_unit
    };
  }

  const coachVot: Record<string, CoachVotRating> = {};
  const coachVotRaw: Record<string, CoachVotRow> = {};
  for (const row of votRes.data || []) {
    const team = String(row.team);
    const typed: CoachVotRow = {
      team,
      hc_name: row.hc_name ? String(row.hc_name) : null,
      oc_names: Array.isArray(row.oc_names) ? row.oc_names.map(String) : [],
      dc_names: Array.isArray(row.dc_names) ? row.dc_names.map(String) : [],
      hc_off_vot: numberOrNull(row.hc_off_vot) ?? 0,
      hc_def_vot: numberOrNull(row.hc_def_vot) ?? 0,
      hc_net_vot: numberOrNull(row.hc_net_vot) ?? 0,
      oc_off_vot: numberOrNull(row.oc_off_vot) ?? 0,
      dc_def_vot: numberOrNull(row.dc_def_vot) ?? 0,
      off_coach_vot: numberOrNull(row.off_coach_vot) ?? 0,
      def_coach_vot: numberOrNull(row.def_coach_vot) ?? 0,
      games_used: numberOrNull(row.games_used) ?? 0
    };
    coachVotRaw[team] = typed;
    coachVot[team] = {
      coachName: typed.hc_name || '',
      role: 'hc',
      seasonsUsed: [],
      weightedGames: typed.games_used,
      rawOffVot: typed.off_coach_vot,
      rawDefVot: typed.def_coach_vot,
      rawNetVot: typed.hc_net_vot,
      offVot: typed.off_coach_vot,
      defVot: typed.def_coach_vot,
      netVot: typed.hc_net_vot
    };
  }

  const returningProduction: Record<string, { ret_prod: number; off_ret: number; def_ret: number; percent_ppa: number }> = {};
  for (const row of rpRes.data || []) {
    returningProduction[String(row.team)] = {
      ret_prod: numberOrNull(row.ret_prod) ?? 0.5,
      off_ret: numberOrNull(row.off_ret) ?? 0.5,
      def_ret: numberOrNull(row.def_ret) ?? 0.5,
      percent_ppa: numberOrNull(row.percent_ppa) ?? numberOrNull(row.ret_prod) ?? 0.5
    };
  }

  return {
    talentScores,
    positionRatingsOverride,
    unitTalentOverride,
    coachVot,
    coachVotRaw,
    unitPriors,
    returningProduction
  };
}

async function calculateRatings(season: number) {
  const supabase = getServiceSupabase();
  const statRows: any[] = [];
  const pageSize = 1000;

  for (let from = 0; ; from += pageSize) {
    const { data, error } = await supabase
      .from('team_game_stats')
      .select('*')
      .lte('season', season)
      .order('season', { ascending: true })
      .order('team', { ascending: true })
      .order('model_week', { ascending: true, nullsFirst: false })
      .order('week', { ascending: true })
      .order('id', { ascending: true })
      .range(from, from + pageSize - 1);
    if (error) throw error;
    statRows.push(...(data || []));
    if (!data || data.length < pageSize) break;
  }

  const [activeConfig, priors] = await Promise.all([
    loadActiveModelConfig(),
    loadV2SeasonPriors(season)
  ]);

  const ratings = calculateTeamRatings(
    statRows.map(mapRawStatRow),
    priors.talentScores,
    {
      season,
      recencyWeight: activeConfig.ratingFormula.recencyWeight,
      iterations: 20,
      talentWeight: activeConfig.ratingFormula.talentWeight,
      requireTalent: season >= 2026 && Object.keys(priors.talentScores).length > 0,
      useRidge: true,
      ridgeLambda: V2_RIDGE_LAMBDA,
      coachVot: priors.coachVot,
      coachVotScale: V2_COACH_VOT_SCALE,
      positionRatingsOverride: priors.positionRatingsOverride,
      unitTalentOverride: priors.unitTalentOverride,
      historicalPositionTalentWeight: activeConfig.ratingFormula.historicalPositionTalentWeight,
      preseasonPositionTalentWeight: activeConfig.ratingFormula.preseasonPositionTalentWeight,
      talentRampWeeks: activeConfig.ratingFormula.talentRampWeeks,
      returningProduction: priors.returningProduction
    }
  );

  const { data: existingRatings, error: existingRatingsError } = await supabase
    .from('ratings')
    .select('team,off_rating,def_rating,composite')
    .eq('season', season);
  if (existingRatingsError) throw existingRatingsError;

  const existingRatingMap = new Map((existingRatings || []).map((row) => [String(row.team), row]));

  const rows = ratings.map((rating) => ({
    season,
    team: rating.team,
    off_rating: rating.offRating,
    def_rating: rating.defRating,
    composite: rating.composite,
    off_rating_delta: ratingDelta(rating.offRating, existingRatingMap.get(rating.team)?.off_rating),
    def_rating_delta: ratingDelta(rating.defRating, existingRatingMap.get(rating.team)?.def_rating),
    composite_delta: ratingDelta(rating.composite, existingRatingMap.get(rating.team)?.composite),
    games: rating.games,
    rush_off_rating: rating.rushOff,
    pass_off_rating: rating.passOff,
    rush_def_rating: rating.rushDef,
    pass_def_rating: rating.passDef,
    qb_rating: rating.qbRating,
    rb_rating: rating.rbRating,
    wr_rating: rating.wrRating,
    te_rating: rating.teRating,
    ol_rating: rating.olRating,
    dl_rating: rating.dlRating,
    lb_rating: rating.lbRating,
    cb_rating: rating.cbRating,
    s_rating: rating.sRating,
    k_rating: rating.kRating,
    p_rating: rating.pRating,
    pass_rate: rating.passRate,
    source: 'app',
    synced_at: new Date().toISOString()
  }));

  if (rows.length) {
    await upsertRows(supabase, 'ratings', rows, 'season,team');
  }

  return {
    season,
    status: 'success',
    engine: 'v2-ridge-vot-zero-on3',
    ridgeLambda: V2_RIDGE_LAMBDA,
    coachVotCount: Object.keys(priors.coachVot).length,
    unitPriorsCount: Object.keys(priors.unitPriors).length,
    count: rows.length
  };
}

function buildCoachDiagnostics(
  coachRows: Array<Record<string, unknown>>,
  talentScores: Record<string, number>,
  coachInfluence: CoachInfluence
) {
  const ratingTeams = new Set(Object.keys(talentScores));
  const matched = coachRows.filter((row) => ratingTeams.has(String(row.team)));
  const nonNeutral = matched.filter((row) =>
    numberOrNull(row.offense_rating) !== 5 ||
    numberOrNull(row.defense_rating) !== 5 ||
    String(row.development_rating || 'Average') !== 'Average'
  );
  return {
    coachRows: coachRows.length,
    matchedToRatingTeams: matched.length,
    nonNeutralMatched: nonNeutral.length,
    coachInfluence,
    sampleNonNeutral: nonNeutral.slice(0, 5).map((row) => ({
      team: row.team,
      offense_rating: row.offense_rating,
      defense_rating: row.defense_rating,
      development_rating: row.development_rating
    }))
  };
}

async function generatePredictions(season: number) {
  const supabase = getServiceSupabase();
  const cfbd = new CfbdClient();
  const [ratings, priors, lineMap, gamesResult] = await Promise.all([
    loadRatings(season),
    loadV2SeasonPriors(season),
    buildVegasLineMap(cfbd, season),
    supabase.from('games').select('*').eq('season', season).order('week', { ascending: true })
  ]);
  if (gamesResult.error) throw gamesResult.error;
  const games = gamesResult.data || [];

  const rows = dedupeRowsByConflictKey(games
    .map((game) => {
      const homeTeam = String(game.home_team);
      const awayTeam = String(game.away_team);
      const home = ratings.get(homeTeam);
      const away = ratings.get(awayTeam);
      if (!home || !away) return null;

      const adv = calculateMatchupAdvantages(home, away);
      const hU = priors.unitPriors[homeTeam];
      const aU = priors.unitPriors[awayTeam];
      const hV = priors.coachVotRaw[homeTeam];
      const aV = priors.coachVotRaw[awayTeam];
      const hRp = priors.returningProduction[homeTeam];
      const aRp = priors.returningProduction[awayTeam];
      const modelWeek = Number(game.model_week ?? game.week);
      const ml = predictMlGame(buildMlFeaturesFromRatings({
        home,
        away,
        neutralSite: Boolean(game.neutral_site),
        week: modelWeek,
        passAdv: adv.passAdv,
        rushAdv: adv.rushAdv,
        overallAdv: adv.overallAdv,
        unitPassOffDiff: (hU?.pass_off_unit ?? 75) - (aU?.pass_off_unit ?? 75),
        unitRushOffDiff: (hU?.rush_off_unit ?? 75) - (aU?.rush_off_unit ?? 75),
        unitPassDefDiff: (hU?.pass_def_unit ?? 75) - (aU?.pass_def_unit ?? 75),
        unitRushDefDiff: (hU?.rush_def_unit ?? 75) - (aU?.rush_def_unit ?? 75),
        unitCompositeDiff: (hU?.composite_unit ?? 75) - (aU?.composite_unit ?? 75),
        qbDiff: (hU?.qb ?? 75) - (aU?.qb ?? 75),
        olDiff: (hU?.ol ?? 75) - (aU?.ol ?? 75),
        dlDiff: (hU?.dl ?? 75) - (aU?.dl ?? 75),
        wrDiff: (hU?.wr ?? 75) - (aU?.wr ?? 75),
        cbDiff: (hU?.cb ?? 75) - (aU?.cb ?? 75),
        lbDiff: (hU?.lb ?? 75) - (aU?.lb ?? 75),
        offRetDiff: (hRp?.percent_ppa ?? hRp?.off_ret ?? 0.5) - (aRp?.percent_ppa ?? aRp?.off_ret ?? 0.5),
        defRetDiff: (hRp?.def_ret ?? 0.5) - (aRp?.def_ret ?? 0.5),
        hcNetVotDiff: (hV?.hc_net_vot ?? 0) - (aV?.hc_net_vot ?? 0),
        offCoachVotDiff: (hV?.off_coach_vot ?? 0) - (aV?.off_coach_vot ?? 0),
        defCoachVotDiff: (hV?.def_coach_vot ?? 0) - (aV?.def_coach_vot ?? 0),
        gamesPlayedDiff: (home.games ?? 0) - (away.games ?? 0),
        serviceAcademyDiff: (isServiceAcademy(homeTeam) ? 1 : 0) - (isServiceAcademy(awayTeam) ? 1 : 0)
      }));

      const favorite = ml.mlHomeMargin >= 0 ? homeTeam : awayTeam;
      const vegasHomeSpread = lineMap.get(makeLineKey(game.season, game.season_type, game.week, homeTeam, awayTeam)) ?? null;
      const modelVegasDiff = vegasHomeSpread === null
        ? null
        : ml.mlHomeSpread - vegasHomeSpread;
      const actualHomeMargin = game.home_points != null && game.away_points != null
        ? Number(game.home_points) - Number(game.away_points)
        : null;
      const vegasGrade = vegasHomeSpread !== null && actualHomeMargin !== null
        ? gradeModelVsVegas(homeTeam, awayTeam, vegasHomeSpread, ml.mlHomeSpread, actualHomeMargin)
        : { pick: '', result: '', atsMargin: null };

      return {
        season: game.season,
        week: game.week,
        home_team: homeTeam,
        away_team: awayTeam,
        model_spread: ml.mlHomeMargin === 0 ? "Pick'em" : formatModelSpread(favorite, Math.abs(ml.mlHomeMargin)),
        model_home_margin: ml.mlHomeMargin,
        predicted_favorite: favorite,
        predicted_margin: Math.abs(ml.mlHomeMargin),
        ml_home_margin: round4(ml.mlHomeMarginRaw),
        ml_win_prob_home: round4(ml.mlWinProbHome),
        pass_adv: adv.passAdv,
        rush_adv: adv.rushAdv,
        overall_adv: adv.overallAdv,
        composite_adv: adv.compositeAdv,
        vegas_spread: vegasHomeSpread === null ? null : formatVegasSpread(homeTeam, awayTeam, vegasHomeSpread),
        model_vegas_diff: modelVegasDiff === null ? null : round2(modelVegasDiff),
        model_vegas_pick: vegasGrade.pick,
        updated_at: new Date().toISOString()
      };
    })
    .filter((row): row is NonNullable<typeof row> => row !== null),
    ['season', 'week', 'home_team', 'away_team']
  );

  if (rows.length) {
    await upsertRows(supabase, 'predictions', rows, 'season,week,home_team,away_team');
  }

  return { season, status: 'success', engine: 'v2-antisym-elasticnet', count: rows.length };
}

async function runBacktest(season: number, optimize = true) {
  const supabase = getServiceSupabase();
  await ensureGamesLoaded(season);

  const optimizationSeason = optimize ? await getLatestCompletedSeason() : null;
  const optimizerRows = optimize
    ? await runOptimizerThroughSeason(optimizationSeason ?? season)
    : { status: 'reused' as const, count: 0, best: null };

  const config = optimizerRows.best
    ? { weights: optimizerRows.best.weights, calibration: optimizerRows.best.calibration }
    : await loadActiveModelConfig();

  const [activeConfig, priors] = await Promise.all([
    loadActiveModelConfig(),
    loadV2SeasonPriors(season)
  ]);
  const games = await buildRatedGamesForSeason(season, {
    dynamicRatings: true,
    ratingFormula: activeConfig.ratingFormula,
    coachInfluence: activeConfig.coachInfluence
  });

  const rawEvaluated: EvaluatedGame[] = games.map((game) => {
    const adv = calculateMatchupAdvantages(game.home, game.away);
    const hU = priors.unitPriors[game.homeTeam];
    const aU = priors.unitPriors[game.awayTeam];
    const hV = priors.coachVotRaw[game.homeTeam];
    const aV = priors.coachVotRaw[game.awayTeam];
    const hRp = priors.returningProduction[game.homeTeam];
    const aRp = priors.returningProduction[game.awayTeam];
    const ml = predictMlGame(buildMlFeaturesFromRatings({
      home: game.home,
      away: game.away,
      neutralSite: Boolean(game.neutralSite),
      week: game.week,
      passAdv: adv.passAdv,
      rushAdv: adv.rushAdv,
      overallAdv: adv.overallAdv,
      unitPassOffDiff: (hU?.pass_off_unit ?? 75) - (aU?.pass_off_unit ?? 75),
      unitRushOffDiff: (hU?.rush_off_unit ?? 75) - (aU?.rush_off_unit ?? 75),
      unitPassDefDiff: (hU?.pass_def_unit ?? 75) - (aU?.pass_def_unit ?? 75),
      unitRushDefDiff: (hU?.rush_def_unit ?? 75) - (aU?.rush_def_unit ?? 75),
      unitCompositeDiff: (hU?.composite_unit ?? 75) - (aU?.composite_unit ?? 75),
      qbDiff: (hU?.qb ?? 75) - (aU?.qb ?? 75),
      olDiff: (hU?.ol ?? 75) - (aU?.ol ?? 75),
      dlDiff: (hU?.dl ?? 75) - (aU?.dl ?? 75),
      wrDiff: (hU?.wr ?? 75) - (aU?.wr ?? 75),
      cbDiff: (hU?.cb ?? 75) - (aU?.cb ?? 75),
      lbDiff: (hU?.lb ?? 75) - (aU?.lb ?? 75),
      offRetDiff: (hRp?.percent_ppa ?? hRp?.off_ret ?? 0.5) - (aRp?.percent_ppa ?? aRp?.off_ret ?? 0.5),
      defRetDiff: (hRp?.def_ret ?? 0.5) - (aRp?.def_ret ?? 0.5),
      hcNetVotDiff: (hV?.hc_net_vot ?? 0) - (aV?.hc_net_vot ?? 0),
      offCoachVotDiff: (hV?.off_coach_vot ?? 0) - (aV?.off_coach_vot ?? 0),
      defCoachVotDiff: (hV?.def_coach_vot ?? 0) - (aV?.def_coach_vot ?? 0),
      gamesPlayedDiff: (game.home.games ?? 0) - (game.away.games ?? 0),
      serviceAcademyDiff: (isServiceAcademy(game.homeTeam) ? 1 : 0) - (isServiceAcademy(game.awayTeam) ? 1 : 0)
    }));
    const actualHomeMargin = game.homePoints - game.awayPoints;
    const actualWinner = actualHomeMargin > 0 ? game.homeTeam : actualHomeMargin < 0 ? game.awayTeam : 'TIE';
    const predictedWinner = ml.mlHomeMargin > 0 ? game.homeTeam : ml.mlHomeMargin < 0 ? game.awayTeam : 'TIE';
    const modelHomeSpread = round2(-ml.mlHomeMarginRaw);
    return {
      ...game,
      modelHomeMargin: round4(ml.mlHomeMarginRaw),
      predictedWinner,
      predictedMargin: Math.abs(ml.mlHomeMargin),
      actualHomeMargin,
      actualWinner,
      actualWinMargin: Math.abs(actualHomeMargin),
      marginError: round2(Math.abs(ml.mlHomeMarginRaw - actualHomeMargin)),
      pickCorrect: predictedWinner === actualWinner,
      modelHomeSpread,
      modelVegasDiff: game.vegasHomeSpread === null ? null : round2(modelHomeSpread - game.vegasHomeSpread),
      mlWinProbHome: round4(ml.mlWinProbHome)
    } as EvaluatedGame & { mlWinProbHome: number };
  });
  const evaluated = dedupeRowsByConflictKey(rawEvaluated, ['season', 'week', 'homeTeam', 'awayTeam']);
  const gameRows = evaluated.map(mapBacktestGameRow);
  const summaryRows = dedupeRowsByConflictKey(buildBacktestSummaryRows(season, evaluated), ['season', 'week']);

  await clearBacktestRows(supabase, season);

  if (gameRows.length) {
    await upsertRows(supabase, 'backtest_games', gameRows, 'season,week,home_team,away_team');
  }
  if (summaryRows.length) {
    await upsertRows(supabase, 'backtest_summary', summaryRows, 'season,week');
  }

  return {
    season,
    status: 'success',
    games: gameRows.length,
    duplicatesDropped: rawEvaluated.length - evaluated.length,
    summary: summaryRows.length,
    optimizedThrough: optimizationSeason,
    weightsUsed: config.weights,
    calibrationUsed: config.calibration,
    optimizer: optimizerRows
  };
}

function mapGameRow(game: CfbdGame, maxRegularWeek: number) {
  const seasonType = normalizeSeasonType(game.seasonType);
  return {
    cfbd_game_id: game.id,
    season: game.season,
    week: game.week,
    model_week: getModelWeek(seasonType, game.week, maxRegularWeek),
    season_type: seasonType,
    home_team: game.homeTeam,
    away_team: game.awayTeam,
    home_points: game.homePoints ?? null,
    away_points: game.awayPoints ?? null,
    start_date: game.startDate || null,
    neutral_site: Boolean(game.neutralSite),
    completed: game.homePoints != null && game.awayPoints != null,
    updated_at: new Date().toISOString()
  };
}

function mapTeamGameStatRow(
  stat: CfbdTeamGameStat,
  games: CfbdGame[],
  requestedSeason: number,
  requestedSeasonType: 'regular' | 'postseason',
  maxRegularWeek: number
) {
  const matchingGame = games.find((game) => game.id === stat.gameId);
  const seasonType = normalizeSeasonType(stat.seasonType || matchingGame?.seasonType || requestedSeasonType);
  const week = stat.week ?? matchingGame?.week ?? null;

  return {
    cfbd_game_id: stat.gameId ?? matchingGame?.id ?? null,
    season: stat.season ?? matchingGame?.season ?? requestedSeason,
    week,
    model_week: week === null ? null : getModelWeek(seasonType, week, maxRegularWeek),
    season_type: seasonType,
    team: stat.team,
    opponent: stat.opponent,
    is_home: matchingGame ? matchingGame.homeTeam === stat.team : null,
    ppa_off: numberOrNull(stat.offense?.ppa),
    ppa_def: numberOrNull(stat.defense?.ppa),
    success_off: numberOrNull(stat.offense?.successRate),
    success_def: numberOrNull(stat.defense?.successRate),
    pts_per_drive_off: numberOrNull(stat.offense?.pointsPerDrive),
    pts_per_drive_def: numberOrNull(stat.defense?.pointsPerDrive),
    rush_ppa_off: numberOrNull(stat.offense?.rushingPlays?.ppa),
    rush_ppa_def: numberOrNull(stat.defense?.rushingPlays?.ppa),
    pass_ppa_off: numberOrNull(stat.offense?.passingPlays?.ppa),
    pass_ppa_def: numberOrNull(stat.defense?.passingPlays?.ppa),
    rush_rate_off: deriveRushRate(stat.offense),
    pass_rate_off: derivePassRate(stat.offense),
    raw: stat,
    updated_at: new Date().toISOString()
  };
}

function uniqueWeeks(games: CfbdGame[]) {
  return [...new Set(games.map((game) => game.week).filter((week) => Number.isFinite(week)))].sort((a, b) => a - b);
}

function getMaxRegularWeek(games: CfbdGame[]) {
  const weeks = games
    .filter((game) => normalizeSeasonType(game.seasonType) === 'regular')
    .map((game) => Number(game.week))
    .filter(Number.isFinite);
  return weeks.length ? Math.max(...weeks) : 15;
}

function normalizeSeasonType(value: unknown) {
  return String(value || 'regular').toLowerCase() === 'postseason' ? 'postseason' : 'regular';
}

function getModelWeek(seasonType: string, week: unknown, maxRegularWeek: number) {
  const numericWeek = Number(week);
  if (!Number.isFinite(numericWeek)) return null;
  return seasonType === 'postseason' ? maxRegularWeek + numericWeek : numericWeek;
}

function formatBacktestWeekLabel(seasonType: unknown, week: unknown) {
  return normalizeSeasonType(seasonType) === 'postseason' ? 'Playoffs' : String(week);
}

function numberOrNull(value: unknown) {
  const numberValue = Number(value);
  return Number.isFinite(numberValue) ? numberValue : null;
}

function deriveRushRate(offense: Record<string, any> | undefined) {
  const rushTotal = numberOrNull(offense?.rushingPlays?.totalPPA);
  const passTotal = numberOrNull(offense?.passingPlays?.totalPPA);
  const rushPpa   = numberOrNull(offense?.rushingPlays?.ppa);
  const passPpa   = numberOrNull(offense?.passingPlays?.ppa);
  if (
    rushTotal === null || passTotal === null ||
    rushPpa === null || passPpa === null ||
    rushPpa === 0 || passPpa === 0
  ) {
    return null;
  }
  const rushPlays = Math.abs(rushTotal / rushPpa);
  const passPlays = Math.abs(passTotal / passPpa);
  const total = rushPlays + passPlays;
  return total > 0 ? rushPlays / total : null;
}

function derivePassRate(offense: Record<string, any> | undefined) {
  const rushRate = deriveRushRate(offense);
  return rushRate === null ? null : 1 - rushRate;
}

function buildTalentScores(
  rows: Array<{ team: string; rating: number | string | null }>,
  season: number
) {
  const grouped = new Map<string, number[]>();
  for (const row of rows) {
    const rating = numberOrNull(row.rating);
    if (!row.team || rating === null) continue;
    if (!grouped.has(row.team)) grouped.set(row.team, []);
    grouped.get(row.team)!.push(rating);
  }
  return Object.fromEntries(
    [...grouped.entries()].map(([team, ratings]) => [team, computeOn3Composite(ratings, season)])
  );
}

function mapRawStatRow(row: Record<string, any>): RawTeamGameStat {
  return {
    season: Number(row.season),
    week: Number(row.model_week ?? row.week),
    team: String(row.team),
    opponent: String(row.opponent),
    ppa_off: numberOrNull(row.ppa_off),
    ppa_def: numberOrNull(row.ppa_def),
    success_off: numberOrNull(row.success_off),
    success_def: numberOrNull(row.success_def),
    pts_per_drive_off: numberOrNull(row.pts_per_drive_off),
    pts_per_drive_def: numberOrNull(row.pts_per_drive_def),
    rush_ppa_off: numberOrNull(row.rush_ppa_off),
    rush_ppa_def: numberOrNull(row.rush_ppa_def),
    pass_ppa_off: numberOrNull(row.pass_ppa_off),
    pass_ppa_def: numberOrNull(row.pass_ppa_def),
    rush_rate_off: numberOrNull(row.rush_rate_off),
    pass_rate_off: numberOrNull(row.pass_rate_off)
  };
}

function buildCoachInfluenceCandidates(current: CoachInfluence) {
  const candidates: CoachInfluence[] = [
    current,
    { offenseBoost: 0.25, defenseBoost: 0.25, developmentBoost: 0.5 },
    { offenseBoost: 0.6,  defenseBoost: 0.6,  developmentBoost: 1.0 },
    { offenseBoost: 1.0,  defenseBoost: 1.0,  developmentBoost: 1.5 }
  ];
  const seen = new Set<string>();
  return candidates.filter((candidate) => {
    const key = `${candidate.offenseBoost}:${candidate.defenseBoost}:${candidate.developmentBoost}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function uniqueNumbers(values: number[]) {
  return [...new Set(
    values.map((value) => Math.round(Number(value)))
          .filter((value) => Number.isFinite(value) && value > 0)
  )];
}

async function loadCoachRows() {
  const supabase = getServiceSupabase();
  const { data, error } = await supabase
    .from('coach_configs')
    .select('team,coach_name,hire_year,offense_rating,defense_rating,development_rating');
  if (error) throw error;
  return data || [];
}

function applyCoachInfluenceToRatedGames(
  games: RatedGame[],
  coachRows: any[],
  currentInfluence: CoachInfluence,
  candidateInfluence: CoachInfluence
) {
  const coachMap = new Map(coachRows.map((row) => [String(row.team), row]));
  return games.map((game) => ({
    ...game,
    home: applyCoachInfluenceToRating(game.home, game.season, coachMap.get(game.home.team), currentInfluence, candidateInfluence),
    away: applyCoachInfluenceToRating(game.away, game.season, coachMap.get(game.away.team), currentInfluence, candidateInfluence)
  }));
}

function applyCoachInfluenceToRating(
  rating: Rating,
  season: number,
  coachRow: any,
  currentInfluence: CoachInfluence,
  candidateInfluence: CoachInfluence
): Rating {
  if (!coachRow) return rating;
  const hireYear = numberOrNull(coachRow.hire_year) ?? 0;
  if (hireYear > season) return rating;

  const offenseRating    = numberOrNull(coachRow.offense_rating)    ?? 5.5;
  const defenseRating    = numberOrNull(coachRow.defense_rating)    ?? 5.5;
  const developmentRating = String(coachRow.development_rating || 'Average');

  const offenseDelta     = (offenseRating    - 5.5) * (candidateInfluence.offenseBoost     - currentInfluence.offenseBoost);
  const defenseDelta     = (defenseRating    - 5.5) * (candidateInfluence.defenseBoost     - currentInfluence.defenseBoost);
  const developmentDelta = developmentScore(developmentRating) * (candidateInfluence.developmentBoost - currentInfluence.developmentBoost);

  const offRating = clampModelRating((rating.offRating || 0) + offenseDelta);
  const defRating = clampModelRating((rating.defRating || 0) + defenseDelta);

  return {
    ...rating,
    offRating,
    defRating,
    rushOff:   clampModelRating((rating.rushOff   || 0) + offenseDelta),
    passOff:   clampModelRating((rating.passOff   || 0) + offenseDelta),
    rushDef:   clampModelRating((rating.rushDef   || 0) + defenseDelta),
    passDef:   clampModelRating((rating.passDef   || 0) + defenseDelta),
    composite: clampModelRating((rating.composite || 0) + (offenseDelta + defenseDelta) / 2 + developmentDelta)
  };
}

function optimizeRampWeeksForHoldout(
  season: number,
  ratingFormula: RatingFormula,
  games: RatedGame[],
  weights: ModelWeights,
  calibration: ModelCalibration
) {
  const holdoutGames = games.filter((game) => game.season === season);
  const early  = evaluateRatedGames(holdoutGames.filter((game) => game.week <= 4),                   weights, calibration).summary;
  const middle = evaluateRatedGames(holdoutGames.filter((game) => game.week > 4 && game.week <= 9),  weights, calibration).summary;
  const late   = evaluateRatedGames(holdoutGames.filter((game) => game.week > 9),                    weights, calibration).summary;

  const currentRamp = Math.round(ratingFormula.talentRampWeeks || 8);
  if (!early.games || !late.games) return currentRamp;
  if (early.modelScore > late.modelScore + 1.5)  return Math.max(currentRamp, 10);
  if (late.modelScore > middle.modelScore + 1.5) return Math.min(currentRamp, 6);
  return currentRamp;
}

export async function runFullOptimizerThroughSeason(season: number) {
  const supabase = getServiceSupabase();
  const currentConfig = await loadActiveModelConfig();
  const coachOptions = buildCoachInfluenceCandidates(currentConfig.coachInfluence);
  const rampOptions = uniqueNumbers([currentConfig.ratingFormula.talentRampWeeks, 4, 6, 8, 10, 12]);
  const seasons = [...new Set([2022, 2023, 2024, 2025, season])].filter((s) => s <= season);

  const allResults: Array<{
    row: ReturnType<typeof optimizeWeights>[number];
    coachInfluence: CoachInfluence;
    ratingFormula: RatingFormula;
  }> = [];

  for (const coachInfluence of coachOptions) {
    for (const rampWeeks of rampOptions) {
      const ratingFormula = {
        ...currentConfig.ratingFormula,
        talentRampWeeks: rampWeeks
      };

      const ratedGames: RatedGame[] = [];
      for (const s of seasons) {
        ratedGames.push(...await buildRatedGamesForSeason(s, {
          dynamicRatings: true,
          ratingFormula,
          coachInfluence,
          includeVegasLines: false
        }));
      }

      const candidateResults = optimizeWeights(ratedGames);
      const candidateBest = candidateResults[0];
      if (!candidateBest) continue;

      allResults.push(...candidateResults.slice(0, 50).map((row) => ({
        row,
        coachInfluence,
        ratingFormula
      })));

      console.log(JSON.stringify({
        coachInfluence,
        rampWeeks,
        games: ratedGames.length,
        finalScore: round2(candidateBest.finalScore)
      }));
    }
  }

  allResults.sort((a, b) =>
    a.row.finalScore      - b.row.finalScore      ||
    a.row.holdoutScore    - b.row.holdoutScore     ||
    a.row.allScore        - b.row.allScore         ||
    a.row.stabilityPenalty - b.row.stabilityPenalty ||
    a.row.holdoutAvgError - b.row.holdoutAvgError  ||
    a.row.holdoutRmse     - b.row.holdoutRmse
  );

  const results = allResults.slice(0, 250);
  if (!results.length) return { status: 'skipped' as const, count: 0, best: null };

  const rows = results.map(({ row, coachInfluence, ratingFormula }, index) => ({
    rank: index + 1,
    use_this: index === 0 ? 'BEST' : '',
    pass_weight: row.weights.pass,
    rush_weight: row.weights.rush,
    overall_weight: row.weights.overall,
    composite_weight: row.weights.composite,
    points_per_rating: row.calibration.pointsPerRating,
    home_field: row.calibration.homeField,
    margin_shrink: row.calibration.marginShrink,
    max_margin: row.calibration.maxMargin,
    coach_offense_boost: coachInfluence.offenseBoost,
    coach_defense_boost: coachInfluence.defenseBoost,
    coach_development_boost: coachInfluence.developmentBoost,
    rating_talent_ramp_weeks: ratingFormula.talentRampWeeks,
    train_score: round2(row.trainScore),
    holdout_score: round2(row.holdoutScore),
    all_score: round2(row.allScore),
    stability_penalty: round2(row.stabilityPenalty),
    final_score: round2(row.finalScore),
    synced_at: new Date().toISOString()
  }));

  await upsertRows(supabase, 'weight_optimizer', rows, 'rank');

  const best = results[0];
  await activateOptimizedConfig(
    supabase,
    season,
    best.row.weights,
    best.row.calibration,
    best.coachInfluence,
    best.ratingFormula
  );

  return {
    status: 'success' as const,
    count: rows.length,
    best: {
      weights: best.row.weights,
      calibration: best.row.calibration,
      coachInfluence: best.coachInfluence,
      ratingFormula: best.ratingFormula,
      finalScore: round2(best.row.finalScore)
    }
  };
}

function developmentScore(value: string) {
  switch (value) {
    case 'Elite':     return 2;
    case 'Good':      return 1;
    case 'Poor':      return -1;
    case 'Terrible':  return -2;
    default:          return 0;
  }
}

function clampModelRating(value: number) {
  return Math.max(0, Math.min(100, round2(value)));
}

async function runOptimizerThroughSeason(season: number) {
  const supabase = getServiceSupabase();
  const currentConfig = await loadActiveModelConfig();
  const ratedGames: RatedGame[] = [];
  const coachRows = await loadCoachRows();
  const coachOptions = buildCoachInfluenceCandidates(currentConfig.coachInfluence);

  let selectedCoachInfluence = currentConfig.coachInfluence;
  let selectedCoachGames: RatedGame[] = ratedGames;
  let selectedCoachScore = Infinity;

  for (const s of [...new Set([2022, 2023, 2024, 2025, season])]) {
    if (s > season) continue;
    ratedGames.push(...await buildRatedGamesForSeason(s, {
      dynamicRatings: true,
      ratingFormula: currentConfig.ratingFormula,
      coachInfluence: currentConfig.coachInfluence,
      includeVegasLines: false
    }));
  }

  for (const coachInfluence of coachOptions) {
    const adjustedGames = applyCoachInfluenceToRatedGames(
      ratedGames,
      coachRows,
      currentConfig.coachInfluence,
      coachInfluence
    );
    const score = evaluateRatedGames(adjustedGames, currentConfig.weights, currentConfig.calibration).summary.modelScore;
    if (score < selectedCoachScore) {
      selectedCoachScore    = score;
      selectedCoachGames    = adjustedGames;
      selectedCoachInfluence = coachInfluence;
    }
  }

  const selectedResults = optimizeWeights(selectedCoachGames);
  const bestCandidate = selectedResults[0];
  const selectedRampWeeks = bestCandidate
    ? optimizeRampWeeksForHoldout(
        season,
        currentConfig.ratingFormula,
        selectedCoachGames,
        bestCandidate.weights,
        bestCandidate.calibration
      )
    : currentConfig.ratingFormula.talentRampWeeks;

  const selectedRatingFormula = {
    ...currentConfig.ratingFormula,
    talentRampWeeks: selectedRampWeeks
  };

  const results = selectedResults.slice(0, 250);
  if (!results.length) return { status: 'skipped' as const, count: 0, best: null };

  const rows = results.map((row) => ({
    rank: row.rank,
    use_this: row.useThis,
    pass_weight: row.weights.pass,
    rush_weight: row.weights.rush,
    overall_weight: row.weights.overall,
    composite_weight: row.weights.composite,
    points_per_rating: row.calibration.pointsPerRating,
    home_field: row.calibration.homeField,
    margin_shrink: row.calibration.marginShrink,
    max_margin: row.calibration.maxMargin,
    coach_offense_boost: selectedCoachInfluence.offenseBoost,
    coach_defense_boost: selectedCoachInfluence.defenseBoost,
    coach_development_boost: selectedCoachInfluence.developmentBoost,
    rating_talent_ramp_weeks: selectedRampWeeks,
    train_score: round2(row.trainScore),
    holdout_score: round2(row.holdoutScore),
    all_score: round2(row.allScore),
    stability_penalty: round2(row.stabilityPenalty),
    final_score: round2(row.finalScore),
    synced_at: new Date().toISOString()
  }));

  await upsertRows(supabase, 'weight_optimizer', rows, 'rank');

  const best = results[0];
  await activateOptimizedConfig(
    supabase,
    season,
    best.weights,
    best.calibration,
    selectedCoachInfluence,
    selectedRatingFormula
  );

  return {
    status: 'success' as const,
    count: rows.length,
    best: {
      weights: best.weights,
      calibration: best.calibration,
      coachInfluence: selectedCoachInfluence,
      ratingFormula: selectedRatingFormula,
      finalScore: round2(best.finalScore)
    }
  };
}

async function getLatestCompletedSeason() {
  const supabase = getServiceSupabase();
  const { data, error } = await supabase
    .from('games')
    .select('season')
    .eq('completed', true)
    .order('season', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data ? Number(data.season) : null;
}

async function activateOptimizedConfig(
  supabase: ReturnType<typeof getServiceSupabase>,
  season: number,
  weights: ModelWeights,
  calibration: ModelCalibration,
  coachInfluence: CoachInfluence,
  ratingFormula: RatingFormula
) {
  const { error: deactivateError } = await supabase
    .from('model_configs')
    .update({ is_active: false, updated_at: new Date().toISOString() })
    .eq('is_active', true);
  if (deactivateError) throw deactivateError;

  const { error: activateError } = await supabase
    .from('model_configs')
    .upsert({
      name: `optimized-through-${season}`,
      pass_weight: weights.pass,
      rush_weight: weights.rush,
      overall_weight: weights.overall,
      composite_weight: weights.composite,
      points_per_rating: calibration.pointsPerRating,
      home_field: calibration.homeField,
      margin_shrink: calibration.marginShrink,
      max_margin: calibration.maxMargin,
      coach_offense_boost: coachInfluence.offenseBoost,
      coach_defense_boost: coachInfluence.defenseBoost,
      coach_development_boost: coachInfluence.developmentBoost,
      rating_recency_weight: ratingFormula.recencyWeight,
      rating_talent_weight: ratingFormula.talentWeight,
      rating_historical_position_weight: ratingFormula.historicalPositionTalentWeight,
      rating_preseason_position_weight: ratingFormula.preseasonPositionTalentWeight,
      rating_talent_ramp_weeks: ratingFormula.talentRampWeeks,
      is_active: true,
      updated_at: new Date().toISOString()
    }, { onConflict: 'name' });
  if (activateError) throw activateError;
}

type RatedGameBuildOptions = {
  dynamicRatings?:   boolean;
  ratingFormula?:    RatingFormula;
  coachInfluence?:   CoachInfluence;
  includeVegasLines?: boolean;
  ratingWeeks?:      number[];
};

async function buildRatedGamesForSeason(
  season: number,
  options: RatedGameBuildOptions = {}
): Promise<RatedGame[]> {
  const storedRatings = options.dynamicRatings ? null : await loadRatings(season);
  const activeConfig  = options.dynamicRatings ? await loadActiveModelConfig() : null;
  const lineMap = options.includeVegasLines === false
    ? new Map<string, number>()
    : await getCachedVegasLineMap(new CfbdClient(), season);

  const games    = await loadCompletedGameRowsForSeason(season);
  const fbsTeams = await loadFbsTeamSet(season);

  const weeklyRatings = options.dynamicRatings && activeConfig
    ? await buildWeeklyRatingMaps(
        season,
        options.ratingFormula || activeConfig.ratingFormula,
        options.coachInfluence || activeConfig.coachInfluence,
        options.ratingWeeks
      )
    : null;

  return games
    .filter((game) => fbsTeams.has(String(game.home_team)) && fbsTeams.has(String(game.away_team)))
    .map((game): RatedGame | null => {
      const modelWeek = Number(game.model_week ?? game.week);
      const ratings   = weeklyRatings?.get(modelWeek) || storedRatings;
      if (!ratings) return null;

      const home = ratings.get(String(game.home_team));
      const away = ratings.get(String(game.away_team));
      if (!home || !away) return null;

      return {
        season:       Number(game.season),
        week:         modelWeek,
        displayWeek:  formatBacktestWeekLabel(game.season_type, game.week),
        seasonType:   String(game.season_type || 'regular'),
        homeTeam:     String(game.home_team),
        awayTeam:     String(game.away_team),
        home,
        away,
        homePoints:      Number(game.home_points),
        awayPoints:      Number(game.away_points),
        neutralSite:     Boolean(game.neutral_site),
        vegasHomeSpread: lineMap.get(makeLineKey(game.season, game.season_type, game.week, game.home_team, game.away_team)) ?? null
      };
    })
    .filter((game): game is RatedGame => game !== null);
}

async function loadCompletedGameRowsForSeason(season: number) {
  const supabase = getServiceSupabase();
  const pageSize = 1000;
  const rows: any[] = [];

  for (let from = 0; ; from += pageSize) {
    const { data, error } = await supabase
      .from('games')
      .select('*')
      .eq('season', season)
      .not('home_points', 'is', null)
      .not('away_points', 'is', null)
      .order('model_week', { ascending: true, nullsFirst: false })
      .order('week', { ascending: true })
      .order('id', { ascending: true })
      .range(from, from + pageSize - 1);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < pageSize) break;
  }

  return rows;
}

async function loadFbsTeamSet(season: number) {
  const existing = fbsTeamCache.get(season);
  if (existing) return existing;
  const promise = fetchSeasonFbsTeamSet(season);
  fbsTeamCache.set(season, promise);
  return promise;
}

async function fetchSeasonFbsTeamSet(season: number) {
  const teams = await new CfbdClient().getTeams(season);
  const names = new Set(
    teams
      .map((team) => String(team?.school || '').trim())
      .filter(Boolean)
  );
  if (!names.size) {
    throw new Error(`No season-specific FBS teams loaded for ${season}.`);
  }
  return names;
}

async function buildWeeklyRatingMaps(
  season: number,
  ratingFormula: RatingFormula,
  _coachInfluence: CoachInfluence,
  ratingWeeks?: number[]
) {
  const { rawStats, priors } = await getWeeklyRatingSource(season);

  const allowedWeeks = ratingWeeks?.length ? new Set(ratingWeeks.map(Number)) : null;
  const weeks = [...new Set(rawStats.filter((row) => row.season === season).map((row) => row.week))]
    .filter((week) => Number.isFinite(week))
    .filter((week) => !allowedWeeks || allowedWeeks.has(Number(week)))
    .sort((a, b) => a - b);

  const ratingMaps = new Map<number, Map<string, Rating>>();

  for (const week of weeks) {
    const availableStats = rawStats.filter((row) =>
      row.season < season || (row.season === season && row.week < week)
    );

    const ratings = calculateTeamRatings(availableStats, priors.talentScores, {
      season,
      recencyWeight: ratingFormula.recencyWeight,
      iterations: 20,
      talentWeight: ratingFormula.talentWeight,
      requireTalent: season >= 2026 && Object.keys(priors.talentScores).length > 0,
      useRidge: true,
      ridgeLambda: V2_RIDGE_LAMBDA,
      coachVot: priors.coachVot,
      coachVotScale: V2_COACH_VOT_SCALE,
      positionRatingsOverride: priors.positionRatingsOverride,
      unitTalentOverride: priors.unitTalentOverride,
      historicalPositionTalentWeight: ratingFormula.historicalPositionTalentWeight,
      preseasonPositionTalentWeight: ratingFormula.preseasonPositionTalentWeight,
      talentRampWeeks: ratingFormula.talentRampWeeks,
      ratingEvaluationWeek: week,
      returningProduction: priors.returningProduction
    });

    if (ratings.length) {
      ratingMaps.set(week, new Map(ratings.map((rating) => [rating.team, rating])));
    }
  }

  return ratingMaps;
}

async function getCachedVegasLineMap(cfbd: CfbdClient, season: number) {
  const existing = vegasLineCache.get(season);
  if (existing) return existing;
  const promise = buildVegasLineMap(cfbd, season);
  vegasLineCache.set(season, promise);
  return promise;
}

async function getWeeklyRatingSource(season: number) {
  const existing = weeklyRatingSourceCache.get(season);
  if (existing) return existing;
  const promise = loadWeeklyRatingSource(season);
  weeklyRatingSourceCache.set(season, promise);
  return promise;
}

async function loadWeeklyRatingSource(season: number): Promise<WeeklyRatingSource> {
  const supabase = getServiceSupabase();
  const statRows: any[] = [];
  const pageSize = 1000;

  for (let from = 0; ; from += pageSize) {
    const { data, error } = await supabase
      .from('team_game_stats')
      .select('*')
      .lte('season', season)
      .order('season', { ascending: true })
      .order('team', { ascending: true })
      .order('week', { ascending: true })
      .order('id', { ascending: true })
      .range(from, from + pageSize - 1);
    if (error) throw error;
    statRows.push(...(data || []));
    if (!data || data.length < pageSize) break;
  }

  const priors = await loadV2SeasonPriors(season);

  return {
    rawStats: statRows.map(mapRawStatRow),
    priors
  };
}

async function loadRatings(season: number) {
  const supabase = getServiceSupabase();
  const { data, error } = await supabase
    .from('ratings')
    .select('*')
    .eq('season', season);
  if (error) throw error;

  return new Map(
    (data || []).map((row) => [
      String(row.team),
      {
        team:      String(row.team),
        composite: numberOrNull(row.composite)          ?? 75,
        offRating: numberOrNull(row.off_rating)         ?? 75,
        defRating: numberOrNull(row.def_rating)         ?? 75,
        rushOff:   numberOrNull(row.rush_off_rating)    ?? numberOrNull(row.off_rating) ?? 75,
        passOff:   numberOrNull(row.pass_off_rating)    ?? numberOrNull(row.off_rating) ?? 75,
        rushDef:   numberOrNull(row.rush_def_rating)    ?? numberOrNull(row.def_rating) ?? 75,
        passDef:   numberOrNull(row.pass_def_rating)    ?? numberOrNull(row.def_rating) ?? 75,
        qbRating:  numberOrNull(row.qb_rating),
        rbRating:  numberOrNull(row.rb_rating),
        wrRating:  numberOrNull(row.wr_rating),
        teRating:  numberOrNull(row.te_rating),
        olRating:  numberOrNull(row.ol_rating),
        dlRating:  numberOrNull(row.dl_rating),
        lbRating:  numberOrNull(row.lb_rating),
        cbRating:  numberOrNull(row.cb_rating),
        sRating:   numberOrNull(row.s_rating),
        kRating:   numberOrNull(row.k_rating),
        pRating:   numberOrNull(row.p_rating),
        passRate:  numberOrNull(row.pass_rate) ?? 0.5,
        games:     numberOrNull(row.games)
      } satisfies Rating
    ])
  );
}

async function loadActiveModelConfig(): Promise<{
  weights: ModelWeights;
  calibration: ModelCalibration;
  coachInfluence: CoachInfluence;
  ratingFormula: RatingFormula;
}> {
  const supabase = getServiceSupabase();
  const { data, error } = await supabase
    .from('model_configs')
    .select('*')
    .eq('is_active', true)
    .limit(1)
    .maybeSingle();
  if (error) throw error;

  if (!data) return {
    weights: DEFAULT_WEIGHTS,
    calibration: DEFAULT_CALIBRATION,
    coachInfluence: {
      offenseBoost:    0.6,
      defenseBoost:    0.6,
      developmentBoost: 1.0
    },
    ratingFormula: {
      recencyWeight:                    2.5,
      talentWeight:                     0.4,
      historicalPositionTalentWeight:   0.3,
      preseasonPositionTalentWeight:    0.7,
      talentRampWeeks:                  8
    }
  };

  return {
    weights: {
      pass:      numberOrNull(data.pass_weight)      ?? DEFAULT_WEIGHTS.pass,
      rush:      numberOrNull(data.rush_weight)      ?? DEFAULT_WEIGHTS.rush,
      overall:   numberOrNull(data.overall_weight)   ?? DEFAULT_WEIGHTS.overall,
      composite: numberOrNull(data.composite_weight) ?? DEFAULT_WEIGHTS.composite
    },
    calibration: {
      pointsPerRating: numberOrNull(data.points_per_rating) ?? DEFAULT_CALIBRATION.pointsPerRating,
      homeField:       numberOrNull(data.home_field)        ?? DEFAULT_CALIBRATION.homeField,
      marginShrink:    numberOrNull(data.margin_shrink)     ?? DEFAULT_CALIBRATION.marginShrink,
      maxMargin:       numberOrNull(data.max_margin)        ?? DEFAULT_CALIBRATION.maxMargin
    },
    coachInfluence: {
      offenseBoost:     numberOrNull(data.coach_offense_boost)     ?? 0.6,
      defenseBoost:     numberOrNull(data.coach_defense_boost)     ?? 0.6,
      developmentBoost: numberOrNull(data.coach_development_boost) ?? 1.0
    },
    ratingFormula: {
      recencyWeight:                  numberOrNull(data.rating_recency_weight)              ?? 2.5,
      talentWeight:                   numberOrNull(data.rating_talent_weight)               ?? 0.4,
      historicalPositionTalentWeight: numberOrNull(data.rating_historical_position_weight)  ?? 0.3,
      preseasonPositionTalentWeight:  numberOrNull(data.rating_preseason_position_weight)   ?? 0.7,
      talentRampWeeks:                numberOrNull(data.rating_talent_ramp_weeks)           ?? 8
    }
  };
}

async function buildVegasLineMap(cfbd: CfbdClient, season: number) {
  const map = new Map<string, number>();
  // Prefer persisted Supabase vegas_lines (zero local cache / API dependency when seeded).
  const supabase = getServiceSupabase();
  const { data: storedLines, error: storedError } = await supabase
    .from('vegas_lines')
    .select('season,season_type,week,home_team,away_team,spread')
    .eq('season', season);
  if (!storedError && storedLines?.length) {
    for (const row of storedLines) {
      const spread = numberOrNull(row.spread);
      if (spread === null || !row.home_team || !row.away_team || !row.week) continue;
      map.set(makeLineKey(season, row.season_type, Number(row.week), String(row.home_team), String(row.away_team)), spread);
    }
    if (map.size > 0) return map;
  }

  for (const seasonType of ['regular', 'postseason'] as const) {
    const lines = await cfbd.getBettingLines(season, seasonType);
    for (const game of lines) {
      const spread = pickVegasSpread(game.lines || []);
      if (spread === null || !game.homeTeam || !game.awayTeam || !game.week) continue;
      map.set(makeLineKey(season, seasonType, game.week, game.homeTeam, game.awayTeam), spread);
    }
  }
  return map;
}

function pickVegasSpread(lines: Array<{ provider?: string; spread?: number | null }>) {
  const preferred = lines.find(
    (line) => /consensus|average/i.test(line.provider || '') && Number.isFinite(Number(line.spread))
  );
  const fallback = preferred || lines.find((line) => Number.isFinite(Number(line.spread)));
  return fallback ? Number(fallback.spread) : null;
}

function makeLineKey(
  season: number,
  seasonType: unknown,
  week: number,
  homeTeam: string,
  awayTeam: string
) {
  return `${season}|${normalizeSeasonType(seasonType)}|${week}|${homeTeam}|${awayTeam}`.toLowerCase();
}

function formatVegasSpread(homeTeam: string, awayTeam: string, homeSpread: number) {
  if (homeSpread === 0) return "Pick'em";
  const favorite = homeSpread < 0 ? homeTeam : awayTeam;
  return `${favorite} ${formatSignedSpread(homeSpread < 0 ? homeSpread : -homeSpread)}`;
}

function mapBacktestGameRow(game: EvaluatedGame) {
  const vegasGrade = game.vegasHomeSpread === null
    ? { pick: '', result: '', atsMargin: null }
    : gradeModelVsVegas(
        game.homeTeam,
        game.awayTeam,
        game.vegasHomeSpread,
        game.modelHomeSpread,
        game.actualHomeMargin
      );

  const actualResult = game.actualWinner === 'TIE'
    ? 'TIE'
    : `${game.actualWinner} by ${game.actualWinMargin}`;

  return {
    season:                 game.season,
    week:                   game.week,
    week_label:             game.displayWeek || String(game.week),
    home_team:              game.homeTeam,
    away_team:              game.awayTeam,
    vegas_spread:           game.vegasHomeSpread === null
                              ? null
                              : formatVegasSpread(game.homeTeam, game.awayTeam, game.vegasHomeSpread),
    model_spread:           game.modelHomeMargin === 0
                              ? "Pick'em"
                              : `${game.predictedWinner} -${Math.abs(game.modelHomeMargin).toFixed(1)}`,
    model_vegas_diff:       game.modelVegasDiff,
    model_vegas_pick:       vegasGrade.pick,
    model_vegas_result:     vegasGrade.result,
    model_vegas_ats_margin: vegasGrade.atsMargin,
    home_pts:               game.homePoints,
    away_pts:               game.awayPoints,
    home_margin:            game.actualHomeMargin,
    actual_result:          actualResult,
    predicted_favorite:     game.predictedWinner,
    predicted_margin:       game.predictedMargin,
    model_home_margin:      game.modelHomeMargin,
    ml_home_margin:         game.modelHomeMargin,
    ml_win_prob_home:       (game as EvaluatedGame & { mlWinProbHome?: number }).mlWinProbHome ?? null,
    home_composite:         round2(game.home.composite),
    away_composite:         round2(game.away.composite),
    home_off:               round2(game.home.offRating),
    home_def:               round2(game.home.defRating),
    home_rush_off:          round2(game.home.rushOff),
    home_rush_def:          round2(game.home.rushDef),
    home_pass_off:          round2(game.home.passOff),
    home_pass_def:          round2(game.home.passDef),
    away_off:               round2(game.away.offRating),
    away_def:               round2(game.away.defRating),
    away_rush_off:          round2(game.away.rushOff),
    away_rush_def:          round2(game.away.rushDef),
    away_pass_off:          round2(game.away.passOff),
    away_pass_def:          round2(game.away.passDef),
    home_games_used:        game.home.games ?? null,
    away_games_used:        game.away.games ?? null,
    actual_winner:          game.actualWinner,
    actual_win_margin:      game.actualWinMargin,
    margin_error:           game.marginError,
    error_bucket:           game.marginError <= 3  ? 'Within 3'
                          : game.marginError <= 7  ? 'Within 7'
                          : game.marginError <= 10 ? 'Within 10'
                          : 'Missed by 10+',
    pick_result:            game.pickCorrect ? 'CORRECT' : 'WRONG',
    synced_at:              new Date().toISOString()
  };
}

function buildBacktestSummaryRows(season: number, games: EvaluatedGame[]) {
  const grouped = new Map<string, EvaluatedGame[]>();

  for (const game of games.slice().sort((a, b) => a.week - b.week)) {
    const label = normalizeSeasonType(game.seasonType) === 'postseason'
      ? 'Playoffs'
      : String(game.displayWeek || game.week);
    grouped.set(label, [...(grouped.get(label) || []), game]);
  }

  const rows = [...grouped.entries()].map(([week, weekGames]) =>
    buildSummaryRow(String(season), week, weekGames)
  );

  if (games.length) {
    rows.push(buildSummaryRow(String(season), `${season} TOTAL`, games));
  }

  return rows;
}

function buildSummaryRow(season: string, week: string, games: EvaluatedGame[]) {
  const summary = summarizeEvaluatedGames(games);
  const vegasGrades = games
    .filter((game) => game.vegasHomeSpread !== null)
    .map((game) =>
      gradeModelVsVegas(
        game.homeTeam,
        game.awayTeam,
        game.vegasHomeSpread!,
        game.modelHomeSpread,
        game.actualHomeMargin
      )
    );

  const wins   = vegasGrades.filter((grade) => grade.result === 'WIN').length;
  const losses = vegasGrades.filter((grade) => grade.result === 'LOSS').length;
  const pushes = vegasGrades.filter((grade) => grade.result === 'PUSH').length;

  return {
    season,
    week,
    games:                  summary.games,
    picks_correct:          summary.pickCorrect,
    picks_wrong:            summary.games - summary.pickCorrect,
    pick_pct:               summary.pickPct,
    avg_margin_error:       summary.avgMarginError,
    median_margin_error:    summary.medianMarginError,
    vegas_edge_plays:       wins + losses + pushes,
    vegas_edge_wins:        wins,
    vegas_edge_losses:      losses,
    vegas_edge_pushes:      pushes,
    vegas_edge_win_pct:     wins + losses
                              ? round2((wins / (wins + losses)) * 100)
                              : null,
    synced_at:              new Date().toISOString()
  };
}

function round2(value: number) {
  return Math.round(value * 100) / 100;
}

function round4(value: number) {
  return Math.round(value * 10000) / 10000;
}

function ratingDelta(nextValue: unknown, previousValue: unknown) {
  const next     = numberOrNull(nextValue);
  const previous = numberOrNull(previousValue);
  if (next === null || previous === null) return null;
  const delta = round2(next - previous);
  return Math.abs(delta) < 0.01 ? 0 : delta;
}

async function upsertRows(
  supabase: ReturnType<typeof getServiceSupabase>,
  table: string,
  rows: Record<string, unknown>[],
  onConflict: string,
  chunkSize = 500
) {
  for (let i = 0; i < rows.length; i += chunkSize) {
    const chunk = rows.slice(i, i + chunkSize);
    const { error } = await supabase
      .from(table)
      .upsert(chunk, { onConflict });
    if (error) {
      throw new Error(`${table} upsert failed: ${errorMessage(error)}`);
    }
  }
}

function dedupeRowsByConflictKey<T extends Record<string, unknown>>(
  rows: T[],
  keyFields: string[]
) {
  const byKey = new Map<string, T>();
  for (const row of rows) {
    const key = keyFields
      .map((field) => String(row[field] ?? '').trim().toLowerCase())
      .join('|');
    byKey.set(key, row);
  }
  return Array.from(byKey.values());
}

async function clearBacktestRows(
  supabase: ReturnType<typeof getServiceSupabase>,
  season: number
) {
  const gameDelete = await supabase
    .from('backtest_games')
    .delete()
    .eq('season', season);
  if (gameDelete.error) {
    throw new Error(`backtest_games delete failed: ${errorMessage(gameDelete.error)}`);
  }

  const summaryDelete = await supabase
    .from('backtest_summary')
    .delete()
    .eq('season', String(season));
  if (summaryDelete.error) {
    throw new Error(`backtest_summary delete failed: ${errorMessage(summaryDelete.error)}`);
  }
}

function errorMessage(error: unknown) {
  if (error instanceof Error) return error.message;
  if (error && typeof error === 'object') {
    const record = error as Record<string, unknown>;
    const message = record.message || record.error || record.details || record.hint || record.code;
    if (message) return String(message);
    try {
      return JSON.stringify(record);
    } catch {
      return String(error);
    }
  }
  return String(error);
}
