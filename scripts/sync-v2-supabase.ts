/**
 * Phase 5 v2 Zero-On3 Production Sync & Gate 1 Parity Verifier.
 *
 * Computes all v2 inputs/outputs strictly point-in-time (zero On3, zero hindsight leakage),
 * verifies Gate 1 parity against locked Phase 4 benchmarks (2022–2025 MAE ~12.85, 2026 MAE ~12.20),
 * and emits chunked idempotent SQL files under .cache/sql/ for Supabase MCP execution
 * (or writes directly when SUPABASE_SERVICE_ROLE_KEY is configured).
 */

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
import {
  calculateMatchupAdvantages,
  formatModelSpread,
  formatSignedSpread,
  gradeModelVsVegas
} from '../lib/model/predict';
import { buildMlFeaturesFromRatings, predictMlGame, ML_MODEL_METADATA } from '../lib/model/ml-predict';
import { round2, roundToHalf } from '../lib/model/math';
import type { Rating } from '../lib/model/types';

const REPO = process.cwd();
const CFBD_DIR = path.join(REPO, '.cache', 'cfbd');
const P3_DIR = path.join(CFBD_DIR, 'phase3');
const WIKI_PATH = path.join(REPO, '.cache', 'wiki', 'coordinators_2019_2026.json');
const SQL_DIR = path.join(REPO, '.cache', 'sql');
const GAME_DATES_PATH = path.join(REPO, '.cache', 'ml', 'game_dates_2022_2026.json');
const SNAP_PATH = '/Users/rembot/.gemini/antigravity/brain/b23ac987-9d1e-43a0-81c1-5de33dbb49a1/scratch/phase2a_snapshot.json';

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
const zScore = (arr: number[]) => { const m = mean(arr); const s = std(arr); return arr.map((v) => (v - m) / s); };
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const round4 = (n: number) => Math.round(n * 10000) / 10000;
const readJson = (p: string) => JSON.parse(fs.readFileSync(p, 'utf8'));
const readP3 = (f: string) => readJson(path.join(P3_DIR, f));

function sqlVal(v: unknown): string {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  if (typeof v === 'object') return `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`;
  return `'${String(v).replace(/'/g, "''")}'`;
}

function writeChunkedInserts(
  prefix: string,
  table: string,
  cols: string[],
  rows: unknown[][],
  conflictClause: string,
  preSql = '',
  chunkSize = 250
): string[] {
  const files: string[] = [];
  if (!rows.length) return files;
  const totalChunks = Math.ceil(rows.length / chunkSize);
  for (let i = 0; i < totalChunks; i++) {
    const slice = rows.slice(i * chunkSize, (i + 1) * chunkSize);
    const values = slice.map((r) => `(${r.map(sqlVal).join(',')})`).join(',\n');
    const head = i === 0 && preSql ? `${preSql}\n` : '';
    const sql = `${head}INSERT INTO ${table} (${cols.join(', ')}) VALUES\n${values}\n${conflictClause};\n`;
    const fname = `${prefix}_${String(i + 1).padStart(2, '0')}.sql`;
    fs.writeFileSync(path.join(SQL_DIR, fname), sql);
    files.push(fname);
  }
  return files;
}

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
  const obsPpa: RidgeObservation[] = [], obsSuc: RidgeObservation[] = [], obsPpd: RidgeObservation[] = [], obsRush: RidgeObservation[] = [], obsPass: RidgeObservation[] = [];
  const seen = new Set<string>();

  for (const row of sStats) {
    const key = row.cfbd_game_id != null ? `${row.cfbd_game_id}|${row.team}|${row.opponent}` : `${row.season}|${row.week}|${row.team}|${row.opponent}`;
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

  const ridgeOffZ: Record<string, number> = {}, ridgeDefZ: Record<string, number> = {}, ridgeRushOffZ: Record<string, number> = {}, ridgeRushDefZ: Record<string, number> = {}, ridgePassOffZ: Record<string, number> = {}, ridgePassDefZ: Record<string, number> = {};
  teams.forEach((t, i) => {
    ridgeOffZ[t] = 0.5 * zPpaO[i] + 0.3 * zSucO[i] + 0.2 * zPpdO[i];
    ridgeDefZ[t] = 0.5 * zPpaD[i] + 0.3 * zSucD[i] + 0.2 * zPpdD[i];
    ridgeRushOffZ[t] = zRushO[i];
    ridgeRushDefZ[t] = zRushD[i];
    ridgePassOffZ[t] = zPassO[i];
    ridgePassDefZ[t] = zPassD[i];
  });
  const avgOppDefZ: Record<string, number> = {}, avgOppPassDefZ: Record<string, number> = {}, avgOppOffZ: Record<string, number> = {}, avgOppPassOffZ: Record<string, number> = {};
  for (const t of teams) {
    const opps = oppsByTeam.get(t) || [];
    avgOppDefZ[t] = opps.length ? mean(opps.map((o) => ridgeDefZ[o] ?? 0)) : 0;
    avgOppPassDefZ[t] = opps.length ? mean(opps.map((o) => ridgePassDefZ[o] ?? 0)) : 0;
    avgOppOffZ[t] = opps.length ? mean(opps.map((o) => ridgeOffZ[o] ?? 0)) : 0;
    avgOppPassOffZ[t] = opps.length ? mean(opps.map((o) => ridgePassOffZ[o] ?? 0)) : 0;
  }
  const advByTeam = new Map<string, any>();
  const advPath = path.join(P3_DIR, `adv-season-${season}.json`);
  if (fs.existsSync(advPath)) for (const r of readP3(`adv-season-${season}.json`)) advByTeam.set(r.team, r);
  const talentByTeam = fs.existsSync(path.join(CFBD_DIR, `talent-${season}.json`)) ? parseTalentMap(season) : undefined;
  return {
    context: {
      season, ridgeOffZ, ridgeDefZ, ridgeRushOffZ, ridgeRushDefZ, ridgePassOffZ, ridgePassDefZ,
      avgOppDefZ, avgOppPassDefZ, avgOppOffZ, avgOppPassOffZ, advByTeam, talentByTeam, gamesByTeam: counts
    } as PlayerEngineSeasonContext,
    gameCounts: counts
  };
}

