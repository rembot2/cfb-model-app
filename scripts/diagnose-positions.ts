import fs from 'node:fs';
import path from 'node:path';
import { fitWeightedRidge, type RidgeObservation } from '../lib/model/ridge';
import {
  buildPlayerEngineRatings,
  ENGINE_DEPTH_WEIGHTS,
  type EnginePositionGroup,
  type EnginePositionRatings,
  type PlayerEngineSeasonContext
} from '../lib/model/player-engine';
import type { RawRosterPlayer, RawTeamGameStat } from '../lib/model/ratings';

const REPO = process.cwd();
const CFBD_DIR = path.join(REPO, '.cache', 'cfbd');
const P3_DIR = path.join(CFBD_DIR, 'phase3');
const SNAP_PATH = '/Users/rembot/.gemini/antigravity/brain/b23ac987-9d1e-43a0-81c1-5de33dbb49a1/scratch/phase2a_snapshot.json';
const BEST_LAMBDA = 2.0;
const ALL_POS: EnginePositionGroup[] = ['QB', 'RB', 'WR', 'TE', 'OL', 'DL', 'LB', 'CB', 'S'];

const numOrNull = (v: unknown) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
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
const readJson = (p: string) => JSON.parse(fs.readFileSync(p, 'utf8'));
const readP3 = (f: string) => readJson(path.join(P3_DIR, f));

function pearsonR(xs: number[], ys: number[]): number {
  const n = xs.length;
  if (n < 3) return 0;
  const mx = mean(xs);
  const my = mean(ys);
  let num = 0, dx2 = 0, dy2 = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx;
    const dy = ys[i] - my;
    num += dx * dy;
    dx2 += dx * dx;
    dy2 += dy * dy;
  }
  const den = Math.sqrt(dx2 * dy2);
  return den > 0 ? num / den : 0;
}

function normOn3Pos(position: unknown): EnginePositionGroup | null {
  const v = String(position || '').toUpperCase().trim();
  if (v === 'QB') return 'QB';
  if (['RB', 'HB', 'FB'].includes(v)) return 'RB';
  if (v === 'WR') return 'WR';
  if (v === 'TE') return 'TE';
  if (['OL', 'OT', 'IOL', 'OG', 'C'].includes(v)) return 'OL';
  if (['DL', 'EDGE', 'DE', 'DT', 'NT'].includes(v)) return 'DL';
  if (['LB', 'ILB', 'OLB'].includes(v)) return 'LB';
  if (v === 'CB') return 'CB';
  if (['S', 'SAF'].includes(v)) return 'S';
  return null;
}

function buildOn3Pos(roster: RawRosterPlayer[]): Record<string, Partial<EnginePositionRatings>> {
  const grouped: Record<string, Partial<Record<EnginePositionGroup, number[]>>> = {};
  for (const r of roster) {
    const pos = normOn3Pos(r.position);
    const val = numOrNull(r.rating);
    if (!r.team || !pos || val === null) continue;
    grouped[r.team] ||= {};
    grouped[r.team][pos] ||= [];
    grouped[r.team][pos]!.push(val);
  }
  const out: Record<string, Partial<EnginePositionRatings>> = {};
  for (const [team, posMap] of Object.entries(grouped)) {
    out[team] = {};
    for (const pos of ALL_POS) {
      const w = ENGINE_DEPTH_WEIGHTS[pos];
      const vals = [...(posMap[pos] || [])].sort((a, b) => b - a).slice(0, w.length);
      if (!vals.length) continue;
      let ws = 0, sw = 0;
      vals.forEach((v, i) => { ws += v * w[i]; sw += w[i]; });
      if (sw > 0) out[team][pos] = ws / sw;
    }
  }
  return out;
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

function buildSeasonContext(season: number, allStats: RawTeamGameStat[], fbsSet: Set<string>): PlayerEngineSeasonContext {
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
    season,
    ridgeOffZ,
    ridgeDefZ,
    ridgeRushOffZ,
    ridgeRushDefZ,
    ridgePassOffZ,
    ridgePassDefZ,
    avgOppDefZ,
    avgOppPassDefZ,
    avgOppOffZ,
    avgOppPassOffZ,
    advByTeam,
    talentByTeam,
    gamesByTeam: counts
  };
}

function unitComposites(p: Partial<EnginePositionRatings>) {
  const g = (k: EnginePositionGroup) => p[k] ?? null;
  const rushOff = g('RB') != null && g('OL') != null ? 0.45 * p.RB! + 0.55 * p.OL! : null;
  const passOff = g('QB') != null && g('WR') != null && g('TE') != null && g('OL') != null
    ? 0.40 * p.QB! + 0.25 * p.WR! + 0.10 * p.TE! + 0.25 * p.OL! : null;
  const rushDef = g('DL') != null && g('LB') != null ? 0.55 * p.DL! + 0.45 * p.LB! : null;
  const passDef = g('DL') != null && g('CB') != null && g('S') != null
    ? 0.30 * p.DL! + 0.40 * p.CB! + 0.30 * p.S! : null;
  const composite = rushOff != null && passOff != null && rushDef != null && passDef != null
    ? ((rushOff + passOff) / 2 + (rushDef + passDef) / 2) / 2 : null;
  return { rushOff, passOff, rushDef, passDef, composite };
}

