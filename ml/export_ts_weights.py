"""
Trains the strictly anti-symmetric ElasticNet production model (2022–2025 LOSO CV),
compares it against the unconstrained ElasticNet & anti-symmetric Ridge, evaluates
untouched 2026 (Full + Weeks 1–4), saves parity test predictions to .cache/ml/,
and generates pure TypeScript module lib/model/ml-predict.ts.

Run after any future season refresh:
  .venv-ml/bin/python ml/export_ts_weights.py
"""

from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.optimize import minimize
from sklearn.linear_model import ElasticNet, Ridge

REPO_ROOT = Path(__file__).resolve().parent.parent
DATA_PATH = REPO_ROOT / ".cache" / "ml" / "games_features_2022_2026.json"
PARITY_PATH = REPO_ROOT / ".cache" / "ml" / "antisym_parity.json"
SHOOTOUT_PATH = REPO_ROOT / ".cache" / "ml" / "shootout_results.json"
TS_OUT_PATH = REPO_ROOT / "lib" / "model" / "ml-predict.ts"

TRAIN_SEASONS = [2022, 2023, 2024, 2025]
TEST_SEASON = 2026

# Strictly anti-symmetric feature set:
#   - `is_home_site` is 1 for true home games, 0 for neutral-site games (sole HFA term).
#   - Every other feature flips sign identically when home & away are swapped!
ANTISYM_FEATURES = [
    "is_home_site",
    # Blended Ridge + in-season efficiency diffs (Home - Away)
    "composite_diff",
    "off_diff",
    "def_diff",
    "pass_off_diff",
    "pass_def_diff",
    "rush_off_diff",
    "rush_def_diff",
    "pass_adv",
    "rush_adv",
    "overall_adv",
    # Pure v3.6 preseason player & unit diffs (Home - Away)
    "unit_pass_off_diff",
    "unit_rush_off_diff",
    "unit_pass_def_diff",
    "unit_rush_def_diff",
    "unit_composite_diff",
    "qb_diff",
    "ol_diff",
    "dl_diff",
    "wr_diff",
    "cb_diff",
    "lb_diff",
    "off_ret_diff",
    "def_ret_diff",
    # Phase 2B coaching VOT diffs (Home - Away)
    "hc_net_vot_diff",
    "off_coach_vot_diff",
    "def_coach_vot_diff",
    # Antisymmetric game context diffs
    "games_played_diff",
    "service_academy_diff",
    "rest_days_diff",
    # Scalar season-progress interactions * antisymmetric diffs
    "early_x_unit_composite_diff",
    "late_x_inseason_diff",
    "early_x_def_ret_diff",
    "early_x_off_ret_diff",
]


def rms_scale_fit(X: np.ndarray) -> np.ndarray:
    """Zero-centered scaling (std/RMS only, NO mean subtraction) to preserve exact X=0 -> 0."""
    scales = np.sqrt(np.mean(X ** 2, axis=0))
    return np.where(scales > 1e-9, scales, 1.0)


def fit_zero_intercept_logistic_slope(margins: np.ndarray, actual_margins: np.ndarray) -> float:
    """Fit p(home win) = sigmoid(slope * margin) with zero intercept for exact symmetry."""
    mask = actual_margins != 0
    m = margins[mask]
    y = (actual_margins[mask] > 0).astype(float)

    def nll(params: np.ndarray) -> float:
        s = float(params[0])
        z = np.clip(s * m, -30.0, 30.0)
        p = 1.0 / (1.0 + np.exp(-z))
        p = np.clip(p, 1e-7, 1.0 - 1e-7)
        return float(-np.mean(y * np.log(p) + (1.0 - y) * np.log(1.0 - p)))

    res = minimize(nll, np.array([0.10]), bounds=[(0.001, 2.0)], method="L-BFGS-B")
    return float(res.x[0])


def sigmoid_prob(margins: np.ndarray, slope: float) -> np.ndarray:
    z = np.clip(slope * margins, -30.0, 30.0)
    return 1.0 / (1.0 + np.exp(-z))


