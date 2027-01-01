/**
 * Gate 1 — Phase 8 v4.2 Schedule-Relative QB Supporting-Cast & Anti-Inflation Audit.
 *
 * Uses REAL fitted Ridge `historical_season_ridge` contexts from live Supabase (read-only)
 * so rankings match production apples-to-apples!
 */

import fs from 'node:fs';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';
import { fitWeightedRidge, type RidgeObservation } from '../lib/model/ridge';
import {
  computePlayerRatingsThroughWeek,
  type V4WeeklyPlayerGame,
  type V4RosterPlayer,
  type PlayerEngineSeasonContext
} from '../lib/model/player-engine';

const REPO = process.cwd();
const P3_DIR = path.join(REPO, '.cache', 'cfbd', 'phase3');
const W_DIR = path.join(REPO, '.cache', 'cfbd', 'v4_weekly');

const readJson = (p: string) => JSON.parse(fs.readFileSync(p, 'utf8'));
const readP3 = (f: string) => readJson(path.join(P3_DIR, f));

function loadEnvLocal(): Record<string, string> {
  const out: Record<string, string> = {};
  const p = path.join(REPO, '.env.local');
  if (fs.existsSync(p)) {
    for (const l of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
      const m = l.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
      if (m) out[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
    }
  }
  return { ...out, ...(process.env as Record<string, string>) };
}

function loadWeeklySeason(season: number): V4WeeklyPlayerGame[] {
  const out: V4WeeklyPlayerGame[] = [];
  if (!fs.existsSync(W_DIR)) return out;
  for (const f of fs.readdirSync(W_DIR)) {
    if (!f.startsWith(`${season}_`) || !f.endsWith('.json')) continue;
    const d = readJson(path.join(W_DIR, f));
    if (Array.isArray(d.players)) out.push(...d.players);
  }
  return out;
}

// Locked live Phase 8 (v4.2) 2026 baseline from Supabase
const BEFORE_V42_2026: Record<string, { rank: number; rtg: number }> = {
  'Julian Sayin': { rank: 1, rtg: 92.87 },
  'Hauss Hejny': { rank: 2, rtg: 92.19 },
  'Drew Mestemaker': { rank: 4, rtg: 89.72 },
  'Lincoln Kienholz': { rank: 5, rtg: 89.72 },
  'LaNorris Sellers': { rank: 35, rtg: 84.02 },
  'Anthony Colandrea': { rank: 54, rtg: 82.26 },
  'Rocco Becht': { rank: 63, rtg: 81.78 },
  'Austin Novosad': { rank: 67, rtg: 81.50 },
  'Jared Curtis': { rank: 89, rtg: 80.90 },
  'Jaron-Keawe Sagapolutele': { rank: 90, rtg: 80.77 },
  'Jonas Williams': { rank: 106, rtg: 79.84 },
  'Michael Van Buren': { rank: 159, rtg: 78.16 }
};

function normK(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9\s]/g, '').replace(/\s+/g, ' ').trim();
}

