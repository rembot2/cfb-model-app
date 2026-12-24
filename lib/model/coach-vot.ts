/**
 * Objective, leak-free Coach "Value Over Talent" (VOT) ratings.
 *
 * Designed for both Phase 2A (Head Coach VOT) and Phase 2B (OC / DC VOT with play-calling flags):
 *   - For each historical season s, fit simple OLS predicting ridge_off_z and ridge_def_z from talent_z.
 *   - Residual = actual_z - expected_z ("value over expected given roster talent").
 *   - Point-in-time rule: when rating season S, use ONLY seasons s in [S-4, S-1],
 *     recency-weighted (downweighting 2020 COVID season by 0.5x), shrunk toward 0 by games / (games + shrinkageGames).
 */

export type CoachRole = 'hc' | 'oc' | 'dc';

export type CoachStaffAssignment = {
  season: number;
  team: string;
  hcName: string;
  hcId?: string;
  ocName?: string | null;
  dcName?: string | null;
  ocNames?: string[];
  dcNames?: string[];
  ocIds?: string[];
  dcIds?: string[];
  hcCallsOffense?: boolean;
  hcCallsDefense?: boolean;
};

export type TeamSeasonPerformance = {
  season: number;
  team: string;
  ridgeOffZ: number;
  ridgeDefZ: number;
  games: number;
  /** Raw talent composite (e.g., CFBD /talent). Null/missing falls back to FBS median. */
  talent: number | null;
};

export type CoachSeasonResidual = {
  season: number;
  team: string;
  role: CoachRole;
  coachName: string;
  coachId?: string;
  games: number;
  /** Fractional credit (1.0 for sole coach, 1/n for co-coordinators). */
  creditWeight?: number;
  offVot: number;
  defVot: number;
  netVot: number;
};

export type CoachVotRating = {
  coachName: string;
  role: CoachRole;
  seasonsUsed: number[];
  schoolsUsed?: string[];
  weightedGames: number;
  rawOffVot: number;
  rawDefVot: number;
  rawNetVot: number;
  offVot: number;
  defVot: number;
  netVot: number;
};

export type UnitCoachVot = {
  hcName: string;
  ocNames: string[];
  dcNames: string[];
  hcOffVot: number;
  hcDefVot: number;
  hcNetVot: number;
  ocOffVot: number;
  dcDefVot: number;
  offVot: number;
  defVot: number;
  netVot: number;
  offWeightHc: number;
  defWeightHc: number;
};

export type TalentRegression = {
  season: number;
  medianTalent: number;
  meanTalent: number;
  stdTalent: number;
  offSlope: number;
  offIntercept: number;
  offAcademyEffect: number;
  defSlope: number;
  defIntercept: number;
  defAcademyEffect: number;
};

const SERVICE_ACADEMIES = new Set(['Air Force', 'Army', 'Navy']);

export function isServiceAcademy(team: string): boolean {
  return SERVICE_ACADEMIES.has(String(team || '').trim());
}

export type CoachVotOptions = {
  /** Number of prior seasons to look back: [S - lookbackSeasons, S - 1]. Default 4. */
  lookbackSeasons?: number;
  /** Exponential recency decay per year back. Default 0.70 (1.0, 0.70, 0.49, 0.343). */
  recencyDecay?: number;
  /** Multiplier applied to 2020 COVID-shortened season. Default 0.5. */
  covid2020Weight?: number;
  /** Empirical Bayes shrinkage constant in games: games / (games + k). Default 24. */
  shrinkageGames?: number;
  /** When true, carry over offensive/defensive VOT across roles (OC↔HC, DC↔HC). */
  crossRoleCarryover?: boolean;
};

const FIRST_NAME_ALIASES: Record<string, string> = {
  mike: 'michael', bill: 'william', billy: 'william', will: 'william',
  bob: 'robert', bobby: 'robert', rob: 'robert', jim: 'james', jimmy: 'james',
  tom: 'thomas', tommy: 'thomas', dave: 'david', chris: 'christopher',
  matt: 'matthew', jeff: 'jeffrey', joe: 'joseph', joey: 'joseph',
  pat: 'patrick', greg: 'gregory', tony: 'anthony', tim: 'timothy',
  andy: 'andrew', drew: 'andrew', steve: 'steven', stephen: 'steven',
  jon: 'jonathan', nick: 'nicholas', alex: 'alexander', dan: 'daniel',
  danny: 'daniel', josh: 'joshua', ben: 'benjamin', sam: 'samuel',
  charlie: 'charles', chuck: 'charles', ed: 'edward', eddie: 'edward',
  ken: 'kenneth', kenny: 'kenneth', rick: 'richard', ricky: 'richard',
  rich: 'richard', ron: 'ronald', larry: 'lawrence', jerry: 'gerald',
  terry: 'terrence', zach: 'zachary', zack: 'zachary', jake: 'jacob',
  nate: 'nathan', phil: 'phillip'
};