async function main() {
  const snap = readJson(SNAP_PATH);
  const fbsSet = new Set<string>(snap.fbsTeams);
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
        pass_ppa_off: numOrNull(r.pass_ppa_off), pass_ppa_def: numOrNull(r.pass_ppa_def)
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
    pass_ppa_off: numOrNull(r.pass_ppa_off), pass_ppa_def: numOrNull(r.pass_ppa_def)
  }));
  const allStats = [...backfillStats, ...sbStats];

  const seasonContexts: Record<number, PlayerEngineSeasonContext> = {};
  for (const s of [2019, 2020, 2021, 2022, 2023, 2024, 2025]) {
    seasonContexts[s] = buildSeasonContext(s, allStats, fbsSet);
  }

  for (const s of [2022, 2023, 2024, 2025, 2026]) {
    if (!seasonContexts[s]) seasonContexts[s] = buildSeasonContext(s, allStats, fbsSet);
  }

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

  type Obs = {
    v36: EnginePositionRatings;
    v36U: { rushOff: number; passOff: number; rushDef: number; passDef: number; composite: number };
    on3: Partial<EnginePositionRatings>;
    on3U: ReturnType<typeof unitComposites>;
    passOff: number;
    rushOff: number;
    off: number;
    rushDef: number;
    passDef: number;
    def: number;
    net: number;
  };

  const printTable = (title: string, seasons: number[], requireAllOn3 = false) => {
    const rows: Obs[] = [];
    for (const s of seasons) {
      const eng = buildPlayerEngineRatings({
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
        returningProd: readP3(`returning-${s}.json`)
      });
      const on3 = buildOn3Pos(snap.rosters.filter((r: any) => Number(r.season) === s));
      const actual = seasonContexts[s];
      for (const team of Object.keys(actual.ridgeOffZ)) {
        const v = eng.ratingsByTeam[team];
        const u = eng.unitRatingsByTeam[team];
        const o = on3[team];
        if (!v || !u || !o) continue;
        if (requireAllOn3 && (o.QB == null || o.OL == null || o.DL == null || o.CB == null || o.S == null)) continue;
        rows.push({
          v36: v,
          v36U: { ...u, composite: ((u.rushOff + u.passOff) / 2 + (u.rushDef + u.passDef) / 2) / 2 },
          on3: o,
          on3U: unitComposites(o),
          passOff: actual.ridgePassOffZ?.[team] ?? 0,
          rushOff: actual.ridgeRushOffZ[team] ?? 0,
          off: actual.ridgeOffZ[team] ?? 0,
          rushDef: actual.ridgeRushDefZ[team] ?? 0,
          passDef: actual.ridgePassDefZ[team] ?? 0,
          def: actual.ridgeDefZ[team] ?? 0,
          net: 0.5 * ((actual.ridgeOffZ[team] ?? 0) + (actual.ridgeDefZ[team] ?? 0))
        });
      }
    }

    console.log(`\n=== ${title} (n=${rows.length} paired FBS team-seasons) ===`);
    console.log(`${'Metric'.padEnd(20)} | ${'Target'.padEnd(16)} | ${'v3.6 r'.padStart(7)} ${'R2'.padStart(6)} | ${'On3 r'.padStart(7)} ${'R2'.padStart(6)} | ${'Diff r'.padStart(7)} | Winner`);
    console.log('-'.repeat(92));

    const checks: Array<{ label: string; targetLabel: string; getV: (r: Obs) => number | null; getO: (r: Obs) => number | null; getY: (r: Obs) => number }> = [
      { label: 'QB', targetLabel: 'pass_ppa_off', getV: (r) => r.v36.QB, getO: (r) => r.on3.QB ?? null, getY: (r) => r.passOff },
      { label: 'QB', targetLabel: 'overall_off', getV: (r) => r.v36.QB, getO: (r) => r.on3.QB ?? null, getY: (r) => r.off },
      { label: 'WR', targetLabel: 'pass_ppa_off', getV: (r) => r.v36.WR, getO: (r) => r.on3.WR ?? null, getY: (r) => r.passOff },
      { label: 'WR', targetLabel: 'overall_off', getV: (r) => r.v36.WR, getO: (r) => r.on3.WR ?? null, getY: (r) => r.off },
      { label: 'TE', targetLabel: 'pass_ppa_off', getV: (r) => r.v36.TE, getO: (r) => r.on3.TE ?? null, getY: (r) => r.passOff },
      { label: 'TE', targetLabel: 'overall_off', getV: (r) => r.v36.TE, getO: (r) => r.on3.TE ?? null, getY: (r) => r.off },
      { label: 'OL', targetLabel: 'pass_ppa_off', getV: (r) => r.v36.OL, getO: (r) => r.on3.OL ?? null, getY: (r) => r.passOff },
      { label: 'OL', targetLabel: 'rush_ppa_off', getV: (r) => r.v36.OL, getO: (r) => r.on3.OL ?? null, getY: (r) => r.rushOff },
      { label: 'OL', targetLabel: 'overall_off', getV: (r) => r.v36.OL, getO: (r) => r.on3.OL ?? null, getY: (r) => r.off },
      { label: 'RB', targetLabel: 'rush_ppa_off', getV: (r) => r.v36.RB, getO: (r) => r.on3.RB ?? null, getY: (r) => r.rushOff },
      { label: 'RB', targetLabel: 'overall_off', getV: (r) => r.v36.RB, getO: (r) => r.on3.RB ?? null, getY: (r) => r.off },
      { label: 'passOffTalent', targetLabel: 'pass_ppa_off', getV: (r) => r.v36U.passOff, getO: (r) => r.on3U.passOff, getY: (r) => r.passOff },
      { label: 'passOffTalent', targetLabel: 'overall_off', getV: (r) => r.v36U.passOff, getO: (r) => r.on3U.passOff, getY: (r) => r.off },
      { label: 'rushOffTalent', targetLabel: 'rush_ppa_off', getV: (r) => r.v36U.rushOff, getO: (r) => r.on3U.rushOff, getY: (r) => r.rushOff },
      { label: 'rushOffTalent', targetLabel: 'overall_off', getV: (r) => r.v36U.rushOff, getO: (r) => r.on3U.rushOff, getY: (r) => r.off },
      { label: 'DL', targetLabel: 'rush_ppa_def', getV: (r) => r.v36.DL, getO: (r) => r.on3.DL ?? null, getY: (r) => r.rushDef },
      { label: 'DL', targetLabel: 'pass_ppa_def', getV: (r) => r.v36.DL, getO: (r) => r.on3.DL ?? null, getY: (r) => r.passDef },
      { label: 'DL', targetLabel: 'overall_def', getV: (r) => r.v36.DL, getO: (r) => r.on3.DL ?? null, getY: (r) => r.def },
      { label: 'LB', targetLabel: 'rush_ppa_def', getV: (r) => r.v36.LB, getO: (r) => r.on3.LB ?? null, getY: (r) => r.rushDef },
      { label: 'LB', targetLabel: 'overall_def', getV: (r) => r.v36.LB, getO: (r) => r.on3.LB ?? null, getY: (r) => r.def },
      { label: 'CB', targetLabel: 'pass_ppa_def', getV: (r) => r.v36.CB, getO: (r) => r.on3.CB ?? null, getY: (r) => r.passDef },
      { label: 'CB', targetLabel: 'overall_def', getV: (r) => r.v36.CB, getO: (r) => r.on3.CB ?? null, getY: (r) => r.def },
      { label: 'S', targetLabel: 'pass_ppa_def', getV: (r) => r.v36.S, getO: (r) => r.on3.S ?? null, getY: (r) => r.passDef },
      { label: 'S', targetLabel: 'overall_def', getV: (r) => r.v36.S, getO: (r) => r.on3.S ?? null, getY: (r) => r.def },
      { label: 'rushDefTalent', targetLabel: 'rush_ppa_def', getV: (r) => r.v36U.rushDef, getO: (r) => r.on3U.rushDef, getY: (r) => r.rushDef },
      { label: 'rushDefTalent', targetLabel: 'overall_def', getV: (r) => r.v36U.rushDef, getO: (r) => r.on3U.rushDef, getY: (r) => r.def },
      { label: 'passDefTalent', targetLabel: 'pass_ppa_def', getV: (r) => r.v36U.passDef, getO: (r) => r.on3U.passDef, getY: (r) => r.passDef },
      { label: 'passDefTalent', targetLabel: 'overall_def', getV: (r) => r.v36U.passDef, getO: (r) => r.on3U.passDef, getY: (r) => r.def },
      { label: 'Composite', targetLabel: 'net_ridge', getV: (r) => r.v36U.composite, getO: (r) => r.on3U.composite, getY: (r) => r.net }
    ];

    for (const c of checks) {
      const paired = rows.filter((r) => c.getV(r) !== null && c.getO(r) !== null);
      const rv = pearsonR(paired.map((r) => c.getV(r)!), paired.map((r) => c.getY(r)));
      const ro = pearsonR(paired.map((r) => c.getO(r)!), paired.map((r) => c.getY(r)));
      const diff = rv - ro;
      const tag = diff > 0.005 ? 'v3.6' : diff < -0.005 ? 'On3' : 'TIE';
      console.log(
        `${c.label.padEnd(20)} | ${c.targetLabel.padEnd(16)} | ${rv.toFixed(3).padStart(7)} ${(rv * rv).toFixed(3).padStart(6)} | ${ro.toFixed(3).padStart(7)} ${(ro * ro).toFixed(3).padStart(6)} | ${(diff >= 0 ? '+' : '') + diff.toFixed(3).padStart(6)} | ${tag}`
      );
    }
  };

  printTable('2022–2025 Position & Unit Diagnostic (v3.6 vs On3*)', [2022, 2023, 2024, 2025]);
  printTable('Unseen 2026 Position & Unit Diagnostic (v3.6 vs On3)', [2026], true);
}

main().catch((e) => { console.error(e); process.exit(1); });
