import fs from 'node:fs';
import path from 'node:path';
import { calculateTeamRatings, type RawTeamGameStat } from '../lib/model/ratings';
import { fitWeightedRidge, type RidgeObservation } from '../lib/model/ridge';
import {
  computeCoachSeasonResiduals,
  buildCombinedUnitCoachVot,
  isServiceAcademy,
  type CoachStaffAssignment,
  type CoachSeasonResidual,
  type TeamSeasonPerformance
} from '../lib/model/coach-vot';
import {
  buildPlayerEngineRatings,
  type PlayerEngineSeasonContext,
  type PlayerEngineResult
} from '../lib/model/player-engine';
import { predictGame, calculateMatchupAdvantages } from '../lib/model/predict';
import { normalizeRate } from '../lib/model/math';
import type { Rating } from '../lib/model/types';

const REPO = process.cwd();
const CFBD_DIR = path.join(REPO, '.cache', 'cfbd');
const P3_DIR = path.join(CFBD_DIR, 'phase3');
const WIKI_PATH = path.join(REPO, '.cache', 'wiki', 'coordinators_2019_2026.json');
const ML_DIR = path.join(REPO, '.cache', 'ml');
const SNAP_PATH = '/Users/rembot/.gemini/antigravity/brain/b23ac987-9d1e-43a0-81c1-5de33dbb49a1/scratch/phase2a_snapshot.json';
const GAME_DATES_PATH = path.join(ML_DIR, 'game_dates_2022_2026.json');

const BEST_LAMBDA = 2.0;
const W_HC_OFF = 0.3;
const W_HC_DEF = 0.3;
const VOT_K = 2.0;

const numOrNull = (v: unknown) =>
  v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v);
const mean = (arr: number[]) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
const std = (arr: number[]) => {
  if (arr.length < 2) return 1;
  const m = mean(arr);
  return Math.sqrt(arr.reduce((s, v) => s + (v - m) ** 2, 0) / arr.length) || 1;
};
const zScore = (arr: number[]) => {
  const m = mean(arr);
  const s = std(arr);
  return arr.map((v) => (v - m) / s);
};
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const round4 = (n: number) => Math.round(n * 10000) / 10000;
const readJson = (p: string) => JSON.parse(fs.readFileSync(p, 'utf8'));
const readP3 = (f: string) => readJson(path.join(P3_DIR, f));

function parseCfbdHcMap(season: number, fbsSet: Set<string>) {
  const coaches: any[] = readJson(path.join(CFBD_DIR, `coaches-${season}.json`));
  const byTeam = new Map<string, { name: string; games: number }>();
  for (const c of coaches) {
    const fullName = `${String(c.firstName || '').trim()} ${String(c.lastName || '').trim()}`.trim();
    if (!fullName) continue;
    for (const s of (c.seasons || [])) {
      const yr = Number(s.year ?? s.season);
      const school = String(s.school || '').trim();
      if (yr !== season || !school || !fbsSet.has(school)) continue;
      const games = Number(s.games ?? ((Number(s.wins) || 0) + (Number(s.losses) || 0) + (Number(s.ties) || 0))) || 0;
      const prev = byTeam.get(school);
      if (!prev || games > prev.games) byTeam.set(school, { name: fullName, games });
    }
  }
  return byTeam;
}

function parseTalentMap(season: number): Map<string, number> {
  const rows: any[] = readJson(path.join(CFBD_DIR, `talent-${season}.json`));
  const map = new Map<string, number>();
  for (const r of rows) {
    const t = String(r.team ?? r.school ?? '').trim();
    const v = numOrNull(r.talent);
    if (t && v !== null) map.set(t, v);
  }
  return map;
}