def grade_ats_row(vegas_home_spread: float, model_home_margin: float, actual_home_margin: float) -> str:
    model_home_spread = -model_home_margin
    if not (math.isfinite(vegas_home_spread) and math.isfinite(model_home_spread) and math.isfinite(actual_home_margin)):
        return ""
    if abs(model_home_spread - vegas_home_spread) < 1e-9:
        return ""
    home_ats_result = actual_home_margin + vegas_home_spread
    if abs(home_ats_result) < 1e-9:
        return "PUSH"
    pick_home = model_home_spread < vegas_home_spread
    if pick_home:
        return "WIN" if home_ats_result > 0 else "LOSS"
    return "WIN" if home_ats_result < 0 else "LOSS"


def evaluate(df: pd.DataFrame, pred: np.ndarray, prob: np.ndarray, label: str) -> dict:
    actual = df["actual_home_margin"].to_numpy(dtype=float)
    valid_win = actual != 0
    yw = (actual[valid_win] > 0).astype(float)
    p = np.clip(prob[valid_win], 1e-7, 1.0 - 1e-7)

    err = np.abs(pred - actual)
    mae = float(np.mean(err))
    med = float(np.median(err))
    rmse = float(np.sqrt(np.mean((pred - actual) ** 2)))
    corr = float(np.corrcoef(pred, actual)[0, 1]) if np.std(pred) > 0 else 0.0
    pick_pct = float(np.mean((pred > 0) == (actual > 0)) * 100.0)
    brier = float(np.mean((p - yw) ** 2))
    logloss = float(-np.mean(yw * np.log(p) + (1.0 - yw) * np.log(1.0 - p)))

    vegas = df["vegas_home_spread"].to_numpy(dtype=float)
    w = l = pu = 0
    vdiffs = []
    for i in range(len(df)):
        if not np.isfinite(vegas[i]):
            continue
        res = grade_ats_row(vegas[i], pred[i], actual[i])
        if res == "WIN":
            w += 1
        elif res == "LOSS":
            l += 1
        elif res == "PUSH":
            pu += 1
        vdiffs.append(abs((-pred[i]) - vegas[i]))

    return {
        "label": label,
        "n": int(len(df)),
        "pick_pct": round(pick_pct, 2),
        "mae": round(mae, 2),
        "med": round(med, 2),
        "rmse": round(rmse, 2),
        "corr": round(corr, 3),
        "brier": round(brier, 4),
        "logloss": round(logloss, 4),
        "ats_w": w,
        "ats_l": l,
        "ats_p": pu,
        "ats_pct": round(w / (w + l) * 100.0, 2) if (w + l) else None,
        "avg_vdiff": round(float(np.mean(vdiffs)), 2) if vdiffs else None,
    }


def edge_buckets(df: pd.DataFrame, pred: np.ndarray) -> list[dict]:
    vegas = df["vegas_home_spread"].to_numpy(dtype=float)
    actual = df["actual_home_margin"].to_numpy(dtype=float)
    out = []
    for name, thresh in [("All", 0.0), ("|diff| >= 2", 2.0), ("|diff| >= 3", 3.0), ("|diff| >= 5", 5.0)]:
        w = l = pu = 0
        for i in range(len(df)):
            if not np.isfinite(vegas[i]):
                continue
            if abs((-pred[i]) - vegas[i]) < thresh:
                continue
            res = grade_ats_row(vegas[i], pred[i], actual[i])
            if res == "WIN":
                w += 1
            elif res == "LOSS":
                l += 1
            elif res == "PUSH":
                pu += 1
        out.append({"bucket": name, "w": w, "l": l, "p": pu, "win_pct": round(w / (w + l) * 100.0, 2) if (w + l) else None})
    return out


