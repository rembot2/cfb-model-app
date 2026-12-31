/**
 * Pure TypeScript Client-Side Monte Carlo Season & CFP Bracket Simulator.
 *
 * Uses `buildMlFeaturesFromRatings` + `predictMlGame` calibrated win probabilities.
 * Fast enough to execute 10,000 full iterations directly in the browser (< 50 ms).
 */

import { buildMlFeaturesFromRatings, predictMlGame } from './ml-predict';
import { calculateMatchupAdvantages } from './predict';
import { isServiceAcademy } from './coach-vot';

export type SimTeam = {
  team: string;
  conference: string;
  composite: number;
  offRating: number;
  defRating: number;
  passOff: number;
  passDef: number;
  rushOff: number;
  rushDef: number;
  passRate: number;
  unitPassOff: number;
  unitRushOff: number;
  unitPassDef: number;
  unitRushDef: number;
  unitComposite: number;
  qb: number;
  ol: number;
  dl: number;
  wr: number;
  cb: number;
  lb: number;
  offRet: number;
  defRet: number;
  hcNetVot: number;
  offCoachVot: number;
  defCoachVot: number;
};

export type SimGame = {
  week: number;
  homeTeam: string;
  awayTeam: string;
  neutralSite: boolean;
  completed: boolean;
  homePoints: number | null;
  awayPoints: number | null;
  seasonType: string;
};

export function computeMatchupWinProb(
  home: SimTeam,
  away: SimTeam,
  neutralSite: boolean,
  week = 12
): { homeWinProb: number; homeMargin: number } {
  const adv = calculateMatchupAdvantages(
    { ...home, games: 12 },
    { ...away, games: 12 }
  );
  const pred = predictMlGame(buildMlFeaturesFromRatings({
    home,
    away,
    neutralSite,
    week,
    passAdv: adv.passAdv,
    rushAdv: adv.rushAdv,
    overallAdv: adv.overallAdv,
    unitPassOffDiff: home.unitPassOff - away.unitPassOff,
    unitRushOffDiff: home.unitRushOff - away.unitRushOff,
    unitPassDefDiff: home.unitPassDef - away.unitPassDef,
    unitRushDefDiff: home.unitRushDef - away.unitRushDef,
    unitCompositeDiff: home.unitComposite - away.unitComposite,
    qbDiff: home.qb - away.qb,
    olDiff: home.ol - away.ol,
    dlDiff: home.dl - away.dl,
    wrDiff: home.wr - away.wr,
    cbDiff: home.cb - away.cb,
    lbDiff: home.lb - away.lb,
    offRetDiff: home.offRet - away.offRet,
    defRetDiff: home.defRet - away.defRet,
    hcNetVotDiff: home.hcNetVot - away.hcNetVot,
    offCoachVotDiff: home.offCoachVot - away.offCoachVot,
    defCoachVotDiff: home.defCoachVot - away.defCoachVot,
    serviceAcademyDiff: (isServiceAcademy(home.team) ? 1 : 0) - (isServiceAcademy(away.team) ? 1 : 0)
  }));
  return { homeWinProb: pred.mlWinProbHome, homeMargin: pred.mlHomeMarginRaw };
}

export type SeasonProjectionRow = {
  team: string;
  conference: string;
  composite: number;
  projectedWins: number;
  projectedLosses: number;
  bowlPct: number;
  confTitlePct: number;
  playoffPct: number;
  actualWins: number;
  actualLosses: number;
};

