"""
Phase 4 ML & Neural Network Shootout (100% zero-On3, strict zero temporal leakage).

Compares:
  1. Baseline: locked v3.6 formula (predict.ts output)
  2. Model A: Ridge & Huber (plus ElasticNet check)
  3. Model B: XGBoost Regressor (regularized shallow trees, fallback HistGBR)
  4. Model C: PyTorch MLP (5-seed averaged, LayerNorm + SiLU + Dropout, SmoothL1Loss)
  5. Model D: Non-negative Blended Ensemble (Ridge + XGBoost + PyTorch MLP)
  6. Vegas Closing Line benchmark

Validation:
  - 2022–2025: 4-fold Leave-One-Season-Out (LOSO) CV (n = 3,138)
  - Chronological expanding-window check: 2022->2023, 2022-23->2024, 2022-24->2025
  - Untouched 2026 Holdout: fit on 2022–2025 ONLY (hyperparams from 2022–2025 CV)
"""

from __future__ import annotations

import json
import math
import os
import warnings
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.optimize import minimize
from sklearn.impute import SimpleImputer
from sklearn.linear_model import ElasticNet, HuberRegressor, LogisticRegression, Ridge
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler

warnings.filterwarnings("ignore")

try:
    import xgboost as xgb
    HAS_XGB = True
except Exception:
    from sklearn.ensemble import HistGradientBoostingRegressor
    HAS_XGB = False

import torch
import torch.nn as nn
from torch.utils.data import DataLoader, TensorDataset

REPO_ROOT = Path(__file__).resolve().parent.parent
DATA_PATH = REPO_ROOT / ".cache" / "ml" / "games_features_2022_2026.json"
OUT_PATH = REPO_ROOT / ".cache" / "ml" / "shootout_results.json"

META_COLS = {
    "season",
    "week",
    "cfbd_game_id",
    "home_team",
    "away_team",
    "actual_home_margin",
    "actual_home_win",
    "vegas_home_spread",
    "v36_pred_home_margin",
    "v36_pred_home_spread",
}

TRAIN_SEASONS = [2022, 2023, 2024, 2025]
TEST_SEASON = 2026
SEEDS = [11, 23, 37, 53, 71]


def pick_device() -> torch.device:
    # Small tabular MLP trains fastest & most deterministically on CPU
    return torch.device("cpu")


class MarginMLP(nn.Module):
    def __init__(self, in_dim: int):
        super().__init__()
        self.net = nn.Sequential(
            nn.Linear(in_dim, 64),
            nn.LayerNorm(64),
            nn.SiLU(),
            nn.Dropout(0.25),
            nn.Linear(64, 32),
            nn.LayerNorm(32),
            nn.SiLU(),
            nn.Dropout(0.20),
            nn.Linear(32, 1),
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.net(x).squeeze(-1)


def set_seed(seed: int) -> None:
    np.random.seed(seed)
    torch.manual_seed(seed)


def fit_predict_mlp_single_seed(
    X_tr: np.ndarray,
    y_tr: np.ndarray,
    X_val: np.ndarray,
    y_val: np.ndarray,
    X_test: np.ndarray,
    seed: int,
    max_epochs: int = 120,
    patience: int = 18,
    batch_size: int = 64,
    lr: float = 2e-3,
    weight_decay: float = 2e-2,
) -> tuple[np.ndarray, int]:
    set_seed(seed)
    device = pick_device()
    model = MarginMLP(X_tr.shape[1]).to(device)
    opt = torch.optim.AdamW(model.parameters(), lr=lr, weight_decay=weight_decay)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=max_epochs)
    loss_fn = nn.SmoothL1Loss(beta=10.0)

    ds_tr = TensorDataset(
        torch.tensor(X_tr, dtype=torch.float32),
        torch.tensor(y_tr, dtype=torch.float32),
    )
    dl_tr = DataLoader(ds_tr, batch_size=batch_size, shuffle=True)
    x_va_t = torch.tensor(X_val, dtype=torch.float32, device=device)
    y_va_t = torch.tensor(y_val, dtype=torch.float32, device=device)
    x_te_t = torch.tensor(X_test, dtype=torch.float32, device=device)

    best_loss = float("inf")
    best_state = None
    best_epoch = 0
    bad = 0

    for ep in range(1, max_epochs + 1):
        model.train()
        for xb, yb in dl_tr:
            xb, yb = xb.to(device), yb.to(device)
            opt.zero_grad()
            pred = model(xb)
            loss = loss_fn(pred, yb)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 2.0)
            opt.step()
        sched.step()

        model.eval()
        with torch.no_grad():
            va_loss = float(loss_fn(model(x_va_t), y_va_t).item())
        if va_loss < best_loss - 1e-4:
            best_loss = va_loss
            best_state = {k: v.cpu().clone() for k, v in model.state_dict().items()}
            best_epoch = ep
            bad = 0
        else:
            bad += 1
            if bad >= patience:
                break

    if best_state is not None:
        model.load_state_dict(best_state)
    model.eval()
    with torch.no_grad():
        preds = model(x_te_t).cpu().numpy()
    return preds, best_epoch