function buildSeasonContext(season: number, allStats: RawTeamGameStat[], fbsSet: Set<string>) {
  const sStats = allStats.filter((r) => r.season === season && fbsSet.has(r.team) && fbsSet.has(r.opponent));
  const counts = new Map<string, number>();
  const oppsByTeam = new Map<string, string[]>();
  const obsPpa: RidgeObservation[] = [];
  const obsSuc: RidgeObservation[] = [];
  const obsPpd: RidgeObservation[] = [];
  const obsRush: RidgeObservation[] = [];
  const obsPass: RidgeObservation[] = [];
  const seen = new Set<string>();

  for (const row of sStats) {
    const key = row.cfbd_game_id != null
      ? `${row.cfbd_game_id}|${row.team}|${row.opponent}`
      : `${row.season}|${row.week}|${row.team}|${row.opponent}`;
    if (seen.has(key)) continue;
    seen.add(key);
    counts.set(row.team, (counts.get(row.team) || 0) + 1);
    if (!oppsByTeam.has(row.team)) oppsByTeam.set(row.team, []);
    oppsByTeam.get(row.team)!.push(row.opponent);
    const site = row.neutral_site ? 0 : row.is_home === true ? 1 : row.is_home === false ? -1 : 0;
    const ppa = numOrNull(row.ppa_off); if (ppa !== null) obsPpa.push({ offTeam: row.team, defTeam: row.opponent, value: ppa, weight: 1, siteIndicator: site });
    const suc = numOrNull(row.success_off); if (suc !== null) obsSuc.push({ offTeam: row.team, defTeam: row.opponent, value: suc, weight: 1, siteIndicator: site });
    const ppd = numOrNull(row.pts_per_drive_off); if (ppd !== null) obsPpd.push({ offTeam: row.team, defTeam: row.opponent, value: ppd, weight: 1, siteIndicator: site });
    const rush = numOrNull(row.rush_ppa_off); if (rush !== null) obsRush.push({ offTeam: row.team, defTeam: row.opponent, value: rush, weight: 1, siteIndicator: site });
    const pass = numOrNull(row.pass_ppa_off); if (pass !== null) obsPass.push({ offTeam: row.team, defTeam: row.opponent, value: pass, weight: 1, siteIndicator: site });
  }

  const teams = [...counts.keys()].sort();
  const fPpa = fitWeightedRidge(teams, obsPpa, BEST_LAMBDA);
  const fSuc = fitWeightedRidge(teams, obsSuc, BEST_LAMBDA);
  const fPpd = fitWeightedRidge(teams, obsPpd, BEST_LAMBDA);
  const fRush = fitWeightedRidge(teams, obsRush, BEST_LAMBDA);
  const fPass = fitWeightedRidge(teams, obsPass, BEST_LAMBDA);

  const zPpaO = zScore(teams.map((t) => fPpa.off[t]));
  const zPpaD = zScore(teams.map((t) => fPpa.def[t])).map((z) => -z);
  const zSucO = zScore(teams.map((t) => fSuc.off[t]));
  const zSucD = zScore(teams.map((t) => fSuc.def[t])).map((z) => -z);
  const zPpdO = zScore(teams.map((t) => fPpd.off[t]));
  const zPpdD = zScore(teams.map((t) => fPpd.def[t])).map((z) => -z);
  const zRushO = zScore(teams.map((t) => fRush.off[t]));
  const zRushD = zScore(teams.map((t) => fRush.def[t])).map((z) => -z);
  const zPassO = zScore(teams.map((t) => fPass.off[t]));
  const zPassD = zScore(teams.map((t) => fPass.def[t])).map((z) => -z);

  const ridgeOffZ: Record<string, number> = {};
  const ridgeDefZ: Record<string, number> = {};
  const ridgeRushOffZ: Record<string, number> = {};
  const ridgeRushDefZ: Record<string, number> = {};
  const ridgePassOffZ: Record<string, number> = {};
  const ridgePassDefZ: Record<string, number> = {};
  teams.forEach((t, i) => {
    ridgeOffZ[t] = 0.5 * zPpaO[i] + 0.3 * zSucO[i] + 0.2 * zPpdO[i];
    ridgeDefZ[t] = 0.5 * zPpaD[i] + 0.3 * zSucD[i] + 0.2 * zPpdD[i];
    ridgeRushOffZ[t] = zRushO[i];
    ridgeRushDefZ[t] = zRushD[i];
    ridgePassOffZ[t] = zPassO[i];
    ridgePassDefZ[t] = zPassD[i];
  });

  const avgOppDefZ: Record<string, number> = {};
  const avgOppPassDefZ: Record<string, number> = {};
  const avgOppOffZ: Record<string, number> = {};
  const avgOppPassOffZ: Record<string, number> = {};
  for (const t of teams) {
    const opps = oppsByTeam.get(t) || [];
    avgOppDefZ[t] = opps.length ? mean(opps.map((o) => ridgeDefZ[o] ?? 0)) : 0;
    avgOppPassDefZ[t] = opps.length ? mean(opps.map((o) => ridgePassDefZ[o] ?? 0)) : 0;
    avgOppOffZ[t] = opps.length ? mean(opps.map((o) => ridgeOffZ[o] ?? 0)) : 0;
    avgOppPassOffZ[t] = opps.length ? mean(opps.map((o) => ridgePassOffZ[o] ?? 0)) : 0;
  }

  const advByTeam = new Map<string, any>();
  const advPath = path.join(P3_DIR, `adv-season-${season}.json`);
  if (fs.existsSync(advPath)) {
    for (const r of readP3(`adv-season-${season}.json`)) advByTeam.set(r.team, r);
  }
  const talentByTeam = fs.existsSync(path.join(CFBD_DIR, `talent-${season}.json`)) ? parseTalentMap(season) : undefined;
  return {
    context: {
      season, ridgeOffZ, ridgeDefZ, ridgeRushOffZ, ridgeRushDefZ, ridgePassOffZ, ridgePassDefZ,
      avgOppDefZ, avgOppPassDefZ, avgOppOffZ, avgOppPassOffZ, advByTeam, talentByTeam, gamesByTeam: counts
    } as PlayerEngineSeasonContext,
    gameCounts: counts
  };
}