export function normalizeCoachName(name: string | null | undefined): string {
  const cleaned = String(name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s.-]/g, ' ')
    .replace(/\b(jr|sr|ii|iii|iv|v)\.?$/g, '')
    .replace(/[.-]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  const parts = cleaned.split(' ').filter(Boolean);
  if (parts.length >= 2 && FIRST_NAME_ALIASES[parts[0]]) {
    parts[0] = FIRST_NAME_ALIASES[parts[0]];
  }
  return parts.join('-');
}

export function fitSeasonTalentRegression(
  season: number,
  rows: TeamSeasonPerformance[]
): TalentRegression {
  const validTalents = rows
    .map((r) => r.talent)
    .filter((v): v is number => v !== null && Number.isFinite(v))
    .sort((a, b) => a - b);

  const medianTalent = validTalents.length
    ? (validTalents.length % 2
        ? validTalents[validTalents.length >> 1]
        : (validTalents[(validTalents.length >> 1) - 1] + validTalents[validTalents.length >> 1]) / 2)
    : 0;

  const filledTalents = rows.map((r) => (r.talent !== null && Number.isFinite(r.talent) ? r.talent : medianTalent));
  const meanTalent = mean(filledTalents);
  const stdTalent = stdDev(filledTalents) || 1;
  const talentZ = filledTalents.map((v) => (v - meanTalent) / stdTalent);

  const offY = rows.map((r) => r.ridgeOffZ);
  const defY = rows.map((r) => r.ridgeDefZ);
  const academyFlag = rows.map((r) => (isServiceAcademy(r.team) ? 1 : 0));

  const offFit = fitTalentAcademyOls(talentZ, academyFlag, offY);
  const defFit = fitTalentAcademyOls(talentZ, academyFlag, defY);

  return {
    season,
    medianTalent,
    meanTalent,
    stdTalent,
    offSlope: offFit.slope,
    offIntercept: offFit.intercept,
    offAcademyEffect: offFit.academyEffect,
    defSlope: defFit.slope,
    defIntercept: defFit.intercept,
    defAcademyEffect: defFit.academyEffect
  };
}

/**
 * Computes single-season coach VOT residuals for HC (and optionally OC/DC for Phase 2B).
 */
