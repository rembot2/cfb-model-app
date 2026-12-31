/**
 * Leak-free CFBD Player & Unit Rating Engine (Phase 3 — v3.5 Pure Custom, Zero On3).
 *
 * Strictly point-in-time: when building preseason position grades for season S,
 * uses ONLY player counting stats, PPA/usage, recruiting priors, team advanced
 * stats, Ridge opponent strength, and program development residuals from
 * seasons <= S - 1 (plus season S rosters and signing-day recruiting priors).
 */

import { isServiceAcademy } from './coach-vot';

export type EnginePositionGroup = 'QB' | 'RB' | 'WR' | 'TE' | 'OL' | 'DL' | 'LB' | 'CB' | 'S';
export type EnginePositionRatings = Record<EnginePositionGroup, number>;

export type EngineRosterPlayer = {
  cfbd_id: string | null;
  season: number;
  team: string;
  name: string;
  position: string;
  year: number | null;
  home_state: string | null;
  recruit_ids: string[];
  join_key: string;
};

export type EngineRecruitRecord = {
  id: string | null;
  year: number;
  name: string;
  position: string;
  state: string;
  rating: number;
};

export type EnginePlayerPpa = {
  season: number;
  cfbd_id: string | null;
  name: string;
  position: string;
  team: string;
  countable_plays: number;
  avg_all: number | null;
  avg_pass: number | null;
  avg_rush: number | null;
  tot_all: number | null;
};

export type EnginePlayerUsage = {
  season: number;
  cfbd_id: string | null;
  name: string;
  position: string;
  team: string;
  overall: number;
  pass: number;
  rush: number;
};

export type EnginePlayerPassing = {
  season: number;
  cfbd_id: string | null;
  name: string;
  team: string;
  att: number;
  comp: number;
  yds: number;
  td: number;
  int: number;
};

export type EnginePlayerRushing = {
  season: number;
  cfbd_id: string | null;
  name: string;
  team: string;
  car: number;
  yds: number;
  td: number;
};

export type EnginePlayerReceiving = {
  season: number;
  cfbd_id: string | null;
  name: string;
  team: string;
  rec: number;
  yds: number;
  td: number;
};

export type EnginePlayerDefStats = {
  season: number;
  cfbd_id: string | null;
  name: string;
  team: string;
  tfl: number;
  sacks: number;
  pd: number;
  hur: number;
  tot: number;
  solo?: number;
  int?: number;
};

export type EngineTeamSeasonStats = {
  season: number;
  team: string;
  games: number;
  passAttempts: number;
  passCompletions: number;
  netPassingYards: number;
  rushingAttempts: number;
  rushingYards: number;
  totalYards: number;
  sacks: number;
  tacklesForLoss: number;
  sacksAllowed: number | null;
  offPlays: number;
};

export type EngineTeamAdvSeason = {
  season: number;
  team: string;
  off_line_yards: number | null;
  off_stuff_rate: number | null;
  off_power_success: number | null;
  def_line_yards: number | null;
  def_stuff_rate: number | null;
  def_power_success: number | null;
  def_havoc_front7: number | null;
  def_havoc_db: number | null;
};

export type EngineTeamConf = {
  school: string;
  conference: string;
};

export type EngineReturningProd = {
  season: number;
  team: string;
  percent_ppa: number | null;
  usage: number | null;
};

export type PlayerEngineSeasonContext = {
  season: number;
  ridgeOffZ: Record<string, number>;
  ridgeDefZ: Record<string, number>;
  ridgeRushOffZ: Record<string, number>;
  ridgeRushDefZ: Record<string, number>;
  ridgePassDefZ: Record<string, number>;
  ridgePassOffZ?: Record<string, number>;
  avgOppDefZ: Record<string, number>;
  avgOppPassDefZ?: Record<string, number>;
  avgOppOffZ?: Record<string, number>;
  avgOppPassOffZ?: Record<string, number>;
  advByTeam: Map<string, EngineTeamAdvSeason>;
  talentByTeam?: Map<string, number>;
  gamesByTeam?: Map<string, number>;
};

export type SkillPlayerDetail = {
  name: string;
  cfbdId?: string | null;
  team: string;
  position: EnginePositionGroup;
  priorSchools: string[];
  year: number | null;
  weightedPlays: number;
  priorZ: number;
  prodZ: number | null;
  playerZ: number;
  starterScore: number;
  isTransfer: boolean;
  rating: number;
};

export type EngineUnitRatings = {
  rushOff: number;
  passOff: number;
  rushDef: number;
  passDef: number;
};

export type PlayerDepthRecord = {
  season: number;
  team: string;
  playerName: string;
  cfbdId: string | null;
  position: EnginePositionGroup;
  classYear: number | null;
  rating: number;
  weightedVol: number;
  priorZ: number;
  prodZ: number | null;
  isTransfer: boolean;
  prevTeam: string | null;
  depthRank: number;
  isStarter: boolean;
  conference?: string | null;
};

export const DEPTH_CHART_CAPS: Record<EnginePositionGroup, number> = {
  QB: 3,
  RB: 4,
  WR: 6,
  TE: 3,
  OL: 8,
  DL: 8,
  LB: 6,
  CB: 6,
  S: 4
};

export const STARTER_SLOTS: Record<EnginePositionGroup, number> = {
  QB: 1,
  RB: 1,
  WR: 3,
  TE: 1,
  OL: 5,
  DL: 4,
  LB: 3,
  CB: 2,
  S: 2
};

export type PlayerEngineResult = {
  season: number;
  ratingsByTeam: Record<string, EnginePositionRatings>;
  /** v3.6: standardized unit-level talent ratings matched to FBS unit spread. */
  unitRatingsByTeam: Record<string, EngineUnitRatings>;
  /** Phase 5: top projected depth-chart players per team/position for UI display & Supabase player_ratings. */
  depthChartPlayers: PlayerDepthRecord[];
  qbLeaderboard: SkillPlayerDetail[];
  rbLeaderboard: SkillPlayerDetail[];
  wrLeaderboard: SkillPlayerDetail[];
  teLeaderboard: SkillPlayerDetail[];
  dlLeaderboard: SkillPlayerDetail[];
  teamMatchStats: {
    rosterCount: number;
    matchedRecruit: number;
    matchedPriorStats: number;
    matchedPriorPpa: number;
    inferredYears: number;
    transfers: number;
    hasSacksAllowedPrev: boolean;
  };
};

export const ENGINE_DEPTH_WEIGHTS: Record<EnginePositionGroup, number[]> = {
  QB: [1],
  RB: [0.55, 0.35, 0.10],
  WR: [0.30, 0.25, 0.20, 0.15, 0.10],
  TE: [0.45, 0.40, 0.15],
  OL: [0.16, 0.15, 0.14, 0.13, 0.12, 0.10, 0.10, 0.10],
  DL: [0.22, 0.20, 0.18, 0.16, 0.12, 0.12],
  LB: [0.28, 0.24, 0.20, 0.14, 0.14],
  CB: [0.28, 0.24, 0.20, 0.14, 0.14],
  S: [0.45, 0.40, 0.15]
};

/** Empirical On3 team-unit std devs measured from 2024–2025 Supabase roster_players. */
export const ON3_EMPIRICAL_POS_STD: Record<EnginePositionGroup, number> = {
  QB: 5.5,
  RB: 4.4,
  WR: 3.3,
  TE: 3.8,
  OL: 3.8,
  DL: 4.0,
  LB: 3.8,
  CB: 3.6,
  S: 4.0
};

const SKILL_GROUPS: EnginePositionGroup[] = ['QB', 'RB', 'WR', 'TE'];
const DEF_GROUPS: EnginePositionGroup[] = ['DL', 'LB', 'CB', 'S'];
const ALL_GROUPS: EnginePositionGroup[] = ['QB', 'RB', 'WR', 'TE', 'OL', 'DL', 'LB', 'CB', 'S'];

const PRIOR_SHRINK_VOL: Record<EnginePositionGroup, number> = {
  QB: 180, // pass_att shrinkage (rush uses separate K_rush = 70)
  RB: 100,
  WR: 70,
  TE: 55,
  OL: 0,
  DL: 35,
  LB: 45,
  CB: 30,
  S: 55 // increased shrinkage so Safeties lean more on recruiting prior & unit context
};
const QB_RUSH_SHRINK_ATT = 70;
const DEFAULT_UNIT_TALENT_STD = 6.0;

const RECENCY_BY_LAG: Record<number, number> = { 1: 1.0, 2: 0.5, 3: 0.25 };
const UNRANKED_PRIOR_Z = -0.85;
const RECRUIT_SCALE = 0.45;
const BENCH_DECAY_TARGET = -0.35;
const FCS_CONF_RIDGE_Z = -1.25;
const UNIT_RATING_MEAN = 75;

