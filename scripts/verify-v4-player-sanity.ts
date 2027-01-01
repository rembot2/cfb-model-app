/**
 * Gate 1 — Phase 8 v4.1 QB Sanity & Bad-Team Anti-Inflation Audit.
 */

import fs from 'node:fs';
import path from 'node:path';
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

function emptyCtx(season: number): PlayerEngineSeasonContext {
  return {
    season,
    ridgeOffZ: {}, ridgeDefZ: {}, ridgeRushOffZ: {}, ridgeRushDefZ: {},
    ridgePassOffZ: {}, ridgePassDefZ: {}, avgOppDefZ: {}, avgOppPassDefZ: {},
    avgOppOffZ: {}, avgOppPassOffZ: {}, advByTeam: new Map()
  };
}

// Locked Phase 7 (v4) 2026 baseline captured before v4.1 edits
const BEFORE_V4_2026: Record<string, { rank: number; rtg: number; pre: string; ltd: boolean }> = {
  'Michael Van Buren': { rank: 41, rtg: 84.2, pre: '—', ltd: false },
  'Austin Novosad': { rank: 11, rtg: 87.4, pre: '63.8', ltd: false },
  'Drew Mestemaker': { rank: 50, rtg: 83.3, pre: '80.4', ltd: false },
  'LaNorris Sellers': { rank: 81, rtg: 81.7, pre: '82.1', ltd: false },
  'Anthony Colandrea': { rank: 137, rtg: 79.6, pre: '78.9', ltd: false },
  'Rocco Becht': { rank: 126, rtg: 80.0, pre: '78.9', ltd: false },
  'Jaron-Keawe Sagapolutele': { rank: 93, rtg: 81.3, pre: '—', ltd: false },
  'Jared Curtis': { rank: 117, rtg: 80.3, pre: '63.3', ltd: false },
  'Julian Sayin': { rank: 1, rtg: 94.6, pre: '94.3', ltd: true },
  'CJ Carr': { rank: 2, rtg: 92.0, pre: '91.6', ltd: false },
  'Jonas Williams': { rank: 92, rtg: 81.4, pre: '78.5', ltd: false }
};

function normK(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9\s]/g, '').replace(/\s+/g, ' ').trim();
}

function main() {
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
    const ctx = emptyCtx(y);
    if (fs.existsSync(path.join(P3_DIR, `adv-season-${y}.json`))) {
      for (const r of readP3(`adv-season-${y}.json`)) ctx.advByTeam.set(r.team, r);
    }
    seasonCtx[y] = ctx;
  }

  for (const s of [2025, 2026]) {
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
    console.log(`\n==================== ${s} v4.1 TOP 25 QBs ====================`);
    qbs.slice(0, 25).forEach((p, i) => {
      console.log(
        `  ${String(i + 1).padStart(2)}. ${p.playerName.padEnd(25)} ${p.team.padEnd(18)} ` +
        `rtg=${p.rating.toFixed(1)} pre=${p.preseasonRating?.toFixed(1) ?? '—'} ` +
        `GP=${String(p.gamesPlayed).padStart(2)} att=${String(p.curPassAtt ?? 0).padStart(3)} ` +
        `cast=${(p.supportingCastZ ?? 0).toFixed(2)} gate=${(p.qbQualityGate ?? 0).toFixed(2)} adj=${(p.supportAdjZ ?? 0).toFixed(2)}` +
        `${p.injuryLimited ? ' LTD_GP' : ''}`
      );
    });

    if (s === 2026) {
      console.log(`\n==================== 2026 BEFORE (v4) vs AFTER (v4.1) TARGET QBs ====================`);
      console.log(`Player                     | Team              | v4 Rk  v4 Rtg | v4.1 Rk v4.1 Rtg | Pre  | GP  Att | Cast  Gate  Adj   | LTD`);
      for (const target of Object.keys(BEFORE_V4_2026)) {
        const b = BEFORE_V4_2026[target];
        const idx = qbs.findIndex(q => q.playerName.toLowerCase().includes(target.toLowerCase()));
        if (idx < 0) { console.log(`${target}: MISSING`); continue; }
        const q = qbs[idx];
        console.log(
          `${q.playerName.padEnd(26)} | ${q.team.padEnd(17)} | ` +
          `#${String(b.rank).padStart(3)}   ${b.rtg.toFixed(1).padStart(4)}   | ` +
          `#${String(idx + 1).padStart(3)}    ${q.rating.toFixed(1).padStart(4)}    | ` +
          `${(q.preseasonRating?.toFixed(1) ?? '—').padStart(4)} | ` +
          `${String(q.gamesPlayed).padStart(2)}  ${String(q.curPassAtt ?? 0).padStart(3)} | ` +
          `${(q.supportingCastZ ?? 0).toFixed(2).padStart(5)} ${(q.qbQualityGate ?? 0).toFixed(2).padStart(4)} ${(q.supportAdjZ ?? 0).toFixed(2).padStart(5)} | ` +
          `${q.injuryLimited ? 'YES' : 'no'}`
        );
      }

      // Bad-Team Anti-Inflation Audit: Bottom 30 FBS teams by supportingCastZ
      const qb1s = qbs.filter(q => q.depthRank === 1);
      const bottom30Teams = qb1s
        .slice()
        .sort((a, b) => (a.supportingCastZ ?? 0) - (b.supportingCastZ ?? 0))
        .slice(0, 30)
        .sort((a, b) => b.rating - a.rating);

      console.log(`\n==================== 2026 BAD-TEAM ANTI-INFLATION AUDIT (Bottom 30 Casts) ====================`);
      bottom30Teams.forEach((q, i) => {
        const rk = qbs.indexOf(q) + 1;
        console.log(
          `  ${String(i + 1).padStart(2)}. ${q.playerName.padEnd(24)} ${q.team.padEnd(18)} ` +
          `#${String(rk).padStart(3)} rtg=${q.rating.toFixed(1)} GP=${String(q.gamesPlayed).padStart(2)} att=${String(q.curPassAtt ?? 0).padStart(3)} ` +
          `prodZ=${(q.prodZ ?? 0).toFixed(2).padStart(5)} cast=${(q.supportingCastZ ?? 0).toFixed(2).padStart(5)} gate=${(q.qbQualityGate ?? 0).toFixed(2)} adj=${(q.supportAdjZ ?? 0).toFixed(2)}`
        );
      });
    }
  }
}

main();