export function computeCoachSeasonResiduals(
  season: number,
  performances: TeamSeasonPerformance[],
  staffAssignments: CoachStaffAssignment[],
  options: { includeCoordinators?: boolean } = {}
): { regression: TalentRegression; residuals: CoachSeasonResidual[] } {
  const regression = fitSeasonTalentRegression(season, performances);
  const perfByTeam = new Map(performances.map((p) => [p.team, p]));
  const residuals: CoachSeasonResidual[] = [];

  for (const staff of staffAssignments) {
    if (staff.season !== season) continue;
    const perf = perfByTeam.get(staff.team);
    if (!perf || perf.games <= 0) continue;

    const talentVal = perf.talent !== null && Number.isFinite(perf.talent) ? perf.talent : regression.medianTalent;
    const tZ = (talentVal - regression.meanTalent) / (regression.stdTalent || 1);
    const acad = isServiceAcademy(staff.team) ? 1 : 0;
    const expectedOffZ = regression.offIntercept + regression.offSlope * tZ + regression.offAcademyEffect * acad;
    const expectedDefZ = regression.defIntercept + regression.defSlope * tZ + regression.defAcademyEffect * acad;

    const offVot = perf.ridgeOffZ - expectedOffZ;
    const defVot = perf.ridgeDefZ - expectedDefZ;
    const netVot = (offVot + defVot) / 2;

    const hcId = staff.hcId || normalizeCoachName(staff.hcName);
    if (staff.hcName?.trim()) {
      residuals.push({
        season,
        team: staff.team,
        role: 'hc',
        coachName: staff.hcName.trim(),
        coachId: hcId,
        games: perf.games,
        creditWeight: 1,
        offVot,
        defVot,
        netVot
      });
    }

    if (options.includeCoordinators) {
      const ocNames = staff.ocNames?.length
        ? staff.ocNames.map((n) => n.trim()).filter(Boolean)
        : (staff.ocName?.trim() ? [staff.ocName.trim()] : []);
      const filteredOc = ocNames.filter((n) => normalizeCoachName(n) !== hcId);

      if (!staff.hcCallsOffense && filteredOc.length) {
        const credit = 1 / filteredOc.length;
        for (const name of filteredOc) {
          const origIdx = ocNames.indexOf(name);
          const id = (origIdx >= 0 && staff.ocIds?.[origIdx]) ? staff.ocIds[origIdx] : normalizeCoachName(name);
          residuals.push({
            season,
            team: staff.team,
            role: 'oc',
            coachName: name,
            coachId: id,
            games: perf.games,
            creditWeight: credit,
            offVot,
            defVot: 0,
            netVot: offVot
          });
        }
      }

      const dcNames = staff.dcNames?.length
        ? staff.dcNames.map((n) => n.trim()).filter(Boolean)
        : (staff.dcName?.trim() ? [staff.dcName.trim()] : []);
      const filteredDc = dcNames.filter((n) => normalizeCoachName(n) !== hcId);

      if (!staff.hcCallsDefense && filteredDc.length) {
        const credit = 1 / filteredDc.length;
        for (const name of filteredDc) {
          const origIdx = dcNames.indexOf(name);
          const id = (origIdx >= 0 && staff.dcIds?.[origIdx]) ? staff.dcIds[origIdx] : normalizeCoachName(name);
          residuals.push({
            season,
            team: staff.team,
            role: 'dc',
            coachName: name,
            coachId: id,
            games: perf.games,
            creditWeight: credit,
            offVot: 0,
            defVot,
            netVot: defVot
          });
        }
      }
    }
  }

  return { regression, residuals };
}

/**
 * Strictly point-in-time VOT lookup for targetSeason S using ONLY seasons s in [S - lookback, S - 1].
 * Returns team -> CoachVotRating map for the requested role ('hc' in Phase 2A; 'oc'/'dc' pluggable in Phase 2B).
 */