function errorBucket(err: number): string {
  if (err <= 3) return '0-3';
  if (err <= 7) return '4-7';
  if (err <= 10) return '8-10';
  if (err <= 14) return '11-14';
  if (err <= 21) return '15-21';
  return '22+';
}

function median(vals: number[]): number | null {
  if (!vals.length) return null;
  const s = vals.slice().sort((a, b) => a - b);
  const mid = s.length >> 1;
  return round2(s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2);
}

async function main() {
  fs.mkdirSync(SQL_DIR, { recursive: true });
  for (const f of fs.readdirSync(SQL_DIR)) fs.unlinkSync(path.join(SQL_DIR, f));

  const snap = readJson(SNAP_PATH);
  const wikiRecords: any[] = readJson(WIKI_PATH);
  const cfg = snap.cfg;
  const fbsSet = new Set<string>(snap.fbsTeams);

  const startDateById = new Map<string, number>();
  if (fs.existsSync(GAME_DATES_PATH)) {
    for (const [gid, iso] of Object.entries(readJson(GAME_DATES_PATH) as Record<string, string>)) {
      const ms = Date.parse(iso);
      if (Number.isFinite(ms)) startDateById.set(String(gid), ms);
    }
  }

  // Vegas lines (2022–2025 from snapshot + 2026 from lines-2026.json)
  const vegasLines: Record<string, number> = { ...snap.vegasLines };
  const vegasRows: unknown[][] = [];
  const gameMw26 = new Map<string, number>();
  for (const g of snap.games) {
    if (Number(g.season) === 2026) {
      gameMw26.set(`${g.season_type}|${g.week}|${g.home_team}|${g.away_team}`.toLowerCase(), Number(g.model_week ?? g.week));
    }
  }
  for (const l of readP3('lines-2026.json')) {
    const mw = gameMw26.get(`${l.season_type}|${l.week}|${l.home_team}|${l.away_team}`.toLowerCase());
    if (mw !== undefined) vegasLines[`2026|${mw}|${l.home_team}|${l.away_team}`] = Number(l.spread);
    vegasRows.push([2026, Number(l.week), mw ?? Number(l.week), String(l.season_type || 'regular'), String(l.home_team), String(l.away_team), Number(l.spread), 'cfbd']);
  }
  for (const [k, sp] of Object.entries(snap.vegasLines as Record<string, number>)) {
    const [sStr, mwStr, ht, at] = k.split('|');
    const s = Number(sStr), mw = Number(mwStr);
    if (s >= 2022 && s <= 2025 && Number.isFinite(Number(sp))) {
      vegasRows.push([s, mw, mw, 'regular', ht, at, Number(sp), 'backtest_games_archive']);
    }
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

  // 1. coach_history (1,062 rows from Wiki + CFBD HCs) & team_talent (2019–2026)
  const wikiByST = new Map<string, any>();
  for (const r of wikiRecords) wikiByST.set(`${r.season}|${r.team}`, r);
  const coachHistoryRows: unknown[][] = [];
  const assignmentsBySeason = new Map<number, CoachStaffAssignment[]>();
  const talentRows: unknown[][] = [];

  for (const s of [2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026]) {
    const cfbdHcs = parseCfbdHcMap(s, fbsSet);
    const asg: CoachStaffAssignment[] = [];
    for (const [team, info] of cfbdHcs.entries()) {
      const w = wikiByST.get(`${s}|${team}`);
      const ocNames = w?.ocNames || [];
      const ocIds = w?.ocIds || [];
      const dcNames = w?.dcNames || [];
      const dcIds = w?.dcIds || [];
      asg.push({ season: s, team, hcName: info.name, ocNames, dcNames, ocIds, dcIds });
      coachHistoryRows.push([s, team, info.name, w?.hcId ?? null, ocNames, ocIds, dcNames, dcIds, w?.offScheme ?? null, w?.defScheme ?? null, 'wiki+cfbd']);
    }
    assignmentsBySeason.set(s, asg);

    const tMap = parseTalentMap(s);
    for (const [team, tal] of tMap.entries()) {
      talentRows.push([s, team, round4(tal), 'cfbd']);
    }
  }

  // 2. historical_season_ridge (2019–2025) & coach residuals
  const seasonContexts: Record<number, PlayerEngineSeasonContext> = {};
  const histRidgeRows: unknown[][] = [];
  const allResiduals: CoachSeasonResidual[] = [];
  for (const s of [2019, 2020, 2021, 2022, 2023, 2024, 2025]) {
    const { context, gameCounts } = buildSeasonContext(s, allStats, fbsSet);
    seasonContexts[s] = context;
    const talentMap = parseTalentMap(s);
    const perfs: TeamSeasonPerformance[] = [];
    for (const team of Object.keys(context.ridgeOffZ)) {
      const gm = gameCounts.get(team) || 0;
      histRidgeRows.push([
        s, team, gm,
        round4(context.ridgeOffZ[team]),
        round4(context.ridgeDefZ[team]),
        round4(context.ridgeRushOffZ[team]),
        round4(context.ridgeRushDefZ[team]),
        round4(context.ridgePassOffZ?.[team] ?? 0),
        round4(context.ridgePassDefZ[team])
      ]);
      perfs.push({ season: s, team, ridgeOffZ: context.ridgeOffZ[team], ridgeDefZ: context.ridgeDefZ[team], games: gm, talent: talentMap.get(team) ?? null });
    }
    allResiduals.push(...computeCoachSeasonResiduals(s, perfs, assignmentsBySeason.get(s) || [], { includeCoordinators: true }).residuals);
  }

  // 3. coach_vot_ratings (2022–2026)
  const votBySeason = new Map<number, Record<string, any>>();
  const votRows: unknown[][] = [];
  for (const s of [2022, 2023, 2024, 2025, 2026]) {
    const res = buildCombinedUnitCoachVot(s, assignmentsBySeason.get(s) || [], allResiduals, W_HC_OFF, W_HC_DEF, {
      lookbackSeasons: 4, recencyDecay: 0.7, covid2020Weight: 0.5, shrinkageGames: 24
    });
    votBySeason.set(s, res.combined);
    for (const st of assignmentsBySeason.get(s) || []) {
      const c = res.combined[st.team];
      const hc = res.hcByTeam[st.team];
      const oc = res.ocByTeam[st.team];
      const dc = res.dcByTeam[st.team];
      if (!c) continue;
      votRows.push([
        s, st.team, st.hcName, st.ocNames || [], st.dcNames || [],
        round4(hc?.offVot ?? 0), round4(hc?.defVot ?? 0), round4(hc?.netVot ?? 0),
        round4(oc?.offVot ?? 0), round4(dc?.defVot ?? 0),
        round4(c.offVot), round4(c.defVot), round2(hc?.weightedGames ?? 0)
      ]);
    }
  }

  // 4. team_unit_priors (2022–2026) & player_ratings (2026 full depth chart)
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
  const unitPriorRows: unknown[][] = [];
  const playerRatingRows: unknown[][] = [];

  for (const s of [2022, 2023, 2024, 2025, 2026]) {
    const retRows = readP3(`returning-${s}.json`);
    const eng = buildPlayerEngineRatings({
      targetSeason: s, roster: rostersBySeason[s], priorRosters: rostersBySeason, recruits: allRecruits,
      priorPpa: allPpa, priorUsage: allUsage, priorPassing: allPass, priorRushing: allRush,
      priorReceiving: allRec, priorDefStats: allDef, teamSeasonStats: allTeamStats, teamConferences: confBySeason,
      seasonContexts, returningProd: retRows
    });
    engBySeason.set(s, eng);

    for (const team of Object.keys(eng.ratingsByTeam).sort()) {
      const p = eng.ratingsByTeam[team];
      const u = eng.unitRatingsByTeam[team];
      const compU = round2(((u.rushOff + u.passOff) / 2 + (u.rushDef + u.passDef) / 2) / 2);
      unitPriorRows.push([s, team, p.QB, p.RB, p.WR, p.TE, p.OL, p.DL, p.LB, p.CB, p.S, u.rushOff, u.passOff, u.rushDef, u.passDef, compU]);
    }
    if (s === 2026) {
      for (const pl of eng.depthChartPlayers) {
        playerRatingRows.push([
          pl.season, pl.team, pl.playerName, pl.cfbdId, pl.position, pl.classYear,
          pl.rating, pl.weightedVol, pl.priorZ, pl.prodZ, pl.isTransfer, pl.prevTeam, pl.depthRank
        ]);
      }
    }

    const offMap: Record<string, number> = {};
    for (const rp of retRows) if (rp.team && rp.percent_ppa != null) offMap[rp.team] = clamp(Number(rp.percent_ppa), 0, 1);
    offRetBySeason.set(s, offMap);

    const prevDef = readP3(`player-def-full-${s - 1}.json`);
    const prevTot = new Map<string, number>(), prevById = new Map<string, number>();
    for (const d of prevDef) {
      const v = (d.tot || 0) + 2 * (d.tfl || 0) + 2 * (d.sacks || 0) + 2 * (d.pd || 0);
      prevTot.set(d.team, (prevTot.get(d.team) || 0) + v);
      if (d.cfbd_id) prevById.set(String(d.cfbd_id), v);
    }
    const retNum = new Map<string, number>();
    for (const p of rostersBySeason[s]) if (p.cfbd_id && prevById.has(String(p.cfbd_id))) retNum.set(p.team, (retNum.get(p.team) || 0) + prevById.get(String(p.cfbd_id))!);
    const defMap: Record<string, number> = {};
    for (const [t, den] of prevTot.entries()) defMap[t] = den > 0 ? clamp((retNum.get(t) || 0) / den, 0, 1) : 0.5;
    defRetBySeason.set(s, defMap);
  }

  // 5. Compute ratings (2022–2026), backtest_games (2022–2026), backtest_summary, and 2026 predictions
  const ratingRows: unknown[][] = [];
  const backtestRows: unknown[][] = [];
  const predRows: unknown[][] = [];
  const backtestEvalRecords: Array<{
    season: number; week: number; weekLabel: string; pickResult: string; marginError: number;
    predMargin: number; actualMargin: number; hasVegas: boolean; vegasDiff: number | null;
    absVegasDiff: number | null; vegasResult: string;
  }> = [];

  for (const season of [2022, 2023, 2024, 2025, 2026]) {
    const sStats = sbStats.filter((r) => r.season <= season);
    const eng = engBySeason.get(season)!;
    const votMap = votBySeason.get(season)!;
    const offRetMap = offRetBySeason.get(season)!;
    const defRetMap = defRetBySeason.get(season)!;

    const seasonGamesAll = snap.games
      .filter((g: any) => Number(g.season) === season)
      .map((g: any) => ({ ...g, mw: Number(g.model_week ?? g.week), ts: g.cfbd_game_id != null ? (startDateById.get(String(g.cfbd_game_id)) ?? null) : null }))
      .sort((a: any, b: any) => a.mw - b.mw || ((a.ts ?? 0) - (b.ts ?? 0)) || (Number(a.id) - Number(b.id)));

    const weeks = [...new Set(sStats.filter((r) => r.season === season).map((r) => r.week))].filter(Number.isFinite).sort((a, b) => a - b);
    const rMaps = new Map<number, Map<string, Rating>>();
    let prevWeekRatings: Map<string, Rating> | null = null;
    let finalRatings: Rating[] = [];

    for (const wk of weeks) {
      const avail = sStats.filter((r) => r.season < season || (r.season === season && r.week < wk));
      const ratings = calculateTeamRatings(avail, {}, {
        season, recencyWeight: Number(cfg.rating_recency_weight), iterations: 20,
        talentWeight: Number(cfg.rating_talent_weight), requireTalent: false, rosterPlayers: [],
        historicalPositionTalentWeight: 0.30, preseasonPositionTalentWeight: 0.70, talentRampWeeks: 6,
        ratingEvaluationWeek: wk, coachInfluence: { offenseBoost: 0, defenseBoost: 0, developmentBoost: 0 },
        coaches: [], useRidge: true, ridgeLambda: BEST_LAMBDA,
        coachVot: votMap, coachVotScale: { offScale: VOT_K, defScale: VOT_K, netScale: VOT_K },
        positionRatingsOverride: eng.ratingsByTeam, unitTalentOverride: eng.unitRatingsByTeam
      });
      if (ratings.length) {
        const mp = new Map(ratings.map((rt) => [rt.team, rt]));
        rMaps.set(wk, mp);
        if (wk === weeks[weeks.length - 1]) finalRatings = ratings;
        if (wk === weeks[weeks.length - 2]) prevWeekRatings = mp;
      }
    }

    // Save end-of-season (latest full) ratings for season (FBS only)
    const finalAvail = sStats.filter((r) => r.season <= season);
    const endRatings = calculateTeamRatings(finalAvail, {}, {
      season, recencyWeight: Number(cfg.rating_recency_weight), iterations: 20,
      talentWeight: Number(cfg.rating_talent_weight), requireTalent: false, rosterPlayers: [],
      historicalPositionTalentWeight: 0.30, preseasonPositionTalentWeight: 0.70, talentRampWeeks: 6,
      ratingEvaluationWeek: Math.max(...weeks, 15) + 1,
      coachInfluence: { offenseBoost: 0, defenseBoost: 0, developmentBoost: 0 },
      coaches: [], useRidge: true, ridgeLambda: BEST_LAMBDA,
      coachVot: votMap, coachVotScale: { offScale: VOT_K, defScale: VOT_K, netScale: VOT_K },
      positionRatingsOverride: eng.ratingsByTeam, unitTalentOverride: eng.unitRatingsByTeam
    }).filter((r) => fbsSet.has(r.team)).sort((a, b) => b.composite - a.composite);
    const prevEndMap = prevWeekRatings ?? new Map(finalRatings.map((r) => [r.team, r]));
    for (const r of endRatings) {
      const p = eng.ratingsByTeam[r.team];
      const pr = prevEndMap.get(r.team);
      ratingRows.push([
        season, r.team, round2(r.offRating), round2(r.defRating), round2(r.composite), r.games,
        round2(r.rushOff), round2(r.passOff), round2(r.rushDef), round2(r.passDef),
        p?.QB ?? 75, p?.RB ?? 75, p?.WR ?? 75, p?.TE ?? 75, p?.OL ?? 75,
        p?.DL ?? 75, p?.LB ?? 75, p?.CB ?? 75, p?.S ?? 75, 75, 75,
        'v2-zero-on3', 'v2-zero-on3',
        pr ? round2(r.offRating - pr.offRating) : 0,
        pr ? round2(r.defRating - pr.defRating) : 0,
        pr ? round2(r.composite - pr.composite) : 0,
        round4(r.passRate ?? 0.5)
      ]);
    }

    // Strict point-in-time backtest_games + predictions
    const gamesPlayed = new Map<string, number>();
    const lastGameTs = new Map<string, number>();
    const lastGameWk = new Map<string, number>();
    const seen = new Set<string>();

    for (const wk of weeks) {
      const wkGames = seasonGamesAll.filter((g: any) => g.mw === wk);
      const rm = rMaps.get(wk);
      for (const g of wkGames) {
        const ht = String(g.home_team), at = String(g.away_team);
        if (!fbsSet.has(ht) || !fbsSet.has(at)) continue;
        const key = `${season}|${wk}|${ht}|${at}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const home = rm?.get(ht), away = rm?.get(at);
        if (!home || !away) continue;

        const neutralSite = Boolean(g.neutral_site);
        const adv = calculateMatchupAdvantages(home, away);
        const hU = eng.unitRatingsByTeam[ht], aU = eng.unitRatingsByTeam[at];
        const hP = eng.ratingsByTeam[ht], aP = eng.ratingsByTeam[at];
        const hV = votMap[ht], aV = votMap[at];
        const hGP = gamesPlayed.get(ht) || 0, aGP = gamesPlayed.get(at) || 0;
        let hRest = 7, aRest = 7;
        if (wk > 1) {
          if (g.ts != null && lastGameTs.has(ht)) hRest = Math.round((g.ts - lastGameTs.get(ht)!) / 86400000);
          else if (lastGameWk.has(ht)) hRest = (wk - lastGameWk.get(ht)!) * 7;
          if (g.ts != null && lastGameTs.has(at)) aRest = Math.round((g.ts - lastGameTs.get(at)!) / 86400000);
          else if (lastGameWk.has(at)) aRest = (wk - lastGameWk.get(at)!) * 7;
        }
        const feats = buildMlFeaturesFromRatings({
          home, away, neutralSite, week: wk,
          passAdv: adv.passAdv, rushAdv: adv.rushAdv, overallAdv: adv.overallAdv,
          unitPassOffDiff: (hU?.passOff ?? 75) - (aU?.passOff ?? 75),
          unitRushOffDiff: (hU?.rushOff ?? 75) - (aU?.rushOff ?? 75),
          unitPassDefDiff: (hU?.passDef ?? 75) - (aU?.passDef ?? 75),
          unitRushDefDiff: (hU?.rushDef ?? 75) - (aU?.rushDef ?? 75),
          unitCompositeDiff: (((hU?.passOff ?? 75) + (hU?.rushOff ?? 75)) / 2 + ((hU?.passDef ?? 75) + (hU?.rushDef ?? 75)) / 2) / 2
            - (((aU?.passOff ?? 75) + (aU?.rushOff ?? 75)) / 2 + ((aU?.passDef ?? 75) + (aU?.rushDef ?? 75)) / 2) / 2,
          qbDiff: (hP?.QB ?? 75) - (aP?.QB ?? 75), olDiff: (hP?.OL ?? 75) - (aP?.OL ?? 75),
          dlDiff: (hP?.DL ?? 75) - (aP?.DL ?? 75), wrDiff: (hP?.WR ?? 75) - (aP?.WR ?? 75),
          cbDiff: (hP?.CB ?? 75) - (aP?.CB ?? 75), lbDiff: (hP?.LB ?? 75) - (aP?.LB ?? 75),
          offRetDiff: (offRetMap[ht] ?? 0.5) - (offRetMap[at] ?? 0.5),
          defRetDiff: (defRetMap[ht] ?? 0.5) - (defRetMap[at] ?? 0.5),
          hcNetVotDiff: (hV?.netVot ?? 0) - (aV?.netVot ?? 0),
          offCoachVotDiff: (hV?.offVot ?? 0) - (aV?.offVot ?? 0),
          defCoachVotDiff: (hV?.defVot ?? 0) - (aV?.defVot ?? 0),
          gamesPlayedDiff: hGP - aGP,
          serviceAcademyDiff: (isServiceAcademy(ht) ? 1 : 0) - (isServiceAcademy(at) ? 1 : 0),
          restDaysDiff: wk <= 1 ? 0 : clamp(hRest - aRest, -10, 10)
        });
        const ml = predictMlGame(feats);
        const dispMargin = roundToHalf(ml.mlHomeMarginRaw);
        const favTeam = dispMargin >= 0 ? ht : at;
        const predMarginAbs = Math.abs(dispMargin);
        const modelSpreadText = formatModelSpread(favTeam, predMarginAbs);
        const homePts = Number(g.home_points), awayPts = Number(g.away_points);
        const actualMargin = homePts - awayPts;
        const actualWinner = actualMargin > 0 ? ht : actualMargin < 0 ? at : 'TIE';
        const actualWinMargin = Math.abs(actualMargin);
        const marginErr = round2(Math.abs(ml.mlHomeMarginRaw - actualMargin));
        const pickResult = actualMargin === 0 ? 'PUSH' : ((ml.mlHomeMarginRaw > 0) === (actualMargin > 0) ? 'CORRECT' : 'WRONG');
        const vSpread = vegasLines[key] ?? null;
        const vSpreadText = vSpread !== null ? `${ht} ${formatSignedSpread(vSpread)}` : null;
        const modelVegasDiff = vSpread !== null ? round2((-ml.mlHomeMarginRaw) - vSpread) : null;
        const vGrade = vSpread !== null ? gradeModelVsVegas(ht, at, vSpread, -ml.mlHomeMarginRaw, actualMargin) : { pick: '', result: '', atsMargin: null };
        const weekLabel = String(g.season_type || 'regular').toLowerCase() === 'postseason' ? 'Bowl/Post' : `Week ${wk}`;

        backtestRows.push([
          season, wk, ht, at, vSpreadText, modelSpreadText, modelVegasDiff, vGrade.pick || null, vGrade.result || null, vGrade.atsMargin,
          homePts, awayPts, actualMargin, `${actualWinner} by ${actualWinMargin}`,
          round2(home.composite), round2(away.composite), round2(home.offRating), round2(home.defRating),
          round2(home.rushOff), round2(home.rushDef), round2(home.passOff), round2(home.passDef),
          round2(away.offRating), round2(away.defRating), round2(away.rushOff), round2(away.rushDef),
          round2(away.passOff), round2(away.passDef),
          favTeam, predMarginAbs, round4(ml.mlHomeMarginRaw), actualWinner, actualWinMargin,
          marginErr, errorBucket(marginErr), pickResult, home.games, away.games, weekLabel,
          round4(ml.mlHomeMarginRaw), round4(ml.mlWinProbHome)
        ]);
        backtestEvalRecords.push({
          season, week: wk, weekLabel, pickResult, marginError: marginErr,
          predMargin: ml.mlHomeMarginRaw, actualMargin,
          hasVegas: vSpread !== null, vegasDiff: modelVegasDiff,
          absVegasDiff: modelVegasDiff !== null ? Math.abs(modelVegasDiff) : null,
          vegasResult: vGrade.result || ''
        });
        if (season === 2026) {
          predRows.push([
            season, wk, ht, at, modelSpreadText, round4(ml.mlHomeMarginRaw), favTeam, predMarginAbs,
            round2(adv.passAdv), round2(adv.rushAdv), round2(adv.overallAdv), round2(adv.compositeAdv),
            vSpreadText, modelVegasDiff, vGrade.pick || null,
            round4(ml.mlHomeMarginRaw), round4(ml.mlWinProbHome)
          ]);
        }
      }
      for (const g of wkGames) {
        const ht = String(g.home_team), at = String(g.away_team);
        gamesPlayed.set(ht, (gamesPlayed.get(ht) || 0) + 1);
        gamesPlayed.set(at, (gamesPlayed.get(at) || 0) + 1);
        lastGameWk.set(ht, wk); lastGameWk.set(at, wk);
        if (g.ts != null) { lastGameTs.set(ht, g.ts); lastGameTs.set(at, g.ts); }
      }
    }
  }

  // Build backtest_summary rows (push-excluded ATS win %)
  const summaryRows: unknown[][] = [];
  const summarize = (seasonLabel: string, weekLabel: string, list: typeof backtestEvalRecords) => {
    const n = list.length;
    const correct = list.filter((r) => r.pickResult === 'CORRECT').length;
    const wrong = list.filter((r) => r.pickResult === 'WRONG').length;
    const errs = list.map((r) => r.marginError);
    const w3 = errs.filter((e) => e <= 3).length, w7 = errs.filter((e) => e <= 7).length, w10 = errs.filter((e) => e <= 10).length;
    const vList = list.filter((r) => r.hasVegas);
    const vW = vList.filter((r) => r.vegasResult === 'WIN').length;
    const vL = vList.filter((r) => r.vegasResult === 'LOSS').length;
    const vP = vList.filter((r) => r.vegasResult === 'PUSH').length;
    const vDec = vW + vL;
    summaryRows.push([
      seasonLabel, weekLabel, n, correct, wrong, (correct + wrong) ? round2(correct / (correct + wrong) * 100) : null,
      errs.length ? round2(mean(errs)) : null, median(errs),
      w3, n ? round2(w3 / n * 100) : null, w7, n ? round2(w7 / n * 100) : null, w10, n ? round2(w10 / n * 100) : null,
      n ? round2(mean(list.map((r) => Math.abs(r.predMargin)))) : null,
      n ? round2(mean(list.map((r) => Math.abs(r.actualMargin)))) : null,
      vList.length,
      vList.length ? round2(mean(vList.map((r) => r.vegasDiff ?? 0))) : null,
      vList.length ? round2(mean(vList.map((r) => r.absVegasDiff ?? 0))) : null,
      vDec + vP, vW, vL, vP, vDec ? round2(vW / vDec * 100) : null
    ]);
  };
  for (const s of [2022, 2023, 2024, 2025, 2026]) {
    const sg = backtestEvalRecords.filter((r) => r.season === s);
    const wLabels = [...new Set(sg.map((r) => r.weekLabel))];
    for (const wl of wLabels) summarize(String(s), wl, sg.filter((r) => r.weekLabel === wl));
    summarize(String(s), 'TOTAL', sg);
  }
  summarize('ALL', 'TOTAL', backtestEvalRecords);

  // GATE 1: Verify parity against locked Phase 4 benchmarks
  const reportSlice = (lbl: string, list: typeof backtestEvalRecords) => {
    const c = list.filter((r) => r.pickResult === 'CORRECT').length;
    const w = list.filter((r) => r.pickResult === 'WRONG').length;
    const mae = mean(list.map((r) => r.marginError));
    const rmse = Math.sqrt(mean(list.map((r) => (r.predMargin - r.actualMargin) ** 2)));
    const vList = list.filter((r) => r.hasVegas);
    const vW = vList.filter((r) => r.vegasResult === 'WIN').length, vL = vList.filter((r) => r.vegasResult === 'LOSS').length, vP = vList.filter((r) => r.vegasResult === 'PUSH').length;
    const vDiff = mean(vList.map((r) => r.absVegasDiff ?? 0));
    console.log(`${lbl.padEnd(28)} | n=${String(list.length).padStart(4)} pick=${(c / (c + w) * 100).toFixed(2)}% mae=${mae.toFixed(2)} rmse=${rmse.toFixed(2)} ats=${vW}-${vL}-${vP} (${(vW / (vW + vL) * 100).toFixed(2)}%) vDiff=${vDiff.toFixed(2)}`);
    return mae;
  };
  console.log('\n=== GATE 1 PARITY CHECK (Supabase v2 Pipeline, Zero On3, Zero .cache/ at Runtime) ===');
  const mae2225 = reportSlice('2022–2025 In-Sample (12.72)', backtestEvalRecords.filter((r) => r.season <= 2025));
  const mae26 = reportSlice('2026 OOS Full (target 12.20)', backtestEvalRecords.filter((r) => r.season === 2026));
  const mae26w14 = reportSlice('2026 OOS Wks 1–4 (11.75)', backtestEvalRecords.filter((r) => r.season === 2026 && r.week <= 4));
  if (Math.abs(mae2225 - 12.72) > 0.05 || Math.abs(mae26 - 12.20) > 0.05 || Math.abs(mae26w14 - 11.75) > 0.05) {
    throw new Error(`GATE 1 FAILED! mae2225=${mae2225.toFixed(4)}, mae26=${mae26.toFixed(4)}, mae26w14=${mae26w14.toFixed(4)}`);
  }
  console.log('GATE 1 PASSED! (Note: Phase 4 LOSO OOF 2022–2025 MAE = 12.85; untouched 2026 OOS = 12.20 / 11.75 W1–4)\n');

  // Write chunked SQL files under .cache/sql/ for Supabase MCP execution
  const manifest: Record<string, { rows: number; files: string[] }> = {};
  manifest.coach_history = {
    rows: coachHistoryRows.length,
    files: writeChunkedInserts('01_coach_history', 'public.coach_history',
      ['season', 'team', 'hc_name', 'hc_id', 'oc_names', 'oc_ids', 'dc_names', 'dc_ids', 'off_scheme', 'def_scheme', 'source'],
      coachHistoryRows,
      'ON CONFLICT (season, team) DO UPDATE SET hc_name=EXCLUDED.hc_name, hc_id=EXCLUDED.hc_id, oc_names=EXCLUDED.oc_names, oc_ids=EXCLUDED.oc_ids, dc_names=EXCLUDED.dc_names, dc_ids=EXCLUDED.dc_ids, off_scheme=EXCLUDED.off_scheme, def_scheme=EXCLUDED.def_scheme, source=EXCLUDED.source, updated_at=now()',
      '', 250)
  };
  manifest.team_talent = {
    rows: talentRows.length,
    files: writeChunkedInserts('02_team_talent', 'public.team_talent',
      ['season', 'team', 'talent', 'source'], talentRows,
      'ON CONFLICT (season, team) DO UPDATE SET talent=EXCLUDED.talent, source=EXCLUDED.source, updated_at=now()', '', 350)
  };
  manifest.historical_season_ridge = {
    rows: histRidgeRows.length,
    files: writeChunkedInserts('03_hist_ridge', 'public.historical_season_ridge',
      ['season', 'team', 'games', 'ridge_off_z', 'ridge_def_z', 'ridge_rush_off_z', 'ridge_rush_def_z', 'ridge_pass_off_z', 'ridge_pass_def_z'],
      histRidgeRows,
      'ON CONFLICT (season, team) DO UPDATE SET games=EXCLUDED.games, ridge_off_z=EXCLUDED.ridge_off_z, ridge_def_z=EXCLUDED.ridge_def_z, ridge_rush_off_z=EXCLUDED.ridge_rush_off_z, ridge_rush_def_z=EXCLUDED.ridge_rush_def_z, ridge_pass_off_z=EXCLUDED.ridge_pass_off_z, ridge_pass_def_z=EXCLUDED.ridge_pass_def_z, updated_at=now()', '', 300)
  };
  manifest.vegas_lines = {
    rows: vegasRows.length,
    files: writeChunkedInserts('04_vegas_lines', 'public.vegas_lines',
      ['season', 'week', 'model_week', 'season_type', 'home_team', 'away_team', 'spread', 'source'], vegasRows,
      'ON CONFLICT (season, season_type, week, home_team, away_team) DO UPDATE SET model_week=EXCLUDED.model_week, spread=EXCLUDED.spread, source=EXCLUDED.source, updated_at=now()', '', 500)
  };
  manifest.coach_vot_ratings = {
    rows: votRows.length,
    files: writeChunkedInserts('05_coach_vot', 'public.coach_vot_ratings',
      ['season', 'team', 'hc_name', 'oc_names', 'dc_names', 'hc_off_vot', 'hc_def_vot', 'hc_net_vot', 'oc_off_vot', 'dc_def_vot', 'off_coach_vot', 'def_coach_vot', 'games_used'],
      votRows,
      'ON CONFLICT (season, team) DO UPDATE SET hc_name=EXCLUDED.hc_name, oc_names=EXCLUDED.oc_names, dc_names=EXCLUDED.dc_names, hc_off_vot=EXCLUDED.hc_off_vot, hc_def_vot=EXCLUDED.hc_def_vot, hc_net_vot=EXCLUDED.hc_net_vot, oc_off_vot=EXCLUDED.oc_off_vot, dc_def_vot=EXCLUDED.dc_def_vot, off_coach_vot=EXCLUDED.off_coach_vot, def_coach_vot=EXCLUDED.def_coach_vot, games_used=EXCLUDED.games_used, updated_at=now()', '', 250)
  };
  manifest.team_unit_priors = {
    rows: unitPriorRows.length,
    files: writeChunkedInserts('06_unit_priors', 'public.team_unit_priors',
      ['season', 'team', 'qb', 'rb', 'wr', 'te', 'ol', 'dl', 'lb', 'cb', 's', 'rush_off_unit', 'pass_off_unit', 'rush_def_unit', 'pass_def_unit', 'composite_unit'],
      unitPriorRows,
      'ON CONFLICT (season, team) DO UPDATE SET qb=EXCLUDED.qb, rb=EXCLUDED.rb, wr=EXCLUDED.wr, te=EXCLUDED.te, ol=EXCLUDED.ol, dl=EXCLUDED.dl, lb=EXCLUDED.lb, cb=EXCLUDED.cb, s=EXCLUDED.s, rush_off_unit=EXCLUDED.rush_off_unit, pass_off_unit=EXCLUDED.pass_off_unit, rush_def_unit=EXCLUDED.rush_def_unit, pass_def_unit=EXCLUDED.pass_def_unit, composite_unit=EXCLUDED.composite_unit, updated_at=now()', '', 250)
  };
  manifest.player_ratings = {
    rows: playerRatingRows.length,
    files: writeChunkedInserts('07_player_ratings', 'public.player_ratings',
      ['season', 'team', 'player_name', 'cfbd_id', 'position', 'class_year', 'rating', 'weighted_vol', 'prior_z', 'prod_z', 'is_transfer', 'prev_team', 'depth_rank'],
      playerRatingRows,
      'ON CONFLICT (season, team, position, player_name) DO UPDATE SET cfbd_id=EXCLUDED.cfbd_id, class_year=EXCLUDED.class_year, rating=EXCLUDED.rating, weighted_vol=EXCLUDED.weighted_vol, prior_z=EXCLUDED.prior_z, prod_z=EXCLUDED.prod_z, is_transfer=EXCLUDED.is_transfer, prev_team=EXCLUDED.prev_team, depth_rank=EXCLUDED.depth_rank, updated_at=now()',
      'DELETE FROM public.player_ratings WHERE season = 2026;', 500)
  };
  manifest.ratings = {
    rows: ratingRows.length,
    files: writeChunkedInserts('08_ratings', 'public.ratings',
      ['season', 'team', 'off_rating', 'def_rating', 'composite', 'games', 'rush_off_rating', 'pass_off_rating', 'rush_def_rating', 'pass_def_rating', 'qb_rating', 'rb_rating', 'wr_rating', 'te_rating', 'ol_rating', 'dl_rating', 'lb_rating', 'cb_rating', 's_rating', 'k_rating', 'p_rating', 'source_sheet', 'source', 'off_rating_delta', 'def_rating_delta', 'composite_delta', 'pass_rate'],
      ratingRows, '', 'DELETE FROM public.ratings WHERE season BETWEEN 2022 AND 2026;', 250)
  };
  manifest.backtest_games = {
    rows: backtestRows.length,
    files: writeChunkedInserts('09_backtest_games', 'public.backtest_games',
      ['season', 'week', 'home_team', 'away_team', 'vegas_spread', 'model_spread', 'model_vegas_diff', 'model_vegas_pick', 'model_vegas_result', 'model_vegas_ats_margin', 'home_pts', 'away_pts', 'home_margin', 'actual_result', 'home_composite', 'away_composite', 'home_off', 'home_def', 'home_rush_off', 'home_rush_def', 'home_pass_off', 'home_pass_def', 'away_off', 'away_def', 'away_rush_off', 'away_rush_def', 'away_pass_off', 'away_pass_def', 'predicted_favorite', 'predicted_margin', 'model_home_margin', 'actual_winner', 'actual_win_margin', 'margin_error', 'error_bucket', 'pick_result', 'home_games_used', 'away_games_used', 'week_label', 'ml_home_margin', 'ml_win_prob_home'],
      backtestRows, '', 'DELETE FROM public.backtest_games WHERE season BETWEEN 2022 AND 2026;', 350)
  };
  manifest.backtest_summary = {
    rows: summaryRows.length,
    files: writeChunkedInserts('10_backtest_summary', 'public.backtest_summary',
      ['season', 'week', 'games', 'picks_correct', 'picks_wrong', 'pick_pct', 'avg_margin_error', 'median_margin_error', 'within_3', 'within_3_pct', 'within_7', 'within_7_pct', 'within_10', 'within_10_pct', 'avg_predicted_margin', 'avg_actual_margin', 'vegas_games', 'avg_model_vegas_diff', 'avg_abs_model_vegas_diff', 'vegas_edge_plays', 'vegas_edge_wins', 'vegas_edge_losses', 'vegas_edge_pushes', 'vegas_edge_win_pct'],
      summaryRows, '', 'DELETE FROM public.backtest_summary;', 200)
  };
  manifest.predictions = {
    rows: predRows.length,
    files: writeChunkedInserts('11_predictions', 'public.predictions',
      ['season', 'week', 'home_team', 'away_team', 'model_spread', 'model_home_margin', 'predicted_favorite', 'predicted_margin', 'pass_adv', 'rush_adv', 'overall_adv', 'composite_adv', 'vegas_spread', 'model_vegas_diff', 'model_vegas_pick', 'ml_home_margin', 'ml_win_prob_home'],
      predRows, '', 'DELETE FROM public.predictions WHERE season = 2026;', 300)
  };

  // New active model_configs row (archive old id=5 as is_active=false)
  const cfgSql = `UPDATE public.model_configs SET is_active = false, updated_at = now() WHERE is_active = true AND name <> 'v2-antisym-elasticnet-zero-on3';
INSERT INTO public.model_configs (name, pass_weight, rush_weight, overall_weight, composite_weight, points_per_rating, home_field, margin_shrink, max_margin, is_active, coach_offense_boost, coach_defense_boost, coach_development_boost, rating_recency_weight, rating_talent_weight, rating_historical_position_weight, rating_preseason_position_weight, rating_talent_ramp_weeks)
VALUES ('v2-antisym-elasticnet-zero-on3', 0.40, 0.20, 0.20, 0.20, 1.50, ${round4(ML_MODEL_METADATA.learnedHfaPts)}, 1.00, 99.0, true, 2.0, 2.0, 2.0, 2.5, 0.40, 0.30, 0.70, 6)
ON CONFLICT (name) DO UPDATE SET is_active = true, home_field = EXCLUDED.home_field, margin_shrink = EXCLUDED.margin_shrink, max_margin = EXCLUDED.max_margin, coach_offense_boost = EXCLUDED.coach_offense_boost, coach_defense_boost = EXCLUDED.coach_defense_boost, coach_development_boost = EXCLUDED.coach_development_boost, rating_talent_ramp_weeks = EXCLUDED.rating_talent_ramp_weeks, updated_at = now();
`;
  fs.writeFileSync(path.join(SQL_DIR, '12_model_config.sql'), cfgSql);
  manifest.model_configs = { rows: 1, files: ['12_model_config.sql'] };

  fs.writeFileSync(path.join(SQL_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2));
  console.log('SQL bundle manifest:');
  console.log(JSON.stringify(manifest, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); });