def fit_predict_mlp_ensemble(
    X_tr_raw: np.ndarray,
    y_tr: np.ndarray,
    X_test_raw: np.ndarray,
    seeds: list[int] = SEEDS,
) -> tuple[np.ndarray, float]:
    """Fit 5-seed MLP with inner 15% random validation split for early stopping."""
    prep = Pipeline([("imp", SimpleImputer(strategy="median")), ("sc", StandardScaler())])
    X_tr_all = prep.fit_transform(X_tr_raw)
    X_te = prep.transform(X_test_raw)

    n = len(X_tr_all)
    preds_all = []
    epochs_used = []
    for seed in seeds:
        rng = np.random.default_rng(seed)
        idx = rng.permutation(n)
        n_val = max(200, int(0.15 * n))
        va_idx, tr_idx = idx[:n_val], idx[n_val:]
        p, ep = fit_predict_mlp_single_seed(
            X_tr_all[tr_idx], y_tr[tr_idx],
            X_tr_all[va_idx], y_tr[va_idx],
            X_te, seed=seed,
        )
        preds_all.append(p)
        epochs_used.append(ep)
    return np.mean(preds_all, axis=0), float(np.mean(epochs_used))


def build_xgb(params: dict, seed: int = 42):
    if HAS_XGB:
        return xgb.XGBRegressor(
            n_estimators=params.get("n_estimators", 500),
            max_depth=params.get("max_depth", 2),
            learning_rate=params.get("learning_rate", 0.03),
            subsample=params.get("subsample", 0.8),
            colsample_bytree=params.get("colsample_bytree", 0.7),
            min_child_weight=params.get("min_child_weight", 25),
            reg_lambda=params.get("reg_lambda", 15.0),
            reg_alpha=params.get("reg_alpha", 2.0),
            objective="reg:pseudohubererror",
            random_state=seed,
            n_jobs=4,
            early_stopping_rounds=35,
            eval_metric="mae",
        )
    return HistGradientBoostingRegressor(
        max_iter=300,
        max_depth=params.get("max_depth", 3),
        learning_rate=params.get("learning_rate", 0.03),
        l2_regularization=params.get("reg_lambda", 10.0),
        random_state=seed,
    )


def fit_predict_xgb(
    X_tr_raw: np.ndarray,
    y_tr: np.ndarray,
    X_test_raw: np.ndarray,
    params: dict,
    seed: int = 42,
):
    imp = SimpleImputer(strategy="median")
    X_tr_all = imp.fit_transform(X_tr_raw)
    X_te = imp.transform(X_test_raw)

    if not HAS_XGB:
        model = build_xgb(params, seed)
        model.fit(X_tr_all, y_tr)
        return model.predict(X_te), model

    # Average 3 inner-split seeds so early stopping isn't noisy
    n = len(X_tr_all)
    preds = []
    last_model = None
    for s in [seed, seed + 17, seed + 31]:
        rng = np.random.default_rng(s)
        idx = rng.permutation(n)
        n_val = max(200, int(0.15 * n))
        va_idx, tr_idx = idx[:n_val], idx[n_val:]
        model = build_xgb(params, seed=s)
        model.fit(
            X_tr_all[tr_idx], y_tr[tr_idx],
            eval_set=[(X_tr_all[va_idx], y_tr[va_idx])],
            verbose=False,
        )
        preds.append(model.predict(X_te))
        last_model = model
    return np.mean(preds, axis=0), last_model


def grade_ats_row(vegas_home_spread: float, model_home_margin: float, actual_home_margin: float) -> str:
    """Matches lib/model/predict.ts gradeModelVsVegas convention exactly."""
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


