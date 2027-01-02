import { getPublicSupabase } from './client';
import { summarizeClv, type ClvSummary } from '@/lib/model/clv';
import { fromDisplayToModelTeamRating } from '@/lib/model/team-display-scale';
import type { SimGame, SimTeam } from '@/lib/model/simulator';

export async function fetchDashboardData() {
  const supabase = getPublicSupabase();

  const [
    ratings,
    predictions,
    backtestSummary,
    backtestGames,
    coachVot,
    topQbs,
    teams
  ] = await Promise.all([
    supabase.from('ratings').select('*').order('season', { ascending: false }).order('composite', { ascending: false }).limit(200),
    supabase.from('predictions').select('*').order('season', { ascending: false }).order('week', { ascending: true }).limit(400),
    supabase.from('backtest_summary').select('*').eq('week', 'TOTAL').order('season', { ascending: false }),
    fetchAllBacktestGames(),
    supabase.from('coach_vot_ratings').select('*').eq('season', 2026).order('hc_net_vot', { ascending: false }).limit(200),
    supabase.from('player_ratings').select('*').eq('season', 2026).eq('position', 'QB').eq('depth_rank', 1).order('rating', { ascending: false }).limit(10),
    supabase.from('teams').select('school,conference').limit(500)
  ]);

  for (const result of [ratings, predictions, backtestSummary]) {
    if (result.error) throw new Error(result.error.message);
  }

  const confByTeam: Record<string, string> = {};
  for (const t of teams.data ?? []) {
    if (t.school && t.conference) confByTeam[String(t.school)] = String(t.conference);
  }

  const games26 = backtestGames.filter(g => Number(g.season) === 2026);
  const clv26 = summarizeClv(games26);

  return {
    ratings: ratings.data ?? [],
    backtestGames,
    backtestSummary: backtestSummary.data ?? [],
    predictions: predictions.data ?? [],
    coachVot: coachVot.data ?? [],
    topQbs: topQbs.data ?? [],
    confByTeam,
    clv26
  };
}

export async function fetchTable(table: string, limit = 500) {
  const supabase = getPublicSupabase();
  const { data, error } = await supabase.from(table).select('*').limit(limit);
  if (error) throw new Error(error.message);
  return data ?? [];
}

export type BacktestSummaryStats = {
  games: number;
  picks_correct: number;
  picks_wrong: number;
  pick_pct: number | null;
  avg_margin_error: number | null;
  median_margin_error: number | null;
  within_3: number;
  within_3_pct: number | null;
  within_7: number;
  within_7_pct: number | null;
  within_10: number;
  within_10_pct: number | null;
  vegas_edge_plays: number;
  vegas_edge_wins: number;
  vegas_edge_losses: number;
  vegas_edge_pushes: number;
  vegas_edge_win_pct: number | null;
  clv: ClvSummary;
};

export type BacktestWeekSummary = BacktestSummaryStats & {
  season: number;
  week: number | string;
};

export async function fetchBacktestSeason(requestedSeason?: number) {
  const allGames = await fetchAllBacktestGames();

  const seasons = [...new Set(
    allGames
      .map(row => Number(row.season))
      .filter(Number.isFinite)
  )].sort((a, b) => b - a);
  const season = requestedSeason && seasons.includes(requestedSeason)
    ? requestedSeason
    : seasons[0] ?? null;

  const games = season
    ? allGames.filter(row => Number(row.season) === season)
    : [];
  const weeklyRows = buildWeeklyBacktestSummary(games, season);
  const seasonTotal = { season: season ?? 0, week: `${season ?? ''} TOTAL`, ...summarizeBacktestGames(games) };

  return {
    seasons,
    season,
    games,
    weeklyRows,
    seasonTotal,
    overall: summarizeBacktestGames(allGames)
  };
}

