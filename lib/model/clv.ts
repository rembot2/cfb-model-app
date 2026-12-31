/**
 * Opening vs. Closing Line Value (CLV) utilities.
 *
 * All spreads use home-team betting convention:
 *   negative = home favored (e.g. -6.5 means home -6.5)
 *   positive = away favored (e.g. +3.5 means home +3.5 / away -3.5)
 */

export function parseHomeSpreadFromText(spreadText: unknown, homeTeam: string): number | null {
  if (spreadText == null) return null;
  const raw = String(spreadText).trim();
  if (!raw) return null;
  if (/^pk$|^pick$/i.test(raw) || /\bpk$/i.test(raw)) return 0;

  // Format: "Home Team -6.5" or "Away Team -6.5"
  const match = raw.match(/^(.*?)\s+([+-]?\d+(?:\.\d+)?)$/);
  if (!match) {
    const asNum = Number(raw);
    return Number.isFinite(asNum) ? asNum : null;
  }
  const team = match[1].trim();
  const num = Number(match[2]);
  if (!Number.isFinite(num)) return null;

  // If the string already reflects the home team directly, keep its sign.
  if (homeTeam && team.toLowerCase() === homeTeam.toLowerCase()) {
    return num;
  }
  // If formatted as "Favorite -X", a non-home team means home is +X.
  return -num;
}

export function formatHomeSpread(spread: number | null | undefined, homeTeam: string, awayTeam?: string): string {
  if (spread == null || !Number.isFinite(Number(spread))) return '—';
  const s = Math.round(Number(spread) * 2) / 2;
  if (s === 0) return 'PK';
  if (s < 0) return `${homeTeam} ${s.toFixed(1).replace(/\.0$/, '')}`;
  if (awayTeam) return `${awayTeam} -${s.toFixed(1).replace(/\.0$/, '')}`;
  return `${homeTeam} +${s.toFixed(1).replace(/\.0$/, '')}`;
}

export type GameClv = {
  openingHomeSpread: number;
  closingHomeSpread: number;
  modelHomeSpread: number;
  /** Positive when the market moved from open toward the model's line. */
  clvPoints: number;
  outcome: 'BEAT' | 'LOST' | 'PUSH';
};

export function computeGameClv(
  openingHomeSpread: unknown,
  closingHomeSpread: unknown,
  modelHomeMargin: unknown
): GameClv | null {
  const open = openingHomeSpread == null || openingHomeSpread === '' ? NaN : Number(openingHomeSpread);
  const close = closingHomeSpread == null || closingHomeSpread === '' ? NaN : Number(closingHomeSpread);
  const margin = modelHomeMargin == null || modelHomeMargin === '' ? NaN : Number(modelHomeMargin);
  if (!Number.isFinite(open) || !Number.isFinite(close) || !Number.isFinite(margin)) return null;

  const modelSpread = -margin;
  const edgeVsOpen = open - modelSpread; // > 0 => model likes home; < 0 => model likes away
  if (Math.abs(edgeVsOpen) < 0.05) {
    return { openingHomeSpread: open, closingHomeSpread: close, modelHomeSpread: modelSpread, clvPoints: 0, outcome: 'PUSH' };
  }
  const dir = Math.sign(edgeVsOpen);
  const clvPoints = Math.round((open - close) * dir * 100) / 100;
  const outcome = clvPoints > 0 ? 'BEAT' : clvPoints < 0 ? 'LOST' : 'PUSH';
  return { openingHomeSpread: open, closingHomeSpread: close, modelHomeSpread: modelSpread, clvPoints, outcome };
}

export type ClvSummary = {
  games: number;
  beats: number;
  losses: number;
  pushes: number;
  clvBeatPct: number | null;
  avgClv: number | null;
};

export function summarizeClv(rows: Record<string, unknown>[]): ClvSummary {
  let games = 0;
  let beats = 0;
  let losses = 0;
  let pushes = 0;
  let totalClv = 0;

  for (const row of rows) {
    const homeTeam = String(row.home_team ?? '');
    const close = parseHomeSpreadFromText(row.vegas_spread, homeTeam);
    const margin = row.ml_home_margin ?? row.model_home_margin;
    const clv = computeGameClv(row.opening_home_spread, close, margin);
    if (!clv) continue;
    games += 1;
    totalClv += clv.clvPoints;
    if (clv.outcome === 'BEAT') beats += 1;
    else if (clv.outcome === 'LOST') losses += 1;
    else pushes += 1;
  }

  const decided = beats + losses;
  return {
    games,
    beats,
    losses,
    pushes,
    clvBeatPct: decided ? Math.round((beats / decided) * 10000) / 100 : null,
    avgClv: games ? Math.round((totalClv / games) * 100) / 100 : null
  };
}