def evaluate_predictions(
    df: pd.DataFrame,
    pred_margin: np.ndarray,
    prob_home: np.ndarray | None,
    label: str,
) -> dict:
    actual = df["actual_home_margin"].to_numpy(dtype=float)
    actual_win = (actual > 0).astype(int)
    valid_win = actual != 0  # exclude rare ties if any

    err = np.abs(pred_margin - actual)
    mae = float(np.mean(err))
    med = float(np.median(err))
    rmse = float(np.sqrt(np.mean((pred_margin - actual) ** 2)))
    corr = float(np.corrcoef(pred_margin, actual)[0, 1]) if np.std(pred_margin) > 0 else 0.0
    pick_pct = float(np.mean((pred_margin > 0) == (actual > 0)) * 100.0)

    # Brier & Log-loss (from OOF-calibrated prob_home)
    brier = None
    logloss = None
    if prob_home is not None:
        p = np.clip(prob_home[valid_win], 1e-6, 1 - 1e-6)
        yw = actual_win[valid_win]
        brier = float(np.mean((p - yw) ** 2))
        logloss = float(-np.mean(yw * np.log(p) + (1 - yw) * np.log(1 - p)))

    # Vegas ATS & |vDiff|
    vegas = df["vegas_home_spread"].to_numpy(dtype=float)
    has_v = np.isfinite(vegas)
    wins = losses = pushes = 0
    vdiffs = []
    for i in np.where(has_v)[0]:
        res = grade_ats_row(vegas[i], pred_margin[i], actual[i])
        if res == "WIN":
            wins += 1
        elif res == "LOSS":
            losses += 1
        elif res == "PUSH":
            pushes += 1
        vdiffs.append(abs((-pred_margin[i]) - vegas[i]))

    ats_pct = float(wins / (wins + losses) * 100.0) if (wins + losses) > 0 else None
    avg_vdiff = float(np.mean(vdiffs)) if vdiffs else None

    # Composite Model Score matching evaluate.ts direction (lower = better)
    within_3 = float(np.mean(err <= 3.0) * 100.0)
    within_7 = float(np.mean(err <= 7.0) * 100.0)
    within_10 = float(np.mean(err <= 10.0) * 100.0)
    score = mae + rmse * 0.35 - pick_pct * 0.04 - corr * 2.0 - within_7 * 0.01

    return {
        "label": label,
        "n": int(len(df)),
        "pick_pct": round(pick_pct, 2),
        "mae": round(mae, 2),
        "med": round(med, 2),
        "rmse": round(rmse, 2),
        "corr": round(corr, 3),
        "brier": round(brier, 4) if brier is not None else None,
        "logloss": round(logloss, 4) if logloss is not None else None,
        "ats_w": wins,
        "ats_l": losses,
        "ats_p": pushes,
        "ats_pct": round(ats_pct, 2) if ats_pct is not None else None,
        "avg_vdiff": round(avg_vdiff, 2) if avg_vdiff is not None else None,
        "within_3": round(within_3, 1),
        "within_7": round(within_7, 1),
        "within_10": round(within_10, 1),
        "score": round(score, 2),
    }


def ats_edge_buckets(df: pd.DataFrame, pred_margin: np.ndarray) -> list[dict]:
    vegas = df["vegas_home_spread"].to_numpy(dtype=float)
    actual = df["actual_home_margin"].to_numpy(dtype=float)
    out = []
    for name, thresh in [("All", 0.0), ("|diff| >= 2", 2.0), ("|diff| >= 3", 3.0), ("|diff| >= 5", 5.0)]:
        w = l = p = 0
        for i in range(len(df)):
            if not np.isfinite(vegas[i]):
                continue
            diff = abs((-pred_margin[i]) - vegas[i])
            if diff < thresh:
                continue
            res = grade_ats_row(vegas[i], pred_margin[i], actual[i])
            if res == "WIN":
                w += 1
            elif res == "LOSS":
                l += 1
            elif res == "PUSH":
                p += 1
        pct = round(w / (w + l) * 100.0, 2) if (w + l) > 0 else None
        out.append({"bucket": name, "plays": w + l + p, "w": w, "l": l, "p": p, "win_pct": pct})
    return out


def calibrate_prob_oof(
    train_margins: np.ndarray,
    train_actual: np.ndarray,
    test_margins: np.ndarray,
) -> np.ndarray:
    mask = train_actual != 0
    lr = LogisticRegression(C=10.0)
    lr.fit(train_margins[mask].reshape(-1, 1), (train_actual[mask] > 0).astype(int))
    return lr.predict_proba(test_margins.reshape(-1, 1))[:, 1]