async function main() {
  const env = loadEnvLocal();
  const sb = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  const [{ data: histRidge }, { data: votRows }] = await Promise.all([
    sb
      .from('historical_season_ridge')
      .select('season,team,games,ridge_off_z,ridge_def_z,ridge_rush_off_z,ridge_rush_def_z,ridge_pass_off_z,ridge_pass_def_z')
      .gte('season', 2021)
      .lte('season', 2025)
      .limit(2000),
    sb
      .from('coach_vot_ratings')
      .select('season,team,off_coach_vot')
      .eq('season', 2026)
      .limit(500)
  ]);

  const offCoachVotByTeam: Record<string, number> = {};
  for (const r of votRows || []) {
    if (r.team && Number.isFinite(Number(r.off_coach_vot))) {
      offCoachVotByTeam[String(r.team)] = Number(r.off_coach_vot);
    }
  }

  // Fetch full 2026 team_game_stats (paginated) for current-season QB opponent-defense Ridge context
  const stats26: any[] = [];
  for (let from = 0; ; from += 1000) {
    const { data } = await sb
      .from('team_game_stats')
      .select('cfbd_game_id,team,opponent,is_home,pass_ppa_off')
      .eq('season', 2026)
      .not('pass_ppa_off', 'is', null)
      .order('id')
      .range(from, from + 999);
    if (!data?.length) break;
    stats26.push(...data);
    if (data.length < 1000) break;
  }

  const allRecruits = [2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026]
    .filter(y => fs.existsSync(path.join(P3_DIR, `recruiting-${y}.json`)))
    .flatMap(y => readP3(`recruiting-${y}.json`));

  const rosters: Record<number, V4RosterPlayer[]> = {};
  const confs: Record<number, any[]> = {};
  const weekly: Record<number, V4WeeklyPlayerGame[]> = {};
  const seasonCtx: Record<number, PlayerEngineSeasonContext> = {};

  for (const y of [2021, 2022, 2023, 2024, 2025, 2026]) {
    if (fs.existsSync(path.join(P3_DIR, `roster-${y}.json`))) rosters[y] = readP3(`roster-${y}.json`);
    if (fs.existsSync(path.join(P3_DIR, `teams-conf-${y}.json`))) confs[y] = readP3(`teams-conf-${y}.json`);
    weekly[y] = loadWeeklySeason(y);
    const ctx: PlayerEngineSeasonContext = {
      season: y, ridgeOffZ: {}, ridgeDefZ: {}, ridgeRushOffZ: {}, ridgeRushDefZ: {},
      ridgePassOffZ: {}, ridgePassDefZ: {}, avgOppDefZ: {}, advByTeam: new Map()
    };
    if (fs.existsSync(path.join(P3_DIR, `adv-season-${y}.json`))) {
      for (const r of readP3(`adv-season-${y}.json`)) ctx.advByTeam.set(r.team, r);
    }
    for (const r of (histRidge || []).filter((x: any) => Number(x.season) === y)) {
      ctx.ridgeOffZ[r.team] = Number(r.ridge_off_z);
      ctx.ridgeDefZ[r.team] = Number(r.ridge_def_z);
      ctx.ridgeRushOffZ[r.team] = Number(r.ridge_rush_off_z);
      ctx.ridgeRushDefZ[r.team] = Number(r.ridge_rush_def_z);
      ctx.ridgePassOffZ![r.team] = Number(r.ridge_pass_off_z);
      ctx.ridgePassDefZ[r.team] = Number(r.ridge_pass_def_z);
    }
    seasonCtx[y] = ctx;
  }

  const fcsArgIdx = process.argv.indexOf('--fcs-weight');
  const fcsGameWeight = fcsArgIdx >= 0 ? Number(process.argv[fcsArgIdx + 1]) : undefined;

  const s = 2026;
  const fbsTeams = new Set<string>((confs[s] || []).map((c: any) => String(c.school)));

  // Build actual 2026 ridgePassDefZ for throughWeek=99 QB opponent adjustment
  const seen26 = new Set<string>();
  const obs26: RidgeObservation[] = [];
  const tSet26 = new Set<string>();
  for (const r of stats26) {
    if (!fbsTeams.has(r.team) || !fbsTeams.has(r.opponent)) continue;
    const k = `${r.cfbd_game_id}|${r.team}|${r.opponent}`;
    if (seen26.has(k)) continue;
    seen26.add(k);
    tSet26.add(r.team); tSet26.add(r.opponent);
    obs26.push({
      offTeam: r.team, defTeam: r.opponent, value: Number(r.pass_ppa_off),
      weight: 1, siteIndicator: r.is_home === true ? 1 : r.is_home === false ? -1 : 0
    });
  }
  const ts26 = [...tSet26].sort();
  const fit26 = fitWeightedRidge(ts26, obs26, 2.0);
  const rawDef26 = ts26.map(t => fit26.def[t]);
  const m26 = rawDef26.reduce((a, b) => a + b, 0) / Math.max(1, rawDef26.length);
  const sd26 = Math.sqrt(rawDef26.reduce((a, b) => a + (b - m26) ** 2, 0) / Math.max(1, rawDef26.length)) || 1;
  const ridgePassDefZ26: Record<string, number> = {};
  for (const t of ts26) ridgePassDefZ26[t] = -((fit26.def[t] - m26) / sd26);
  const qbCurrentSeasonContext: PlayerEngineSeasonContext = {
    season: 2026, ridgeOffZ: {}, ridgeDefZ: ridgePassDefZ26, ridgeRushOffZ: {}, ridgeRushDefZ: {},
    ridgePassOffZ: {}, ridgePassDefZ: ridgePassDefZ26, avgOppDefZ: {}, advByTeam: new Map()
  };

  const pre = computePlayerRatingsThroughWeek({
    season: s, throughWeek: 0, roster: rosters[s], priorRosters: rosters,
    recruits: allRecruits, weeklyBySeason: weekly, teamConferences: confs,
    seasonContexts: seasonCtx, fbsTeams, offCoachVotByTeam, fcsGameWeight
  });
  const preMap = new Map<string, number>();
  for (const pl of pre.depthChartPlayers) {
    preMap.set(`${pl.team}|${pl.position}|${normK(pl.playerName)}`, pl.rating);
  }
  const cur = computePlayerRatingsThroughWeek({
    season: s, throughWeek: 99, roster: rosters[s], priorRosters: rosters,
    recruits: allRecruits, weeklyBySeason: weekly, teamConferences: confs,
    seasonContexts: seasonCtx, preseasonLookup: preMap, fbsTeams, offCoachVotByTeam, fcsGameWeight,
    qbCurrentSeasonContext
  });

  const qbs = cur.depthChartPlayers.filter(p => p.position === 'QB').sort((a, b) => b.rating - a.rating);
  console.log(`\n==================== 2026 v4.3 TOP 20 QBs (fcsWeight=${fcsGameWeight ?? 0.20}) ====================`);
  qbs.slice(0, 20).forEach((p, i) => {
    console.log(
      `  ${String(i + 1).padStart(2)}. ${p.playerName.padEnd(24)} ${p.team.padEnd(18)} ` +
      `rtg=${p.rating.toFixed(2)} GP=${String(p.gamesPlayed).padStart(2)} att=${String(Math.round(p.curPassAtt ?? 0)).padStart(3)} ` +
      `pBase=${(p.passBaseZ ?? 0).toFixed(2).padStart(5)} rBon=${(p.rushBonusZ ?? 0).toFixed(2)} yth=${(p.youthAdjZ ?? 0).toFixed(2)} ` +
      `cVot=${(p.offCoachVotZ ?? 0).toFixed(2).padStart(5)} own=${(p.supportingCastZ ?? 0).toFixed(2).padStart(5)} ` +
      `rel=${(p.relativeCastZ ?? 0).toFixed(2).padStart(5)} adj=${(p.supportAdjZ ?? 0).toFixed(2).padStart(5)}` +
      `${p.injuryLimited ? ' LTD_GP' : ''}`
    );
  });

  console.log(`\n==================== 2026 BEFORE (v4.2 Live) vs AFTER (v4.3) TARGET QBs ====================`);
  console.log(`Player                     | Team              | v4.2 Rk (Rtg)  | v4.3 Rk (Rtg)  | pBase  rBon  yth  | cVot   own    opp    rel    gate  adj   | OLrel | LTD`);
  for (const target of Object.keys(BEFORE_V42_2026)) {
    const b = BEFORE_V42_2026[target];
    const idx = qbs.findIndex(q => q.playerName.toLowerCase().includes(target.toLowerCase()));
    if (idx < 0) { console.log(`${target}: MISSING`); continue; }
    const q = qbs[idx];
    console.log(
      `${q.playerName.padEnd(26)} | ${q.team.padEnd(17)} | ` +
      `#${String(b.rank).padStart(3)} (${b.rtg.toFixed(2).padStart(5)})   | ` +
      `#${String(idx + 1).padStart(3)} (${q.rating.toFixed(2).padStart(5)})   | ` +
      `${(q.passBaseZ ?? 0).toFixed(2).padStart(5)}  ${(q.rushBonusZ ?? 0).toFixed(2)}  ${(q.youthAdjZ ?? 0).toFixed(2)} | ` +
      `${(q.offCoachVotZ ?? 0).toFixed(2).padStart(5)}  ${(q.supportingCastZ ?? 0).toFixed(2).padStart(5)}  ${(q.avgOppRosterTalentZ ?? 0).toFixed(2).padStart(5)}  ` +
      `${(q.relativeCastZ ?? 0).toFixed(2).padStart(5)}  ${(q.qbQualityGate ?? 0).toFixed(2)}  ${(q.supportAdjZ ?? 0).toFixed(2).padStart(5)} | ` +
      `${(q.olReliefZ ?? 0).toFixed(2).padStart(5)} | ${q.injuryLimited ? 'YES' : 'no'}`
    );
  }

  // Bad-Team Anti-Inflation Audit: Bottom 30 by relativeCastZ (QB1s)
  const qb1s = qbs.filter(q => q.depthRank === 1);
  const bottom30 = qb1s
    .slice()
    .sort((a, b) => (a.relativeCastZ ?? 0) - (b.relativeCastZ ?? 0))
    .slice(0, 30)
    .sort((a, b) => b.rating - a.rating);

  console.log(`\n==================== 2026 BAD-TEAM ANTI-INFLATION AUDIT (Bottom 30 relativeCastZ) ====================`);
  bottom30.forEach((q, i) => {
    const rk = qbs.indexOf(q) + 1;
    console.log(
      `  ${String(i + 1).padStart(2)}. ${q.playerName.padEnd(24)} ${q.team.padEnd(18)} ` +
      `#${String(rk).padStart(3)} rtg=${q.rating.toFixed(2)} pBase=${(q.passBaseZ ?? 0).toFixed(2).padStart(5)} ` +
      `own=${(q.supportingCastZ ?? 0).toFixed(2).padStart(5)} rel=${(q.relativeCastZ ?? 0).toFixed(2).padStart(5)} ` +
      `gate=${(q.qbQualityGate ?? 0).toFixed(2)} adj=${(q.supportAdjZ ?? 0).toFixed(2)}`
    );
  });
}

main().catch(e => { console.error(e); process.exit(1); });