function normName(name: unknown): string {
  return String(name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\b(jr|sr|ii|iii|iv|v)\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normState(s: unknown): string {
  return String(s || '').trim().toUpperCase();
}

export function normalizeEnginePosition(pos: unknown): EnginePositionGroup | null {
  const v = String(pos || '').toUpperCase().trim();
  if (v === 'QB') return 'QB';
  if (['RB', 'HB', 'FB'].includes(v)) return 'RB';
  if (v === 'WR') return 'WR';
  if (v === 'TE') return 'TE';
  if (['OL', 'OT', 'IOL', 'OG', 'C'].includes(v)) return 'OL';
  if (['DL', 'EDGE', 'DE', 'DT', 'NT'].includes(v)) return 'DL';
  if (['LB', 'ILB', 'OLB'].includes(v)) return 'LB';
  if (v === 'CB' || v === 'DB') return 'CB';
  if (['S', 'SAF', 'SS', 'FS'].includes(v)) return 'S';
  return null;
}

const mean = (arr: number[]) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
const stdDev = (arr: number[]) => {
  if (arr.length < 2) return 1;
  const m = mean(arr);
  return Math.sqrt(arr.reduce((s, v) => s + (v - m) ** 2, 0) / arr.length) || 1;
};
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const round2 = (v: number) => Math.round(v * 100) / 100;
const round3 = (v: number) => Math.round(v * 1000) / 1000;

function zToUnitRating(z: number, pos: EnginePositionGroup, stdOverride?: number): number {
  const s = stdOverride ?? ON3_EMPIRICAL_POS_STD[pos];
  return round2(clamp(UNIT_RATING_MEAN + z * s, 45, 99));
}

function fitTalentAcademyOls(talentZ: number[], academy: number[], ys: number[]) {
  const n = ys.length;
  if (n < 5 || talentZ.length !== n || academy.length !== n) {
    return { intercept: mean(ys), slope: 0, academyEffect: 0 };
  }
  const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const b = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const x = [1, talentZ[i], academy[i]];
    const y = ys[i];
    for (let r = 0; r < 3; r++) {
      b[r] += x[r] * y;
      for (let c = 0; c < 3; c++) A[r][c] += x[r] * x[c];
    }
  }
  A[0][0] += 1e-8;
  A[1][1] += 1e-8;
  A[2][2] += 1e-8;
  const M = A.map((row, r) => [...row, b[r]]);
  for (let col = 0; col < 3; col++) {
    let pivot = col;
    for (let r = col + 1; r < 3; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r;
    }
    [M[col], M[pivot]] = [M[pivot], M[col]];
    const div = M[col][col] || 1e-12;
    for (let j = col; j <= 3; j++) M[col][j] /= div;
    for (let r = 0; r < 3; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      for (let j = col; j <= 3; j++) M[r][j] -= factor * M[col][j];
    }
  }
  return { intercept: M[0][3], slope: M[1][3], academyEffect: M[2][3] };
}

function weightedZMap(
  entries: Array<{ key: string; value: number; weight: number }>
): Map<string, number> {
  const out = new Map<string, number>();
  if (!entries.length) return out;
  const wSum = entries.reduce((s, e) => s + Math.max(e.weight, 0), 0);
  if (wSum <= 0) return out;
  const m = entries.reduce((s, e) => s + e.value * Math.max(e.weight, 0), 0) / wSum;
  const variance = entries.reduce((s, e) => s + Math.max(e.weight, 0) * (e.value - m) ** 2, 0) / wSum;
  const sd = Math.sqrt(Math.max(variance, 1e-6));
  for (const e of entries) {
    out.set(e.key, clamp((e.value - m) / sd, -3.0, 3.0));
  }
  return out;
}

function devAgeBump(year: number): number {
  if (year === 2) return 0.15;
  if (year === 3) return 0.08;
  if (year === 4) return 0.02;
  return 0;
}

function olMaturityBump(year: number): number {
  if (year <= 1) return -0.25;
  if (year === 2) return 0;
  if (year === 3) return 0.15;
  return 0.25;
}

export type PlayerEngineInputs = {
  targetSeason: number;
  roster: EngineRosterPlayer[];
  /** Prior rosters keyed by season [S-4, S-1] for class-year inference, OL continuity & transfer history. */
  priorRosters?: Record<number, EngineRosterPlayer[]>;
  recruits: EngineRecruitRecord[];
  priorPpa: EnginePlayerPpa[];
  priorUsage: EnginePlayerUsage[];
  priorPassing?: EnginePlayerPassing[];
  priorRushing?: EnginePlayerRushing[];
  priorReceiving?: EnginePlayerReceiving[];
  priorDefStats: EnginePlayerDefStats[];
  teamSeasonStats?: EngineTeamSeasonStats[];
  /** Conference mapping per season for transfer tierShift (defaults to empty if omitted). */
  teamConferences?: Record<number, EngineTeamConf[]>;
  /** Prior seasons [S-4, S-1] Ridge + advanced team context + talent (for progDevZ). */
  seasonContexts: Record<number, PlayerEngineSeasonContext>;
  returningProd: EngineReturningProd[];
  oppAdjAlpha?: number;
  /** v3.6: opponent pass defense adjustment weight on QB passing PPA (default 0.12; swept vs 0.35–0.60). */
  qbOppAdjAlpha?: number;
  /** Optional uniform rating std dev override (default uses empirical On3 per-position std devs). */
  ratingStdOverride?: number;
  /** v3.6: FBS std dev for standardized 4 unit-level talent ratings (default 6.0; matches realistic FBS unit spread). */
  unitTalentStd?: number;
  /** v3.6: FBS mean for standardized 4 unit-level talent ratings (default 75). */
  unitTalentMean?: number;
};

type SeasonPlayerStat = {
  season: number;
  team: string;
  cfbd_id: string | null;
  name: string;
  pos: EnginePositionGroup;
  volume: number;
  usageAll: number;
  prodZ: number;
  games: number;
  rawRec: number;
  /** QB split passing vs rushing stats so rush attempts never inflate tiny passing samples. */
  passAtt?: number;
  passProdZ?: number;
  rushAtt?: number;
  rushProdZ?: number;
};

export function buildPlayerEngineRatings(inputs: PlayerEngineInputs): PlayerEngineResult {
  const {
    targetSeason,
    roster,
    priorRosters = {},
    recruits,
    priorPpa,
    priorUsage,
    priorPassing = [],
    priorRushing = [],
    priorReceiving = [],
    priorDefStats,
    teamSeasonStats = [],
    teamConferences = {},
    seasonContexts,
    returningProd
  } = inputs;

  const alpha = inputs.oppAdjAlpha ?? 0.12;
  const qbAlpha = inputs.qbOppAdjAlpha ?? 0.12;
  const unitStd = inputs.unitTalentStd ?? DEFAULT_UNIT_TALENT_STD;
  const unitMean = inputs.unitTalentMean ?? UNIT_RATING_MEAN;
  const minPriorSeason = targetSeason - 3;
  const maxPriorSeason = targetSeason - 1;
  const prevCtx = seasonContexts[maxPriorSeason];

  // 1. Index recruiting composite ratings (strictly class year <= targetSeason)
  const validRecruits = recruits.filter((r) => r.year <= targetSeason && Number.isFinite(r.rating));
  const recMean = mean(validRecruits.map((r) => r.rating));
  const recStd = stdDev(validRecruits.map((r) => r.rating));
  const recById = new Map<string, { rating: number; year: number }>();
  const recByNameState = new Map<string, { rating: number; year: number }>();

  for (const r of validRecruits) {
    if (r.id) recById.set(r.id, { rating: r.rating, year: r.year });
    const nk = normName(r.name);
    const st = normState(r.state);
    if (nk && st) {
      const k = `${nk}|${st}`;
      const prev = recByNameState.get(k);
      if (!prev || r.rating > prev.rating) {
        recByNameState.set(k, { rating: r.rating, year: r.year });
      }
    }
  }

  const lookupRecruit = (p: EngineRosterPlayer): { basePriorZ: number; matched: boolean; recruitYear: number | null } => {
    for (const rid of p.recruit_ids || []) {
      const hit = recById.get(String(rid));
      if (hit) {
        return {
          basePriorZ: clamp((hit.rating - recMean) / recStd, -2.0, 2.0) * RECRUIT_SCALE,
          matched: true,
          recruitYear: hit.year
        };
      }
    }
    const nk = normName(p.name);
    const st = normState(p.home_state);
    if (nk && st) {
      const hit = recByNameState.get(`${nk}|${st}`);
      if (hit) {
        return {
          basePriorZ: clamp((hit.rating - recMean) / recStd, -2.0, 2.0) * RECRUIT_SCALE,
          matched: true,
          recruitYear: hit.year
        };
      }
    }
    // Service academies never get penalized as -0.85 walk-ons for missing 247Sports profiles
    return {
      basePriorZ: isServiceAcademy(p.team) ? 0 : UNRANKED_PRIOR_Z,
      matched: false,
      recruitYear: null
    };
  };

  // 2. Index team season stats & games played
  const teamStatsKey = (s: number, t: string) => `${s}|${t}`;
  const teamStatsMap = new Map<string, EngineTeamSeasonStats>();
  for (const ts of teamSeasonStats) {
    if (ts.season >= minPriorSeason && ts.season <= maxPriorSeason) {
      teamStatsMap.set(teamStatsKey(ts.season, ts.team), ts);
    }
  }
  const getTeamGames = (s: number, t: string) =>
    Math.max(1, teamStatsMap.get(teamStatsKey(s, t))?.games || seasonContexts[s]?.gamesByTeam?.get(t) || 12);

  // 3. Index conference mapping & S-1 conference mean Ridge net z-scores for transfer tierShift
  const confBySeasonTeam = new Map<string, string>();
  for (const [yrStr, list] of Object.entries(teamConferences)) {
    const yr = Number(yrStr);
    for (const c of list) confBySeasonTeam.set(`${yr}|${c.school}`, c.conference);
  }
  const confMeanRidgeZ = new Map<string, number>();
  if (prevCtx) {
    const byConf = new Map<string, number[]>();
    for (const team of Object.keys(prevCtx.ridgeOffZ)) {
      const conf = confBySeasonTeam.get(`${maxPriorSeason}|${team}`) || 'Independent';
      const net = 0.5 * ((prevCtx.ridgeOffZ[team] ?? 0) + (prevCtx.ridgeDefZ[team] ?? 0));
      if (!byConf.has(conf)) byConf.set(conf, []);
      byConf.get(conf)!.push(net);
    }
    for (const [conf, vals] of byConf.entries()) {
      confMeanRidgeZ.set(conf, mean(vals));
    }
  }
  const getTierShift = (prevTeam: string, currTeam: string): number => {
    if (!prevTeam || prevTeam === currTeam) return 0;
    const prevConf = confBySeasonTeam.get(`${maxPriorSeason}|${prevTeam}`) ?? confBySeasonTeam.get(`${targetSeason}|${prevTeam}`);
    const currConf = confBySeasonTeam.get(`${targetSeason}|${currTeam}`) ?? confBySeasonTeam.get(`${maxPriorSeason}|${currTeam}`);
    const prevZ = prevConf ? (confMeanRidgeZ.get(prevConf) ?? FCS_CONF_RIDGE_Z) : FCS_CONF_RIDGE_Z;
    const currZ = currConf ? (confMeanRidgeZ.get(currConf) ?? 0) : 0;
    return currZ - prevZ;
  };

  // 4. Rolling [S-4, S-1] Program Development Residuals (with isServiceAcademy indicator)
  const progRushOffDevZ = new Map<string, number>();
  const progRushDefDevZ = new Map<string, number>();
  const progPassDefDevZ = new Map<string, number>();
  {
    const devAccum = new Map<string, { w: number; ro: number; rd: number; pd: number; n: number }>();
    for (let s = targetSeason - 4; s <= targetSeason - 1; s++) {
      const ctx = seasonContexts[s];
      if (!ctx) continue;
      const tList = Object.keys(ctx.ridgeOffZ);
      if (tList.length < 10) continue;
      const tRaw = tList.map((t) => ctx.talentByTeam?.get(t) ?? null);
      const validT = tRaw.filter((v): v is number => v !== null && Number.isFinite(v)).sort((a, b) => a - b);
      const medT = validT.length ? validT[validT.length >> 1] : 0;
      const filledT = tRaw.map((v) => (v !== null && Number.isFinite(v) ? v : medT));
      const mT = mean(filledT);
      const sdT = stdDev(filledT) || 1;
      const tz = filledT.map((v) => (v - mT) / sdT);
      const acad = tList.map((t) => (isServiceAcademy(t) ? 1 : 0));

      const fitRo = fitTalentAcademyOls(tz, acad, tList.map((t) => ctx.ridgeRushOffZ[t] ?? 0));
      const fitRd = fitTalentAcademyOls(tz, acad, tList.map((t) => ctx.ridgeRushDefZ[t] ?? 0));
      const fitPd = fitTalentAcademyOls(tz, acad, tList.map((t) => ctx.ridgePassDefZ[t] ?? 0));

      const yearsBack = targetSeason - s;
      const sf = Math.pow(0.7, yearsBack - 1) * (s === 2020 ? 0.5 : 1.0);
      tList.forEach((t, i) => {
        const resRo = (ctx.ridgeRushOffZ[t] ?? 0) - (fitRo.intercept + fitRo.slope * tz[i] + fitRo.academyEffect * acad[i]);
        const resRd = (ctx.ridgeRushDefZ[t] ?? 0) - (fitRd.intercept + fitRd.slope * tz[i] + fitRd.academyEffect * acad[i]);
        const resPd = (ctx.ridgePassDefZ[t] ?? 0) - (fitPd.intercept + fitPd.slope * tz[i] + fitPd.academyEffect * acad[i]);
        const cur = devAccum.get(t) || { w: 0, ro: 0, rd: 0, pd: 0, n: 0 };
        cur.w += sf;
        cur.ro += resRo * sf;
        cur.rd += resRd * sf;
        cur.pd += resPd * sf;
        cur.n += 1;
        devAccum.set(t, cur);
      });
    }
    for (const [t, a] of devAccum.entries()) {
      const shrink = a.n / (a.n + 2.0);
      progRushOffDevZ.set(t, clamp((a.ro / (a.w || 1)) * shrink, -2.0, 2.0));
      progRushDefDevZ.set(t, clamp((a.rd / (a.w || 1)) * shrink, -2.0, 2.0));
      progPassDefDevZ.set(t, clamp((a.pd / (a.w || 1)) * shrink, -2.0, 2.0));
    }
  }

  // 5. Build prior roster lookup for earliest season, S-1 team talent mean & OL continuity
  const earliestRosterYrById = new Map<string, number>();
  const earliestRosterYrByName = new Map<string, number>();
  const prevRosterOlIdsByTeam = new Map<string, Set<string>>();
  const prevRosterOlNamesByTeam = new Map<string, Set<string>>();
  const prevTeamById = new Map<string, string>();
  const prevTeamByName = new Map<string, string>();
  const prevTeamTalentZ = new Map<string, number>();

  for (let s = targetSeason - 4; s <= maxPriorSeason; s++) {
    const rList = priorRosters[s] || [];
    const talentSums = new Map<string, number[]>();
    for (const p of rList) {
      if (p.cfbd_id) {
        const cur = earliestRosterYrById.get(p.cfbd_id);
        if (cur === undefined || s < cur) earliestRosterYrById.set(p.cfbd_id, s);
        if (s === maxPriorSeason) prevTeamById.set(p.cfbd_id, p.team);
      }
      const nk = normName(p.name);
      if (nk) {
        const curN = earliestRosterYrByName.get(nk);
        if (curN === undefined || s < curN) earliestRosterYrByName.set(nk, s);
        if (s === maxPriorSeason) prevTeamByName.set(nk, p.team);
      }
      if (s === maxPriorSeason) {
        const rec = lookupRecruit(p);
        if (rec.matched) {
          if (!talentSums.has(p.team)) talentSums.set(p.team, []);
          talentSums.get(p.team)!.push(rec.basePriorZ);
        }
        if (normalizeEnginePosition(p.position) === 'OL') {
          if (p.cfbd_id) {
            if (!prevRosterOlIdsByTeam.has(p.team)) prevRosterOlIdsByTeam.set(p.team, new Set());
            prevRosterOlIdsByTeam.get(p.team)!.add(p.cfbd_id);
          }
          if (nk) {
            if (!prevRosterOlNamesByTeam.has(p.team)) prevRosterOlNamesByTeam.set(p.team, new Set());
            prevRosterOlNamesByTeam.get(p.team)!.add(nk);
          }
        }
      }
    }
    if (s === maxPriorSeason) {
      for (const [t, vals] of talentSums.entries()) {
        prevTeamTalentZ.set(t, mean(vals));
      }
    }
  }

  // Fallback team talent mean from targetSeason roster if S-1 roster wasn't provided
  const rosterByTeam = new Map<string, EngineRosterPlayer[]>();
  for (const p of roster) {
    if (!rosterByTeam.has(p.team)) rosterByTeam.set(p.team, []);
    rosterByTeam.get(p.team)!.push(p);
  }
  const teams = [...rosterByTeam.keys()].sort();
  for (const t of teams) {
    if (!prevTeamTalentZ.has(t)) {
      const vals = (rosterByTeam.get(t) || []).map((p) => lookupRecruit(p)).filter((r) => r.matched).map((r) => r.basePriorZ);
      prevTeamTalentZ.set(t, vals.length ? mean(vals) : 0);
    }
  }

  // 6. Index raw player stats per (season, team, cfbd_id/normName) — NO inferPlays()!
  const pKey = (s: number, team: string, id: string | null, name: string) =>
    id ? `${s}|id:${id}|${team}` : `${s}|n:${normName(name)}|${team}`;

  const passByKey = new Map<string, EnginePlayerPassing>();
  const rushByKey = new Map<string, EnginePlayerRushing>();
  const recByKey = new Map<string, EnginePlayerReceiving>();
  const defByKey = new Map<string, EnginePlayerDefStats>();
  const ppaByKey = new Map<string, EnginePlayerPpa>();
  const usageByKey = new Map<string, EnginePlayerUsage>();
  const earliestStatYrById = new Map<string, number>();
  const earliestStatYrByName = new Map<string, number>();

  const recordStatYr = (s: number, id: string | null, name: string) => {
    if (id) {
      const cur = earliestStatYrById.get(id);
      if (cur === undefined || s < cur) earliestStatYrById.set(id, s);
    }
    const nk = normName(name);
    if (nk) {
      const curN = earliestStatYrByName.get(nk);
      if (curN === undefined || s < curN) earliestStatYrByName.set(nk, s);
    }
  };

  for (const r of priorPassing) {
    if (r.season < minPriorSeason || r.season > maxPriorSeason) continue;
    passByKey.set(pKey(r.season, r.team, r.cfbd_id, r.name), r);
    if (r.att > 0) recordStatYr(r.season, r.cfbd_id, r.name);
  }
  for (const r of priorRushing) {
    if (r.season < minPriorSeason || r.season > maxPriorSeason) continue;
    rushByKey.set(pKey(r.season, r.team, r.cfbd_id, r.name), r);
    if (r.car > 0) recordStatYr(r.season, r.cfbd_id, r.name);
  }
  for (const r of priorReceiving) {
    if (r.season < minPriorSeason || r.season > maxPriorSeason) continue;
    recByKey.set(pKey(r.season, r.team, r.cfbd_id, r.name), r);
    if (r.rec > 0) recordStatYr(r.season, r.cfbd_id, r.name);
  }
  for (const r of priorDefStats) {
    if (r.season < minPriorSeason || r.season > maxPriorSeason) continue;
    defByKey.set(pKey(r.season, r.team, r.cfbd_id, r.name), r);
    if (r.tot > 0 || r.tfl > 0 || r.sacks > 0 || r.pd > 0) recordStatYr(r.season, r.cfbd_id, r.name);
  }
  for (const r of priorPpa) {
    if (r.season < minPriorSeason || r.season > maxPriorSeason) continue;
    ppaByKey.set(pKey(r.season, r.team, r.cfbd_id, r.name), r);
  }
  for (const r of priorUsage) {
    if (r.season < minPriorSeason || r.season > maxPriorSeason) continue;
    usageByKey.set(pKey(r.season, r.team, r.cfbd_id, r.name), r);
  }

  // Build position lookup from prior rosters & PPA rows
  const posByIdSeason = new Map<string, EnginePositionGroup>();
  const posByNameTeamSeason = new Map<string, EnginePositionGroup>();
  for (let s = minPriorSeason; s <= maxPriorSeason; s++) {
    for (const r of priorRosters[s] || []) {
      const pos = normalizeEnginePosition(r.position);
      if (!pos) continue;
      if (r.cfbd_id) posByIdSeason.set(`${s}|${r.cfbd_id}`, pos);
      posByNameTeamSeason.set(`${s}|${r.team}|${normName(r.name)}`, pos);
    }
  }
  for (const r of priorPpa) {
    const pos = normalizeEnginePosition(r.position);
    if (!pos || r.season < minPriorSeason || r.season > maxPriorSeason) continue;
    if (r.cfbd_id && !posByIdSeason.has(`${r.season}|${r.cfbd_id}`)) posByIdSeason.set(`${r.season}|${r.cfbd_id}`, pos);
    const k = `${r.season}|${r.team}|${normName(r.name)}`;
    if (!posByNameTeamSeason.has(k)) posByNameTeamSeason.set(k, pos);
  }
  for (const p of roster) {
    const pos = normalizeEnginePosition(p.position);
    if (!pos) continue;
    if (p.cfbd_id) {
      for (let s = minPriorSeason; s <= maxPriorSeason; s++) {
        if (!posByIdSeason.has(`${s}|${p.cfbd_id}`)) posByIdSeason.set(`${s}|${p.cfbd_id}`, pos);
      }
    }
  }

  // 7. Compute per-season standardized player prodZ for each position across [S-3, S-1]
  const statsById = new Map<string, SeasonPlayerStat[]>();
  const statsByName = new Map<string, SeasonPlayerStat[]>();

  const pushStat = (rec: SeasonPlayerStat) => {
    if (rec.cfbd_id) {
      if (!statsById.has(rec.cfbd_id)) statsById.set(rec.cfbd_id, []);
      statsById.get(rec.cfbd_id)!.push(rec);
    }
    const nk = normName(rec.name);
    if (nk) {
      if (!statsByName.has(nk)) statsByName.set(nk, []);
      statsByName.get(nk)!.push(rec);
    }
  };

  for (let s = minPriorSeason; s <= maxPriorSeason; s++) {
    const ctx = seasonContexts[s];
    // Team RB carries and team passing totals for market share & relative YPC
    const teamRbCarries = new Map<string, number>();
    const teamRbYards = new Map<string, number>();
    const teamPassYds = new Map<string, number>();
    const teamComp = new Map<string, number>();

    for (const [k, ts] of teamStatsMap.entries()) {
      if (ts.season !== s) continue;
      if (ts.netPassingYards > 0) teamPassYds.set(ts.team, ts.netPassingYards);
      if (ts.passCompletions > 0) teamComp.set(ts.team, ts.passCompletions);
    }

    // Collect candidates per position
    type RawQB = { key: string; team: string; id: string | null; name: string; vol: number; att: number; rushCar: number; usage: number; passPpa: number | null; rushPpa: number | null; rushYpg: number; ypa: number; compPct: number; intRate: number; tdIntRatio: number; games: number };
    type RawRB = { key: string; team: string; id: string | null; name: string; vol: number; car: number; yds: number; usage: number; rushPpa: number | null; recPpa: number | null; recPg: number; games: number };
    type RawWRTE = { key: string; team: string; id: string | null; name: string; pos: 'WR' | 'TE'; vol: number; rec: number; yds: number; td: number; usage: number; recPpa: number | null; teamPy: number; teamCmp: number; games: number };
    type RawDEF = { key: string; team: string; id: string | null; name: string; pos: 'DL' | 'LB' | 'CB' | 'S'; vol: number; usage: number; sacksPg: number; tflPg: number; hurTotPg: number; totPg: number; sacksHurPg: number; pdIntPg: number; pdPg: number; intPg: number; oppOffAdj: number; games: number };

    const qbs: RawQB[] = [];
    const rbs: RawRB[] = [];
    const wrs: RawWRTE[] = [];
    const tes: RawWRTE[] = [];
    const defs: Record<'DL' | 'LB' | 'CB' | 'S', RawDEF[]> = { DL: [], LB: [], CB: [], S: [] };

    // Union of keys seen in passing/rushing/receiving/usage/ppa
    const offKeys = new Set<string>([
      ...passByKey.keys(),
      ...rushByKey.keys(),
      ...recByKey.keys(),
      ...usageByKey.keys()
    ]);

    for (const k of offKeys) {
      if (!k.startsWith(`${s}|`)) continue;
      const pa = passByKey.get(k);
      const ru = rushByKey.get(k);
      const rc = recByKey.get(k);
      const us = usageByKey.get(k);
      const pp = ppaByKey.get(k);
      const team = pa?.team ?? ru?.team ?? rc?.team ?? us?.team ?? pp?.team ?? '';
      if (!team) continue;
      const id = pa?.cfbd_id ?? ru?.cfbd_id ?? rc?.cfbd_id ?? us?.cfbd_id ?? pp?.cfbd_id ?? null;
      const name = pa?.name ?? ru?.name ?? rc?.name ?? us?.name ?? pp?.name ?? '';
      const pos = (id && posByIdSeason.get(`${s}|${id}`))
        || posByNameTeamSeason.get(`${s}|${team}|${normName(name)}`)
        || normalizeEnginePosition(us?.position ?? pp?.position)
        || (pa && pa.att >= 15 ? 'QB' : null);
      if (!pos) continue;

      const ts = teamStatsMap.get(teamStatsKey(s, team));
      const games = getTeamGames(s, team);
      const teamPlays = ts?.offPlays && ts.offPlays > 0 ? ts.offPlays : games * 68;
      const usageAll = us?.overall ?? 0;

      if (pos === 'QB') {
        const att = pa?.att ?? 0;
        const rushCar = ru?.car ?? 0;
        const vol = (att + rushCar) > 0 ? att + rushCar : Math.round(usageAll * teamPlays);
        if (vol < 5) continue;
        const oppPassDefZ = ctx?.avgOppPassDefZ?.[team] ?? ctx?.avgOppDefZ?.[team] ?? 0;
        const passPpa = pp?.avg_pass != null ? pp.avg_pass + qbAlpha * oppPassDefZ : (pp?.avg_all != null ? pp.avg_all + qbAlpha * oppPassDefZ : null);
        const ypa = att > 0 ? ((pa?.yds ?? 0) / att) + 0.25 * oppPassDefZ : 0;
        const compPct = att > 0 ? (pa?.comp ?? 0) / att : 0;
        const intRate = att > 0 ? (pa?.int ?? 0) / att : 0;
        const tdIntRatio = ((pa?.td ?? 0) + 1) / ((pa?.int ?? 0) + 1);
        qbs.push({
          key: k, team, id, name, vol, att, rushCar, usage: usageAll,
          passPpa, rushPpa: pp?.avg_rush ?? null, rushYpg: (ru?.yds ?? 0) / games,
          ypa, compPct, intRate, tdIntRatio, games
        });
      } else if (pos === 'RB') {
        const car = ru?.car ?? 0;
        const recCount = rc?.rec ?? 0;
        const vol = (car + recCount) > 0 ? car + recCount : Math.round(usageAll * teamPlays);
        if (vol < 5) continue;
        teamRbCarries.set(team, (teamRbCarries.get(team) || 0) + car);
        teamRbYards.set(team, (teamRbYards.get(team) || 0) + (ru?.yds ?? 0));
        const oppDefZ = ctx?.avgOppDefZ?.[team] ?? 0;
        rbs.push({
          key: k, team, id, name, vol, car, yds: ru?.yds ?? 0, usage: usageAll,
          rushPpa: pp?.avg_rush != null ? pp.avg_rush + alpha * oppDefZ : (pp?.avg_all != null ? pp.avg_all + alpha * oppDefZ : null),
          recPpa: pp?.avg_pass != null ? pp.avg_pass + alpha * oppDefZ : null,
          recPg: recCount / games, games
        });
      } else if (pos === 'WR' || pos === 'TE') {
        const recCount = rc?.rec ?? 0;
        const vol = Math.round(Math.max(recCount * 1.5, usageAll * teamPlays));
        if (vol < 5 && recCount < 2) continue;
        const oppPassDefZ = ctx?.avgOppPassDefZ?.[team] ?? ctx?.avgOppDefZ?.[team] ?? 0;
        const teamPy = teamPassYds.get(team) ?? Math.max(1500, games * 200);
        const teamCmp = teamComp.get(team) ?? Math.max(140, games * 18);
        const obj: RawWRTE = {
          key: k, team, id, name, pos, vol, rec: recCount, yds: rc?.yds ?? 0, td: rc?.td ?? 0, usage: usageAll,
          recPpa: pp?.avg_pass != null ? pp.avg_pass + alpha * oppPassDefZ : (pp?.avg_all != null ? pp.avg_all + alpha * oppPassDefZ : null),
          teamPy, teamCmp, games
        };
        if (pos === 'WR') wrs.push(obj);
        else tes.push(obj);
      }
    }

    // Standardize QBs (v3.6: split pass vs rush shrinkage, no prevTeamSupportZ penalty)
    const qbPassPpaZ = weightedZMap(qbs.filter((q) => q.passPpa !== null && q.att >= 15).map((q) => ({ key: q.key, value: q.passPpa!, weight: q.att })));
    const qbRushPpaZ = weightedZMap(qbs.filter((q) => q.rushPpa !== null && q.rushCar >= 10).map((q) => ({ key: q.key, value: q.rushPpa!, weight: q.rushCar })));
    const qbRushYpgZ = weightedZMap(qbs.map((q) => ({ key: q.key, value: q.rushYpg, weight: Math.max(q.rushCar, 5) })));
    const qbYpaZ = weightedZMap(qbs.filter((q) => q.att >= 15).map((q) => ({ key: q.key, value: q.ypa, weight: q.att })));
    const qbCompZ = weightedZMap(qbs.filter((q) => q.att >= 15).map((q) => ({ key: q.key, value: q.compPct, weight: q.att })));
    const qbIntZ = weightedZMap(qbs.filter((q) => q.att >= 15).map((q) => ({ key: q.key, value: -q.intRate, weight: q.att })));
    const qbTdIntZ = weightedZMap(qbs.filter((q) => q.att >= 15).map((q) => ({ key: q.key, value: q.tdIntRatio, weight: q.att })));
    for (const q of qbs) {
      const dualZ = 0.5 * (qbRushPpaZ.get(q.key) ?? 0) + 0.5 * (qbRushYpgZ.get(q.key) ?? 0);
      const effZ = 0.5 * (qbYpaZ.get(q.key) ?? 0) + 0.5 * (qbCompZ.get(q.key) ?? 0);
      const toZ = 0.65 * (qbIntZ.get(q.key) ?? 0) + 0.35 * (qbTdIntZ.get(q.key) ?? 0);
      // Normalized passing composite (0.50 + 0.15 + 0.15 = 0.80 -> reweighted within pass sleeve)
      const passProdZ = clamp((0.50 * (qbPassPpaZ.get(q.key) ?? 0) + 0.15 * effZ + 0.15 * toZ) / 0.80, -3, 3);
      const rushProdZ = clamp(dualZ, -3, 3);
      const prodZ = clamp(0.80 * passProdZ + 0.20 * rushProdZ, -3, 3);
      pushStat({
        season: s, team: q.team, cfbd_id: q.id, name: q.name, pos: 'QB',
        volume: q.vol, usageAll: q.usage, prodZ, games: q.games, rawRec: 0,
        passAtt: q.att, passProdZ, rushAtt: q.rushCar, rushProdZ
      });
    }

    // Standardize RBs (K=100)
    const rbRushPpaZ = weightedZMap(rbs.filter((r) => r.rushPpa !== null && r.car >= 10).map((r) => ({ key: r.key, value: r.rushPpa!, weight: r.car })));
    const rbRelYpcRaw = rbs.map((r) => {
      const totCar = teamRbCarries.get(r.team) || 0;
      const totYds = teamRbYards.get(r.team) || 0;
      const otherCar = totCar - r.car;
      const otherYpc = otherCar >= 15 ? (totYds - r.yds) / otherCar : 4.5;
      const myYpc = r.car > 0 ? r.yds / r.car : otherYpc;
      const rel = (myYpc - otherYpc) * (r.car / (r.car + 40));
      return { key: r.key, value: rel, weight: Math.max(r.car, 5) };
    });
    const rbRelYpcZ = weightedZMap(rbRelYpcRaw);
    const rbShareZ = weightedZMap(rbs.map((r) => ({ key: r.key, value: r.car / Math.max(teamRbCarries.get(r.team) || 1, 1), weight: Math.max(r.vol, 5) })));
    const rbRecPpaZ = weightedZMap(rbs.filter((r) => r.recPpa !== null).map((r) => ({ key: r.key, value: r.recPpa!, weight: Math.max(r.vol, 5) })));
    const rbRecPgZ = weightedZMap(rbs.map((r) => ({ key: r.key, value: r.recPg, weight: Math.max(r.vol, 5) })));
    for (const r of rbs) {
      const recZ = 0.5 * (rbRecPpaZ.get(r.key) ?? 0) + 0.5 * (rbRecPgZ.get(r.key) ?? 0);
      const prodZ =
        0.35 * (rbRushPpaZ.get(r.key) ?? 0) +
        0.25 * (rbRelYpcZ.get(r.key) ?? 0) +
        0.25 * (rbShareZ.get(r.key) ?? 0) +
        0.15 * recZ;
      pushStat({ season: s, team: r.team, cfbd_id: r.id, name: r.name, pos: 'RB', volume: r.vol, usageAll: r.usage, prodZ: clamp(prodZ, -3, 3), games: r.games, rawRec: 0 });
    }

    // Standardize WR & TE
    const standardizePassCatchers = (list: RawWRTE[], pos: 'WR' | 'TE') => {
      const recPpaZ = weightedZMap(list.filter((w) => w.recPpa !== null && w.rec >= 5).map((w) => ({ key: w.key, value: w.recPpa!, weight: w.vol })));
      const yardShareZ = weightedZMap(list.map((w) => ({ key: w.key, value: w.yds / Math.max(w.teamPy, 1), weight: Math.max(w.vol, 5) })));
      const usageAllZ = weightedZMap(list.map((w) => ({ key: w.key, value: w.usage, weight: Math.max(w.vol, 5) })));
      const recShareZ = weightedZMap(list.map((w) => ({ key: w.key, value: w.rec / Math.max(w.teamCmp, 1), weight: Math.max(w.vol, 5) })));
      const yprZ = weightedZMap(list.filter((w) => w.rec >= 5).map((w) => ({ key: w.key, value: w.yds / w.rec, weight: w.rec })));
      const tdRateZ = weightedZMap(list.filter((w) => w.rec >= 5).map((w) => ({ key: w.key, value: w.td / w.rec, weight: w.rec })));
      for (const w of list) {
        const usageZ = 0.5 * (usageAllZ.get(w.key) ?? 0) + 0.5 * (recShareZ.get(w.key) ?? 0);
        const effZ = 0.5 * (yprZ.get(w.key) ?? 0) + 0.5 * (tdRateZ.get(w.key) ?? 0);
        const prodZ = pos === 'WR'
          ? 0.35 * (recPpaZ.get(w.key) ?? 0) + 0.40 * (yardShareZ.get(w.key) ?? 0) + 0.15 * usageZ + 0.10 * effZ
          : 0.40 * (recPpaZ.get(w.key) ?? 0) + 0.35 * (yardShareZ.get(w.key) ?? 0) + 0.25 * usageZ;
        pushStat({ season: s, team: w.team, cfbd_id: w.id, name: w.name, pos, volume: w.vol, usageAll: w.usage, prodZ: clamp(prodZ, -3, 3), games: w.games, rawRec: w.rec });
      }
    };
    standardizePassCatchers(wrs, 'WR');
    standardizePassCatchers(tes, 'TE');

    // Defensive players (DL / LB / CB / S)
    for (const [k, d] of defByKey.entries()) {
      if (!k.startsWith(`${s}|`)) continue;
      const pos = (d.cfbd_id && posByIdSeason.get(`${s}|${d.cfbd_id}`))
        || posByNameTeamSeason.get(`${s}|${d.team}|${normName(d.name)}`);
      if (!pos || !DEF_GROUPS.includes(pos)) continue;
      const ints = d.int ?? 0;
      const solo = d.solo ?? 0;
      const vol = solo > 0
        ? solo + 0.5 * Math.max(0, d.tot - solo) + 2 * d.tfl + 2.5 * d.sacks + 2 * d.pd + 3 * ints + d.hur
        : d.tot + 2 * d.tfl + 2 * d.sacks + 2 * d.pd + 3 * ints + d.hur;
      if (vol <= 0) continue;
      const games = getTeamGames(s, d.team);
      const isSecondary = pos === 'CB' || pos === 'S';
      const oppOffAdj = isSecondary
        ? (ctx?.avgOppPassOffZ?.[d.team] ?? ctx?.avgOppOffZ?.[d.team] ?? 0)
        : (ctx?.avgOppOffZ?.[d.team] ?? 0);
      defs[pos as 'DL' | 'LB' | 'CB' | 'S'].push({
        key: k, team: d.team, id: d.cfbd_id, name: d.name, pos: pos as 'DL' | 'LB' | 'CB' | 'S',
        vol, usage: 0,
        sacksPg: d.sacks / games,
        tflPg: d.tfl / games,
        hurTotPg: (d.hur + d.tot) / games,
        totPg: d.tot / games,
        sacksHurPg: (d.sacks + d.hur) / games,
        pdIntPg: (d.pd + ints) / games,
        pdPg: d.pd / games,
        intPg: ints / games,
        oppOffAdj,
        games
      });
    }

    for (const pos of ['DL', 'LB', 'CB', 'S'] as const) {
      const list = defs[pos];
      if (!list.length) continue;
      const sacksZ = weightedZMap(list.map((d) => ({ key: d.key, value: d.sacksPg, weight: Math.max(d.vol, 5) })));
      const tflZ = weightedZMap(list.map((d) => ({ key: d.key, value: d.tflPg, weight: Math.max(d.vol, 5) })));
      const hurTotZ = weightedZMap(list.map((d) => ({ key: d.key, value: d.hurTotPg, weight: Math.max(d.vol, 5) })));
      const totZ = weightedZMap(list.map((d) => ({ key: d.key, value: d.totPg, weight: Math.max(d.vol, 5) })));
      const shZ = weightedZMap(list.map((d) => ({ key: d.key, value: d.sacksHurPg, weight: Math.max(d.vol, 5) })));
      const pdiZ = weightedZMap(list.map((d) => ({ key: d.key, value: d.pdIntPg, weight: Math.max(d.vol, 5) })));
      const pdZ = weightedZMap(list.map((d) => ({ key: d.key, value: d.pdPg, weight: Math.max(d.vol, 5) })));
      const intZ = weightedZMap(list.map((d) => ({ key: d.key, value: d.intPg, weight: Math.max(d.vol, 5) })));

      for (const d of list) {
        let baseProd = 0;
        if (pos === 'DL') baseProd = 0.45 * (sacksZ.get(d.key) ?? 0) + 0.35 * (tflZ.get(d.key) ?? 0) + 0.20 * (hurTotZ.get(d.key) ?? 0);
        else if (pos === 'LB') baseProd = 0.35 * (totZ.get(d.key) ?? 0) + 0.35 * (tflZ.get(d.key) ?? 0) + 0.15 * (shZ.get(d.key) ?? 0) + 0.15 * (pdiZ.get(d.key) ?? 0);
        else if (pos === 'CB') baseProd = 0.45 * (pdZ.get(d.key) ?? 0) + 0.30 * (intZ.get(d.key) ?? 0) + 0.25 * (totZ.get(d.key) ?? 0);
        // v3.6 Safety: drop raw totPerGameZ (bad defenses inflate safety tackles)
        else baseProd = 0.45 * (pdZ.get(d.key) ?? 0) + 0.40 * (intZ.get(d.key) ?? 0) + 0.15 * (tflZ.get(d.key) ?? 0);
        const prodZ = clamp(baseProd + 0.12 * d.oppOffAdj, -3, 3);
        pushStat({ season: s, team: d.team, cfbd_id: d.id, name: d.name, pos, volume: d.vol, usageAll: 0, prodZ, games: d.games, rawRec: 0 });
      }
    }
  }

  // 8. Team-level S-1 unit efficiency z-scores (OL / DL / LB / CB / S)
  const zFromTeamFn = (fn: (team: string) => number | null, invert = false) => {
    const raw = teams.map((t) => fn(t));
    const valid = raw.filter((v): v is number => v !== null && Number.isFinite(v));
    const m = mean(valid);
    const s = stdDev(valid);
    const out: Record<string, number> = {};
    teams.forEach((t, i) => {
      const v = raw[i];
      const z = v !== null && Number.isFinite(v) ? (v - m) / s : 0;
      out[t] = invert ? -z : z;
    });
    return out;
  };

  const hasSacksAllowedPrev = teamSeasonStats.some(
    (ts) => ts.season === maxPriorSeason && ts.sacksAllowed !== null && Number.isFinite(ts.sacksAllowed)
  );
  const olLineYardsZ = zFromTeamFn((t) => prevCtx?.advByTeam.get(t)?.off_line_yards ?? null);
  const olPowerSuccessZ = zFromTeamFn((t) => prevCtx?.advByTeam.get(t)?.off_power_success ?? null);
  const olSackRateZ = hasSacksAllowedPrev
    ? zFromTeamFn((t) => {
        const ts = teamStatsMap.get(teamStatsKey(maxPriorSeason, t));
        if (!ts || ts.sacksAllowed === null || ts.passAttempts <= 0) return null;
        return ts.sacksAllowed / (ts.passAttempts + ts.sacksAllowed);
      }, true)
    : Object.fromEntries(teams.map((t) => [t, 0]));
  const defStuffRateZ = zFromTeamFn((t) => prevCtx?.advByTeam.get(t)?.def_stuff_rate ?? null);
  const defHavocF7Z = zFromTeamFn((t) => prevCtx?.advByTeam.get(t)?.def_havoc_front7 ?? null);
  const defHavocDbZ = zFromTeamFn((t) => prevCtx?.advByTeam.get(t)?.def_havoc_db ?? null);
  // v3.6: Defensive sack rate (sacks/game from team-season-stats, falling back to summed player sacks/game)
  const playerDefSacksByTeam = new Map<string, number>();
  for (const d of priorDefStats) {
    if (d.season === maxPriorSeason) {
      playerDefSacksByTeam.set(d.team, (playerDefSacksByTeam.get(d.team) || 0) + (d.sacks || 0));
    }
  }
  const teamSackRateZ = zFromTeamFn((t) => {
    const games = getTeamGames(maxPriorSeason, t);
    const ts = teamStatsMap.get(teamStatsKey(maxPriorSeason, t));
    const sacks = ts && Number.isFinite(ts.sacks) ? ts.sacks : (playerDefSacksByTeam.get(t) ?? null);
    if (sacks === null) return null;
    return sacks / games;
  });

  const olUnitEffZ: Record<string, number> = {};
  for (const t of teams) {
    const rushOff = prevCtx?.ridgeRushOffZ[t] ?? 0;
    olUnitEffZ[t] = hasSacksAllowedPrev
      ? 0.45 * rushOff + 0.25 * olLineYardsZ[t] + 0.15 * olPowerSuccessZ[t] + 0.15 * olSackRateZ[t]
      : 0.53 * rushOff + 0.29 * olLineYardsZ[t] + 0.18 * olPowerSuccessZ[t];
  }

  // Returning production continuity maps
  const returningOffMap = new Map<string, number>();
  const returningDefMap = new Map<string, number>();
  for (const rp of returningProd) {
    if (rp.season === targetSeason && rp.percent_ppa !== null) {
      returningOffMap.set(rp.team, clamp(rp.percent_ppa, 0, 1));
    }
  }
  // Estimate S-1 def returning production from returning defensive activity volume
  const prevDefTotVol = new Map<string, number>();
  for (const d of priorDefStats) {
    if (d.season !== maxPriorSeason) continue;
    const v = d.tot + 2 * d.tfl + 2 * d.sacks + 2 * d.pd;
    prevDefTotVol.set(d.team, (prevDefTotVol.get(d.team) || 0) + v);
  }

  // Helper: infer player class year reliably even when CFBD reports year = 1 uniformly
  let inferredYearCount = 0;
  const resolveClassYear = (p: EngineRosterPlayer, recruitYear: number | null): number => {
    const eStat = (p.cfbd_id && earliestStatYrById.get(p.cfbd_id)) ?? earliestStatYrByName.get(normName(p.name));
    const eRos = (p.cfbd_id && earliestRosterYrById.get(p.cfbd_id)) ?? earliestRosterYrByName.get(normName(p.name));
    let est = p.year != null && p.year >= 1 && p.year <= 6 ? p.year : 1;
    let inferred = false;
    if (recruitYear !== null && recruitYear <= targetSeason) {
      const y = clamp(targetSeason - recruitYear + 1, 1, 6);
      if (y > est) { est = y; inferred = true; }
    }
    const earliest = [eStat, eRos].filter((x): x is number => x !== undefined);
    if (earliest.length) {
      const y = clamp(targetSeason - Math.min(...earliest) + 1, 1, 6);
      if (y > est) { est = y; inferred = true; }
    }
    if (inferred) inferredYearCount++;
    return est;
  };

  // 9. Score every rostered player across all 9 positions
  const detailsByTeamPos = new Map<string, Partial<Record<EnginePositionGroup, SkillPlayerDetail[]>>>();
  const unitRosterRaw = new Map<string, Partial<Record<EnginePositionGroup, number>>>();
  const olContinuityByTeam = new Map<string, number>();

  let matchedRecruit = 0;
  let matchedPriorStats = 0;
  let matchedPriorPpa = 0;
  let transfersCount = 0;

  for (const team of teams) {
    const players = rosterByTeam.get(team) || [];
    const byPos = new Map<EnginePositionGroup, EngineRosterPlayer[]>();
    let retDefNum = 0;

    for (const p of players) {
      const pos = normalizeEnginePosition(p.position);
      if (pos) {
        if (!byPos.has(pos)) byPos.set(pos, []);
        byPos.get(pos)!.push(p);
      }
      if (p.cfbd_id) {
        const dPrev = defByKey.get(pKey(maxPriorSeason, team, p.cfbd_id, p.name));
        if (dPrev) retDefNum += dPrev.tot + 2 * dPrev.tfl + 2 * dPrev.sacks + 2 * dPrev.pd;
      }
    }
    const defDenom = prevDefTotVol.get(team) || 0;
    returningDefMap.set(team, defDenom > 0 ? clamp(retDefNum / defDenom, 0, 1) : 0.5);

    detailsByTeamPos.set(team, {});
    unitRosterRaw.set(team, {});
    const academy = isServiceAcademy(team);

    for (const pos of [...SKILL_GROUPS, ...DEF_GROUPS]) {
      const groupPlayers = byPos.get(pos) || [];
      const details: SkillPlayerDetail[] = [];
      const baseK = PRIOR_SHRINK_VOL[pos];
      const isDef = DEF_GROUPS.includes(pos);

      for (const p of groupPlayers) {
        const rec = lookupRecruit(p);
        if (rec.matched) matchedRecruit++;
        const yr = resolveClassYear(p, rec.recruitYear);

        const histRaw = (p.cfbd_id && statsById.get(p.cfbd_id))
          ? statsById.get(p.cfbd_id)!
          : (statsByName.get(normName(p.name)) || []).filter((h) => h.pos === pos && h.team === team);
        const hist = histRaw.filter((h) => h.season >= minPriorSeason && h.season <= maxPriorSeason);

        if (hist.length > 0) matchedPriorStats++;
        if (p.cfbd_id && priorPpa.some((r) => r.cfbd_id === p.cfbd_id && r.season >= minPriorSeason && r.season <= maxPriorSeason)) {
          matchedPriorPpa++;
        }

        let wVol = 0;
        let wProdSum = 0;
        let wPassAtt = 0;
        let wPassProdSum = 0;
        let wRushAtt = 0;
        let wRushProdSum = 0;
        let lastYrVol = 0;
        let lastYrUsage = 0;
        let lastYrRec = 0;
        let mostRecentTeam: string | null = null;
        let mostRecentSeason = 0;
        const priorSchools = new Set<string>();

        for (const h of hist) {
          const lag = targetSeason - h.season;
          const rw = RECENCY_BY_LAG[lag] ?? 0;
          if (rw <= 0) continue;
          const effVol = h.volume * rw;
          wVol += effVol;
          wProdSum += h.prodZ * effVol;
          if (pos === 'QB') {
            const pAtt = (h.passAtt ?? 0) * rw;
            const rAtt = (h.rushAtt ?? 0) * rw;
            if (pAtt > 0) { wPassAtt += pAtt; wPassProdSum += (h.passProdZ ?? h.prodZ) * pAtt; }
            if (rAtt > 0) { wRushAtt += rAtt; wRushProdSum += (h.rushProdZ ?? 0) * rAtt; }
          }
          priorSchools.add(h.team);
          if (lag === 1) {
            lastYrVol += h.volume;
            lastYrUsage = Math.max(lastYrUsage, h.usageAll);
            lastYrRec += h.rawRec;
          }
          if (h.season >= mostRecentSeason) {
            mostRecentSeason = h.season;
            mostRecentTeam = h.team;
          }
        }

        const prevRosterTeam = (p.cfbd_id && prevTeamById.get(p.cfbd_id)) || mostRecentTeam;
        const isTransfer = Boolean(prevRosterTeam && prevRosterTeam !== team);
        if (isTransfer) transfersCount++;

        // Earned Starting Job Bump (pull negative HS recruiting prior 50% toward prior team's talent mean)
        let priorZ = rec.basePriorZ;
        const isStarterVol =
          (pos === 'QB' && lastYrVol >= 150) ||
          (pos === 'RB' && lastYrVol >= 80) ||
          ((pos === 'WR' || pos === 'TE') && (lastYrRec >= 30 || lastYrUsage >= 0.12)) ||
          (isDef && lastYrVol >= 30);
        if (!academy && priorZ < 0 && isStarterVol) {
          const pTeam = mostRecentTeam || prevRosterTeam || team;
          const pTalent = prevTeamTalentZ.get(pTeam) ?? 0;
          priorZ = 0.5 * priorZ + 0.5 * pTalent;
        }

        // Class-year Bench Decay toward -0.35 for low-volume players
        const lowVolThresh = pos === 'QB' ? 60 : isDef ? 18 : 35;
        if (!academy && wVol < lowVolThresh) {
          const decayFactor = yr <= 1 ? 1.0 : yr === 2 ? 0.75 : yr === 3 ? 0.30 : 0.10;
          priorZ = BENCH_DECAY_TARGET + (priorZ - BENCH_DECAY_TARGET) * decayFactor;
        }

        // v3.6: Low-snap QB starter context — blend 20% of prior-year Ridge pass_off into prior
        if (pos === 'QB' && wPassAtt < 60) {
          const teamPassOffZ = clamp(prevCtx?.ridgePassOffZ?.[team] ?? prevCtx?.ridgeOffZ?.[team] ?? 0, -2.5, 2.5);
          priorZ = 0.80 * priorZ + 0.20 * teamPassOffZ;
        }

        // Transfer tier translation & transition uncertainty K multiplier
        const tierPenalty = isTransfer && prevRosterTeam
          ? 0.25 * clamp(getTierShift(prevRosterTeam, team), -1.5, 1.5)
          : 0;
        const kMult = isTransfer && prevRosterTeam ? 1.15 : 1.0;

        let prodZ: number | null;
        let rawPlayerZ: number;
        if (pos === 'QB') {
          const kPass = baseK * kMult; // 180
          const kRush = QB_RUSH_SHRINK_ATT * kMult; // 70
          const passProd = wPassAtt > 0 ? clamp(wPassProdSum / wPassAtt - tierPenalty, -3, 3) : null;
          const rushProd = wRushAtt > 0 ? clamp(wRushProdSum / wRushAtt - tierPenalty, -3, 3) : null;
          const passZ = passProd !== null
            ? (wPassAtt * passProd + kPass * priorZ) / (wPassAtt + kPass)
            : priorZ;
          const rushZ = rushProd !== null
            ? (wRushAtt * rushProd + kRush * priorZ) / (wRushAtt + kRush)
            : priorZ;
          rawPlayerZ = 0.80 * passZ + 0.20 * rushZ;
          prodZ = passProd !== null && rushProd !== null
            ? 0.80 * passProd + 0.20 * rushProd
            : passProd ?? rushProd;
        } else {
          prodZ = wVol > 0 ? clamp(wProdSum / wVol - tierPenalty, -3, 3) : null;
          const effK = baseK * kMult;
          rawPlayerZ = prodZ !== null
            ? (wVol * prodZ + effK * priorZ) / (wVol + effK)
            : priorZ;
        }

        // Starter score: prevents low-snap backups from jumping proven starters
        const classBoost = clamp((yr - 1) * 0.18, 0, 0.54);
        const snapSignal = Math.log1p(lastYrVol) * 0.50 + Math.log1p(wVol) * 0.25;
        const starterScore = lastYrUsage * 5.0 + snapSignal + priorZ * 0.80 + classBoost;

        details.push({
          name: p.name,
          cfbdId: p.cfbd_id ?? null,
          team,
          position: pos,
          priorSchools: [...priorSchools],
          year: yr,
          weightedPlays: round2(wVol),
          priorZ: round3(priorZ),
          prodZ: prodZ !== null ? round3(prodZ) : null,
          playerZ: round3(rawPlayerZ), // devBump applied to rotation players below
          starterScore: round3(starterScore),
          isTransfer,
          rating: 75
        });
      }

      details.sort((a, b) => b.starterScore - a.starterScore);
      const weights = ENGINE_DEPTH_WEIGHTS[pos];
      // Expected age/development bump for players projected in rotation (depth slots or prior vol)
      for (let i = 0; i < details.length; i++) {
        if (i < weights.length || details[i].weightedPlays > 0) {
          details[i].playerZ = round3(details[i].playerZ + devAgeBump(details[i].year ?? 1));
        }
      }
      detailsByTeamPos.get(team)![pos] = details;

      const top = details.slice(0, weights.length);
      if (!top.length) {
        unitRosterRaw.get(team)![pos] = academy ? 0 : UNRANKED_PRIOR_Z;
      } else {
        let ws = 0;
        let sw = 0;
        for (let i = 0; i < top.length; i++) {
          ws += top[i].playerZ * weights[i];
          sw += weights[i];
        }
        unitRosterRaw.get(team)![pos] = sw > 0 ? ws / sw : 0;
      }
    }

    // OL: Pure Unit Engine (roster talent + trench maturity + transfer OL unit credit + OL continuity)
    {
      const olPlayers = byPos.get('OL') || [];
      const prevOlIds = prevRosterOlIdsByTeam.get(team) || new Set<string>();
      const prevOlNames = prevRosterOlNamesByTeam.get(team) || new Set<string>();
      const scoredOl = olPlayers.map((p) => {
        const rec = lookupRecruit(p);
        if (rec.matched) matchedRecruit++;
        const yr = resolveClassYear(p, rec.recruitYear);
        const nk = normName(p.name);
        const isRetSameTeam = Boolean((p.cfbd_id && prevOlIds.has(p.cfbd_id)) || (nk && prevOlNames.has(nk)));
        const prevTeam = (p.cfbd_id && prevTeamById.get(p.cfbd_id)) || prevTeamByName.get(nk) || null;
        const isTransfer = Boolean(prevTeam && prevTeam !== team);
        if (isTransfer) transfersCount++;

        let olScore = rec.basePriorZ;
        if (isTransfer && prevTeam && olUnitEffZ[prevTeam] !== undefined) {
          // Credit incoming OL transfer with previous team's S-1 OL unit efficiency (tierShift adjusted)
          const shift = getTierShift(prevTeam, team);
          olScore = 0.65 * clamp(olUnitEffZ[prevTeam] - 0.25 * clamp(shift, -1.5, 1.5), -2.5, 2.5) + 0.35 * rec.basePriorZ;
        }
        const maturity = olMaturityBump(yr);
        return {
          score: olScore + maturity,
          isRetSameTeam,
          player: p,
          year: yr,
          priorZ: olScore,
          prevTeam: isTransfer ? prevTeam : null,
          isTransfer
        };
      }).sort((a, b) => b.score - a.score);

      detailsByTeamPos.get(team)!.OL = scoredOl.map((entry) => ({
        name: entry.player.name,
        cfbdId: entry.player.cfbd_id ?? null,
        team,
        position: 'OL' as const,
        priorSchools: entry.prevTeam ? [entry.prevTeam] : [],
        year: entry.year,
        weightedPlays: 0,
        priorZ: round3(entry.priorZ),
        prodZ: null,
        playerZ: round3(entry.score),
        starterScore: round3(entry.score),
        isTransfer: entry.isTransfer,
        rating: 75
      }));

      const olW = ENGINE_DEPTH_WEIGHTS.OL;
      const topOl = scoredOl.slice(0, olW.length);
      let ws = 0;
      let sw = 0;
      let retCount = 0;
      for (let i = 0; i < topOl.length; i++) {
        ws += topOl[i].score * olW[i];
        sw += olW[i];
        if (topOl[i].isRetSameTeam) retCount++;
      }
      unitRosterRaw.get(team)!.OL = sw > 0 ? ws / sw : (academy ? 0 : UNRANKED_PRIOR_Z);
      const top8RetPct = topOl.length > 0 ? retCount / topOl.length : 0.5;
      const offRet = returningOffMap.get(team) ?? 0.5;
      olContinuityByTeam.set(team, clamp(0.5 * offRet + 0.5 * top8RetPct, 0, 1));
    }
  }

  // 10. Standardize roster-level unit raw scores across FBS
  const stdRosterUnit = {} as Record<EnginePositionGroup, Record<string, number>>;
  for (const pos of ALL_GROUPS) {
    const vals = teams.map((t) => unitRosterRaw.get(t)?.[pos] ?? 0);
    const m = mean(vals);
    const s = stdDev(vals);
    stdRosterUnit[pos] = {};
    teams.forEach((t, i) => { stdRosterUnit[pos][t] = (vals[i] - m) / s; });
  }

  // 11. Blend roster grades + prior unit efficiency (scaled by continuity) + program dev residuals
  const rawFinalUnit = {} as Record<EnginePositionGroup, Record<string, number>>;
  for (const pos of ALL_GROUPS) rawFinalUnit[pos] = {};

  for (const team of teams) {
    const academy = isServiceAcademy(team);
    const defRet = returningDefMap.get(team) ?? 0.5;
    const olCont = olContinuityByTeam.get(team) ?? 0.5;
    const defContW = academy ? 0.85 : clamp(0.20 + defRet * 0.45, 0.20, 0.65);
    // v3.6 Safety: lean heavier on prior pass_def + DB havoc + recruiting prior
    const sDefContW = academy ? 0.85 : clamp(0.35 + defRet * 0.40, 0.35, 0.75);
    const olContW = academy ? 0.85 : clamp(0.25 + olCont * 0.45, 0.25, 0.70);

    const prevRushDefZ = prevCtx?.ridgeRushDefZ[team] ?? 0;
    const prevPassDefZ = prevCtx?.ridgePassDefZ[team] ?? 0;

    // Skill groups (pure player-engine depth-weighted)
    for (const pos of SKILL_GROUPS) {
      rawFinalUnit[pos][team] = stdRosterUnit[pos][team];
    }

    // v3.6 DL: blend rush def + pass def + team defensive sack rate + front-7 havoc
    const dlPerf = 0.35 * prevRushDefZ + 0.25 * prevPassDefZ + 0.20 * teamSackRateZ[team] + 0.20 * defHavocF7Z[team];
    const lbPerf = 0.65 * prevRushDefZ + 0.35 * defHavocF7Z[team];
    const cbPerf = 0.65 * prevPassDefZ + 0.35 * defHavocDbZ[team];
    const sPerf = 0.65 * prevPassDefZ + 0.35 * defHavocDbZ[team];

    rawFinalUnit.DL[team] = (1 - defContW) * stdRosterUnit.DL[team] + defContW * dlPerf + 0.15 * (progRushDefDevZ.get(team) ?? 0);
    rawFinalUnit.LB[team] = (1 - defContW) * stdRosterUnit.LB[team] + defContW * lbPerf + 0.15 * (progRushDefDevZ.get(team) ?? 0);
    rawFinalUnit.CB[team] = (1 - defContW) * stdRosterUnit.CB[team] + defContW * cbPerf + 0.15 * (progPassDefDevZ.get(team) ?? 0);
    rawFinalUnit.S[team] = (1 - sDefContW) * stdRosterUnit.S[team] + sDefContW * sPerf + 0.15 * (progPassDefDevZ.get(team) ?? 0);

    // OL pure unit blend + 0.15 * progRushOffDevZ
    rawFinalUnit.OL[team] = (1 - olContW) * stdRosterUnit.OL[team] + olContW * olUnitEffZ[team] + 0.15 * (progRushOffDevZ.get(team) ?? 0);
  }

  // Final standardization across FBS onto empirical On3 position std dev scale (centered at 75)
  const ratingsByTeam: Record<string, EnginePositionRatings> = {};
  for (const t of teams) ratingsByTeam[t] = {} as EnginePositionRatings;

  for (const pos of ALL_GROUPS) {
    const vals = teams.map((t) => rawFinalUnit[pos][t]);
    const m = mean(vals);
    const s = stdDev(vals);
    teams.forEach((t, i) => {
      const z = (vals[i] - m) / s;
      ratingsByTeam[t][pos] = zToUnitRating(z, pos, inputs.ratingStdOverride);
    });
  }

  // v3.6: Standardize the 4 rolled-up unit talent ratings across FBS to eliminate √N variance compression!
  const rawUnits = {
    rushOff: teams.map((t) => { const p = ratingsByTeam[t]; return 0.45 * p.RB + 0.55 * p.OL; }),
    passOff: teams.map((t) => { const p = ratingsByTeam[t]; return 0.40 * p.QB + 0.25 * p.WR + 0.10 * p.TE + 0.25 * p.OL; }),
    rushDef: teams.map((t) => { const p = ratingsByTeam[t]; return 0.55 * p.DL + 0.45 * p.LB; }),
    passDef: teams.map((t) => { const p = ratingsByTeam[t]; return 0.30 * p.DL + 0.40 * p.CB + 0.30 * p.S; })
  };
  const unitMeans = {
    rushOff: mean(rawUnits.rushOff),
    passOff: mean(rawUnits.passOff),
    rushDef: mean(rawUnits.rushDef),
    passDef: mean(rawUnits.passDef)
  };
  const unitStds = {
    rushOff: stdDev(rawUnits.rushOff),
    passOff: stdDev(rawUnits.passOff),
    rushDef: stdDev(rawUnits.rushDef),
    passDef: stdDev(rawUnits.passDef)
  };
  const unitRatingsByTeam: Record<string, EngineUnitRatings> = {};
  teams.forEach((t, i) => {
    unitRatingsByTeam[t] = {
      rushOff: round2(clamp(unitMean + ((rawUnits.rushOff[i] - unitMeans.rushOff) / unitStds.rushOff) * unitStd, 45, 99)),
      passOff: round2(clamp(unitMean + ((rawUnits.passOff[i] - unitMeans.passOff) / unitStds.passOff) * unitStd, 45, 99)),
      rushDef: round2(clamp(unitMean + ((rawUnits.rushDef[i] - unitMeans.rushDef) / unitStds.rushDef) * unitStd, 45, 99)),
      passDef: round2(clamp(unitMean + ((rawUnits.passDef[i] - unitMeans.passDef) / unitStds.passDef) * unitStd, 45, 99))
    };
  });

  // 12. Build sanity-check leaderboards (individual rating mapped onto same position scale)
  const buildLeaderboard = (pos: EnginePositionGroup, useTeamUnit = false): SkillPlayerDetail[] => {
    const allTop: SkillPlayerDetail[] = [];
    for (const team of teams) {
      const list = detailsByTeamPos.get(team)?.[pos] || [];
      if (list[0]) allTop.push(list[0]);
    }
    const vals = allTop.map((p) => p.playerZ);
    const m = mean(vals);
    const s = stdDev(vals);
    for (const p of allTop) {
      const z = (p.playerZ - m) / s;
      p.rating = useTeamUnit ? ratingsByTeam[p.team][pos] : zToUnitRating(z, pos, inputs.ratingStdOverride);
    }
    allTop.sort((a, b) => b.rating - a.rating);
    return allTop;
  };

  // Build full 9-position depth-chart player rows per team/position (UI showcase + Supabase player_ratings)
  const depthChartPlayers: PlayerDepthRecord[] = [];
  const confLookup = new Map<string, string>();
  const targetConfs = teamConferences[targetSeason] || [];
  for (const tc of targetConfs) {
    if (tc.school && tc.conference) confLookup.set(tc.school, tc.conference);
  }
  for (const pos of ALL_GROUPS) {
    const cap = DEPTH_CHART_CAPS[pos];
    const starterLimit = STARTER_SLOTS[pos];
    const pool: SkillPlayerDetail[] = [];
    for (const team of teams) {
      const list = detailsByTeamPos.get(team)?.[pos] || [];
      pool.push(...list.slice(0, cap));
    }
    const vals = pool.map((p) => p.playerZ);
    const m = mean(vals);
    const s = stdDev(vals);
    const ratingByKey = new Map<SkillPlayerDetail, number>();
    for (const p of pool) {
      const z = (p.playerZ - m) / s;
      ratingByKey.set(p, zToUnitRating(z, pos, inputs.ratingStdOverride));
    }
    for (const team of teams) {
      const list = (detailsByTeamPos.get(team)?.[pos] || []).slice(0, cap);
      const conference = confLookup.get(team) ?? null;
      list.forEach((p, idx) => {
        const prevTeam = p.isTransfer ? (p.priorSchools.find((sc) => sc !== team) ?? p.priorSchools[0] ?? null) : null;
        depthChartPlayers.push({
          season: targetSeason,
          team,
          playerName: p.name,
          cfbdId: p.cfbdId ?? null,
          position: pos,
          classYear: p.year,
          rating: pos === 'QB' && idx === 0 ? ratingsByTeam[team].QB : (ratingByKey.get(p) ?? 75),
          weightedVol: p.weightedPlays,
          priorZ: p.priorZ,
          prodZ: p.prodZ,
          isTransfer: p.isTransfer,
          prevTeam,
          depthRank: idx + 1,
          isStarter: idx < starterLimit,
          conference
        });
      });
    }
  }

  return {
    season: targetSeason,
    ratingsByTeam,
    unitRatingsByTeam,
    depthChartPlayers,
    qbLeaderboard: buildLeaderboard('QB', true),
    rbLeaderboard: buildLeaderboard('RB'),
    wrLeaderboard: buildLeaderboard('WR'),
    teLeaderboard: buildLeaderboard('TE'),
    dlLeaderboard: buildLeaderboard('DL'),
    teamMatchStats: {
      rosterCount: roster.length,
      matchedRecruit,
      matchedPriorStats,
      matchedPriorPpa,
      inferredYears: inferredYearCount,
      transfers: transfersCount,
      hasSacksAllowedPrev
    }
  };
}

export {
  computePlayerRatingsThroughWeek,
  type V4PlayerDepthRecord,
  type V4PlayerEngineInputs,
  type V4PlayerEngineResult,
  type V4RosterPlayer,
  type V4WeeklyPlayerGame
} from './player-engine-v4';