export async function fetchBacktestResultsSeason(requestedSeason?: number) {
  const data = await fetchBacktestSeason(requestedSeason);
  return {
    seasons: data.seasons,
    season: data.season,
    clv: data.seasonTotal.clv,
    games: data.games
      .slice()
      .sort((a, b) => Number(a.week) - Number(b.week) || String(a.away_team).localeCompare(String(b.away_team)))
  };
}

async function fetchAllBacktestGames() {
  const supabase = getPublicSupabase();
  const pageSize = 1000;
  const rows: Record<string, unknown>[] = [];

  for (let from = 0; ; from += pageSize) {
    const to = from + pageSize - 1;
    const { data, error } = await supabase
      .from('backtest_games')
      .select('*')
      .order('season', { ascending: false })
      .order('week', { ascending: true })
      .order('id', { ascending: true })
      .range(from, to);

    if (error) throw new Error(error.message);
    const page = data ?? [];
    rows.push(...page);

    if (page.length < pageSize) break;
  }

  return rows;
}

export function buildWeeklyBacktestSummary(rows: Record<string, unknown>[], season: number | null): BacktestWeekSummary[] {
  const groups = new Map<string, Record<string, unknown>[]>();
  for (const row of rows.slice().sort((a, b) => Number(a.week) - Number(b.week))) {
    const label = String(row.week_label || row.week || '');
    if (!label) continue;
    groups.set(label, [...(groups.get(label) || []), row]);
  }

  return [...groups.entries()].map(([week, weekRows]) => ({
    season: season ?? 0,
    week,
    ...summarizeBacktestGames(weekRows)
  }));
}

export function summarizeBacktestGames(rows: Record<string, unknown>[]): BacktestSummaryStats {
  const games = rows.length;
  const picksCorrect = rows.filter(row => isWin(row.pick_result)).length;
  const picksWrong = rows.filter(row => isLoss(row.pick_result)).length;
  const pickDenominator = picksCorrect + picksWrong;
  const errors = rows
    .map(row => Number(row.margin_error))
    .filter(Number.isFinite);
  const vegasWins = rows.filter(row => isWin(row.model_vegas_result)).length;
  const vegasLosses = rows.filter(row => isLoss(row.model_vegas_result)).length;
  const vegasPushes = rows.filter(row => String(row.model_vegas_result ?? '').toUpperCase() === 'PUSH').length;
  const vegasDecisions = vegasWins + vegasLosses;
  const vegasPlays = vegasDecisions + vegasPushes;
  const within3 = errors.filter(value => value <= 3).length;
  const within7 = errors.filter(value => value <= 7).length;
  const within10 = errors.filter(value => value <= 10).length;

  return {
    games,
    picks_correct: picksCorrect,
    picks_wrong: picksWrong,
    pick_pct: pickDenominator ? round2((picksCorrect / pickDenominator) * 100) : null,
    avg_margin_error: average(errors),
    median_margin_error: median(errors),
    within_3: within3,
    within_3_pct: games ? round2((within3 / games) * 100) : null,
    within_7: within7,
    within_7_pct: games ? round2((within7 / games) * 100) : null,
    within_10: within10,
    within_10_pct: games ? round2((within10 / games) * 100) : null,
    vegas_edge_plays: vegasPlays,
    vegas_edge_wins: vegasWins,
    vegas_edge_losses: vegasLosses,
    vegas_edge_pushes: vegasPushes,
    vegas_edge_win_pct: vegasDecisions ? round2((vegasWins / vegasDecisions) * 100) : null,
    clv: summarizeClv(rows)
  };
}