def print_row(r: dict) -> None:
    ats = f"{r['ats_w']}-{r['ats_l']}-{r['ats_p']} ({r['ats_pct']:.2f}%)" if r["ats_pct"] is not None else "-"
    print(
        f"{r['label']:<30} | {r['n']:>4} | {r['pick_pct']:>5.2f}% | {r['mae']:>5.2f} | {r['med']:>5.2f} | "
        f"{r['rmse']:>5.2f} | {r['corr']:>5.3f} | {r['brier']:.4f} | {r['logloss']:.4f} | {ats:<21} | {r['avg_vdiff']:>4.2f}"
    )


def generate_ts_module(
    raw_weights: dict[str, float],
    prob_slope: float,
    alpha: float,
    l1_ratio: float,
    cv_mae: float,
    holdout_2026_mae: float,
) -> str:
    nonzero = {k: v for k, v in raw_weights.items() if abs(v) > 1e-12}
    type_lines = "\n".join(f"  {k}: number;" for k in ANTISYM_FEATURES)
    weight_lines = "\n".join(f"  {k}: {raw_weights[k]:.12f}," for k in ANTISYM_FEATURES)
    return f"""/**
 * Pure TypeScript Production ML Prediction Module (Phase 4 — Anti-Symmetric ElasticNet).
 *
 * AUTO-GENERATED by `ml/export_ts_weights.py`.
 * Zero On3 inputs, zero Vegas inputs, zero Python runtime needed on Vercel.
 *
 * Mathematical guarantees (fit_intercept=false, zero-centered RMS scaling, zero-intercept sigmoid):
 *   - Neutral site identity: predictMlGame(zeroedNeutral).mlHomeMargin === 0, mlWinProbHome === 0.5
 *   - Neutral site anti-symmetry: predictMlGame(A, B, neutral) === -predictMlGame(B, A, neutral)
 *   - Win prob symmetry: p(A, B, neutral) + p(B, A, neutral) === 1.0
 *
 * Training window: 2022–2025 FBS-vs-FBS (n=3,138)
 * ElasticNet hyperparams (LOSO CV): alpha={alpha}, l1_ratio={l1_ratio}
 * 2022–2025 LOSO OOF MAE: {cv_mae:.2f} | Untouched 2026 Holdout MAE: {holdout_2026_mae:.2f}
 * Non-zero weights: {len(nonzero)} / {len(ANTISYM_FEATURES)}
 */

import {{ roundToHalf }} from './math';

export type MlGameFeatures = {{
{type_lines}
}};

export type MlFeatureName = keyof MlGameFeatures;

export type MlPrediction = {{
  /** Raw continuous predicted home margin (positive = home favored). */
  mlHomeMarginRaw: number;
  /** Predicted home margin rounded to the nearest half-point (no hard cap unless specified). */
  mlHomeMargin: number;
  /** Model home spread line convention (-mlHomeMargin). */
  mlHomeSpread: number;
  /** Calibrated zero-intercept logistic win probability for the home team. */
  mlWinProbHome: number;
  /** Per-feature additive contributions summing to mlHomeMarginRaw. */
  featureContributions: Record<MlFeatureName, number>;
}};

export const ML_MODEL_METADATA = {{
  model: 'anti-symmetric-elasticnet',
  trainSeasons: [2022, 2023, 2024, 2025] as const,
  alpha: {alpha},
  l1Ratio: {l1_ratio},
  winProbSlope: {prob_slope:.12f},
  learnedHfaPts: {raw_weights['is_home_site']:.6f},
  nonZeroFeatures: {len(nonzero)},
  totalFeatures: {len(ANTISYM_FEATURES)},
  losoCvMae: {cv_mae:.4f},
  holdout2026Mae: {holdout_2026_mae:.4f},
}} as const;

/** Raw unscaled feature weights (applied directly to raw feature values; intercept = 0). */
export const ML_RAW_WEIGHTS: Record<MlFeatureName, number> = {{
{weight_lines}
}};

/**
 * Predicts game margin and calibrated home win probability using the anti-symmetric ElasticNet.
 * Passing `maxAbsMargin` is optional (default: no clamping, preserving CV optimality).
 */
export function predictMlGame(
  features: MlGameFeatures,
  options?: {{ maxAbsMargin?: number }}
): MlPrediction {{
  const featureContributions = {{}} as Record<MlFeatureName, number>;
  let rawMargin = 0;

  for (const key of Object.keys(ML_RAW_WEIGHTS) as MlFeatureName[]) {{
    const val = Number.isFinite(features[key]) ? features[key] : 0;
    const contrib = ML_RAW_WEIGHTS[key] * val;
    featureContributions[key] = contrib;
    rawMargin += contrib;
  }}

  if (options?.maxAbsMargin !== undefined && options.maxAbsMargin > 0) {{
    rawMargin = Math.max(-options.maxAbsMargin, Math.min(options.maxAbsMargin, rawMargin));
  }}

  const mlHomeMargin = roundToHalf(rawMargin);
  const z = Math.max(-30, Math.min(30, ML_MODEL_METADATA.winProbSlope * rawMargin));
  const mlWinProbHome = 1 / (1 + Math.exp(-z));

  return {{
    mlHomeMarginRaw: rawMargin,
    mlHomeMargin,
    mlHomeSpread: -mlHomeMargin,
    mlWinProbHome,
    featureContributions,
  }};
}}

/**
 * Convenience helper to compute `MlGameFeatures` directly from team Rating objects and priors.
 * Compatible with `predict.ts` and `run-update.ts` without touching live Supabase writes.
 */
export function buildMlFeaturesFromRatings(input: {{
  home: {{
    composite: number;
    offRating: number;
    defRating: number;
    passOff: number;
    passDef: number;
    rushOff: number;
    rushDef: number;
    passRate?: number | null;
  }};
  away: {{
    composite: number;
    offRating: number;
    defRating: number;
    passOff: number;
    passDef: number;
    rushOff: number;
    rushDef: number;
    passRate?: number | null;
  }};
  neutralSite: boolean;
  week: number;
  passAdv: number;
  rushAdv: number;
  overallAdv: number;
  unitPassOffDiff?: number;
  unitRushOffDiff?: number;
  unitPassDefDiff?: number;
  unitRushDefDiff?: number;
  unitCompositeDiff?: number;
  qbDiff?: number;
  olDiff?: number;
  dlDiff?: number;
  wrDiff?: number;
  cbDiff?: number;
  lbDiff?: number;
  offRetDiff?: number;
  defRetDiff?: number;
  hcNetVotDiff?: number;
  offCoachVotDiff?: number;
  defCoachVotDiff?: number;
  gamesPlayedDiff?: number;
  serviceAcademyDiff?: number;
  restDaysDiff?: number;
}}): MlGameFeatures {{
  const seasonProgress = Math.min(input.week, 12) / 12;
  const compositeDiff = input.home.composite - input.away.composite;
  const unitCompositeDiff = input.unitCompositeDiff ?? 0;
  const offRetDiff = input.offRetDiff ?? 0;
  const defRetDiff = input.defRetDiff ?? 0;

  return {{
    is_home_site: input.neutralSite ? 0 : 1,
    composite_diff: compositeDiff,
    off_diff: input.home.offRating - input.away.offRating,
    def_diff: input.home.defRating - input.away.defRating,
    pass_off_diff: input.home.passOff - input.away.passOff,
    pass_def_diff: input.home.passDef - input.away.passDef,
    rush_off_diff: input.home.rushOff - input.away.rushOff,
    rush_def_diff: input.home.rushDef - input.away.rushDef,
    pass_adv: input.passAdv,
    rush_adv: input.rushAdv,
    overall_adv: input.overallAdv,
    unit_pass_off_diff: input.unitPassOffDiff ?? 0,
    unit_rush_off_diff: input.unitRushOffDiff ?? 0,
    unit_pass_def_diff: input.unitPassDefDiff ?? 0,
    unit_rush_def_diff: input.unitRushDefDiff ?? 0,
    unit_composite_diff: unitCompositeDiff,
    qb_diff: input.qbDiff ?? 0,
    ol_diff: input.olDiff ?? 0,
    dl_diff: input.dlDiff ?? 0,
    wr_diff: input.wrDiff ?? 0,
    cb_diff: input.cbDiff ?? 0,
    lb_diff: input.lbDiff ?? 0,
    off_ret_diff: offRetDiff,
    def_ret_diff: defRetDiff,
    hc_net_vot_diff: input.hcNetVotDiff ?? 0,
    off_coach_vot_diff: input.offCoachVotDiff ?? 0,
    def_coach_vot_diff: input.defCoachVotDiff ?? 0,
    games_played_diff: input.gamesPlayedDiff ?? 0,
    service_academy_diff: input.serviceAcademyDiff ?? 0,
    rest_days_diff: input.restDaysDiff ?? 0,
    early_x_unit_composite_diff: (1 - seasonProgress) * unitCompositeDiff,
    late_x_inseason_diff: seasonProgress * compositeDiff,
    early_x_def_ret_diff: (1 - seasonProgress) * defRetDiff,
    early_x_off_ret_diff: (1 - seasonProgress) * offRetDiff,
  }};
}}
"""


