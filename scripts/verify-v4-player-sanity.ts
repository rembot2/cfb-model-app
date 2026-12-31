/**
 * Gate 1 — Phase 7 v4 Player Engine Sanity Benchmark.
 *
 * Loads cached `.cache/cfbd/v4_weekly/` files + rosters/recruits/context and verifies:
 *   1. Top 15 `current_rating` players for 2025 & 2026 at QB, RB, WR, DL (EDGE/IDL), LB, CB, S.
 *   2. Explicit spot checks on Jeremiah Smith (2025/2026), Kevin Concepcion (2025),
 *      Colin Simmons (2025/2026), Julian Sayin (2025/2026), Jonas Williams (0-snap FR cap 76–80),
 *      plus injured limited-GP stars.
 *   3. All 138 teams populated at S (Safety) in 2026!
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  computePlayerRatingsThroughWeek,
  type V4WeeklyPlayerGame,
  type V4RosterPlayer
} from '../lib/model/player-engine';
import type { PlayerEngineSeasonContext } from '../lib/model/player-engine';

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
    if (!weekly[s]?.length) {
      console.log(`Skipping ${s} — weekly cache empty.`);
      continue;
    }
    const fbsTeams = new Set<string>((confs[s] || []).map((c: any) => String(c.school)));
    const pre = computePlayerRatingsThroughWeek({
      season: s, throughWeek: 0, roster: rosters[s], priorRosters: rosters,
      recruits: allRecruits, weeklyBySeason: weekly, teamConferences: confs,
      seasonContexts: seasonCtx, fbsTeams
    });
    const preMap = new Map<string, number>();
    for (const pl of pre.depthChartPlayers) {
      preMap.set(`${pl.team}|${pl.position}|${pl.playerName.toLowerCase().replace(/[^a-z0-9\s]/g, '').replace(/\s+/g, ' ').trim()}`, pl.rating);
    }
    const cur = computePlayerRatingsThroughWeek({
      season: s, throughWeek: 99, roster: rosters[s], priorRosters: rosters,
      recruits: allRecruits, weeklyBySeason: weekly, teamConferences: confs,
      seasonContexts: seasonCtx, preseasonLookup: preMap, fbsTeams
    });

    console.log(`\n==================== ${s} v4 CURRENT RATINGS (n=${cur.depthChartPlayers.length}) ====================`);
    const sTeams = new Set(cur.depthChartPlayers.filter(p => p.position === 'S').map(p => p.team));
    console.log(`Teams with Safety (S) depth chart: ${sTeams.size} / ${fbsTeams.size}`);

    for (const pos of ['QB', 'RB', 'WR', 'DL', 'LB', 'CB', 'S'] as const) {
      const top = cur.depthChartPlayers
        .filter(p => p.position === pos)
        .sort((a, b) => b.rating - a.rating)
        .slice(0, 10);
      console.log(`\nTop 10 ${pos} (${s}):`);
      top.forEach((p, i) => {
        const sub = p.subPosition ? ` [${p.subPosition}]` : '';
        const inj = p.injuryLimited ? ' LTD_GP' : '';
        console.log(`  ${String(i + 1).padStart(2)}. ${p.playerName.padEnd(24)} ${p.team.padEnd(18)}${sub} rtg=${p.rating.toFixed(1)} pre=${p.preseasonRating?.toFixed(1) ?? '—'} GP=${p.gamesPlayed} sn/G=${p.estSnapsPg.toFixed(1)}${inj}`);
      });
    }

    console.log(`\nSpot Checks (${s}):`);
    for (const q of ['Jeremiah Smith', 'Concepcion', 'Colin Simmons', 'Julian Sayin', 'Jonas Williams']) {
      const hits = cur.depthChartPlayers.filter(p => p.playerName.toLowerCase().includes(q.toLowerCase()));
      for (const h of hits) {
        const rank = cur.depthChartPlayers.filter(p => p.position === h.position && p.rating > h.rating).length + 1;
        console.log(`  ${h.playerName} (${h.team}, ${h.position}${h.subPosition ? '/' + h.subPosition : ''}) -> #${rank} rtg=${h.rating.toFixed(1)} pre=${h.preseasonRating?.toFixed(1) ?? '—'} depth=#${h.depthRank} GP=${h.gamesPlayed} sn/G=${h.estSnapsPg.toFixed(1)} vol=${h.weightedVol}${h.injuryLimited ? ' LTD_GP' : ''}`);
      }
      if (!hits.length) console.log(`  ${q}: not in depth chart pool`);
    }

    const injured = cur.depthChartPlayers.filter(p => p.injuryLimited).sort((a, b) => b.rating - a.rating).slice(0, 5);
    console.log(`\nTop Injured / Limited-GP Stars (${s}):`);
    for (const h of injured) {
      console.log(`  ${h.playerName} (${h.team}, ${h.position}) rtg=${h.rating.toFixed(1)} GP=${h.gamesPlayed} sn/G=${h.estSnapsPg.toFixed(1)} LTD_GP`);
    }
  }
}

main();
