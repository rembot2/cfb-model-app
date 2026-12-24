/**
 * Leak-free CFBD Player & Unit Rating Engine (Phase 3).
 *
 * Strictly point-in-time: when building preseason position grades for season S,
 * uses ONLY player stats, recruiting priors, team advanced stats, and Ridge
 * opponent strength from seasons <= S - 1. Never reads season S performance.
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

export type EngineReturningProd = {
  season: number;
  team: string;
  percent_ppa: number | null;
  usage: number | null;
};

export type PlayerEngineSeasonContext = {
  season: number;
  /** Ridge opponent-adjusted team z-scores for season t (end of season) */
  ridgeOffZ: Record<string, number>;
  ridgeDefZ: Record<string, number>;
  ridgeRushOffZ: Record<string, number>;
  ridgeRushDefZ: Record<string, number>;
  ridgePassDefZ: Record<string, number>;
  /** Average opponent Ridge defense z-score faced by team in season t (higher = tougher defenses faced) */
  avgOppDefZ: Record<string, number>;
  advByTeam: Map<string, EngineTeamAdvSeason>;
};

export type SkillPlayerDetail = {
  name: string;
  team: string;
  position: EnginePositionGroup;
  priorSchools: string[];
  year: number | null;
  weightedPlays: number;
  priorZ: number;
  prodZ: number | null;
  playerZ: number;
  starterScore: number;
  rating: number;
};