def print_table(title: str, rows: list[dict]) -> None:
    print(f"\n=== {title} ===")
    hdr = (
        f"{'Model':<26} | {'n':>4} | {'Pick%':>6} | {'MAE':>5} | {'Med':>5} | {'RMSE':>5} | "
        f"{'Corr':>5} | {'Brier':>6} | {'LogL':>6} | {'ATS (W-L-P, %)':<20} | {'|vD|':>4}"
    )
    print(hdr)
    print("-" * len(hdr))
    for r in rows:
        ats = f"{r['ats_w']}-{r['ats_l']}-{r['ats_p']} ({r['ats_pct']:.2f}%)" if r["ats_pct"] is not None else "market baseline"
        b = f"{r['brier']:.4f}" if r["brier"] is not None else "   -  "
        ll = f"{r['logloss']:.4f}" if r["logloss"] is not None else "   -  "
        vd = f"{r['avg_vdiff']:.2f}" if r["avg_vdiff"] is not None else "  - "
        print(
            f"{r['label']:<26} | {r['n']:>4} | {r['pick_pct']:>5.2f}% | {r['mae']:>5.2f} | {r['med']:>5.2f} | "
            f"{r['rmse']:>5.2f} | {r['corr']:>5.3f} | {b:>6} | {ll:>6} | {ats:<20} | {vd:>4}"
        )