export function computePointInTimeCoachVotByTeam(
  targetSeason: number,
  currentAssignments: CoachStaffAssignment[],
  historicalResiduals: CoachSeasonResidual[],
  role: CoachRole = 'hc',
  options: CoachVotOptions = {}
): Record<string, CoachVotRating> {
  const lookback = options.lookbackSeasons ?? 4;
  const decay = options.recencyDecay ?? 0.7;
  const covidWeight = options.covid2020Weight ?? 0.5;
  const shrinkageGames = options.shrinkageGames ?? 24;

  const minSeason = targetSeason - lookback;
  const maxSeason = targetSeason - 1;
  const allowCrossRole = Boolean(options.crossRoleCarryover);

  // Group prior residuals strictly from [S - lookback, S - 1]
  const byCoach = new Map<string, CoachSeasonResidual[]>();
  for (const res of historicalResiduals) {
    if (res.season < minSeason || res.season > maxSeason) continue;
    const roleMatch = res.role === role || (
      allowCrossRole && (
        (role === 'oc' && res.role === 'hc') ||
        (role === 'dc' && res.role === 'hc') ||
        (role === 'hc' && (res.role === 'oc' || res.role === 'dc'))
      )
    );
    if (!roleMatch) continue;
    const key = res.coachId || normalizeCoachName(res.coachName);
    if (!key) continue;
    if (!byCoach.has(key)) byCoach.set(key, []);
    byCoach.get(key)!.push(res);
  }

  const aggregateHistory = (coachName: string, explicitId?: string): CoachVotRating => {
    const key = explicitId || normalizeCoachName(coachName);
    const history = key ? (byCoach.get(key) || []) : [];

    if (!history.length) {
      return {
        coachName,
        role,
        seasonsUsed: [],
        schoolsUsed: [],
        weightedGames: 0,
        rawOffVot: 0,
        rawDefVot: 0,
        rawNetVot: 0,
        offVot: 0,
        defVot: 0,
        netVot: 0
      };
    }

    let wOff = 0, wDef = 0, wNet = 0;
    let offSum = 0, defSum = 0, netSum = 0;
    let offGames = 0, defGames = 0, netGames = 0;
    const seasonsUsed = new Set<number>();
    const schoolsUsed = new Set<string>();

    for (const row of history) {
      const yearsBack = targetSeason - row.season;
      const credit = row.creditWeight ?? 1;
      const seasonFactor = Math.pow(decay, yearsBack - 1) * (row.season === 2020 ? covidWeight : 1.0);
      const w = row.games * seasonFactor * credit;

      const hasOff = row.role === 'hc' || row.role === 'oc';
      const hasDef = row.role === 'hc' || row.role === 'dc';
      if (hasOff) { wOff += w; offSum += row.offVot * w; offGames += row.games * credit; }
      if (hasDef) { wDef += w; defSum += row.defVot * w; defGames += row.games * credit; }
      wNet += w; netSum += row.netVot * w; netGames += row.games * credit;
      seasonsUsed.add(row.season);
      schoolsUsed.add(row.team);
    }

    const rawOffVot = wOff > 0 ? offSum / wOff : 0;
    const rawDefVot = wDef > 0 ? defSum / wDef : 0;
    const rawNetVot = wNet > 0 ? netSum / wNet : 0;
    const shrinkOff = offGames > 0 ? offGames / (offGames + shrinkageGames) : 0;
    const shrinkDef = defGames > 0 ? defGames / (defGames + shrinkageGames) : 0;
    const shrinkNet = netGames > 0 ? netGames / (netGames + shrinkageGames) : 0;

    return {
      coachName,
      role,
      seasonsUsed: [...seasonsUsed].sort((a, b) => a - b),
      schoolsUsed: [...schoolsUsed],
      weightedGames: Math.round((role === 'oc' ? wOff : role === 'dc' ? wDef : wNet) * 100) / 100,
      rawOffVot: round4(rawOffVot),
      rawDefVot: round4(rawDefVot),
      rawNetVot: round4(rawNetVot),
      offVot: round4(rawOffVot * shrinkOff),
      defVot: round4(rawDefVot * shrinkDef),
      netVot: round4(rawNetVot * shrinkNet)
    };
  };

  const out: Record<string, CoachVotRating> = {};
  for (const staff of currentAssignments) {
    if (staff.season !== targetSeason) continue;
    const names = role === 'hc'
      ? (staff.hcName?.trim() ? [staff.hcName.trim()] : [])
      : role === 'oc'
        ? (staff.ocNames?.length ? staff.ocNames.filter(Boolean) : (staff.ocName?.trim() ? [staff.ocName.trim()] : []))
        : (staff.dcNames?.length ? staff.dcNames.filter(Boolean) : (staff.dcName?.trim() ? [staff.dcName.trim()] : []));
    const ids = role === 'hc'
      ? (staff.hcId ? [staff.hcId] : [])
      : role === 'oc'
        ? (staff.ocIds || [])
        : (staff.dcIds || []);

    if (!names.length) {
      out[staff.team] = aggregateHistory('');
      continue;
    }
    if (names.length === 1) {
      out[staff.team] = aggregateHistory(names[0], ids[0]);
      continue;
    }
    // Average point-in-time VOTs across co-coordinators
    const parts = names.map((name, idx) => aggregateHistory(name, ids[idx]));
    const avg = (sel: (p: CoachVotRating) => number) => round4(parts.reduce((s, p) => s + sel(p), 0) / parts.length);
    out[staff.team] = {
      coachName: names.join(' / '),
      role,
      seasonsUsed: [...new Set(parts.flatMap((p) => p.seasonsUsed))].sort((a, b) => a - b),
      schoolsUsed: [...new Set(parts.flatMap((p) => p.schoolsUsed || []))],
      weightedGames: Math.round((parts.reduce((s, p) => s + p.weightedGames, 0) / parts.length) * 100) / 100,
      rawOffVot: avg((p) => p.rawOffVot),
      rawDefVot: avg((p) => p.rawDefVot),
      rawNetVot: avg((p) => p.rawNetVot),
      offVot: avg((p) => p.offVot),
      defVot: avg((p) => p.defVot),
      netVot: avg((p) => p.netVot)
    };
  }

  return out;
}

/**
 * Combines strictly point-in-time HC, OC, and DC VOT ratings into unit-level coaching boosts:
 *   off_vot = w_hc_off * hc_off_vot + (1 - w_hc_off) * oc_off_vot
 *   def_vot = w_hc_def * hc_def_vot + (1 - w_hc_def) * dc_def_vot
 * If OC/DC list is empty or matches HC, assigns 100% weight to HC for that unit.
 */