export function runSeasonMonteCarlo(
  teams: SimTeam[],
  games: SimGame[],
  iterations = 10000,
  mode: 'full' | 'remaining' = 'full',
  playoffSpots = 12
): SeasonProjectionRow[] {
  const nTeams = teams.length;
  const idxByName = new Map<string, number>();
  teams.forEach((t, i) => idxByName.set(t.team, i));

  // Regular-season FBS-vs-FBS games
  const regGames: Array<{ h: number; a: number; pHome: number; lockedWinner: -1 | 0 | 1; isConf: boolean }> = [];
  const actualWins = new Int32Array(nTeams);
  const actualLosses = new Int32Array(nTeams);

  for (const g of games) {
    if (String(g.seasonType).toLowerCase() === 'postseason') continue;
    const h = idxByName.get(g.homeTeam);
    const a = idxByName.get(g.awayTeam);
    if (h === undefined || a === undefined) continue;

    let lockedWinner: -1 | 0 | 1 = -1;
    if (g.completed && g.homePoints != null && g.awayPoints != null) {
      if (g.homePoints > g.awayPoints) {
        actualWins[h] += 1;
        actualLosses[a] += 1;
        if (mode === 'remaining') lockedWinner = 1;
      } else if (g.awayPoints > g.homePoints) {
        actualWins[a] += 1;
        actualLosses[h] += 1;
        if (mode === 'remaining') lockedWinner = 0;
      }
    }
    const prob = lockedWinner === -1 ? computeMatchupWinProb(teams[h], teams[a], g.neutralSite, g.week).homeWinProb : (lockedWinner === 1 ? 1 : 0);
    const isConf = teams[h].conference !== '' && teams[h].conference === teams[a].conference && teams[h].conference !== 'FBS Independents';
    regGames.push({ h, a, pHome: prob, lockedWinner, isConf });
  }

  // Group teams by conference for conference title game simulation
  const confGroups = new Map<string, number[]>();
  teams.forEach((t, i) => {
    if (!t.conference || t.conference === 'FBS Independents') return;
    if (!confGroups.has(t.conference)) confGroups.set(t.conference, []);
    confGroups.get(t.conference)!.push(i);
  });
  const confEntries = [...confGroups.entries()].filter(([, list]) => list.length >= 6);

  // Precompute neutral win probabilities lazily for CCG matchups
  const neutralProbCache = new Float64Array(nTeams * nTeams);
  neutralProbCache.fill(-1);
  const getNeutralProb = (i: number, j: number) => {
    const key = i * nTeams + j;
    if (neutralProbCache[key] >= 0) return neutralProbCache[key];
    const p = computeMatchupWinProb(teams[i], teams[j], true, 14).homeWinProb;
    neutralProbCache[key] = p;
    neutralProbCache[j * nTeams + i] = 1 - p;
    return p;
  };

  const sumWins = new Float64Array(nTeams);
  const sumLosses = new Float64Array(nTeams);
  const bowlCount = new Int32Array(nTeams);
  const confTitleCount = new Int32Array(nTeams);
  const playoffCount = new Int32Array(nTeams);

  const w = new Int16Array(nTeams);
  const l = new Int16Array(nTeams);
  const cw = new Int16Array(nTeams);
  const score = new Float64Array(nTeams);
  const indices = Array.from({ length: nTeams }, (_, i) => i);

  for (let it = 0; it < iterations; it++) {
    w.fill(0);
    l.fill(0);
    cw.fill(0);

    for (let gi = 0; gi < regGames.length; gi++) {
      const g = regGames[gi];
      const homeWins = g.lockedWinner === 1 ? true : g.lockedWinner === 0 ? false : Math.random() < g.pHome;
      if (homeWins) {
        w[g.h] += 1;
        l[g.a] += 1;
        if (g.isConf) cw[g.h] += 1;
      } else {
        w[g.a] += 1;
        l[g.h] += 1;
        if (g.isConf) cw[g.a] += 1;
      }
    }

    // Conference Championships (top 2 conference-win teams play neutral game)
    for (let ci = 0; ci < confEntries.length; ci++) {
      const list = confEntries[ci][1];
      let b1 = -1, s1 = -1e9, b2 = -1, s2 = -1e9;
      for (let k = 0; k < list.length; k++) {
        const ti = list[k];
        const sc = cw[ti] * 10 + w[ti] * 0.5 + teams[ti].composite * 0.01 + Math.random() * 0.001;
        if (sc > s1) { b2 = b1; s2 = s1; b1 = ti; s1 = sc; }
        else if (sc > s2) { b2 = ti; s2 = sc; }
      }
      if (b1 >= 0 && b2 >= 0) {
        const champ = Math.random() < getNeutralProb(b1, b2) ? b1 : b2;
        confTitleCount[champ] += 1;
      }
    }

    for (let i = 0; i < nTeams; i++) {
      sumWins[i] += w[i];
      sumLosses[i] += l[i];
      if (w[i] >= 6) bowlCount[i] += 1;
      // Selection committee proxy: wins + rating quality + small committee noise
      score[i] = w[i] * 4.2 + teams[i].composite * 0.65 + (Math.random() - 0.5) * 2.5;
    }

    indices.sort((a, b) => score[b] - score[a]);
    const cap = Math.min(playoffSpots, nTeams);
    for (let p = 0; p < cap; p++) {
      playoffCount[indices[p]] += 1;
    }
  }

  return teams.map((t, i) => ({
    team: t.team,
    conference: t.conference,
    composite: t.composite,
    projectedWins: Math.round((sumWins[i] / iterations) * 100) / 100,
    projectedLosses: Math.round((sumLosses[i] / iterations) * 100) / 100,
    bowlPct: Math.round((bowlCount[i] / iterations) * 1000) / 10,
    confTitlePct: Math.round((confTitleCount[i] / iterations) * 1000) / 10,
    playoffPct: Math.round((playoffCount[i] / iterations) * 1000) / 10,
    actualWins: actualWins[i],
    actualLosses: actualLosses[i]
  })).sort((a, b) => b.playoffPct - a.playoffPct || b.projectedWins - a.projectedWins || b.composite - a.composite);
}

export type CfpFormat = '12' | '24';

export type CfpOddsRow = {
  seed: number;
  team: string;
  conference: string;
  composite: number;
  r16Pct: number;
  qfPct: number;
  sfPct: number;
  finalPct: number;
  champPct: number;
};

/**
 * Interactive CFP Bracket Simulator.
 * - 12-team (2026–27 straight-seeding): seeds 1–4 bye, 5–12 play R1 on campus (higher seed home), QF/SF/Final neutral.
 * - 24-team (2027 preview): seeds 1–8 bye, 9–24 play R1 on campus (higher seed home), R16/QF/SF/Final neutral.
 */