function csvEscape(v: unknown): string {
  if (v === null || v === undefined) return '';
  const s = String(v);
  return s.includes(',') || s.includes('"') || s.includes('\n') ? `"${s.replace(/"/g, '""')}"` : s;
}

async function main() {
  fs.mkdirSync(ML_DIR, { recursive: true });
  const snap = readJson(SNAP_PATH);
  const wikiRecords: any[] = readJson(WIKI_PATH);
  const cfg = snap.cfg;
  const fbsSet = new Set<string>(snap.fbsTeams);
  const weights = {
    pass: Number(cfg.pass_weight),
    rush: Number(cfg.rush_weight),
    overall: Number(cfg.overall_weight),
    composite: Number(cfg.composite_weight)
  };
  const calibration = {
    pointsPerRating: Number(cfg.points_per_rating),
    homeField: Number(cfg.home_field),
    marginShrink: Number(cfg.margin_shrink),
    maxMargin: Number(cfg.max_margin)
  };

  // Optional real game start_dates from read-only Supabase pull
  const startDateById = new Map<string, number>();
  if (fs.existsSync(GAME_DATES_PATH)) {
    const rawDates: Record<string, string> = readJson(GAME_DATES_PATH);
    for (const [gid, iso] of Object.entries(rawDates)) {
      const ms = Date.parse(iso);
      if (Number.isFinite(ms)) startDateById.set(String(gid), ms);
    }
    console.log(`Loaded ${startDateById.size} real game start_dates from ${path.basename(GAME_DATES_PATH)}.`);
  } else {
    console.log('Warning: game_dates_2022_2026.json not found — rest_days will fall back to week-diff * 7.');
  }

  // Vegas lines (strictly evaluation-only — never passed into model features!)
  const vegasLines: Record<string, number> = { ...snap.vegasLines };
  const gameMw26 = new Map<string, number>();
  for (const g of snap.games) {
    if (Number(g.season) === 2026) {
      gameMw26.set(`${g.season_type}|${g.week}|${g.home_team}|${g.away_team}`.toLowerCase(), Number(g.model_week ?? g.week));
    }
  }
  for (const l of readP3('lines-2026.json')) {
    const mw = gameMw26.get(`${l.season_type}|${l.week}|${l.home_team}|${l.away_team}`.toLowerCase());
    if (mw !== undefined) vegasLines[`2026|${mw}|${l.home_team}|${l.away_team}`] = Number(l.spread);
  }

  const neutralByGameId = new Map<string, boolean>();
  for (const g of snap.games) if (g.cfbd_game_id != null) neutralByGameId.set(String(g.cfbd_game_id), Boolean(g.neutral_site));

  const backfillStats: RawTeamGameStat[] = [];
  for (const s of [2019, 2020, 2021]) {
    for (const r of readJson(path.join(CFBD_DIR, `team-game-stats-${s}.json`))) {
      backfillStats.push({
        season: Number(r.season), week: Number(r.model_week ?? r.week), team: String(r.team), opponent: String(r.opponent),
        cfbd_game_id: r.cfbd_game_id, is_home: r.is_home, neutral_site: Boolean(r.neutral_site),
        ppa_off: numOrNull(r.ppa_off), ppa_def: numOrNull(r.ppa_def), success_off: numOrNull(r.success_off), success_def: numOrNull(r.success_def),
        pts_per_drive_off: numOrNull(r.pts_per_drive_off), pts_per_drive_def: numOrNull(r.pts_per_drive_def),
        rush_ppa_off: numOrNull(r.rush_ppa_off), rush_ppa_def: numOrNull(r.rush_ppa_def),
        pass_ppa_off: numOrNull(r.pass_ppa_off), pass_ppa_def: numOrNull(r.pass_ppa_def),
        rush_rate_off: numOrNull(r.rush_rate_off), pass_rate_off: numOrNull(r.pass_rate_off)
      });
    }
  }
  const sbStats: RawTeamGameStat[] = snap.stats.map((r: any) => ({
    season: Number(r.season), week: Number(r.model_week ?? r.week), team: String(r.team), opponent: String(r.opponent),
    cfbd_game_id: r.cfbd_game_id, is_home: r.is_home,
    neutral_site: r.cfbd_game_id != null ? (neutralByGameId.get(String(r.cfbd_game_id)) ?? false) : false,
    ppa_off: numOrNull(r.ppa_off), ppa_def: numOrNull(r.ppa_def), success_off: numOrNull(r.success_off), success_def: numOrNull(r.success_def),
    pts_per_drive_off: numOrNull(r.pts_per_drive_off), pts_per_drive_def: numOrNull(r.pts_per_drive_def),
    rush_ppa_off: numOrNull(r.rush_ppa_off), rush_ppa_def: numOrNull(r.rush_ppa_def),
    pass_ppa_off: numOrNull(r.pass_ppa_off), pass_ppa_def: numOrNull(r.pass_ppa_def),
    rush_rate_off: numOrNull(r.rush_rate_off), pass_rate_off: numOrNull(r.pass_rate_off)
  }));
  const allStats = [...backfillStats, ...sbStats];

  // Phase 2B coaching VOT (strictly [S-4, S-1])
  const wikiByST = new Map<string, any>();
  for (const r of wikiRecords) wikiByST.set(`${r.season}|${r.team}`, r);
  const assignmentsBySeason = new Map<number, CoachStaffAssignment[]>();
  for (const s of [2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026]) {
    const cfbdHcs = parseCfbdHcMap(s, fbsSet);
    assignmentsBySeason.set(s, [...cfbdHcs.entries()].map(([team, info]) => {
      const w = wikiByST.get(`${s}|${team}`);
      return { season: s, team, hcName: info.name, ocNames: w?.ocNames || [], dcNames: w?.dcNames || [], ocIds: w?.ocIds || [], dcIds: w?.dcIds || [] };
    }));
  }

  const seasonContexts: Record<number, PlayerEngineSeasonContext> = {};
  const allResiduals: CoachSeasonResidual[] = [];
  for (const s of [2019, 2020, 2021, 2022, 2023, 2024, 2025]) {
    const { context, gameCounts } = buildSeasonContext(s, allStats, fbsSet);
    seasonContexts[s] = context;
    const talentMap = parseTalentMap(s);
    const perfs: TeamSeasonPerformance[] = Object.keys(context.ridgeOffZ).map((team) => ({
      season: s, team, ridgeOffZ: context.ridgeOffZ[team], ridgeDefZ: context.ridgeDefZ[team],
      games: gameCounts.get(team) || 0, talent: talentMap.get(team) ?? null
    }));
    allResiduals.push(...computeCoachSeasonResiduals(s, perfs, assignmentsBySeason.get(s) || [], { includeCoordinators: true }).residuals);
  }

  const votBySeason = new Map<number, Record<string, any>>();
  for (const s of [2022, 2023, 2024, 2025, 2026]) {
    votBySeason.set(s, buildCombinedUnitCoachVot(s, assignmentsBySeason.get(s) || [], allResiduals, W_HC_OFF, W_HC_DEF, {
      lookbackSeasons: 4, recencyDecay: 0.7, covid2020Weight: 0.5, shrinkageGames: 24
    }).combined);
  }

  // Phase 3 v3.6 Pure Custom Player & Unit Engine (zero On3, strictly <= S-1)
  const allRecruits = [2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026].flatMap((y) => readP3(`recruiting-${y}.json`));
  const allPpa = [2021, 2022, 2023, 2024, 2025].flatMap((y) => readP3(`player-ppa-${y}.json`));
  const allUsage = [2021, 2022, 2023, 2024, 2025].flatMap((y) => readP3(`player-usage-${y}.json`));
  const allPass = [2021, 2022, 2023, 2024, 2025].flatMap((y) => readP3(`player-passing-${y}.json`));
  const allRush = [2021, 2022, 2023, 2024, 2025].flatMap((y) => readP3(`player-rushing-${y}.json`));
  const allRec = [2021, 2022, 2023, 2024, 2025].flatMap((y) => readP3(`player-receiving-${y}.json`));
  const allDef = [2021, 2022, 2023, 2024, 2025].flatMap((y) => readP3(`player-def-full-${y}.json`));
  const allTeamStats = [2021, 2022, 2023, 2024, 2025].flatMap((y) => readP3(`team-season-stats-${y}.json`));
  const rostersBySeason: Record<number, any[]> = {};
  for (const y of [2021, 2022, 2023, 2024, 2025, 2026]) rostersBySeason[y] = readP3(`roster-${y}.json`);
  const confBySeason: Record<number, any[]> = {};
  for (const y of [2021, 2022, 2023, 2024, 2025, 2026]) confBySeason[y] = readP3(`teams-conf-${y}.json`);

  const engBySeason = new Map<number, PlayerEngineResult>();
  const offRetBySeason = new Map<number, Record<string, number>>();
  const defRetBySeason = new Map<number, Record<string, number>>();

  for (const s of [2022, 2023, 2024, 2025, 2026]) {
    const retRows = readP3(`returning-${s}.json`);
    engBySeason.set(s, buildPlayerEngineRatings({
      targetSeason: s,
      roster: rostersBySeason[s],
      priorRosters: rostersBySeason,
      recruits: allRecruits,
      priorPpa: allPpa,
      priorUsage: allUsage,
      priorPassing: allPass,
      priorRushing: allRush,
      priorReceiving: allRec,
      priorDefStats: allDef,
      teamSeasonStats: allTeamStats,
      teamConferences: confBySeason,
      seasonContexts,
      returningProd: retRows
    }));

    const offMap: Record<string, number> = {};
    for (const rp of retRows) {
      if (rp.team && rp.percent_ppa != null && Number.isFinite(Number(rp.percent_ppa))) {
        offMap[rp.team] = clamp(Number(rp.percent_ppa), 0, 1);
      }
    }
    offRetBySeason.set(s, offMap);

    // Defensive returning activity share from S-1 player-def-full -> S roster
    const prevDef = readP3(`player-def-full-${s - 1}.json`);
    const prevTotByTeam = new Map<string, number>();
    const prevById = new Map<string, number>();
    for (const d of prevDef) {
      const v = (d.tot || 0) + 2 * (d.tfl || 0) + 2 * (d.sacks || 0) + 2 * (d.pd || 0);
      prevTotByTeam.set(d.team, (prevTotByTeam.get(d.team) || 0) + v);
      if (d.cfbd_id) prevById.set(String(d.cfbd_id), v);
    }
    const retDefNum = new Map<string, number>();
    for (const p of rostersBySeason[s]) {
      if (p.cfbd_id && prevById.has(String(p.cfbd_id))) {
        retDefNum.set(p.team, (retDefNum.get(p.team) || 0) + prevById.get(String(p.cfbd_id))!);
      }
    }
    const defMap: Record<string, number> = {};
    for (const [t, den] of prevTotByTeam.entries()) {
      defMap[t] = den > 0 ? clamp((retDefNum.get(t) || 0) / den, 0, 1) : 0.5;
    }
    defRetBySeason.set(s, defMap);
  }

  // Export feature rows strictly point-in-time across 2022–2026
  const outputRows: Record<string, any>[] = [];

  for (const season of [2022, 2023, 2024, 2025, 2026]) {
    console.log(`Exporting season ${season}...`);
    const sStats = sbStats.filter((r) => r.season <= season);
    const eng = engBySeason.get(season)!;
    const votMap = votBySeason.get(season)!;
    const offRetMap = offRetBySeason.get(season)!;
    const defRetMap = defRetBySeason.get(season)!;

    // Track chronological games played & last game timestamp per team inside this season ONLY
    const seasonGamesAll = snap.games
      .filter((g: any) => Number(g.season) === season)
      .map((g: any) => ({
        ...g,
        mw: Number(g.model_week ?? g.week),
        ts: g.cfbd_game_id != null ? (startDateById.get(String(g.cfbd_game_id)) ?? null) : null
      }))
      .sort((a: any, b: any) => {
        if (a.mw !== b.mw) return a.mw - b.mw;
        if (a.ts != null && b.ts != null) return a.ts - b.ts;
        return Number(a.id) - Number(b.id);
      });

    const weeks = [...new Set(sStats.filter((r) => r.season === season).map((r) => r.week))]
      .filter(Number.isFinite)
      .sort((a, b) => a - b);

    const rMaps = new Map<number, Map<string, Rating>>();
    for (const wk of weeks) {
      const avail = sStats.filter((r) => r.season < season || (r.season === season && r.week < wk));
      const ratings = calculateTeamRatings(avail, {}, {
        season,
        recencyWeight: Number(cfg.rating_recency_weight),
        iterations: 20,
        talentWeight: Number(cfg.rating_talent_weight),
        requireTalent: false,
        rosterPlayers: [],
        historicalPositionTalentWeight: 0.30,
        preseasonPositionTalentWeight: 0.70,
        talentRampWeeks: 6,
        ratingEvaluationWeek: wk,
        coachInfluence: { offenseBoost: 0, defenseBoost: 0, developmentBoost: 0 },
        coaches: [],
        useRidge: true,
        ridgeLambda: BEST_LAMBDA,
        coachVot: votMap,
        coachVotScale: { offScale: VOT_K, defScale: VOT_K, netScale: VOT_K },
        positionRatingsOverride: eng.ratingsByTeam,
        unitTalentOverride: eng.unitRatingsByTeam
      });
      if (ratings.length) rMaps.set(wk, new Map(ratings.map((rt) => [rt.team, rt])));
    }

    // Track per-team games played & last played date strictly BEFORE current week
    const gamesPlayed = new Map<string, number>();
    const lastGameTs = new Map<string, number>();
    const lastGameWk = new Map<string, number>();
    const seenGame = new Set<string>();

    for (const wk of weeks) {
      const weekGames = seasonGamesAll.filter((g: any) => g.mw === wk);
      const rm = rMaps.get(wk);

      for (const g of weekGames) {
        const homeTeam = String(g.home_team);
        const awayTeam = String(g.away_team);
        if (!fbsSet.has(homeTeam) || !fbsSet.has(awayTeam)) continue;
        const key = `${season}|${wk}|${homeTeam}|${awayTeam}`;
        if (seenGame.has(key)) continue;
        seenGame.add(key);

        const home = rm?.get(homeTeam);
        const away = rm?.get(awayTeam);
        if (!home || !away) continue;

        const neutralSite = Boolean(g.neutral_site);
        const pred = predictGame(home, away, weights, calibration, { neutralSite });
        const adv = calculateMatchupAdvantages(home, away);

        const hU = eng.unitRatingsByTeam[homeTeam];
        const aU = eng.unitRatingsByTeam[awayTeam];
        const hP = eng.ratingsByTeam[homeTeam];
        const aP = eng.ratingsByTeam[awayTeam];
        const hV = votMap[homeTeam];
        const aV = votMap[awayTeam];

        const unitPassOffDiff = (hU?.passOff ?? 75) - (aU?.passOff ?? 75);
        const unitRushOffDiff = (hU?.rushOff ?? 75) - (aU?.rushOff ?? 75);
        const unitPassDefDiff = (hU?.passDef ?? 75) - (aU?.passDef ?? 75);
        const unitRushDefDiff = (hU?.rushDef ?? 75) - (aU?.rushDef ?? 75);
        const hUnitComp = hU ? ((hU.passOff + hU.rushOff) / 2 + (hU.passDef + hU.rushDef) / 2) / 2 : 75;
        const aUnitComp = aU ? ((aU.passOff + aU.rushOff) / 2 + (aU.passDef + aU.rushDef) / 2) / 2 : 75;
        const unitCompositeDiff = hUnitComp - aUnitComp;

        const hGP = gamesPlayed.get(homeTeam) || 0;
        const aGP = gamesPlayed.get(awayTeam) || 0;
        const seasonProgress = Math.min(wk, 12) / 12;

        // Rest-day advantage strictly from prior games in same season; 0 for Week 1 or first game
        let hRest = 7;
        let aRest = 7;
        if (wk > 1) {
          if (g.ts != null && lastGameTs.has(homeTeam)) {
            hRest = Math.round((g.ts - lastGameTs.get(homeTeam)!) / 86400000);
          } else if (lastGameWk.has(homeTeam)) {
            hRest = (wk - lastGameWk.get(homeTeam)!) * 7;
          }
          if (g.ts != null && lastGameTs.has(awayTeam)) {
            aRest = Math.round((g.ts - lastGameTs.get(awayTeam)!) / 86400000);
          } else if (lastGameWk.has(awayTeam)) {
            aRest = (wk - lastGameWk.get(awayTeam)!) * 7;
          }
        }
        const restDaysDiff = wk <= 1 ? 0 : clamp(hRest - aRest, -10, 10);

        const actualMargin = Number(g.home_points) - Number(g.away_points);
        const compositeDiff = home.composite - away.composite;

        outputRows.push({
          // Metadata / identifiers (excluded from model X)
          season,
          week: wk,
          cfbd_game_id: g.cfbd_game_id ?? null,
          home_team: homeTeam,
          away_team: awayTeam,
          // Evaluation-only targets & benchmarks (NEVER input features!)
          actual_home_margin: actualMargin,
          actual_home_win: actualMargin > 0 ? 1 : 0,
          vegas_home_spread: vegasLines[key] ?? null,
          v36_pred_home_margin: pred.modelHomeMargin,
          v36_pred_home_spread: pred.modelSpreadLine,
          // In-season + blended Ridge efficiency diffs (Home - Away)
          composite_diff: round4(compositeDiff),
          off_diff: round4(home.offRating - away.offRating),
          def_diff: round4(home.defRating - away.defRating),
          pass_off_diff: round4(home.passOff - away.passOff),
          pass_def_diff: round4(home.passDef - away.passDef),
          rush_off_diff: round4(home.rushOff - away.rushOff),
          rush_def_diff: round4(home.rushDef - away.rushDef),
          pass_adv: round4(adv.passAdv),
          rush_adv: round4(adv.rushAdv),
          overall_adv: round4(adv.overallAdv),
          // Pure v3.6 preseason player & unit diffs (Home - Away)
          unit_pass_off_diff: round4(unitPassOffDiff),
          unit_rush_off_diff: round4(unitRushOffDiff),
          unit_pass_def_diff: round4(unitPassDefDiff),
          unit_rush_def_diff: round4(unitRushDefDiff),
          unit_composite_diff: round4(unitCompositeDiff),
          qb_diff: round4((hP?.QB ?? 75) - (aP?.QB ?? 75)),
          ol_diff: round4((hP?.OL ?? 75) - (aP?.OL ?? 75)),
          dl_diff: round4((hP?.DL ?? 75) - (aP?.DL ?? 75)),
          wr_diff: round4((hP?.WR ?? 75) - (aP?.WR ?? 75)),
          cb_diff: round4((hP?.CB ?? 75) - (aP?.CB ?? 75)),
          lb_diff: round4((hP?.LB ?? 75) - (aP?.LB ?? 75)),
          off_ret_diff: round4((offRetMap[homeTeam] ?? 0.5) - (offRetMap[awayTeam] ?? 0.5)),
          def_ret_diff: round4((defRetMap[homeTeam] ?? 0.5) - (defRetMap[awayTeam] ?? 0.5)),
          // Phase 2B Coaching VOT diffs (Home - Away)
          hc_net_vot_diff: round4((hV?.netVot ?? 0) - (aV?.netVot ?? 0)),
          off_coach_vot_diff: round4((hV?.offVot ?? 0) - (aV?.offVot ?? 0)),
          def_coach_vot_diff: round4((hV?.defVot ?? 0) - (aV?.defVot ?? 0)),
          // Game context & dynamics
          is_neutral_site: neutralSite ? 1 : 0,
          is_home_site: neutralSite ? 0 : 1,
          season_progress: round4(seasonProgress),
          min_games_played: Math.min(hGP, aGP),
          home_games_played: hGP,
          away_games_played: aGP,
          games_played_diff: hGP - aGP,
          home_pass_rate: round4(normalizeRate(home.passRate)),
          away_pass_rate: round4(normalizeRate(away.passRate)),
          is_service_academy_home: isServiceAcademy(homeTeam) ? 1 : 0,
          is_service_academy_away: isServiceAcademy(awayTeam) ? 1 : 0,
          service_academy_diff: (isServiceAcademy(homeTeam) ? 1 : 0) - (isServiceAcademy(awayTeam) ? 1 : 0),
          rest_days_diff: restDaysDiff,
          // Explicit interaction terms for linear/Ridge models
          early_x_unit_composite_diff: round4((1 - seasonProgress) * unitCompositeDiff),
          late_x_inseason_diff: round4(seasonProgress * compositeDiff),
          early_x_def_ret_diff: round4((1 - seasonProgress) * ((defRetMap[homeTeam] ?? 0.5) - (defRetMap[awayTeam] ?? 0.5))),
          early_x_off_ret_diff: round4((1 - seasonProgress) * ((offRetMap[homeTeam] ?? 0.5) - (offRetMap[awayTeam] ?? 0.5)))
        });
      }

      // Advance gamesPlayed & lastGameTs AFTER processing all games of week wk
      for (const g of weekGames) {
        const ht = String(g.home_team);
        const at = String(g.away_team);
        gamesPlayed.set(ht, (gamesPlayed.get(ht) || 0) + 1);
        gamesPlayed.set(at, (gamesPlayed.get(at) || 0) + 1);
        lastGameWk.set(ht, wk);
        lastGameWk.set(at, wk);
        if (g.ts != null) {
          lastGameTs.set(ht, g.ts);
          lastGameTs.set(at, g.ts);
        }
      }
    }
  }

  const jsonPath = path.join(ML_DIR, 'games_features_2022_2026.json');
  const csvPath = path.join(ML_DIR, 'games_features_2022_2026.csv');
  fs.writeFileSync(jsonPath, JSON.stringify(outputRows));

  const cols = Object.keys(outputRows[0] || {});
  const csvLines = [cols.join(',')];
  for (const r of outputRows) {
    csvLines.push(cols.map((c) => csvEscape(r[c])).join(','));
  }
  fs.writeFileSync(csvPath, csvLines.join('\n') + '\n');

  const n2225 = outputRows.filter((r) => r.season <= 2025).length;
  const n26 = outputRows.filter((r) => r.season === 2026).length;
  const v2225 = outputRows.filter((r) => r.season <= 2025 && r.vegas_home_spread !== null).length;
  const v26 = outputRows.filter((r) => r.season === 2026 && r.vegas_home_spread !== null).length;
  console.log(`\nExported ${outputRows.length} rows (${n2225} in 2022–2025, ${n26} in 2026; vegas=${v2225}/${v26}) to:`);
  console.log(`  ${jsonPath}`);
  console.log(`  ${csvPath}`);
  console.log(`  Features count (excl. meta/targets): ${cols.length - 9}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