export function buildCombinedUnitCoachVot(
  targetSeason: number,
  currentAssignments: CoachStaffAssignment[],
  historicalResiduals: CoachSeasonResidual[],
  wHcOff: number,
  wHcDef: number,
  options: CoachVotOptions = {}
): {
  combined: Record<string, CoachVotRating>;
  hcByTeam: Record<string, CoachVotRating>;
  ocByTeam: Record<string, CoachVotRating>;
  dcByTeam: Record<string, CoachVotRating>;
} {
  const hcByTeam = computePointInTimeCoachVotByTeam(targetSeason, currentAssignments, historicalResiduals, 'hc', options);
  const ocByTeam = computePointInTimeCoachVotByTeam(targetSeason, currentAssignments, historicalResiduals, 'oc', options);
  const dcByTeam = computePointInTimeCoachVotByTeam(targetSeason, currentAssignments, historicalResiduals, 'dc', options);

  const combined: Record<string, CoachVotRating> = {};
  for (const staff of currentAssignments) {
    if (staff.season !== targetSeason) continue;
    const hc = hcByTeam[staff.team];
    const oc = ocByTeam[staff.team];
    const dc = dcByTeam[staff.team];
    const hcId = staff.hcId || normalizeCoachName(staff.hcName);

    const ocNames = (staff.ocNames?.length ? staff.ocNames : (staff.ocName ? [staff.ocName] : []))
      .map((n) => n.trim())
      .filter((n) => n && normalizeCoachName(n) !== hcId);
    const dcNames = (staff.dcNames?.length ? staff.dcNames : (staff.dcName ? [staff.dcName] : []))
      .map((n) => n.trim())
      .filter((n) => n && normalizeCoachName(n) !== hcId);

    const effWHcOff = !ocNames.length || staff.hcCallsOffense ? 1 : wHcOff;
    const effWHcDef = !dcNames.length || staff.hcCallsDefense ? 1 : wHcDef;

    const hcOff = hc?.offVot ?? 0;
    const hcDef = hc?.defVot ?? 0;
    const ocOff = oc?.offVot ?? 0;
    const dcDef = dc?.defVot ?? 0;

    const offVot = round4(effWHcOff * hcOff + (1 - effWHcOff) * ocOff);
    const defVot = round4(effWHcDef * hcDef + (1 - effWHcDef) * dcDef);
    const netVot = round4(hc?.netVot ?? (offVot + defVot) / 2);

    combined[staff.team] = {
      coachName: staff.hcName,
      role: 'hc',
      seasonsUsed: hc?.seasonsUsed ?? [],
      schoolsUsed: hc?.schoolsUsed ?? [],
      weightedGames: hc?.weightedGames ?? 0,
      rawOffVot: round4(effWHcOff * (hc?.rawOffVot ?? 0) + (1 - effWHcOff) * (oc?.rawOffVot ?? 0)),
      rawDefVot: round4(effWHcDef * (hc?.rawDefVot ?? 0) + (1 - effWHcDef) * (dc?.rawDefVot ?? 0)),
      rawNetVot: round4(hc?.rawNetVot ?? 0),
      offVot,
      defVot,
      netVot
    };
  }

  return { combined, hcByTeam, ocByTeam, dcByTeam };
}

/**
 * Fits 3-parameter OLS: y = intercept + slope * talentZ + academyEffect * isServiceAcademy
 */
function fitTalentAcademyOls(talentZ: number[], academy: number[], ys: number[]) {
  const n = ys.length;
  if (n < 3 || talentZ.length !== n || academy.length !== n) {
    return { intercept: mean(ys), slope: 0, academyEffect: 0 };
  }
  const A = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0]
  ];
  const b = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const x = [1, talentZ[i], academy[i]];
    const y = ys[i];
    for (let r = 0; r < 3; r++) {
      b[r] += x[r] * y;
      for (let c = 0; c < 3; c++) A[r][c] += x[r] * x[c];
    }
  }
  // Tiny diagonal stabilization in case a season has 0 service academies
  A[0][0] += 1e-8; A[1][1] += 1e-8; A[2][2] += 1e-8;

  // Gaussian elimination with partial pivoting (3x3)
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

function mean(values: number[]) {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
}

function stdDev(values: number[]) {
  if (values.length < 2) return 1;
  const m = mean(values);
  return Math.sqrt(values.reduce((s, v) => s + (v - m) ** 2, 0) / values.length);
}

function round4(value: number) {
  return Math.round(value * 10000) / 10000;
}