export async function fetchRatingsSeason(requestedSeason?: number) {
  const supabase = getPublicSupabase();
  const seasonResult = await supabase
    .from('ratings')
    .select('season')
    .order('season', { ascending: false })
    .limit(1000);

  if (seasonResult.error) throw new Error(seasonResult.error.message);

  const seasons = [...new Set(
    (seasonResult.data ?? [])
      .map(row => Number(row.season))
      .filter(Number.isFinite)
  )].sort((a, b) => b - a);
  const season = requestedSeason && seasons.includes(requestedSeason)
    ? requestedSeason
    : seasons[0];

  if (!season) {
    return {
      seasons,
      season: null,
      rows: [],
      votByTeam: {} as Record<string, Record<string, unknown>>,
      confByTeam: {} as Record<string, string>
    };
  }

  const [ratingsResult, teamsResult, votResult] = await Promise.all([
    supabase
      .from('ratings')
      .select('*')
      .eq('season', season)
      .order('composite', { ascending: false })
      .limit(1000),
    supabase.from('teams').select('school,conference').limit(500),
    supabase
      .from('coach_vot_ratings')
      .select('*')
      .eq('season', season)
      .limit(200)
  ]);

  if (ratingsResult.error) throw new Error(ratingsResult.error.message);
  if (teamsResult.error) throw new Error(teamsResult.error.message);

  const rows = ratingsResult.data ?? [];
  const fbsTeams = new Set((teamsResult.data ?? []).map(row => String(row.school)));
  const confByTeam: Record<string, string> = {};
  for (const t of teamsResult.data ?? []) {
    if (t.school && t.conference) confByTeam[String(t.school)] = String(t.conference);
  }
  const filteredRows = fbsTeams.size
    ? rows.filter(row => fbsTeams.has(String(row.team)))
    : rows;

  const votByTeam: Record<string, Record<string, unknown>> = {};
  for (const v of (votResult.data ?? [])) {
    votByTeam[String(v.team)] = v;
  }

  return { seasons, season, rows: filteredRows, votByTeam, confByTeam };
}

export async function fetchRatingTeam(requestedSeason: number | undefined, teamName: string) {
  const { seasons, season, rows, votByTeam, confByTeam } = await fetchRatingsSeason(requestedSeason);
  const decodedTeam = decodeURIComponent(teamName);
  const index = rows.findIndex(row => String(row.team) === decodedTeam);
  const [roster, unitPrior, sandboxPool] = season
    ? await Promise.all([
        fetchRosterForTeam(season, decodedTeam),
        fetchUnitPriorForTeam(season, decodedTeam),
        fetchSandboxCandidatePool(season)
      ])
    : [[], null, []];

  return {
    seasons,
    season,
    rank: index >= 0 ? index + 1 : null,
    row: index >= 0 ? rows[index] : null,
    conference: confByTeam[decodedTeam] ?? '',
    roster,
    coachVot: votByTeam[decodedTeam] ?? null,
    unitPrior,
    sandboxPool
  };
}

export async function fetchUnitPriorForTeam(season: number, team: string) {
  const supabase = getPublicSupabase();
  const { data } = await supabase
    .from('team_unit_priors')
    .select('*')
    .eq('season', season)
    .eq('team', team)
    .maybeSingle();
  return data ?? null;
}

export async function fetchSandboxCandidatePool(season: number) {
  const supabase = getPublicSupabase();
  const [portalRes, topPlayersRes] = await Promise.all([
    supabase
      .from('transfer_portal')
      .select('player_name,position,origin_team,destination_team,player_rating,stars')
      .eq('season', season)
      .not('player_rating', 'is', null)
      .order('player_rating', { ascending: false })
      .limit(300),
    supabase
      .from('player_ratings')
      .select('player_name,team,position,class_year,rating,is_transfer,prev_team')
      .eq('season', season)
      .eq('depth_rank', 1)
      .order('rating', { ascending: false })
      .limit(250)
  ]);

  const seen = new Set<string>();
  const out: Array<{
    player_name: string;
    position: string;
    team: string;
    rating: number;
    class_year: number | null;
    is_portal: boolean;
  }> = [];

  for (const p of portalRes.data ?? []) {
    const name = String(p.player_name ?? '');
    const pos = String(p.position ?? '').toUpperCase();
    const key = `${name.toLowerCase()}|${pos}`;
    if (!name || !pos || seen.has(key)) continue;
    seen.add(key);
    out.push({
      player_name: name,
      position: pos,
      team: String(p.destination_team || p.origin_team || 'Portal'),
      rating: Number(p.player_rating ?? 75),
      class_year: null,
      is_portal: true
    });
  }
  for (const p of topPlayersRes.data ?? []) {
    const name = String(p.player_name ?? '');
    const pos = String(p.position ?? '').toUpperCase();
    const key = `${name.toLowerCase()}|${pos}`;
    if (!name || !pos || seen.has(key)) continue;
    seen.add(key);
    out.push({
      player_name: name,
      position: pos,
      team: String(p.team ?? ''),
      rating: Number(p.rating ?? 75),
      class_year: p.class_year != null ? Number(p.class_year) : null,
      is_portal: false
    });
  }
  return out;
}