def main() -> None:
    if not DATA_PATH.exists():
        raise FileNotFoundError(f"Dataset missing: {DATA_PATH}. Run scripts/export-ml-dataset.ts first.")

    df = pd.read_json(DATA_PATH)
    feature_cols = [c for c in df.columns if c not in META_COLS]
    print(f"Loaded {len(df)} rows, {len(feature_cols)} features (XGBoost available: {HAS_XGB})")
    print("Double-checking zero Vegas leakage:", any("vegas" in c.lower() for c in feature_cols))
    assert not any("vegas" in c.lower() for c in feature_cols), "VEGAS LEAKAGE DETECTED!"

    df_cv = df[df["season"].isin(TRAIN_SEASONS)].reset_index(drop=True)
    df_26 = df[df["season"] == TEST_SEASON].reset_index(drop=True)
    X_cv = df_cv[feature_cols].to_numpy(dtype=float)
    y_cv = df_cv["actual_home_margin"].to_numpy(dtype=float)
    s_cv = df_cv["season"].to_numpy(dtype=int)
    X_26 = df_26[feature_cols].to_numpy(dtype=float)
    y_26 = df_26["actual_home_margin"].to_numpy(dtype=float)

    # 1. Hyperparameter tuning STRICTLY inside 2022–2025 LOSO CV (zero peeking at 2026!)
    print("\n--- Tuning Ridge, Huber, ElasticNet & XGBoost inside 2022–2025 LOSO CV ---")

    best_ridge_a, best_ridge_mae = 100.0, 999.0
    for a in [10.0, 30.0, 100.0, 300.0, 600.0, 1000.0, 2000.0]:
        oof = np.zeros(len(df_cv))
        for fold_s in TRAIN_SEASONS:
            tr, va = s_cv != fold_s, s_cv == fold_s
            pipe = Pipeline([("imp", SimpleImputer(strategy="median")), ("sc", StandardScaler()), ("m", Ridge(alpha=a))])
            pipe.fit(X_cv[tr], y_cv[tr])
            oof[va] = pipe.predict(X_cv[va])
        mae = float(np.mean(np.abs(oof - y_cv)))
        if mae < best_ridge_mae:
            best_ridge_mae, best_ridge_a = mae, a
    print(f"Best Ridge alpha={best_ridge_a} (LOSO MAE={best_ridge_mae:.4f})")

    best_huber_a, best_huber_mae = 10.0, 999.0
    for a in [1.0, 5.0, 15.0, 50.0, 150.0]:
        oof = np.zeros(len(df_cv))
        for fold_s in TRAIN_SEASONS:
            tr, va = s_cv != fold_s, s_cv == fold_s
            pipe = Pipeline([("imp", SimpleImputer(strategy="median")), ("sc", StandardScaler()), ("m", HuberRegressor(alpha=a, max_iter=500))])
            pipe.fit(X_cv[tr], y_cv[tr])
            oof[va] = pipe.predict(X_cv[va])
        mae = float(np.mean(np.abs(oof - y_cv)))
        if mae < best_huber_mae:
            best_huber_mae, best_huber_a = mae, a
    print(f"Best Huber alpha={best_huber_a} (LOSO MAE={best_huber_mae:.4f})")

    best_enet_p, best_enet_mae = (0.3, 0.5), 999.0
    for a in [0.05, 0.15, 0.4, 0.8]:
        for l1r in [0.2, 0.5, 0.8]:
            oof = np.zeros(len(df_cv))
            for fold_s in TRAIN_SEASONS:
                tr, va = s_cv != fold_s, s_cv == fold_s
                pipe = Pipeline([("imp", SimpleImputer(strategy="median")), ("sc", StandardScaler()), ("m", ElasticNet(alpha=a, l1_ratio=l1r, max_iter=5000))])
                pipe.fit(X_cv[tr], y_cv[tr])
                oof[va] = pipe.predict(X_cv[va])
            mae = float(np.mean(np.abs(oof - y_cv)))
            if mae < best_enet_mae:
                best_enet_mae, best_enet_p = mae, (a, l1r)
    print(f"Best ElasticNet alpha={best_enet_p[0]}, l1_ratio={best_enet_p[1]} (LOSO MAE={best_enet_mae:.4f})")

    xgb_grid = [
        {"max_depth": 2, "min_child_weight": 30, "reg_lambda": 20.0, "reg_alpha": 2.0, "colsample_bytree": 0.65, "learning_rate": 0.03},
        {"max_depth": 3, "min_child_weight": 35, "reg_lambda": 25.0, "reg_alpha": 3.0, "colsample_bytree": 0.60, "learning_rate": 0.025},
        {"max_depth": 4, "min_child_weight": 45, "reg_lambda": 35.0, "reg_alpha": 5.0, "colsample_bytree": 0.55, "learning_rate": 0.02},
    ]
    best_xgb_p, best_xgb_mae = xgb_grid[0], 999.0
    for p in xgb_grid:
        oof = np.zeros(len(df_cv))
        for fold_s in TRAIN_SEASONS:
            tr, va = s_cv != fold_s, s_cv == fold_s
            oof[va], _ = fit_predict_xgb(X_cv[tr], y_cv[tr], X_cv[va], p)
        mae = float(np.mean(np.abs(oof - y_cv)))
        print(f"  XGB depth={p['max_depth']} reg={p['reg_lambda']} -> LOSO MAE={mae:.4f}")
        if mae < best_xgb_mae:
            best_xgb_mae, best_xgb_p = mae, p
    print(f"Best XGB params: {best_xgb_p} (LOSO MAE={best_xgb_mae:.4f})")

    # 2. Generate final 2022–2025 LOSO OOF predictions for all models
    oof_preds: dict[str, np.ndarray] = {
        "v3.6 Formula": df_cv["v36_pred_home_margin"].to_numpy(dtype=float),
        "Ridge": np.zeros(len(df_cv)),
        "Huber": np.zeros(len(df_cv)),
        "ElasticNet": np.zeros(len(df_cv)),
        "XGBoost": np.zeros(len(df_cv)),
        "PyTorch MLP": np.zeros(len(df_cv)),
    }
    print("\n--- Running 4-fold LOSO CV (including 5-seed PyTorch MLP) ---")
    for fold_s in TRAIN_SEASONS:
        tr, va = s_cv != fold_s, s_cv == fold_s
        p_ridge = Pipeline([("imp", SimpleImputer(strategy="median")), ("sc", StandardScaler()), ("m", Ridge(alpha=best_ridge_a))])
        p_ridge.fit(X_cv[tr], y_cv[tr])
        oof_preds["Ridge"][va] = p_ridge.predict(X_cv[va])

        p_huber = Pipeline([("imp", SimpleImputer(strategy="median")), ("sc", StandardScaler()), ("m", HuberRegressor(alpha=best_huber_a, max_iter=500))])
        p_huber.fit(X_cv[tr], y_cv[tr])
        oof_preds["Huber"][va] = p_huber.predict(X_cv[va])

        p_enet = Pipeline([("imp", SimpleImputer(strategy="median")), ("sc", StandardScaler()), ("m", ElasticNet(alpha=best_enet_p[0], l1_ratio=best_enet_p[1], max_iter=5000))])
        p_enet.fit(X_cv[tr], y_cv[tr])
        oof_preds["ElasticNet"][va] = p_enet.predict(X_cv[va])

        oof_preds["XGBoost"][va], _ = fit_predict_xgb(X_cv[tr], y_cv[tr], X_cv[va], best_xgb_p)
        oof_preds["PyTorch MLP"][va], avg_ep = fit_predict_mlp_ensemble(X_cv[tr], y_cv[tr], X_cv[va])
        print(f"  Fold {fold_s}: Ridge={np.mean(np.abs(oof_preds['Ridge'][va]-y_cv[va])):.2f}  XGB={np.mean(np.abs(oof_preds['XGBoost'][va]-y_cv[va])):.2f}  MLP={np.mean(np.abs(oof_preds['PyTorch MLP'][va]-y_cv[va])):.2f} (avg_ep={avg_ep:.1f})")

    # 3. Fit Ensemble blend weights (Ridge + XGBoost + PyTorch MLP) STRICTLY on 2022–2025 OOF
    ens_names = ["Ridge", "XGBoost", "PyTorch MLP"]
    M_oof = np.column_stack([oof_preds[k] for k in ens_names])

    def ens_loss(w: np.ndarray) -> float:
        w = np.maximum(w, 0)
        w = w / (np.sum(w) + 1e-12)
        return float(np.mean(np.abs(M_oof @ w - y_cv)))

    res = minimize(ens_loss, np.array([0.4, 0.3, 0.3]), bounds=[(0, 1)] * 3, method="SLSQP",
                   constraints={"type": "eq", "fun": lambda w: np.sum(w) - 1.0})
    ens_w = np.maximum(res.x, 0)
    ens_w = ens_w / np.sum(ens_w)
    oof_preds["Ensemble"] = M_oof @ ens_w
    print(f"\nOptimal Ensemble weights (2022–2025 OOF MAE): " +
          ", ".join(f"{n}={w:.3f}" for n, w in zip(ens_names, ens_w)))

    # 4. Fit final models on ALL 2022–2025 and predict UNTOUCHED 2026
    print("\n--- Fitting final models on 2022–2025 only & evaluating UNTOUCHED 2026 ---")
    preds_26: dict[str, np.ndarray] = {
        "v3.6 Formula": df_26["v36_pred_home_margin"].to_numpy(dtype=float),
    }

    final_ridge = Pipeline([("imp", SimpleImputer(strategy="median")), ("sc", StandardScaler()), ("m", Ridge(alpha=best_ridge_a))])
    final_ridge.fit(X_cv, y_cv)
    preds_26["Ridge"] = final_ridge.predict(X_26)

    final_huber = Pipeline([("imp", SimpleImputer(strategy="median")), ("sc", StandardScaler()), ("m", HuberRegressor(alpha=best_huber_a, max_iter=500))])
    final_huber.fit(X_cv, y_cv)
    preds_26["Huber"] = final_huber.predict(X_26)

    final_enet = Pipeline([("imp", SimpleImputer(strategy="median")), ("sc", StandardScaler()), ("m", ElasticNet(alpha=best_enet_p[0], l1_ratio=best_enet_p[1], max_iter=5000))])
    final_enet.fit(X_cv, y_cv)
    preds_26["ElasticNet"] = final_enet.predict(X_26)

    preds_26["XGBoost"], final_xgb_model = fit_predict_xgb(X_cv, y_cv, X_26, best_xgb_p)
    preds_26["PyTorch MLP"], avg_ep_26 = fit_predict_mlp_ensemble(X_cv, y_cv, X_26)
    print(f"  Final PyTorch MLP avg stopping epoch: {avg_ep_26:.1f}")
    preds_26["Ensemble"] = np.column_stack([preds_26[k] for k in ens_names]) @ ens_w

    # 5. Strictly OOF-calibrated Win Probabilities (Brier & Log-Loss)
    oof_probs: dict[str, np.ndarray] = {}
    probs_26: dict[str, np.ndarray] = {}
    for name in oof_preds:
        p_oof = np.zeros(len(df_cv))
        for fold_s in TRAIN_SEASONS:
            tr, va = s_cv != fold_s, s_cv == fold_s
            p_oof[va] = calibrate_prob_oof(oof_preds[name][tr], y_cv[tr], oof_preds[name][va])
        oof_probs[name] = p_oof
        probs_26[name] = calibrate_prob_oof(oof_preds[name], y_cv, preds_26[name])

    # Vegas closing line benchmark (on games with closing lines)
    def vegas_row(sub_df: pd.DataFrame, train_vegas_margin: np.ndarray, train_y: np.ndarray, label: str) -> dict:
        mask = np.isfinite(sub_df["vegas_home_spread"].to_numpy(dtype=float))
        sd = sub_df.loc[mask].copy().reset_index(drop=True)
        vm = -sd["vegas_home_spread"].to_numpy(dtype=float)
        prob_v = calibrate_prob_oof(train_vegas_margin, train_y, vm)
        r = evaluate_predictions(sd, vm, prob_v, label)
        r["ats_pct"] = None
        r["avg_vdiff"] = None
        return r

    cv_v_mask = np.isfinite(df_cv["vegas_home_spread"].to_numpy(dtype=float))
    cv_v_margin = -df_cv.loc[cv_v_mask, "vegas_home_spread"].to_numpy(dtype=float)
    cv_v_y = df_cv.loc[cv_v_mask, "actual_home_margin"].to_numpy(dtype=float)

    # Evaluate 2022–2025 OOF
    order = ["v3.6 Formula", "Ridge", "Huber", "ElasticNet", "XGBoost", "PyTorch MLP", "Ensemble"]
    res_cv = [evaluate_predictions(df_cv, oof_preds[k], oof_probs[k], k) for k in order]
    res_cv.append(vegas_row(df_cv, cv_v_margin, cv_v_y, "Vegas Closing Line*"))
    print_table("2022–2025 LOSO Out-of-Fold Shootout (n=3,138; *Vegas graded subset)", res_cv)

    # Evaluate Untouched 2026 Full + Weeks 1–4
    res_26 = [evaluate_predictions(df_26, preds_26[k], probs_26[k], k) for k in order]
    res_26.append(vegas_row(df_26, cv_v_margin, cv_v_y, "Vegas Closing Line*"))
    print_table("Untouched 2026 Holdout — Full Season (n=785; *Vegas graded subset)", res_26)

    w14_mask = (df_26["week"] <= 4).to_numpy()
    df_26_w14 = df_26.loc[w14_mask].reset_index(drop=True)
    res_26_w14 = [evaluate_predictions(df_26_w14, preds_26[k][w14_mask], probs_26[k][w14_mask], k) for k in order]
    res_26_w14.append(vegas_row(df_26_w14, cv_v_margin, cv_v_y, "Vegas Closing Line*"))
    print_table("Untouched 2026 Holdout — Weeks 1–4 (n=215; *Vegas graded subset)", res_26_w14)

    # 6. Chronological expanding-window check: 2022->2023, 2022-23->2024, 2022-24->2025
    print("\n=== Chronological Expanding-Window Check (OOS MAE) ===")
    expanding_rows = []
    for target_yr in [2023, 2024, 2025]:
        tr = s_cv < target_yr
        va = s_cv == target_yr
        row = {"test_season": target_yr, "train_n": int(tr.sum()), "test_n": int(va.sum())}
        row["v3.6 Formula"] = round(float(np.mean(np.abs(df_cv.loc[va, "v36_pred_home_margin"].to_numpy() - y_cv[va]))), 2)
        pr = Pipeline([("imp", SimpleImputer(strategy="median")), ("sc", StandardScaler()), ("m", Ridge(alpha=best_ridge_a))])
        pr.fit(X_cv[tr], y_cv[tr])
        p_r = pr.predict(X_cv[va])
        row["Ridge"] = round(float(np.mean(np.abs(p_r - y_cv[va]))), 2)
        ph = Pipeline([("imp", SimpleImputer(strategy="median")), ("sc", StandardScaler()), ("m", HuberRegressor(alpha=best_huber_a, max_iter=500))])
        ph.fit(X_cv[tr], y_cv[tr])
        row["Huber"] = round(float(np.mean(np.abs(ph.predict(X_cv[va]) - y_cv[va]))), 2)
        p_x, _ = fit_predict_xgb(X_cv[tr], y_cv[tr], X_cv[va], best_xgb_p)
        row["XGBoost"] = round(float(np.mean(np.abs(p_x - y_cv[va]))), 2)
        p_m, _ = fit_predict_mlp_ensemble(X_cv[tr], y_cv[tr], X_cv[va])
        row["PyTorch MLP"] = round(float(np.mean(np.abs(p_m - y_cv[va]))), 2)
        p_e = np.column_stack([p_r, p_x, p_m]) @ ens_w
        row["Ensemble"] = round(float(np.mean(np.abs(p_e - y_cv[va]))), 2)
        expanding_rows.append(row)
        print(f"  -> {target_yr} (train n={row['train_n']:>4}, test n={row['test_n']:>3}): " +
              "  ".join(f"{k}={row[k]:.2f}" for k in ["v3.6 Formula", "Ridge", "Huber", "XGBoost", "PyTorch MLP", "Ensemble"]))

    # 7. Pick winning ML model by 2022–2025 LOSO MAE (never peeking at 2026!)
    candidates = [r for r in res_cv if r["label"] in ["Ridge", "Huber", "ElasticNet", "XGBoost", "PyTorch MLP", "Ensemble"]]
    winner_name = min(candidates, key=lambda r: r["mae"])["label"]
    print(f"\nWinner (selected strictly by 2022–2025 LOSO MAE): {winner_name}")

    eb_cv = ats_edge_buckets(df_cv, oof_preds[winner_name])
    eb_26 = ats_edge_buckets(df_26, preds_26[winner_name])
    print(f"\n=== ATS Edge-Bucket Table — {winner_name} ===")
    print(f"{'Bucket':<14} | {'2022–2025 OOF (W-L-P, %)':<28} | {'Untouched 2026 (W-L-P, %)':<28}")
    print("-" * 76)
    for b_cv, b_26 in zip(eb_cv, eb_26):
        s1 = f"{b_cv['w']}-{b_cv['l']}-{b_cv['p']} ({b_cv['win_pct']:.2f}%)" if b_cv["win_pct"] is not None else "-"
        s2 = f"{b_26['w']}-{b_26['l']}-{b_26['p']} ({b_26['win_pct']:.2f}%)" if b_26["win_pct"] is not None else "-"
        print(f"{b_cv['bucket']:<14} | {s1:<28} | {s2:<28}")

    # 8. Feature importances & learned HFA
    ridge_model = final_ridge.named_steps["m"]
    ridge_scaler = final_ridge.named_steps["sc"]
    coefs = ridge_model.coef_
    top_ridge = sorted(zip(feature_cols, coefs), key=lambda kv: abs(kv[1]), reverse=True)[:12]
    # Compute learned HFA: difference between non-neutral (0) and neutral (1) keeping other features at mean
    hfa_idx = feature_cols.index("is_neutral_site")
    neutral_std_diff = 1.0 / (ridge_scaler.scale_[hfa_idx] or 1.0)
    learned_hfa_ridge = -coefs[hfa_idx] * neutral_std_diff
    print(f"\n=== Ridge Learned HFA: {learned_hfa_ridge:.2f} pts (intercept={ridge_model.intercept_:.2f}) ===")
    print("Top 12 Standardized Ridge Coefficients:")
    for i, (f, c) in enumerate(top_ridge, 1):
        print(f"  {i:>2}. {f:<32} {c:+.4f}")

    top_xgb = []
    if HAS_XGB and final_xgb_model is not None:
        imps = final_xgb_model.feature_importances_
        top_xgb = sorted(zip(feature_cols, [float(v) for v in imps]), key=lambda kv: kv[1], reverse=True)[:12]
        print("\nTop 12 XGBoost Feature Importances (gain):")
        for i, (f, im) in enumerate(top_xgb, 1):
            print(f"  {i:>2}. {f:<32} {im:.4f}")

    # Save summary artifact
    payload = {
        "has_xgboost": HAS_XGB,
        "feature_count": len(feature_cols),
        "features": feature_cols,
        "hyperparams": {
            "ridge_alpha": best_ridge_a,
            "huber_alpha": best_huber_a,
            "elasticnet": {"alpha": best_enet_p[0], "l1_ratio": best_enet_p[1]},
            "xgboost": best_xgb_p,
            "mlp_seeds": SEEDS,
            "ensemble_weights": {n: round(float(w), 4) for n, w in zip(ens_names, ens_w)},
        },
        "learned_hfa_ridge_pts": round(float(learned_hfa_ridge), 3),
        "winner_by_cv_mae": winner_name,
        "loso_2022_2025": res_cv,
        "holdout_2026_full": res_26,
        "holdout_2026_w14": res_26_w14,
        "expanding_window": expanding_rows,
        "ats_edge_buckets": {winner_name: {"cv_2022_2025": eb_cv, "holdout_2026": eb_26}},
        "top_ridge_coefs": [{"feature": f, "coef": round(float(c), 4)} for f, c in top_ridge],
        "top_xgb_importance": [{"feature": f, "importance": round(float(im), 4)} for f, im in top_xgb],
    }
    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUT_PATH.write_text(json.dumps(payload, indent=2))
    print(f"\nSaved shootout summary to {OUT_PATH}")


if __name__ == "__main__":
    main()