def main() -> None:
    df = pd.read_json(DATA_PATH)
    df_cv = df[df["season"].isin(TRAIN_SEASONS)].reset_index(drop=True)
    df_26 = df[df["season"] == TEST_SEASON].reset_index(drop=True)

    X_cv = df_cv[ANTISYM_FEATURES].fillna(0.0).to_numpy(dtype=float)
    y_cv = df_cv["actual_home_margin"].to_numpy(dtype=float)
    s_cv = df_cv["season"].to_numpy(dtype=int)
    X_26 = df_26[ANTISYM_FEATURES].fillna(0.0).to_numpy(dtype=float)
    X_all = df[ANTISYM_FEATURES].fillna(0.0).to_numpy(dtype=float)

    print(f"Loaded {len(df)} games | Anti-symmetric features: {len(ANTISYM_FEATURES)}")

    # 1. Tune anti-symmetric ElasticNet STRICTLY inside 2022–2025 LOSO CV
    best_enet = (0.2, 0.5)
    best_enet_mae = 999.0
    for a in [0.05, 0.1, 0.2, 0.3, 0.4, 0.6, 0.8, 1.2]:
        for l1r in [0.1, 0.3, 0.5, 0.7, 0.85, 0.95]:
            oof = np.zeros(len(df_cv))
            for fold_s in TRAIN_SEASONS:
                tr, va = s_cv != fold_s, s_cv == fold_s
                sc = rms_scale_fit(X_cv[tr])
                m = ElasticNet(alpha=a, l1_ratio=l1r, fit_intercept=False, max_iter=10000)
                m.fit(X_cv[tr] / sc, y_cv[tr])
                oof[va] = m.predict(X_cv[va] / sc)
            mae = float(np.mean(np.abs(oof - y_cv)))
            if mae < best_enet_mae:
                best_enet_mae = mae
                best_enet = (a, l1r)

    # Also tune anti-symmetric Ridge for comparison
    best_ridge_a, best_ridge_mae = 500.0, 999.0
    for a in [50.0, 150.0, 300.0, 600.0, 1000.0, 2000.0]:
        oof = np.zeros(len(df_cv))
        for fold_s in TRAIN_SEASONS:
            tr, va = s_cv != fold_s, s_cv == fold_s
            sc = rms_scale_fit(X_cv[tr])
            m = Ridge(alpha=a, fit_intercept=False)
            m.fit(X_cv[tr] / sc, y_cv[tr])
            oof[va] = m.predict(X_cv[va] / sc)
        mae = float(np.mean(np.abs(oof - y_cv)))
        if mae < best_ridge_mae:
            best_ridge_mae = mae
            best_ridge_a = a

    print(f"Best Anti-Sym ElasticNet: alpha={best_enet[0]}, l1_ratio={best_enet[1]} (LOSO MAE={best_enet_mae:.4f})")
    print(f"Best Anti-Sym Ridge:      alpha={best_ridge_a} (LOSO MAE={best_ridge_mae:.4f})")

    # 2. Generate OOF margins & zero-intercept logistic win-prob calibration
    oof_enet = np.zeros(len(df_cv))
    oof_ridge = np.zeros(len(df_cv))
    for fold_s in TRAIN_SEASONS:
        tr, va = s_cv != fold_s, s_cv == fold_s
        sc = rms_scale_fit(X_cv[tr])
        me = ElasticNet(alpha=best_enet[0], l1_ratio=best_enet[1], fit_intercept=False, max_iter=10000)
        me.fit(X_cv[tr] / sc, y_cv[tr])
        oof_enet[va] = me.predict(X_cv[va] / sc)
        mr = Ridge(alpha=best_ridge_a, fit_intercept=False)
        mr.fit(X_cv[tr] / sc, y_cv[tr])
        oof_ridge[va] = mr.predict(X_cv[va] / sc)

    oof_prob_enet = np.zeros(len(df_cv))
    oof_prob_ridge = np.zeros(len(df_cv))
    for fold_s in TRAIN_SEASONS:
        tr, va = s_cv != fold_s, s_cv == fold_s
        s_e = fit_zero_intercept_logistic_slope(oof_enet[tr], y_cv[tr])
        oof_prob_enet[va] = sigmoid_prob(oof_enet[va], s_e)
        s_r = fit_zero_intercept_logistic_slope(oof_ridge[tr], y_cv[tr])
        oof_prob_ridge[va] = sigmoid_prob(oof_ridge[va], s_r)

    # Check if hard clamping helps in CV
    print("\n--- Clamping check on 2022–2025 LOSO OOF MAE ---")
    for cap in [None, 35.0, 31.5, 28.5, 24.5]:
        p_c = oof_enet if cap is None else np.clip(oof_enet, -cap, cap)
        print(f"  cap={str(cap):<5} -> MAE={np.mean(np.abs(p_c - y_cv)):.4f}  RMSE={np.sqrt(np.mean((p_c - y_cv)**2)):.4f}")

    # 3. Fit FINAL 2022–2025 anti-symmetric ElasticNet & Ridge
    sc_final = rms_scale_fit(X_cv)
    final_enet = ElasticNet(alpha=best_enet[0], l1_ratio=best_enet[1], fit_intercept=False, max_iter=10000)
    final_enet.fit(X_cv / sc_final, y_cv)
    raw_coefs = final_enet.coef_ / sc_final
    raw_weights = {feat: float(w) for feat, w in zip(ANTISYM_FEATURES, raw_coefs)}

    final_prob_slope = fit_zero_intercept_logistic_slope(oof_enet, y_cv)
    pred_26_enet = final_enet.predict(X_26 / sc_final)
    prob_26_enet = sigmoid_prob(pred_26_enet, final_prob_slope)

    final_ridge = Ridge(alpha=best_ridge_a, fit_intercept=False)
    final_ridge.fit(X_cv / sc_final, y_cv)
    pred_26_ridge = final_ridge.predict(X_26 / sc_final)
    prob_slope_ridge = fit_zero_intercept_logistic_slope(oof_ridge, y_cv)
    prob_26_ridge = sigmoid_prob(pred_26_ridge, prob_slope_ridge)

    # 4. Print side-by-side comparison vs previous unconstrained ElasticNet
    print("\n=== Side-by-Side Comparison (Zero On3, Strict Zero Leakage) ===")
    hdr = f"{'Model':<30} | {'n':>4} | {'Pick%':>6} | {'MAE':>5} | {'Med':>5} | {'RMSE':>5} | {'Corr':>5} | {'Brier':>6} | {'LogL':>6} | {'ATS (W-L-P, %)':<21} | {'|vD|':>4}"
    print(hdr)
    print("-" * len(hdr))
    if SHOOTOUT_PATH.exists():
        old = json.loads(SHOOTOUT_PATH.read_text())
        for sec, lbl in [("loso_2022_2025", "Old ElasticNet (2022–25)"), ("holdout_2026_full", "Old ElasticNet (2026 Full)"), ("holdout_2026_w14", "Old ElasticNet (2026 W1–4)")]:
            row = next((r for r in old.get(sec, []) if r["label"] == "ElasticNet"), None)
            if row:
                print_row({**row, "label": lbl})
    r_cv_e = evaluate(df_cv, oof_enet, oof_prob_enet, "AntiSym ElasticNet (2022–25)")
    r_cv_r = evaluate(df_cv, oof_ridge, oof_prob_ridge, "AntiSym Ridge (2022–25)")
    r_26_e = evaluate(df_26, pred_26_enet, prob_26_enet, "AntiSym ElasticNet (2026 Full)")
    r_26_r = evaluate(df_26, pred_26_ridge, prob_26_ridge, "AntiSym Ridge (2026 Full)")
    w14 = (df_26["week"] <= 4).to_numpy()
    r_w14_e = evaluate(df_26.loc[w14].reset_index(drop=True), pred_26_enet[w14], prob_26_enet[w14], "AntiSym ElasticNet (2026 W1–4)")
    r_w14_r = evaluate(df_26.loc[w14].reset_index(drop=True), pred_26_ridge[w14], prob_26_ridge[w14], "AntiSym Ridge (2026 W1–4)")
    for r in [r_cv_e, r_cv_r, r_26_e, r_26_r, r_w14_e, r_w14_r]:
        print_row(r)

    print("\n=== ATS Edge-Bucket Table — Anti-Symmetric ElasticNet ===")
    eb_cv = edge_buckets(df_cv, oof_enet)
    eb_26 = edge_buckets(df_26, pred_26_enet)
    print(f"{'Bucket':<14} | {'2022–2025 OOF (W-L-P, %)':<28} | {'Untouched 2026 (W-L-P, %)':<28}")
    print("-" * 76)
    for b1, b2 in zip(eb_cv, eb_26):
        s1 = f"{b1['w']}-{b1['l']}-{b1['p']} ({b1['win_pct']:.2f}%)"
        s2 = f"{b2['w']}-{b2['l']}-{b2['p']} ({b2['win_pct']:.2f}%)"
        print(f"{b1['bucket']:<14} | {s1:<28} | {s2:<28}")

    # 5. Print learned pure HFA and all non-zero raw weights
    print(f"\n=== Learned Pure HFA (`is_home_site`): {raw_weights['is_home_site']:.4f} pts ===")
    print(f"Zero-intercept Logistic Win-Prob Slope: {final_prob_slope:.6f}")
    nonzero = sorted([(k, v) for k, v in raw_weights.items() if abs(v) > 1e-12], key=lambda kv: abs(kv[1]), reverse=True)
    print(f"\nAll Non-Zero Raw Feature Weights ({len(nonzero)} / {len(ANTISYM_FEATURES)}):")
    for k, v in nonzero:
        print(f"  {k:<32} {v:+.6f}")

    # 6. Write parity artifact for all 3,923 cached games + write lib/model/ml-predict.ts
    pred_all_py = X_all @ raw_coefs
    prob_all_py = sigmoid_prob(pred_all_py, final_prob_slope)
    parity_rows = [
        {
            "features": {feat: float(X_all[i, j]) for j, feat in enumerate(ANTISYM_FEATURES)},
            "py_margin": float(pred_all_py[i]),
            "py_prob": float(prob_all_py[i]),
        }
        for i in range(len(df))
    ]
    PARITY_PATH.write_text(json.dumps(parity_rows))
    print(f"\nSaved {len(parity_rows)} parity rows to {PARITY_PATH}")

    ts_code = generate_ts_module(
        raw_weights, final_prob_slope, best_enet[0], best_enet[1], r_cv_e["mae"], r_26_e["mae"]
    )
    TS_OUT_PATH.write_text(ts_code)
    print(f"Generated {TS_OUT_PATH}")


if __name__ == "__main__":
    main()