export async function fetchPredictorData() {
  const supabase = getPublicSupabase();
  const { data, error } = await supabase
    .from('ratings')
    .select('season,team,composite')
    .order('season', { ascending: false })
    .order('composite', { ascending: false })
    .limit(2000);

  if (error) throw new Error(error.message);

  const seasons = [...new Set(
    (data ?? [])
      .map(row => Number(row.season))
      .filter(Number.isFinite)
  )].sort((a, b) => b - a);
  const teamsBySeason = Object.fromEntries(
    seasons.map(season => [
      String(season),
      (data ?? [])
        .filter(row => Number(row.season) === season)
        .map(row => String(row.team))
    ])
  );

  return {
    seasons,
    selectedSeason: seasons[0] ?? null,
    teamsBySeason
  };
}

export async function fetchRosterForTeam(season: number, team: string) {
  const supabase = getPublicSupabase();
  const v2 = await supabase
    .from('player_ratings')
    .select('player_name,position,sub_position,rating,preseason_rating,class_year,weighted_vol,is_transfer,prev_team,depth_rank,is_starter,conference,est_snaps_pg,games_played,injury_limited,updated_through_week')
    .eq('season', season)
    .eq('team', team)
    .order('depth_rank', { ascending: true })
    .order('rating', { ascending: false })
    .limit(200);

  if (!v2.error && v2.data && v2.data.length) {
    return v2.data.map(r => ({ ...r, source: 'v4-weekly' }));
  }
  return [];
}

export async function fetchPlayersSeason(requestedSeason?: number) {
  const supabase = getPublicSupabase();
  const availableSeasons = [2026, 2025, 2024, 2023, 2022];
  const season = requestedSeason && availableSeasons.includes(requestedSeason) ? requestedSeason : 2026;

  const pageSize = 1000;
  const rows: Record<string, unknown>[] = [];
  for (let from = 0; from < 10000; from += pageSize) {
    const { data, error } = await supabase
      .from('player_ratings')
      .select('season,team,player_name,position,sub_position,class_year,rating,preseason_rating,weighted_vol,is_transfer,prev_team,depth_rank,is_starter,conference,est_snaps_pg,games_played,injury_limited')
      .eq('season', season)
      .order('rating', { ascending: false })
      .order('id', { ascending: true })
      .range(from, from + pageSize - 1);
    if (error) throw new Error(error.message);
    const page = data ?? [];
    rows.push(...page);
    if (page.length < pageSize) break;
  }

  return { seasons: availableSeasons, season, rows };
}

export async function fetchCoachesSeason(requestedSeason?: number) {
  const supabase = getPublicSupabase();
  const availableSeasons = [2026, 2025, 2024, 2023, 2022];
  const season = requestedSeason && availableSeasons.includes(requestedSeason) ? requestedSeason : 2026;

  const [votRes, teamsRes] = await Promise.all([
    supabase
      .from('coach_vot_ratings')
      .select('*')
      .eq('season', season)
      .order('hc_net_vot', { ascending: false })
      .limit(200),
    supabase.from('teams').select('school,conference').limit(500)
  ]);

  if (votRes.error) throw new Error(votRes.error.message);
  if (teamsRes.error) throw new Error(teamsRes.error.message);

  const confByTeam: Record<string, string> = {};
  for (const t of teamsRes.data ?? []) {
    if (t.school && t.conference) confByTeam[String(t.school)] = String(t.conference);
  }

  return {
    seasons: availableSeasons,
    season,
    rows: (votRes.data ?? []).map(r => ({
      ...r,
      conference: confByTeam[String(r.team ?? '')] ?? ''
    }))
  };
}

