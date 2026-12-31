/**
 * Groups `predictMlGame().featureContributions` into intuitive football buckets
 * for the explainable Matchup Waterfall on `/predict`.
 *
 * The bucket contributions always sum exactly to `mlHomeMarginRaw`.
 */

import type { MlFeatureName } from './ml-predict';

export type WaterfallBucket = {
  key: string;
  label: string;
  contribution: number;
  details: Array<{ feature: MlFeatureName; value: number }>;
};

const BUCKET_DEFS: Array<{
  key: string;
  label: string;
  features: MlFeatureName[];
}> = [
  {
    key: 'hfa',
    label: 'Home Field',
    features: ['is_home_site']
  },
  {
    key: 'offense',
    label: 'Offense',
    features: ['off_diff', 'pass_off_diff', 'rush_off_diff']
  },
  {
    key: 'defense',
    label: 'Defense',
    features: ['def_diff', 'pass_def_diff', 'rush_def_diff']
  },
  {
    key: 'matchup',
    label: 'Matchup Edge',
    features: ['overall_adv', 'pass_adv', 'rush_adv', 'composite_diff', 'late_x_inseason_diff']
  },
  {
    key: 'talent',
    label: 'Roster & Unit Talent',
    features: [
      'qb_diff', 'ol_diff', 'dl_diff', 'wr_diff', 'cb_diff', 'lb_diff',
      'unit_pass_off_diff', 'unit_rush_off_diff', 'unit_pass_def_diff', 'unit_rush_def_diff',
      'unit_composite_diff', 'early_x_unit_composite_diff'
    ]
  },
  {
    key: 'experience',
    label: 'Returning Experience',
    features: ['off_ret_diff', 'def_ret_diff', 'early_x_def_ret_diff', 'early_x_off_ret_diff', 'games_played_diff']
  },
  {
    key: 'coaching',
    label: 'Coaching',
    features: ['hc_net_vot_diff', 'off_coach_vot_diff', 'def_coach_vot_diff', 'service_academy_diff', 'rest_days_diff']
  }
];

export function buildMatchupWaterfall(
  contributions: Partial<Record<MlFeatureName, number>>,
  flipForTeamA = false
): WaterfallBucket[] {
  const sign = flipForTeamA ? -1 : 1;
  return BUCKET_DEFS.map((def) => {
    let sum = 0;
    const details: Array<{ feature: MlFeatureName; value: number }> = [];
    for (const f of def.features) {
      const raw = Number(contributions[f] ?? 0);
      if (!Number.isFinite(raw)) continue;
      const val = raw * sign;
      sum += val;
      if (Math.abs(val) >= 0.01) {
        details.push({ feature: f, value: val });
      }
    }
    return {
      key: def.key,
      label: def.label,
      contribution: Math.round(sum * 100) / 100,
      details
    };
  }).filter((b) => Math.abs(b.contribution) >= 0.01 || b.key === 'hfa');
}