export function runCfpBracketMonteCarlo(
  seededTeams: SimTeam[],
  format: CfpFormat,
  iterations = 10000
): CfpOddsRow[] {
  const n = format === '12' ? 12 : 24;
  const teams = seededTeams.slice(0, n);
  if (teams.length < n) return [];

  // Precompute neutral and home win prob matrices
  const pNeutral = new Float64Array(n * n);
  const pHome = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i === j) { pNeutral[i * n + j] = 0.5; pHome[i * n + j] = 0.5; continue; }
      pNeutral[i * n + j] = computeMatchupWinProb(teams[i], teams[j], true, 15).homeWinProb;
      pHome[i * n + j] = computeMatchupWinProb(teams[i], teams[j], false, 15).homeWinProb;
    }
  }

  const playCampus = (highSeed: number, lowSeed: number) =>
    Math.random() < pHome[highSeed * n + lowSeed] ? highSeed : lowSeed;
  const playNeutral = (a: number, b: number) =>
    Math.random() < pNeutral[a * n + b] ? a : b;

  const r16Cnt = new Int32Array(n);
  const qfCnt = new Int32Array(n);
  const sfCnt = new Int32Array(n);
  const finalCnt = new Int32Array(n);
  const champCnt = new Int32Array(n);

  for (let it = 0; it < iterations; it++) {
    if (format === '12') {
      // Seeds 0-3 get byes; R1 on campus: 4v11, 5v10, 6v9, 7v8
      const w4_11 = playCampus(4, 11);
      const w5_10 = playCampus(5, 10);
      const w6_9 = playCampus(6, 9);
      const w7_8 = playCampus(7, 8);
      for (let i = 0; i < 4; i++) qfCnt[i] += 1;
      qfCnt[w4_11] += 1; qfCnt[w5_10] += 1; qfCnt[w6_9] += 1; qfCnt[w7_8] += 1;

      // QF neutral: 0 vs (7/8), 3 vs (4/11), 1 vs (6/9), 2 vs (5/10)
      const q1 = playNeutral(0, w7_8);
      const q2 = playNeutral(3, w4_11);
      const q3 = playNeutral(1, w6_9);
      const q4 = playNeutral(2, w5_10);
      sfCnt[q1] += 1; sfCnt[q2] += 1; sfCnt[q3] += 1; sfCnt[q4] += 1;

      const s1 = playNeutral(q1, q2);
      const s2 = playNeutral(q3, q4);
      finalCnt[s1] += 1; finalCnt[s2] += 1;

      const ch = playNeutral(s1, s2);
      champCnt[ch] += 1;
    } else {
      // 24-team: seeds 0-7 get byes; R1 on campus: 8v23, 9v22, ..., 15v16
      const r1Winners = new Array<number>(8);
      for (let k = 0; k < 8; k++) {
        r1Winners[k] = playCampus(8 + k, 23 - k);
      }
      for (let i = 0; i < 8; i++) r16Cnt[i] += 1;
      for (let k = 0; k < 8; k++) r16Cnt[r1Winners[k]] += 1;

      // R16 neutral: seed 0 vs (15/16), 1 vs (14/15)... paired cleanly
      // Order: [0 vs r1[7], 7 vs r1[0], 3 vs r1[4], 4 vs r1[3], 1 vs r1[6], 6 vs r1[1], 2 vs r1[5], 5 vs r1[2]]
      const pairs: Array<[number, number]> = [
        [0, r1Winners[7]], [7, r1Winners[0]],
        [3, r1Winners[4]], [4, r1Winners[3]],
        [1, r1Winners[6]], [6, r1Winners[1]],
        [2, r1Winners[5]], [5, r1Winners[2]]
      ];
      const qfTeams = pairs.map(([a, b]) => playNeutral(a, b));
      for (const t of qfTeams) qfCnt[t] += 1;

      const sfTeams = [
        playNeutral(qfTeams[0], qfTeams[1]),
        playNeutral(qfTeams[2], qfTeams[3]),
        playNeutral(qfTeams[4], qfTeams[5]),
        playNeutral(qfTeams[6], qfTeams[7])
      ];
      for (const t of sfTeams) sfCnt[t] += 1;

      const finTeams = [
        playNeutral(sfTeams[0], sfTeams[1]),
        playNeutral(sfTeams[2], sfTeams[3])
      ];
      for (const t of finTeams) finalCnt[t] += 1;

      const ch = playNeutral(finTeams[0], finTeams[1]);
      champCnt[ch] += 1;
    }
  }

  return teams.map((t, i) => ({
    seed: i + 1,
    team: t.team,
    conference: t.conference,
    composite: t.composite,
    r16Pct: format === '24' ? Math.round((r16Cnt[i] / iterations) * 1000) / 10 : 100,
    qfPct: Math.round((qfCnt[i] / iterations) * 1000) / 10,
    sfPct: Math.round((sfCnt[i] / iterations) * 1000) / 10,
    finalPct: Math.round((finalCnt[i] / iterations) * 1000) / 10,
    champPct: Math.round((champCnt[i] / iterations) * 1000) / 10
  }));
}