export async function fetchPortalSeason(requestedSeason?: number) {
  const supabase = getPublicSupabase();
  const availableSeasons = [2026, 2027];
  const season = requestedSeason && availableSeasons.includes(requestedSeason) ? requestedSeason : 2026;

  const pageSize = 1000;
  const rows: Record<string, unknown>[] = [];
  const teamsPromise = supabase.from('teams').select('school,conference').limit(500);

  for (let from = 0; from < 10000; from += pageSize) {
    const { data, error } = await supabase
      .from('transfer_portal')
      .select('id,season,player_name,position,origin_team,destination_team,stars,rating,eligibility,transfer_date,player_rating')
      .eq('season', season)
      .order('player_rating', { ascending: false, nullsFirst: false })
      .order('id', { ascending: true })
      .range(from, from + pageSize - 1);
    if (error) throw new Error(error.message);
    const page = data ?? [];
    rows.push(...page);
    if (page.length < pageSize) break;
  }

  const teamsRes = await teamsPromise;
  const fbsTeams = new Set<string>((teamsRes.data ?? []).map(t => String(t.school)));
  const confByTeam: Record<string, string> = {};
  for (const t of teamsRes.data ?? []) {
    if (t.school && t.conference) confByTeam[String(t.school)] = String(t.conference);
  }

  return {
    seasons: availableSeasons,
    season,
    rows,
    fbsTeams: [...fbsTeams],
    confByTeam
  };
}

