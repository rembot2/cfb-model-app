/**
 * Gate 1 — Phase 8 v4.2 Schedule-Relative QB Supporting-Cast & Anti-Inflation Audit.
 *
 * Uses REAL fitted Ridge `historical_season_ridge` contexts from live Supabase (read-only)
 * so rankings match production apples-to-apples!
 */

import fs from 'node:fs';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';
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

// Locked live Phase 8 (v4.1) 2026 baseline from Supabase
const BEFORE_V41_2026: Record<string, { rank: number; rtg: number }> = {
  'Julian Sayin': { rank: 2, rtg: 92.85 },
  'Hauss Hejny': { rank: 1, rtg: 93.01 },
  'Austin Novosad': { rank: 58, rtg: 82.23 },
  'Michael Van Buren': { rank: 168, rtg: 78.06 },
  'Drew Mestemaker': { rank: 5, rtg: 89.53 },
  'LaNorris Sellers': { rank: 33, rtg: 84.27 },
  'Anthony Colandrea': { rank: 57, rtg: 82.31 },
  'Rocco Becht': { rank: 65, rtg: 81.79 },
  'Jaron-Keawe Sagapolutele': { rank: 89, rtg: 80.59 },
  'Jared Curtis': { rank: 97, rtg: 80.18 },
  'Jonas Williams': { rank: 108, rtg: 79.84 }
};

function normK(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9\s]/g, '').replace(/\s+/g, ' ').trim();
}

async function main() {
  const env = loadEnvLocal();
  const sb = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  const { data: histRidge } = await sb
    .from('historical_season_ridge')
    .select('season,team,games,ridge_off_z,ridge_def_z,ridge_rush_off_z,ridge_rush_def_z,ridge_pass_off_z,ridge_pass_def_z')
    .gte('season', 2021)
    .lte('season', 2025)
    .limit(2000);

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

  const s = 2026;
  const fbsTeams = new Set<string>((confs[s] || []).map((c: any) => String(c.school)));
  const pre = computePlayerRatingsThroughWeek({
    season: s, throughWeek: 0, roster: rosters[s], priorRosters: rosters,
    recruits: allRecruits, weeklyBySeason: weekly, teamConferences: confs,
    seasonContexts: seasonCtx, fbsTeams
  });
  const preMap = new Map<string, number>();
  for (const pl of pre.depthChartPlayers) {
    preMap.set(`${pl.team}|${pl.position}|${normK(pl.playerName)}`, pl.rating);
  }
  const cur = computePlayerRatingsThroughWeek({
    season: s, throughWeek: 99, roster: rosters[s], priorRosters: rosters,
    recruits: allRecruits, weeklyBySeason: weekly, teamConferences: confs,
    seasonContexts: seasonCtx, preseasonLookup: preMap, fbsTeams
  });

  const qbs = cur.depthChartPlayers.filter(p => p.position === 'QB').sort((a, b) => b.rating - a.rating);
  console.log(`\n==================== 2026 v4.2 TOP 15 QBs (Live Ridge Contexts) ====================`);
  qbs.slice(0, 15).forEach((p, i) => {
    console.log(
      `  ${String(i + 1).padStart(2)}. ${p.playerName.padEnd(24)} ${p.team.padEnd(18)} ` +
      `rtg=${p.rating.toFixed(2)} GP=${String(p.gamesPlayed).padStart(2)} att=${String(p.curPassAtt ?? 0).padStart(3)} ` +
      `own=${(p.supportingCastZ ?? 0).toFixed(2).padStart(5)} opp=${(p.avgOppRosterTalentZ ?? 0).toFixed(2).padStart(5)} ` +
      `rel=${(p.relativeCastZ ?? 0).toFixed(2).padStart(5)} tap=${(p.absCastTaper ?? 0).toFixed(2)} ` +
      `gate=${(p.qbQualityGate ?? 0).toFixed(2)} adj=${(p.supportAdjZ ?? 0).toFixed(2).padStart(5)}` +
      `${p.injuryLimited ? ' LTD_GP' : ''}`
    );
  });

  console.log(`\n==================== 2026 BEFORE (v4.1 Live) vs AFTER (v4.2) TARGET QBs ====================`);
  console.log(`Player                     | Team              | v4.1 Rk (Rtg)   | v4.2 Rk (Rtg)   | Own   Opp   Rel   Tap  Gate  Adj   | OLrel | LTD`);
  for (const target of Object.keys(BEFORE_V41_2026)) {
    const b = BEFORE_V41_2026[target];
    const idx = qbs.findIndex(q => q.playerName.toLowerCase().includes(target.toLowerCase()));
    if (idx < 0) { console.log(`${target}: MISSING`); continue; }
    const q = qbs[idx];
    console.log(
      `${q.playerName.padEnd(26)} | ${q.team.padEnd(17)} | ` +
      `#${String(b.rank).padStart(3)} (${b.rtg.toFixed(2).padStart(5)})    | ` +
      `#${String(idx + 1).padStart(3)} (${q.rating.toFixed(2).padStart(5)})    | ` +
      `${(q.supportingCastZ ?? 0).toFixed(2).padStart(5)} ${(q.avgOppRosterTalentZ ?? 0).toFixed(2).padStart(5)} ` +
      `${(q.relativeCastZ ?? 0).toFixed(2).padStart(5)} ${(q.absCastTaper ?? 0).toFixed(2).padStart(4)} ` +
      `${(q.qbQualityGate ?? 0).toFixed(2).padStart(4)} ${(q.supportAdjZ ?? 0).toFixed(2).padStart(5)} | ` +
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
      `#${String(rk).padStart(3)} rtg=${q.rating.toFixed(2)} prodZ=${(q.prodZ ?? 0).toFixed(2).padStart(5)} ` +
      `own=${(q.supportingCastZ ?? 0).toFixed(2).padStart(5)} opp=${(q.avgOppRosterTalentZ ?? 0).toFixed(2).padStart(5)} ` +
      `rel=${(q.relativeCastZ ?? 0).toFixed(2).padStart(5)} tap=${(q.absCastTaper ?? 0).toFixed(2)} gate=${(q.qbQualityGate ?? 0).toFixed(2)} adj=${(q.supportAdjZ ?? 0).toFixed(2)}`
    );
  });
}

main().catch(e => { console.error(e); process.exit(1); });
