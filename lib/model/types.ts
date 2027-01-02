export type Rating = {
  team: string;
  composite: number;
  offRating: number;
  defRating: number;
  rushOff: number;
  passOff: number;
  rushDef: number;
  passDef: number;
  qbRating?: number | null;
  rbRating?: number | null;
  wrRating?: number | null;
  teRating?: number | null;
  olRating?: number | null;
  dlRating?: number | null;
  lbRating?: number | null;
  cbRating?: number | null;
  sRating?: number | null;
  kRating?: number | null;
  pRating?: number | null;
  passRate?: number | null;
  games?: number | null;
  /** Unclamped underlying ratings (prior to 0–100 clampRating) for trimmed linear display scaling. */
  rawComposite?: number;
  rawOffRating?: number;
  rawDefRating?: number;
  rawRushOff?: number;
  rawPassOff?: number;
  rawRushDef?: number;
  rawPassDef?: number;
};

export type ModelWeights = {
  pass: number;
  rush: number;
  overall: number;
  composite: number;
};

export type ModelCalibration = {
  pointsPerRating: number;
  homeField: number;
  marginShrink: number;
  maxMargin: number;
};

export type CoachInfluence = {
  offenseBoost: number;
  defenseBoost: number;
  developmentBoost: number;
};

export type RatingFormula = {
  recencyWeight: number;
  talentWeight: number;
  historicalPositionTalentWeight: number;
  preseasonPositionTalentWeight: number;
  talentRampWeeks: number;
};

export type MatchupAdvantages = {
  passAdv: number;
  rushAdv: number;
  overallAdv: number;
  compositeAdv: number;
  homePassRate: number;
  awayPassRate: number;
};

export type GamePrediction = MatchupAdvantages & {
  weightedRatingGap: number;
  modelHomeMargin: number;
  modelSpreadLine: number;
  predictedWinner: string;
  predictedFavorite: string;
  predictedMargin: number;
  modelSpread: string;
};

export type VegasGrade = {
  pick: string;
  result: 'WIN' | 'LOSS' | 'PUSH' | '';
  atsMargin: number | null;
};
