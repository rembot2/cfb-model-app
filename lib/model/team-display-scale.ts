/**
 * Phase 14B — Single fixed trimmed-slope linear display scale for team ratings.
 *
 * Calibrated once across all 5 FBS seasons (2022–2026, n=690 team-seasons) and
 * applied STRICTLY to unclamped raw scores BEFORE clamping to [FLOOR, 100.0].
 *
 * Zero impact on backtest spreads, predictions, Ridge ratings, or player ratings:
 *   - `display = clamp(75.0 + slope * (raw - rawCenter), 40.0, 100.0)`
 *   - `fromDisplayToModelTeamRating` cleanly inverts back to the exact legacy [0, 100]
 *     input scale for live `/predict` and `/simulator` API consumers.
 */

export type TeamDisplayScaleKind = 'composite' | 'offDef' | 'sub';

export const TEAM_DISPLAY_ANCHOR = 75.0;
export const TEAM_DISPLAY_FLOOR = 40.0;
export const TEAM_DISPLAY_CAP = 100.0;

export const TEAM_DISPLAY_PARAMS: Record<TeamDisplayScaleKind, { rawCenter: number; slope: number }> = {
  composite: { rawCenter: 80.56, slope: 1.00 },
  offDef: { rawCenter: 80.50, slope: 0.90 },
  sub: { rawCenter: 80.90, slope: 0.65 }
};

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

export function toDisplayTeamRating(raw: number, kind: TeamDisplayScaleKind): number {
  const { rawCenter, slope } = TEAM_DISPLAY_PARAMS[kind];
  const scaled = TEAM_DISPLAY_ANCHOR + slope * (raw - rawCenter);
  return round2(clamp(scaled, TEAM_DISPLAY_FLOOR, TEAM_DISPLAY_CAP));
}

/**
 * Recovers the legacy [0, 100]-clamped team rating expected by `ml-predict.ts`
 * from a stored Phase 14B display rating (exact inverse within [0, 100]).
 */
export function fromDisplayToModelTeamRating(display: number, kind: TeamDisplayScaleKind): number {
  const { rawCenter, slope } = TEAM_DISPLAY_PARAMS[kind];
  const raw = rawCenter + (display - TEAM_DISPLAY_ANCHOR) / slope;
  return round2(clamp(raw, 0, 100));
}