export type PlayerEngineResult = {
  season: number;
  ratingsByTeam: Record<string, EnginePositionRatings>;
  qbLeaderboard: SkillPlayerDetail[];
  teamMatchStats: {
    rosterCount: number;
    matchedRecruit: number;
    matchedPriorPpa: number;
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

const SKILL_GROUPS: EnginePositionGroup[] = ['QB', 'RB', 'WR', 'TE'];
const TRENCH_DEF_GROUPS: EnginePositionGroup[] = ['OL', 'DL', 'LB', 'CB', 'S'];
const PRIOR_SHRINK_PLAYS: Record<EnginePositionGroup, number> = {
  QB: 250,
  RB: 120,
  WR: 80,
  TE: 60,
  OL: 0,
  DL: 0,
  LB: 0,
  CB: 0,
  S: 0
};
const RECENCY_BY_LAG: Record<number, number> = { 1: 1.0, 2: 0.5, 3: 0.25 };
const UNRANKED_PRIOR_Z = -1.0;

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
const UNIT_RATING_MEAN = 75;
const UNIT_RATING_STD = 7.5;
const zToRating = (z: number) => round2(clamp(UNIT_RATING_MEAN + z * UNIT_RATING_STD, 45, 98));

export type PlayerEngineInputs = {
  targetSeason: number;
  roster: EngineRosterPlayer[];
  recruits: EngineRecruitRecord[];
  /** Prior seasons [S-3, S-1] player PPA rows */
  priorPpa: EnginePlayerPpa[];
  /** Prior seasons [S-3, S-1] player usage rows */
  priorUsage: EnginePlayerUsage[];
  /** Prior season [S-1] defensive counting stats */
  priorDefStats: EnginePlayerDefStats[];
  /** Prior seasons [S-3, S-1] Ridge + advanced team context */
  seasonContexts: Record<number, PlayerEngineSeasonContext>;
  /** Target season returning production (CFBD /player/returning?year=S) */
  returningProd: EngineReturningProd[];
  /** Opponent-adjustment alpha applied to avgOppDefZ. Default 0.12. */
  oppAdjAlpha?: number;
};

export function buildPlayerEngineRatings(inputs: PlayerEngineInputs): PlayerEngineResult {
  const { targetSeason, roster, recruits, priorPpa, priorUsage, priorDefStats, seasonContexts, returningProd } = inputs;
  const alpha = inputs.oppAdjAlpha ?? 0.12;
  const minPriorSeason = targetSeason - 3;
  const maxPriorSeason = targetSeason - 1;

  // 1. Index recruiting composite ratings (strictly class year <= targetSeason)
  const validRecruits = recruits.filter((r) => r.year <= targetSeason && Number.isFinite(r.rating));
  const recMean = mean(validRecruits.map((r) => r.rating));
  const recStd = stdDev(validRecruits.map((r) => r.rating));
  const recById = new Map<string, number>();
  const recByNameState = new Map<string, number>();

  for (const r of validRecruits) {
    if (r.id) recById.set(r.id, r.rating);
    const nk = normName(r.name);
    const st = normState(r.state);
    if (nk && st) {
      const k = `${nk}|${st}`;
      if (!recByNameState.has(k) || r.rating > recByNameState.get(k)!) {
        recByNameState.set(k, r.rating);
      }
    }
  }

  const getSkillRecruitPriorZ = (p: EngineRosterPlayer): { priorZ: number; matched: boolean } => {
    // Scale skill recruiting priors by 0.38 (max ~±0.76) so unproven 5-stars cannot outrank proven starters.
    for (const rid of p.recruit_ids || []) {
      const val = recById.get(String(rid));
      if (val !== undefined) return { priorZ: clamp((val - recMean) / recStd, -2.0, 2.0) * 0.38, matched: true };
    }
    const nk = normName(p.name);
    const st = normState(p.home_state);
    if (nk && st) {
      const val = recByNameState.get(`${nk}|${st}`);
      if (val !== undefined) return { priorZ: clamp((val - recMean) / recStd, -2.0, 2.0) * 0.38, matched: true };
    }
    return { priorZ: UNRANKED_PRIOR_Z * 0.38, matched: false };
  };

  const getRecruitPriorZ = (p: EngineRosterPlayer): { priorZ: number; matched: boolean } => {
    for (const rid of p.recruit_ids || []) {
      const val = recById.get(String(rid));
      if (val !== undefined) return { priorZ: clamp((val - recMean) / recStd, -2.0, 2.0) * 0.65, matched: true };
    }
    const nk = normName(p.name);
    const st = normState(p.home_state);
    if (nk && st) {
      const val = recByNameState.get(`${nk}|${st}`);
      if (val !== undefined) return { priorZ: clamp((val - recMean) / recStd, -2.0, 2.0) * 0.65, matched: true };
    }
    return { priorZ: UNRANKED_PRIOR_Z * 0.65, matched: false };
  };

function inferPlays(r: EnginePlayerPpa): number {
  if (r.countable_plays > 0) return r.countable_plays;
  if (r.tot_all !== null && r.avg_all !== null && Number.isFinite(r.tot_all) && Number.isFinite(r.avg_all) && Math.abs(r.avg_all) >= 0.005) {
    return Math.min(900, Math.max(1, Math.round(Math.abs(r.tot_all / r.avg_all))));
  }
  return 0;
}

  // 2. Standardize prior-season opponent-adjusted player PPA within (season, position)
  const validPpa = priorPpa
    .map((r) => ({ ...r, countable_plays: inferPlays(r) }))
    .filter(
      (r) => r.season >= minPriorSeason && r.season <= maxPriorSeason && r.countable_plays > 0 && r.avg_all !== null && Number.isFinite(r.avg_all)
    );

  // Store standardized player-season records indexed by cfbd_id and normalized name
  type StdPpaRec = {
    season: number;
    team: string;
    plays: number;
    adjPpaZ: number;
    rawPpa: number;
    pos: EnginePositionGroup;
  };
  const ppaById = new Map<string, StdPpaRec[]>();
  const ppaByName = new Map<string, StdPpaRec[]>();

  // Group by (season, pos) for position-relative standardization
  const bySeasonPos = new Map<string, Array<{ row: EnginePlayerPpa; adjPpa: number; pos: EnginePositionGroup }>>();
  for (const row of validPpa) {
    const pos = normalizeEnginePosition(row.position);
    if (!pos || !SKILL_GROUPS.includes(pos)) continue;
    const ctx = seasonContexts[row.season];
    const oppDefZ = ctx?.avgOppDefZ[row.team] ?? 0;
    // Higher avgOppDefZ = tougher opposing defenses faced -> boost adjusted PPA
    const adjPpa = (row.avg_all as number) + alpha * oppDefZ;
    const gk = `${row.season}|${pos}`;
    if (!bySeasonPos.has(gk)) bySeasonPos.set(gk, []);
    bySeasonPos.get(gk)!.push({ row, adjPpa, pos });
  }

  for (const entries of bySeasonPos.values()) {
    // Play-weighted mean & std among meaningful samples (>= 15 plays) so 1-snap flukes don't skew distribution
    const significant = entries.filter((e) => e.row.countable_plays >= 15);
    const base = significant.length >= 10 ? significant : entries;
    const wTotal = base.reduce((s, e) => s + e.row.countable_plays, 0) || 1;
    const m = base.reduce((s, e) => s + e.adjPpa * e.row.countable_plays, 0) / wTotal;
    const variance = base.reduce((s, e) => s + e.row.countable_plays * (e.adjPpa - m) ** 2, 0) / wTotal;
    const sd = Math.sqrt(Math.max(variance, 1e-4));

    for (const e of entries) {
      const rec: StdPpaRec = {
        season: e.row.season,
        team: e.row.team,
        plays: e.row.countable_plays,
        adjPpaZ: clamp((e.adjPpa - m) / sd, -3.0, 3.0),
        rawPpa: e.row.avg_all as number,
        pos: e.pos
      };
      if (e.row.cfbd_id) {
        if (!ppaById.has(e.row.cfbd_id)) ppaById.set(e.row.cfbd_id, []);
        ppaById.get(e.row.cfbd_id)!.push(rec);
      }
      const nk = normName(e.row.name);
      if (nk) {
        if (!ppaByName.has(nk)) ppaByName.set(nk, []);
        ppaByName.get(nk)!.push(rec);
      }
    }
  }

  // 3. Index prior usage (for projected starter score — never let 3-snap backups jump starters!)
  const usageById = new Map<string, number>();
  const usageByName = new Map<string, number>();
  for (const u of priorUsage) {
    if (u.season !== maxPriorSeason) continue;
    const val = Number.isFinite(u.overall) ? u.overall : 0;
    if (u.cfbd_id) usageById.set(u.cfbd_id, Math.max(usageById.get(u.cfbd_id) || 0, val));
    const nk = normName(u.name);
    if (nk) usageByName.set(nk, Math.max(usageByName.get(nk) || 0, val));
  }

  // 4. Index prior defensive stats (season S-1) for front-7 & DB returning continuity + havoc production
  const defById = new Map<string, EnginePlayerDefStats>();
  const teamPrevDefTotal = new Map<string, number>();
  const teamPrevFront7Prod = new Map<string, number>();
  const teamPrevDbProd = new Map<string, number>();

  for (const d of priorDefStats) {
    if (d.season !== maxPriorSeason) continue;
    if (d.cfbd_id) defById.set(d.cfbd_id, d);
    const totalPlay = d.tot + 2 * d.tfl + 2 * d.sacks + 1.5 * d.pd;
    teamPrevDefTotal.set(d.team, (teamPrevDefTotal.get(d.team) || 0) + totalPlay);
    const f7 = d.tfl + 1.5 * d.sacks + 0.5 * d.hur;
    const db = d.pd + 0.5 * d.tfl;
    teamPrevFront7Prod.set(d.team, (teamPrevFront7Prod.get(d.team) || 0) + f7);
    teamPrevDbProd.set(d.team, (teamPrevDbProd.get(d.team) || 0) + db);
  }

  const returningOffMap = new Map<string, number>();
  for (const rp of returningProd) {
    if (rp.season === targetSeason && rp.percent_ppa !== null) {
      returningOffMap.set(rp.team, clamp(rp.percent_ppa, 0, 1));
    }
  }

  // Group target roster by team -> position
  const teamsSet = new Set(roster.map((p) => p.team));
  const teams = [...teamsSet].sort();
  const rosterByTeam = new Map<string, EngineRosterPlayer[]>();
  for (const p of roster) {
    if (!rosterByTeam.has(p.team)) rosterByTeam.set(p.team, []);
    rosterByTeam.get(p.team)!.push(p);
  }

  // 5. Compute raw skill player grades + raw trench/DB roster talent z-scores
  const skillGradesByTeam = new Map<string, Partial<Record<EnginePositionGroup, SkillPlayerDetail[]>>>();
  const unitTalentRaw = new Map<string, Partial<Record<EnginePositionGroup, number>>>();
  const teamRetDefProd = new Map<string, number>();
  const teamRetFront7 = new Map<string, number>();
  const teamRetDb = new Map<string, number>();
  let matchedRecruit = 0;
  let matchedPriorPpa = 0;

  for (const team of teams) {
    const players = rosterByTeam.get(team) || [];
    const byPos = new Map<EnginePositionGroup, EngineRosterPlayer[]>();
    let retDefNumerator = 0;
    let retF7 = 0;
    let retDb = 0;

    for (const p of players) {
      const pos = normalizeEnginePosition(p.position);
      if (pos) {
        if (!byPos.has(pos)) byPos.set(pos, []);
        byPos.get(pos)!.push(p);
      }
      if (p.cfbd_id && defById.has(p.cfbd_id)) {
        const d = defById.get(p.cfbd_id)!;
        retDefNumerator += d.tot + 2 * d.tfl + 2 * d.sacks + 1.5 * d.pd;
        retF7 += d.tfl + 1.5 * d.sacks + 0.5 * d.hur;
        retDb += d.pd + 0.5 * d.tfl;
      }
    }

    const prevDefTot = teamPrevDefTotal.get(team) || 0;
    teamRetDefProd.set(team, prevDefTot > 0 ? clamp(retDefNumerator / prevDefTot, 0, 1) : 0.5);
    teamRetFront7.set(team, retF7);
    teamRetDb.set(team, retDb);

    skillGradesByTeam.set(team, {});
    unitTalentRaw.set(team, {});

    for (const pos of SKILL_GROUPS) {
      const groupPlayers = byPos.get(pos) || [];
      const details: SkillPlayerDetail[] = [];
      const kPrior = PRIOR_SHRINK_PLAYS[pos];

      for (const p of groupPlayers) {
        const rec = getSkillRecruitPriorZ(p);
        if (rec.matched) matchedRecruit++;

        const hist = (p.cfbd_id && ppaById.get(p.cfbd_id)) || ppaByName.get(normName(p.name)) || [];
        // Prefer exact cfbd_id match; avoid colliding different players on common name if multiple teams
        const filteredHist = (p.cfbd_id && ppaById.has(p.cfbd_id))
          ? hist
          : hist.filter((h) => h.pos === pos && h.team === team);

        let wPlays = 0;
        let wProdSum = 0;
        let lastYearPlays = 0;
        const priorSchools = new Set<string>();

        for (const h of filteredHist) {
          const lag = targetSeason - h.season;
          const recW = RECENCY_BY_LAG[lag] ?? 0;
          if (recW <= 0) continue;
          const effPlays = h.plays * recW;
          wPlays += effPlays;
          wProdSum += h.adjPpaZ * effPlays;
          if (lag === 1) lastYearPlays += h.plays;
          priorSchools.add(h.team);
        }

        if (wPlays > 0) matchedPriorPpa++;
        // Class-year recruiting decay for unproven upperclassmen (< 50 weighted prior plays):
        // riding the bench by Year 3+ is real negative signal — decay recruiting priorZ toward 0.
        let effectivePriorZ = rec.priorZ;
        if (wPlays < 50 && p.year !== null) {
          if (p.year >= 4) effectivePriorZ *= 0.10;
          else if (p.year === 3) effectivePriorZ *= 0.25;
        }
        const prodZ = wPlays > 0 ? wProdSum / wPlays : null;
        const playerZ = prodZ !== null
          ? (wPlays * prodZ + kPrior * effectivePriorZ) / (wPlays + kPrior)
          : effectivePriorZ;

        // Projected starter score: combines prior-season usage + prior-year snaps + decayed recruiting prior + class year
        const usage = (p.cfbd_id && usageById.get(p.cfbd_id)) || 0;
        const classBoost = p.year != null ? clamp((p.year - 1) * 0.18, 0, 0.54) : 0.18;
        const snapSignal = Math.log1p(lastYearPlays) * 0.45 + Math.log1p(wPlays) * 0.25;
        const starterScore = usage * 5.0 + snapSignal + effectivePriorZ * 0.85 + classBoost;

        details.push({
          name: p.name,
          team,
          position: pos,
          priorSchools: [...priorSchools],
          year: p.year,
          weightedPlays: round2(wPlays),
          priorZ: Math.round(effectivePriorZ * 1000) / 1000,
          prodZ: prodZ !== null ? Math.round(prodZ * 1000) / 1000 : null,
          playerZ: Math.round(playerZ * 1000) / 1000,
          starterScore: Math.round(starterScore * 1000) / 1000,
          rating: zToRating(playerZ)
        });
      }

      details.sort((a, b) => b.starterScore - a.starterScore);
      skillGradesByTeam.get(team)![pos] = details;
    }

    for (const pos of TRENCH_DEF_GROUPS) {
      const groupPlayers = byPos.get(pos) || [];
      const zs: number[] = [];
      for (const p of groupPlayers) {
        const rec = getRecruitPriorZ(p);
        if (rec.matched) matchedRecruit++;
        zs.push(rec.priorZ);
      }
      zs.sort((a, b) => b - a);
      const weights = ENGINE_DEPTH_WEIGHTS[pos];
      const top = zs.slice(0, weights.length);
      let ws = 0;
      let sw = 0;
      for (let i = 0; i < top.length; i++) {
        ws += top[i] * weights[i];
        sw += weights[i];
      }
      unitTalentRaw.get(team)![pos] = sw > 0 ? ws / sw : UNRANKED_PRIOR_Z;
    }
  }

  // 6. Standardize unit talent & prior-season team efficiency/havoc metrics across FBS teams
  const prevCtx = seasonContexts[maxPriorSeason];
  const stdUnitTalent: Record<EnginePositionGroup, Record<string, number>> = {
    QB: {}, RB: {}, WR: {}, TE: {}, OL: {}, DL: {}, LB: {}, CB: {}, S: {}
  };
  for (const pos of TRENCH_DEF_GROUPS) {
    const vals = teams.map((t) => unitTalentRaw.get(t)?.[pos] ?? UNRANKED_PRIOR_Z);
    const m = mean(vals);
    const s = stdDev(vals);
    teams.forEach((t, i) => { stdUnitTalent[pos][t] = (vals[i] - m) / s; });
  }

  const zFromMap = (fn: (team: string) => number | null, invert = false) => {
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

  const olLineYardsZ = zFromMap((t) => prevCtx?.advByTeam.get(t)?.off_line_yards ?? null);
  const olStuffRateZ = zFromMap((t) => prevCtx?.advByTeam.get(t)?.off_stuff_rate ?? null, true);
  const defHavocF7Z = zFromMap((t) => prevCtx?.advByTeam.get(t)?.def_havoc_front7 ?? null);
  const defHavocDbZ = zFromMap((t) => prevCtx?.advByTeam.get(t)?.def_havoc_db ?? null);
  const retF7Z = zFromMap((t) => teamRetFront7.get(t) ?? null);
  const retDbZ = zFromMap((t) => teamRetDb.get(t) ?? null);

  // 7. Standardize skill unit raw z-scores across FBS teams so all 9 units share the same scale
  const skillRawZByTeam: Record<string, Partial<Record<EnginePositionGroup, number>>> = {};
  for (const team of teams) {
    skillRawZByTeam[team] = {};
    for (const pos of SKILL_GROUPS) {
      const list = skillGradesByTeam.get(team)?.[pos] || [];
      const weights = ENGINE_DEPTH_WEIGHTS[pos];
      const top = list.slice(0, weights.length);
      if (!top.length) {
        skillRawZByTeam[team][pos] = 0;
        continue;
      }
      let ws = 0;
      let sw = 0;
      for (let i = 0; i < top.length; i++) {
        ws += top[i].playerZ * weights[i];
        sw += weights[i];
      }
      skillRawZByTeam[team][pos] = sw > 0 ? ws / sw : 0;
    }
  }
  const stdSkillUnit: Record<EnginePositionGroup, Record<string, number>> = {
    QB: {}, RB: {}, WR: {}, TE: {}, OL: {}, DL: {}, LB: {}, CB: {}, S: {}
  };
  for (const pos of SKILL_GROUPS) {
    const vals = teams.map((t) => skillRawZByTeam[t]?.[pos] ?? 0);
    const m = mean(vals);
    const s = stdDev(vals);
    teams.forEach((t, i) => { stdSkillUnit[pos][t] = (vals[i] - m) / s; });
  }

  // Assemble final 0–100 position grades per team
  const ratingsByTeam: Record<string, EnginePositionRatings> = {};
  const qbLeaderboard: SkillPlayerDetail[] = [];

  for (const team of teams) {
    const ratings = {} as EnginePositionRatings;

    // Skill groups: standardized across FBS onto UNIT_RATING_MEAN ± UNIT_RATING_STD
    for (const pos of SKILL_GROUPS) {
      const list = skillGradesByTeam.get(team)?.[pos] || [];
      ratings[pos] = zToRating(stdSkillUnit[pos][team]);
      if (pos === 'QB' && list[0]) {
        qbLeaderboard.push({ ...list[0], rating: ratings.QB });
      }
    }

    // Trench & DB units: blend roster talent z-score with prior-season opponent-adjusted unit perf + havoc
    // scaled by returning production continuity (high turnover -> more talent; high continuity -> more unit perf).
    // For service academies (Air Force, Army, Navy), weight 85% prior-season unit efficiency + 15% recruiting stars.
    const offRet = returningOffMap.get(team) ?? 0.5;
    const defRet = teamRetDefProd.get(team) ?? 0.5;
    const academy = isServiceAcademy(team);
    const offContWeight = academy ? 0.85 : clamp(0.15 + offRet * 0.45, 0.15, 0.60);
    const defContWeight = academy ? 0.85 : clamp(0.15 + defRet * 0.45, 0.15, 0.60);

    const prevRushOffZ = prevCtx?.ridgeRushOffZ[team] ?? 0;
    const prevRushDefZ = prevCtx?.ridgeRushDefZ[team] ?? 0;
    const prevPassDefZ = prevCtx?.ridgePassDefZ[team] ?? 0;

    const olPerfZ = 0.50 * prevRushOffZ + 0.30 * olLineYardsZ[team] + 0.20 * olStuffRateZ[team];
    const dlPerfZ = 0.45 * prevRushDefZ + 0.30 * defHavocF7Z[team] + 0.25 * retF7Z[team];
    const lbPerfZ = 0.50 * prevRushDefZ + 0.25 * defHavocF7Z[team] + 0.25 * retF7Z[team];
    const cbPerfZ = 0.50 * prevPassDefZ + 0.30 * defHavocDbZ[team] + 0.20 * retDbZ[team];
    const sPerfZ = 0.55 * prevPassDefZ + 0.25 * defHavocDbZ[team] + 0.20 * retDbZ[team];

    ratings.OL = zToRating((1 - offContWeight) * stdUnitTalent.OL[team] + offContWeight * olPerfZ);
    ratings.DL = zToRating((1 - defContWeight) * stdUnitTalent.DL[team] + defContWeight * dlPerfZ);
    ratings.LB = zToRating((1 - defContWeight) * stdUnitTalent.LB[team] + defContWeight * lbPerfZ);
    ratings.CB = zToRating((1 - defContWeight) * stdUnitTalent.CB[team] + defContWeight * cbPerfZ);
    ratings.S = zToRating((1 - defContWeight) * stdUnitTalent.S[team] + defContWeight * sPerfZ);

    ratingsByTeam[team] = ratings;
  }

  qbLeaderboard.sort((a, b) => b.rating - a.rating);

  return {
    season: targetSeason,
    ratingsByTeam,
    qbLeaderboard,
    teamMatchStats: {
      rosterCount: roster.length,
      matchedRecruit,
      matchedPriorPpa
    }
  };
}