export async function fetchSimulatorData(requestedSeason?: number) {
  const supabase = getPublicSupabase();
  const availableSeasons = [2026, 2025, 2024, 2023, 2022];
  const season = requestedSeason && availableSeasons.includes(requestedSeason) ? requestedSeason : 2026;

  const [ratingsRes, unitRes, votRes, rpRes, teamsRes, gamesRes] = await Promise.all([
    supabase.from('ratings').select('*').eq('season', season).order('composite', { ascending: false }).limit(200),
    supabase.from('team_unit_priors').select('*').eq('season', season).limit(200),
    supabase.from('coach_vot_ratings').select('*').eq('season', season).limit(200),
    supabase.from('returning_production').select('*').eq('season', season).limit(200),
    supabase.from('teams').select('school,conference').limit(500),
    supabase
      .from('games')
      .select('week,model_week,season_type,home_team,away_team,neutral_site,completed,home_points,away_points')
      .eq('season', season)
      .limit(2000)
  ]);

  if (ratingsRes.error) throw new Error(ratingsRes.error.message);
  if (gamesRes.error) throw new Error(gamesRes.error.message);

  const unitMap = new Map((unitRes.data ?? []).map(r => [String(r.team), r]));
  const votMap = new Map((votRes.data ?? []).map(r => [String(r.team), r]));
  const rpMap = new Map((rpRes.data ?? []).map(r => [String(r.team), r]));
  const confMap = new Map((teamsRes.data ?? []).map(r => [String(r.school), String(r.conference ?? '')]));

  const teams: SimTeam[] = (ratingsRes.data ?? [])
    .filter(r => confMap.has(String(r.team)))
    .map(r => {
      const team = String(r.team);
      const u = unitMap.get(team);
      const v = votMap.get(team);
      const rp = rpMap.get(team);
      return {
        team,
        conference: confMap.get(team) ?? '',
        composite: fromDisplayToModelTeamRating(Number(r.composite ?? 75), 'composite'),
        offRating: fromDisplayToModelTeamRating(Number(r.off_rating ?? 75), 'offDef'),
        defRating: fromDisplayToModelTeamRating(Number(r.def_rating ?? 75), 'offDef'),
        passOff: fromDisplayToModelTeamRating(Number(r.pass_off_rating ?? 75), 'sub'),
        passDef: fromDisplayToModelTeamRating(Number(r.pass_def_rating ?? 75), 'sub'),
        rushOff: fromDisplayToModelTeamRating(Number(r.rush_off_rating ?? 75), 'sub'),
        rushDef: fromDisplayToModelTeamRating(Number(r.rush_def_rating ?? 75), 'sub'),
        passRate: Number(r.pass_rate ?? 0.5),
        unitPassOff: Number(u?.pass_off_unit ?? 75),
        unitRushOff: Number(u?.rush_off_unit ?? 75),
        unitPassDef: Number(u?.pass_def_unit ?? 75),
        unitRushDef: Number(u?.rush_def_unit ?? 75),
        unitComposite: Number(u?.composite_unit ?? 75),
        qb: Number(u?.qb ?? r.qb_rating ?? 75),
        ol: Number(u?.ol ?? r.ol_rating ?? 75),
        dl: Number(u?.dl ?? r.dl_rating ?? 75),
        wr: Number(u?.wr ?? r.wr_rating ?? 75),
        cb: Number(u?.cb ?? r.cb_rating ?? 75),
        lb: Number(u?.lb ?? r.lb_rating ?? 75),
        offRet: Number(rp?.percent_ppa ?? rp?.off_ret ?? 0.5),
        defRet: Number(rp?.def_ret ?? 0.5),
        hcNetVot: Number(v?.hc_net_vot ?? 0),
        offCoachVot: Number(v?.off_coach_vot ?? 0),
        defCoachVot: Number(v?.def_coach_vot ?? 0)
      };
    });

  const games: SimGame[] = (gamesRes.data ?? []).map(g => ({
    week: Number(g.model_week ?? g.week ?? 1),
    homeTeam: String(g.home_team ?? ''),
    awayTeam: String(g.away_team ?? ''),
    neutralSite: Boolean(g.neutral_site),
    completed: Boolean(g.completed),
    homePoints: g.home_points != null ? Number(g.home_points) : null,
    awayPoints: g.away_points != null ? Number(g.away_points) : null,
    seasonType: String(g.season_type ?? 'regular')
  }));

  return { seasons: availableSeasons, season, teams, games };
}

function isWin(value: unknown) {
  return ['WIN', 'CORRECT', 'W'].includes(String(value ?? '').toUpperCase());
}

function isLoss(value: unknown) {
  return ['LOSS', 'WRONG', 'INCORRECT', 'L'].includes(String(value ?? '').toUpperCase());
}

function average(values: number[]) {
  if (!values.length) return null;
  return round2(values.reduce((sum, value) => sum + value, 0) / values.length);
}

function median(values: number[]) {
  if (!values.length) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const value = sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
  return round2(value);
}

function round2(value: number) {
  return Math.round(value * 100) / 100;
}

export async function fetchFormulaData() {
  const supabase = getPublicSupabase();
  const [activeConfig, recentConfigs, optimizer] = await Promise.all([
    supabase
      .from('model_configs')
      .select('*')
      .eq('is_active', true)
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
    supabase
      .from('model_configs')
      .select('*')
      .order('updated_at', { ascending: false })
      .limit(25),
    supabase
      .from('weight_optimizer')
      .select('*')
      .order('rank', { ascending: true })
      .limit(5)
  ]);

  for (const result of [activeConfig, recentConfigs, optimizer]) {
    if (result.error) throw new Error(result.error.message);
  }

  return {
    activeConfig: activeConfig.data,
    recentConfigs: recentConfigs.data ?? [],
    optimizer: optimizer.data ?? []
  };
}
