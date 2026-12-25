"""
Train Emergency Predictor with leak-free pipelines, native missing-value handling,
probability calibration, threshold optimization, and comprehensive clinical metrics.

Key upgrades:
- Zero CV/scaler leakage: all preprocessing lives strictly inside per-fold sklearn Pipelines.
- StratifiedGroupKFold when patient IDs are present; StratifiedKFold otherwise.
- Primary model: HistGradientBoostingClassifier (native NaN handling, L2 regularization,
  early stopping, balanced class weights).
- Baselines: RandomForest and GradientBoosting with median imputation + missingness indicators
  and balanced class/sample weights.
- Realistic synthetic data with class imbalance, clinical overlap, and 50–80% lab masking so the
  model triages accurately both with and without lab panels.
- Probability calibration (CalibratedClassifierCV) + PR-curve operating threshold optimization
  (maximize Precision subject to Recall >= 0.85) + calibrated acuity tier thresholds.
"""

import json
import logging
import os
import sys
import warnings
from typing import Any, Dict, List, Optional, Tuple

import joblib
import numpy as np
import pandas as pd
from sklearn.base import clone
from sklearn.calibration import CalibratedClassifierCV
from sklearn.ensemble import (
    GradientBoostingClassifier,
    HistGradientBoostingClassifier,
    RandomForestClassifier,
)
from sklearn.impute import SimpleImputer
from sklearn.inspection import permutation_importance
from sklearn.metrics import (
    accuracy_score,
    average_precision_score,
    brier_score_loss,
    classification_report,
    confusion_matrix,
    f1_score,
    log_loss,
    precision_recall_curve,
    precision_score,
    recall_score,
    roc_auc_score,
)
from sklearn.model_selection import StratifiedGroupKFold, StratifiedKFold, train_test_split
from sklearn.pipeline import Pipeline
from sklearn.utils.class_weight import compute_sample_weight

warnings.filterwarnings("ignore")

# Ensure package imports work when executed directly from ai/ or ai/health_ai_module/predictive_analytics/
CURRENT_DIR = os.path.dirname(os.path.abspath(__file__))
AI_ROOT = os.path.abspath(os.path.join(CURRENT_DIR, "..", ".."))
if AI_ROOT not in sys.path:
    sys.path.insert(0, AI_ROOT)

from health_ai_module.predictive_analytics.emergency_predictor import (
    BASE_FEATURE_NAMES,
    EXTENDED_FEATURE_NAMES,
    LAB_FEATURE_DEFAULTS,
)

try:
    from xgboost import XGBClassifier

    XGB_AVAILABLE = True
except Exception:
    XGB_AVAILABLE = False

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

LAB_FEATURE_NAMES: List[str] = list(LAB_FEATURE_DEFAULTS.keys())
PATIENT_ID_CANDIDATES: Tuple[str, ...] = ("subject_id", "patient_id", "patientId")


def _sigmoid(x: np.ndarray) -> np.ndarray:
    return 1.0 / (1.0 + np.exp(-np.clip(x, -30.0, 30.0)))


def _apply_realistic_lab_masking(
    df: pd.DataFrame,
    rng: np.random.Generator,
) -> pd.DataFrame:
    """
    Mask lab columns to NaN on 55–80% of rows symmetrically across classes to match real
    triage workflows where outpatient / ER initial vitals arrive without ABGs or full panels.
    Symmetric masking ensures missingness itself never leaks the target label.
    """
    df = df.copy()
    n = len(df)

    basic_labs = ["blood_sugar", "wbc", "hemoglobin", "platelets"]
    advanced_labs = ["creatinine", "potassium", "alt", "ph", "pco2", "lactate"]

    # ~55% vitals-only (all 10 labs NaN), ~25% basic labs only (advanced labs mostly NaN),
    # ~20% full panel (with light random missingness) -> overall ~60-78% NaN per lab column.
    tier = rng.random(n)
    vitals_only = tier < 0.55
    partial_only = (tier >= 0.55) & (tier < 0.80)

    for col in LAB_FEATURE_NAMES:
        df.loc[vitals_only, col] = np.nan

    for col in advanced_labs:
        drop_mask = partial_only & (rng.random(n) < 0.85)
        df.loc[drop_mask, col] = np.nan

    for col in basic_labs:
        drop_mask = partial_only & (rng.random(n) < 0.25)
        df.loc[drop_mask, col] = np.nan

    remaining = (~vitals_only) & (~partial_only)
    for col in LAB_FEATURE_NAMES:
        drop_mask = remaining & (rng.random(n) < 0.15)
        df.loc[drop_mask, col] = np.nan

    return df


def generate_synthetic_icu_dataset(n_samples: int = 12000, random_state: int = 42) -> pd.DataFrame:
    """
    Generate a realistic, imbalanced (~9% emergency) clinical triage dataset with:
    - Broad outpatient/ER stable population including borderline vitals, isolated high pain,
      elderly comorbid controls, and mild lab variations (genuine class overlap).
    - Vital-driven multi-factor emergencies PLUS 5 acute ICU phenotypes (respiratory failure,
      sepsis/shock, hepatic/renal injury, hypertensive/neuro-cardiac crisis, diabetic emergency).
    - Symmetric 55–80% lab missingness (NaN) so the model learns vitals-only triage cleanly
      without leaking missingness indicators.
    """
    rng = np.random.default_rng(random_state)

    # 88% broad general/ER triage population + 12% enriched ICU phenotypes & borderline lookalikes
    n_general = int(round(n_samples * 0.88))
    n_enriched = n_samples - n_general

    # --- Part 1: Broad general/ER triage cohort (continuous overlapping risk) ---
    age = np.clip(rng.normal(50, 20, n_general), 18, 98)
    weight = np.clip(rng.normal(70, 15, n_general), 34, 155)
    hr = np.clip(rng.normal(80, 15, n_general), 38, 185)
    base_sys = 120 + (age - 30) * 0.50
    sbp = np.clip(rng.normal(base_sys, 16, n_general), 74, 235)
    dbp = np.clip(rng.normal(sbp - 56, 12, n_general), 44, 150)
    spo2 = np.clip(rng.normal(97.0, 2.0, n_general), 76, 100)
    temp = np.clip(rng.normal(37.0, 0.52, n_general), 34.8, 41.2)
    rr = np.clip(rng.normal(16.0, 3.0, n_general), 8, 38)

    pain_probs = np.array([0.16, 0.14, 0.12, 0.10, 0.10, 0.08, 0.07, 0.06, 0.06, 0.05, 0.06])
    pain_probs /= pain_probs.sum()
    pain = rng.choice(np.arange(11, dtype=float), size=n_general, p=pain_probs)
    consciousness = np.clip(rng.normal(8.9, 1.35, n_general), 3.0, 10.0)
    num_cond = rng.choice([0.0, 1.0, 2.0, 3.0], size=n_general, p=[0.30, 0.40, 0.20, 0.10])

    # Baseline labs with realistic benign variation
    glucose = np.clip(rng.normal(108, 25, n_general), 60, 240)
    wbc = np.clip(rng.normal(7600, 2000, n_general), 3400, 14500)
    hb = np.clip(rng.normal(13.4, 1.5, n_general), 9.0, 17.4)
    plt_cnt = np.clip(rng.normal(242000, 60000, n_general), 105000, 435000)
    creat = np.clip(rng.normal(0.95, 0.26, n_general), 0.45, 2.2)
    potassium = np.clip(rng.normal(4.2, 0.40, n_general), 3.2, 5.4)
    alt = np.clip(rng.normal(30, 15, n_general), 8, 140)
    ph = np.clip(rng.normal(7.40, 0.03, n_general), 7.30, 7.49)
    pco2 = np.clip(rng.normal(40.0, 4.0, n_general), 30, 52)
    lactate = np.clip(rng.normal(1.15, 0.42, n_general), 0.4, 2.8)

    # Continuous multi-factor clinical risk (overlapping Gaussian boundary -> realistic ~3-4% general emergencies)
    risk = np.zeros(n_general, dtype=float)
    risk += 0.20 * ((hr > 120) | (hr < 50)) + 0.15 * ((hr > 135) | (hr < 42))
    risk += 0.25 * ((sbp > 180) | (dbp > 110) | (sbp < 88))
    risk += 0.30 * (spo2 < 92) + 0.18 * (spo2 < 89)
    risk += 0.15 * ((temp > 38.5) | (temp < 36.0))
    risk += 0.15 * (pain >= 8)
    risk += 0.25 * (consciousness < 7.0) + 0.12 * (consciousness < 5.5)
    risk += 0.20 * ((rr > 25) | (rr < 10))
    risk += 0.10 * (age > 65) + 0.08 * (num_cond >= 2)

    # Smooth probabilistic label with realistic clinical overlap (avoiding excessive random label flips)
    prob_general = _sigmoid((risk - 0.52) * 12.0 + rng.normal(0, 0.35, n_general))
    y_general = (rng.random(n_general) < prob_general).astype(int)

    general_df = pd.DataFrame(
        {
            "age": age,
            "weight_kg": weight,
            "heart_rate": hr,
            "blood_pressure_systolic": sbp,
            "blood_pressure_diastolic": dbp,
            "oxygen_saturation": spo2,
            "temperature": temp,
            "respiration_rate": rr,
            "pain_level": pain,
            "consciousness_score": consciousness,
            "num_conditions": num_cond,
            "blood_sugar": glucose,
            "wbc": wbc,
            "hemoglobin": hb,
            "platelets": plt_cnt,
            "creatinine": creat,
            "potassium": potassium,
            "alt": alt,
            "ph": ph,
            "pco2": pco2,
            "lactate": lactate,
            "is_emergency": y_general,
            "phenotype": np.where(y_general == 1, "triage_decompensation", "stable_general"),
        }
    )

    # --- Part 2: Enriched ICU/ER acute phenotypes + borderline stable lookalikes ---
    phenotypes = [
        "respiratory_failure",
        "sepsis_leukocytosis",
        "hepatic_renal_injury",
        "hypertensive_crisis",
        "diabetic_emergency",
        "borderline_stable",
    ]
    weights = [0.12, 0.12, 0.10, 0.12, 0.10, 0.44]
    counts = [int(round(n_enriched * w)) for w in weights]
    counts[0] += n_enriched - sum(counts)

    def _base_clinical(k: int) -> Dict[str, np.ndarray]:
        a = np.clip(rng.normal(52, 19, k), 18, 95)
        s = np.clip(rng.normal(122 + (a - 35) * 0.45, 16, k), 90, 175)
        return {
            "age": a,
            "weight_kg": np.clip(rng.normal(71, 15, k), 38, 145),
            "heart_rate": np.clip(rng.normal(80, 14, k), 48, 118),
            "blood_pressure_systolic": s,
            "blood_pressure_diastolic": np.clip(rng.normal(s - 52, 12, k), 48, 104),
            "oxygen_saturation": np.clip(rng.normal(97.0, 1.8, k), 91.5, 100.0),
            "temperature": np.clip(rng.normal(37.0, 0.5, k), 35.6, 38.5),
            "respiration_rate": np.clip(rng.normal(16.2, 2.8, k), 10, 23),
            "pain_level": rng.integers(0, 7, k).astype(float),
            "consciousness_score": np.clip(rng.normal(9.0, 1.0, k), 6.5, 10.0),
            "num_conditions": rng.integers(0, 4, k).astype(float),
            "blood_sugar": np.clip(rng.normal(110, 25, k), 65, 215),
            "wbc": np.clip(rng.normal(7800, 2000, k), 3600, 13800),
            "hemoglobin": np.clip(rng.normal(13.3, 1.5, k), 9.2, 17.2),
            "platelets": np.clip(rng.normal(240000, 60000, k), 110000, 430000),
            "creatinine": np.clip(rng.normal(0.95, 0.26, k), 0.45, 1.95),
            "potassium": np.clip(rng.normal(4.2, 0.40, k), 3.2, 5.25),
            "alt": np.clip(rng.normal(31, 15, k), 8, 115),
            "ph": np.clip(rng.normal(7.39, 0.03, k), 7.32, 7.47),
            "pco2": np.clip(rng.normal(40.2, 3.8, k), 30, 50),
            "lactate": np.clip(rng.normal(1.18, 0.42, k), 0.4, 2.4),
        }

    frames = [general_df]
    for pheno, k in zip(phenotypes, counts):
        d = _base_clinical(k)
        if pheno == "borderline_stable":
            mode = rng.integers(0, 4, k)
            m0 = mode == 0
            d["pain_level"][m0] = rng.integers(6, 11, m0.sum()).astype(float)
            m1 = mode == 1
            d["blood_pressure_systolic"][m1] = rng.uniform(145, 174, m1.sum())
            d["blood_pressure_diastolic"][m1] = rng.uniform(88, 106, m1.sum())
            m2 = mode == 2
            d["temperature"][m2] = rng.uniform(37.7, 38.6, m2.sum())
            d["heart_rate"][m2] = rng.uniform(92, 116, m2.sum())
            m3 = mode == 3
            d["oxygen_saturation"][m3] = rng.uniform(92.0, 95.5, m3.sum())
            d["consciousness_score"][m3] = rng.uniform(7.0, 9.5, m3.sum())
            y_p = (rng.random(k) < 0.03).astype(int)
        elif pheno == "respiratory_failure":
            d["age"] = rng.uniform(30, 90, k)
            d["oxygen_saturation"] = rng.uniform(66, 91.0, k)
            d["respiration_rate"] = rng.uniform(23, 38, k)
            d["heart_rate"] = rng.uniform(98, 145, k)
            d["pco2"] = rng.uniform(47, 78, k)
            d["ph"] = rng.uniform(7.14, 7.33, k)
            d["lactate"] = rng.uniform(1.6, 4.8, k)
            d["consciousness_score"] = np.clip(rng.normal(6.5, 1.4, k), 3.0, 9.0)
            y_p = (rng.random(k) < 0.95).astype(int)
        elif pheno == "sepsis_leukocytosis":
            d["age"] = rng.uniform(28, 92, k)
            high_temp = rng.random(k) > 0.22
            d["temperature"] = np.where(high_temp, rng.uniform(38.7, 40.8, k), rng.uniform(34.3, 35.7, k))
            d["heart_rate"] = rng.uniform(110, 152, k)
            d["blood_pressure_systolic"] = rng.uniform(68, 96, k)
            d["blood_pressure_diastolic"] = rng.uniform(40, 62, k)
            d["respiration_rate"] = rng.uniform(22, 34, k)
            d["wbc"] = np.where(rng.random(k) > 0.18, rng.uniform(14000, 32000, k), rng.uniform(1200, 3300, k))
            d["lactate"] = rng.uniform(2.2, 7.8, k)
            d["platelets"] = rng.uniform(35000, 145000, k)
            d["oxygen_saturation"] = rng.uniform(85, 95, k)
            y_p = (rng.random(k) < 0.95).astype(int)
        elif pheno == "hepatic_renal_injury":
            d["age"] = rng.uniform(35, 90, k)
            d["creatinine"] = rng.uniform(2.4, 8.8, k)
            d["potassium"] = rng.uniform(5.5, 7.5, k)
            d["alt"] = rng.uniform(200, 1550, k)
            d["ph"] = rng.uniform(7.18, 7.34, k)
            d["hemoglobin"] = rng.uniform(6.2, 10.5, k)
            d["platelets"] = rng.uniform(40000, 140000, k)
            d["heart_rate"] = rng.uniform(102, 142, k)
            d["blood_pressure_systolic"] = rng.uniform(78, 102, k)
            d["consciousness_score"] = np.clip(rng.normal(6.5, 1.3, k), 3.5, 9.0)
            y_p = (rng.random(k) < 0.93).astype(int)
        elif pheno == "hypertensive_crisis":
            d["age"] = rng.uniform(45, 92, k)
            d["blood_pressure_systolic"] = rng.uniform(178, 238, k)
            d["blood_pressure_diastolic"] = rng.uniform(108, 146, k)
            d["heart_rate"] = np.where(rng.random(k) > 0.35, rng.uniform(92, 144, k), rng.uniform(40, 88, k))
            d["pain_level"] = rng.integers(6, 11, k).astype(float)
            d["consciousness_score"] = np.clip(rng.normal(6.8, 1.4, k), 3.5, 9.5)
            d["respiration_rate"] = rng.uniform(15, 30, k)
            d["oxygen_saturation"] = rng.uniform(89, 98, k)
            y_p = (rng.random(k) < 0.94).astype(int)
        else:  # diabetic_emergency
            d["age"] = rng.uniform(18, 86, k)
            dka = rng.random(k) > 0.25
            d["blood_sugar"] = np.where(dka, rng.uniform(320, 640, k), rng.uniform(32, 56, k))
            d["ph"] = np.where(dka, rng.uniform(7.04, 7.29, k), rng.uniform(7.32, 7.42, k))
            d["respiration_rate"] = np.where(dka, rng.uniform(23, 36, k), rng.uniform(15, 24, k))
            d["heart_rate"] = rng.uniform(105, 145, k)
            d["potassium"] = np.where(dka, rng.uniform(5.2, 6.8, k), rng.uniform(3.2, 4.7, k))
            d["lactate"] = rng.uniform(2.0, 5.8, k)
            d["consciousness_score"] = np.clip(rng.normal(6.0, 1.5, k), 3.0, 8.8)
            y_p = (rng.random(k) < 0.94).astype(int)

        d["is_emergency"] = y_p
        d["phenotype"] = np.array([pheno] * k)
        frames.append(pd.DataFrame(d))

    df = pd.concat(frames, ignore_index=True)
    df = df.sample(frac=1.0, random_state=random_state).reset_index(drop=True)
    df = _apply_realistic_lab_masking(df, rng=rng)
    return df


def compute_classification_metrics(
    y_true: np.ndarray,
    y_proba: np.ndarray,
    threshold: float = 0.5,
) -> Dict[str, Any]:
    """Compute full clinical classification & calibration metrics."""
    y_true = np.asarray(y_true, dtype=int)
    y_proba = np.clip(np.asarray(y_proba, dtype=float), 1e-7, 1.0 - 1e-7)
    y_pred = (y_proba >= threshold).astype(int)

    tn, fp, fn, tp = confusion_matrix(y_true, y_pred, labels=[0, 1]).ravel()
    report_dict = classification_report(
        y_true, y_pred, target_names=["STABLE", "EMERGENCY"], output_dict=True, zero_division=0
    )
    report_text = classification_report(
        y_true, y_pred, target_names=["STABLE", "EMERGENCY"], digits=4, zero_division=0
    )

    return {
        "threshold": float(threshold),
        "pr_auc": float(average_precision_score(y_true, y_proba)),
        "roc_auc": float(roc_auc_score(y_true, y_proba)),
        "log_loss": float(log_loss(y_true, y_proba, labels=[0, 1])),
        "brier_score": float(brier_score_loss(y_true, y_proba)),
        "accuracy": float(accuracy_score(y_true, y_pred)),
        "precision": float(precision_score(y_true, y_pred, zero_division=0)),
        "recall": float(recall_score(y_true, y_pred, zero_division=0)),
        "f1": float(f1_score(y_true, y_pred, zero_division=0)),
        "confusion_matrix": {"TN": int(tn), "FP": int(fp), "FN": int(fn), "TP": int(tp)},
        "classification_report": report_dict,
        "classification_report_text": report_text,
    }


def optimize_thresholds(
    y_true: np.ndarray,
    y_proba: np.ndarray,
    min_recall: float = 0.85,
) -> Tuple[float, Dict[str, float]]:
    """
    Use precision_recall_curve on out-of-fold calibrated probabilities to find:
    - optimal_threshold: maximizes Precision subject to Recall >= min_recall.
    - tier_thresholds: strictly ordered LOW < moderate < high < critical cutoffs.
    """
    y_true = np.asarray(y_true, dtype=int)
    y_proba = np.asarray(y_proba, dtype=float)

    precisions, recalls, thresholds = precision_recall_curve(y_true, y_proba)
    # thresholds has length len(precisions) - 1
    p_arr = precisions[:-1]
    r_arr = recalls[:-1]
    t_arr = thresholds

    # 1. Primary operating threshold: max Precision subject to Recall >= min_recall
    eligible = np.where(r_arr >= min_recall)[0]
    if len(eligible) > 0:
        best_idx = eligible[np.argmax(p_arr[eligible])]
        optimal_threshold = float(t_arr[best_idx])
    else:
        f1_vals = 2.0 * p_arr * r_arr / np.maximum(p_arr + r_arr, 1e-12)
        optimal_threshold = float(t_arr[int(np.argmax(f1_vals))]) if len(t_arr) else 0.5

    optimal_threshold = float(np.clip(optimal_threshold, 0.05, 0.90))

    # 2. Moderate tier: high-sensitivity screening point (~Recall >= 0.93), strictly below optimal_threshold
    mod_eligible = np.where((r_arr >= min(0.94, min_recall + 0.08)) & (t_arr < optimal_threshold))[0]
    if len(mod_eligible) > 0:
        moderate_th = float(t_arr[mod_eligible[np.argmax(p_arr[mod_eligible])]])
    else:
        moderate_th = max(0.05, optimal_threshold * 0.55)
    moderate_th = float(np.clip(moderate_th, 0.05, optimal_threshold - 0.02))

    # 3. High tier aligns with the optimized EMERGENCY operating threshold
    high_th = optimal_threshold

    # 4. Critical tier: high-precision threshold (Precision >= 0.90) above high_th
    crit_eligible = np.where((p_arr >= 0.90) & (t_arr > high_th))[0]
    if len(crit_eligible) > 0:
        # Lowest threshold achieving >= 90% precision (maximizing recall among high-precision points)
        critical_th = float(t_arr[crit_eligible[0]])
    else:
        critical_th = min(0.95, max(high_th + 0.20, 0.80))
    critical_th = float(np.clip(critical_th, high_th + 0.05, 0.95))

    tier_thresholds = {
        "moderate": round(moderate_th, 4),
        "high": round(high_th, 4),
        "critical": round(critical_th, 4),
    }
    return round(optimal_threshold, 4), tier_thresholds


class EmergencyModelTrainer:
    """Leak-free, calibrated emergency triage model trainer with PR-AUC model selection."""

    def __init__(self, min_recall: float = 0.85, random_state: int = 42):
        self.min_recall = min_recall
        self.random_state = random_state
        self.models: Dict[str, Any] = {}
        self.candidate_pipelines: Dict[str, Pipeline] = {}
        self.best_model_name: Optional[str] = None
        self.calibrated_model: Optional[CalibratedClassifierCV] = None
        self.calibration_method: str = "isotonic"
        self.optimal_threshold: float = 0.5
        self.tier_thresholds: Dict[str, float] = {"moderate": 0.35, "high": 0.55, "critical": 0.80}
        self.results: Dict[str, Dict[str, Any]] = {}
        self.cv_results: Dict[str, Dict[str, Any]] = {}
        self.cv_metrics: Dict[str, Any] = {}
        self.feature_names: List[str] = list(EXTENDED_FEATURE_NAMES)
        self.feature_importances: Dict[str, float] = {}
        self.dataset_summary: Dict[str, Any] = {}
        self.groups: Optional[np.ndarray] = None

    def _build_candidates(self, y: np.ndarray) -> Dict[str, Tuple[Pipeline, bool]]:
        """
        Return dict of {name: (pipeline, needs_sample_weight)}.
        All preprocessing stays strictly inside each Pipeline to prevent CV leakage.
        """
        candidates: Dict[str, Tuple[Pipeline, bool]] = {
            "HistGradientBoosting": (
                Pipeline(
                    [
                        (
                            "classifier",
                            HistGradientBoostingClassifier(
                                l2_regularization=5.0,
                                early_stopping=True,
                                validation_fraction=0.1,
                                n_iter_no_change=20,
                                min_samples_leaf=20,
                                max_leaf_nodes=31,
                                max_depth=4,
                                learning_rate=0.05,
                                max_iter=400,
                                class_weight="balanced",
                                random_state=self.random_state,
                            ),
                        )
                    ]
                ),
                False,
            ),
            "RandomForest": (
                Pipeline(
                    [
                        ("imputer", SimpleImputer(strategy="median", add_indicator=True)),
                        (
                            "classifier",
                            RandomForestClassifier(
                                n_estimators=180,
                                max_depth=12,
                                min_samples_split=10,
                                min_samples_leaf=4,
                                class_weight="balanced",
                                random_state=self.random_state,
                                n_jobs=-1,
                            ),
                        ),
                    ]
                ),
                False,
            ),
            "GradientBoosting": (
                Pipeline(
                    [
                        ("imputer", SimpleImputer(strategy="median", add_indicator=True)),
                        (
                            "classifier",
                            GradientBoostingClassifier(
                                n_estimators=150,
                                max_depth=4,
                                learning_rate=0.05,
                                subsample=0.8,
                                min_samples_split=10,
                                min_samples_leaf=15,
                                validation_fraction=0.1,
                                n_iter_no_change=15,
                                random_state=self.random_state,
                            ),
                        ),
                    ]
                ),
                True,
            ),
        }

        if XGB_AVAILABLE:
            pos_weight = float((y == 0).sum()) / max(float((y == 1).sum()), 1.0)
            candidates["XGBoost"] = (
                Pipeline(
                    [
                        (
                            "classifier",
                            XGBClassifier(
                                n_estimators=200,
                                max_depth=5,
                                learning_rate=0.05,
                                subsample=0.85,
                                colsample_bytree=0.85,
                                reg_lambda=1.0,
                                scale_pos_weight=pos_weight,
                                eval_metric="logloss",
                                random_state=self.random_state,
                                n_jobs=-1,
                            ),
                        )
                    ]
                ),
                False,
            )
        return candidates

    def _get_cv_splitter(self, groups: Optional[np.ndarray], n_splits: int = 5):
        if groups is not None:
            return StratifiedGroupKFold(n_splits=n_splits, shuffle=True, random_state=self.random_state)
        return StratifiedKFold(n_splits=n_splits, shuffle=True, random_state=self.random_state)

    @staticmethod
    def _fit_pipeline(pipeline: Pipeline, X_fit: np.ndarray, y_fit: np.ndarray, needs_sample_weight: bool):
        if needs_sample_weight:
            sw = compute_sample_weight("balanced", y_fit)
            pipeline.fit(X_fit, y_fit, classifier__sample_weight=sw)
        else:
            pipeline.fit(X_fit, y_fit)
        return pipeline

    def load_data(
        self,
        csv_path: Optional[str] = None,
        n_samples: int = 12000,
    ) -> Tuple[np.ndarray, np.ndarray, List[str]]:
        """
        Load an external CSV (supporting 11-feature or 21-feature schemas with missing labs
        preserved as NaN) or generate the upgraded synthetic clinical dataset.
        """
        df = None
        source = "synthetic_clinical_triage"
        if csv_path and os.path.exists(csv_path):
            candidate = pd.read_csv(csv_path)
            if all(col in candidate.columns for col in BASE_FEATURE_NAMES + ["is_emergency"]):
                df = candidate.copy()
                for lab_col in LAB_FEATURE_NAMES:
                    if lab_col not in df.columns:
                        df[lab_col] = np.nan
                source = csv_path
                logger.info(f"Loaded dataset from {csv_path} ({len(df)} rows)")

        if df is None:
            df = generate_synthetic_icu_dataset(n_samples=n_samples, random_state=self.random_state)
            logger.info(f"Generated realistic clinical triage dataset ({len(df)} rows)")

        self.feature_names = list(EXTENDED_FEATURE_NAMES)
        X = df[self.feature_names].astype(float).values
        y = df["is_emergency"].astype(int).values

        # Detect patient ID column for StratifiedGroupKFold
        self.groups = None
        for id_col in PATIENT_ID_CANDIDATES:
            if id_col in df.columns and df[id_col].notna().all():
                self.groups = df[id_col].astype(str).values
                logger.info(f"Detected patient grouping column '{id_col}' ({len(np.unique(self.groups))} unique patients)")
                break

        lab_missing_rates = {
            col: round(float(np.isnan(df[col].astype(float).values).mean()), 4)
            for col in LAB_FEATURE_NAMES
        }
        phenotype_counts = (
            df["phenotype"].value_counts().to_dict() if "phenotype" in df.columns else {}
        )
        self.dataset_summary = {
            "source": source,
            "total_samples": int(len(X)),
            "emergency_cases": int(y.sum()),
            "stable_cases": int((y == 0).sum()),
            "emergency_prevalence": round(float(y.mean()), 4),
            "num_features": len(self.feature_names),
            "uses_group_cv": self.groups is not None,
            "lab_missing_rates": lab_missing_rates,
            "phenotypes": {str(k): int(v) for k, v in phenotype_counts.items()},
        }
        return X, y, self.feature_names

    def _split_train_test(
        self,
        X: np.ndarray,
        y: np.ndarray,
        groups: Optional[np.ndarray],
    ) -> Tuple[np.ndarray, np.ndarray]:
        """Patient-grouped 80/20 split when groups exist, else stratified 80/20 split."""
        if groups is not None:
            splitter = StratifiedGroupKFold(n_splits=5, shuffle=True, random_state=self.random_state)
            train_idx, test_idx = next(splitter.split(X, y, groups))
            return train_idx, test_idx

        indices = np.arange(len(y))
        train_idx, test_idx = train_test_split(
            indices, test_size=0.2, random_state=self.random_state, stratify=y
        )
        return train_idx, test_idx

    def train_and_evaluate(self, X: np.ndarray, y: np.ndarray) -> str:
        """
        Full leak-free workflow:
        1. Outer 80/20 (group-)stratified split.
        2. 5-fold (group-)stratified CV across ALL candidate Pipelines (zero preprocessing leakage).
        3. Primary model selection by CV PR-AUC (average_precision_score).
        4. Probability calibration (CalibratedClassifierCV) + OOF PR-curve threshold tuning.
        5. Untouched holdout test evaluation + permutation feature importance.
        6. Final production refit on full dataset.
        """
        train_idx, test_idx = self._split_train_test(X, y, self.groups)
        X_train, y_train = X[train_idx], y[train_idx]
        X_test, y_test = X[test_idx], y[test_idx]
        g_train = self.groups[train_idx] if self.groups is not None else None

        candidates = self._build_candidates(y_train)
        cv = self._get_cv_splitter(g_train, n_splits=5)

        logger.info(
            f"Running leak-free 5-fold {'StratifiedGroupKFold' if g_train is not None else 'StratifiedKFold'} "
            f"across {len(candidates)} candidate pipelines..."
        )

        # 1. Leak-free CV across ALL candidate models
        for name, (pipe, needs_sw) in candidates.items():
            oof_proba = np.zeros(len(y_train), dtype=float)
            fold_pr_aucs: List[float] = []
            fold_roc_aucs: List[float] = []
            fold_log_losses: List[float] = []
            fold_briers: List[float] = []
            fold_f1s: List[float] = []
            fold_accs: List[float] = []

            for f_tr, f_va in cv.split(X_train, y_train, g_train):
                fold_model = clone(pipe)
                self._fit_pipeline(fold_model, X_train[f_tr], y_train[f_tr], needs_sw)
                va_proba = fold_model.predict_proba(X_train[f_va])[:, 1]
                oof_proba[f_va] = va_proba

                fold_pr_aucs.append(float(average_precision_score(y_train[f_va], va_proba)))
                fold_roc_aucs.append(float(roc_auc_score(y_train[f_va], va_proba)))
                fold_log_losses.append(float(log_loss(y_train[f_va], np.clip(va_proba, 1e-7, 1 - 1e-7), labels=[0, 1])))
                fold_briers.append(float(brier_score_loss(y_train[f_va], va_proba)))
                va_pred = (va_proba >= 0.5).astype(int)
                fold_f1s.append(float(f1_score(y_train[f_va], va_pred, zero_division=0)))
                fold_accs.append(float(accuracy_score(y_train[f_va], va_pred)))

            oof_metrics = compute_classification_metrics(y_train, oof_proba, threshold=0.5)
            self.cv_results[name] = {
                "cv_pr_auc_mean": float(np.mean(fold_pr_aucs)),
                "cv_pr_auc_std": float(np.std(fold_pr_aucs)),
                "cv_roc_auc_mean": float(np.mean(fold_roc_aucs)),
                "cv_roc_auc_std": float(np.std(fold_roc_aucs)),
                "cv_log_loss_mean": float(np.mean(fold_log_losses)),
                "cv_brier_mean": float(np.mean(fold_briers)),
                "cv_f1_mean": float(np.mean(fold_f1s)),
                "cv_f1_std": float(np.std(fold_f1s)),
                "cv_accuracy_mean": float(np.mean(fold_accs)),
                "cv_accuracy_std": float(np.std(fold_accs)),
                "oof_metrics": oof_metrics,
            }
            logger.info(
                f"CV {name:22s} | PR-AUC={self.cv_results[name]['cv_pr_auc_mean']:.4f}±{self.cv_results[name]['cv_pr_auc_std']:.4f} "
                f"| ROC-AUC={self.cv_results[name]['cv_roc_auc_mean']:.4f} "
                f"| LogLoss={self.cv_results[name]['cv_log_loss_mean']:.4f} "
                f"| Brier={self.cv_results[name]['cv_brier_mean']:.4f}"
            )

        # 2. Primary model selection strictly by CV PR-AUC (tie-break: lower log-loss, higher ROC-AUC)
        best_name = max(
            self.cv_results,
            key=lambda m: (
                round(self.cv_results[m]["cv_pr_auc_mean"], 5),
                -round(self.cv_results[m]["cv_log_loss_mean"], 5),
                self.cv_results[m]["cv_roc_auc_mean"],
            ),
        )
        self.best_model_name = best_name
        logger.info(f"Selected best model by CV PR-AUC: {best_name}")

        # 3. Probability calibration + OOF calibrated threshold optimization (strictly on train_val)
        pos_count = int(y_train.sum())
        self.calibration_method = "isotonic" if pos_count >= 500 else "sigmoid"
        best_pipe, best_needs_sw = candidates[best_name]

        oof_cal_proba = np.zeros(len(y_train), dtype=float)
        for f_tr, f_va in cv.split(X_train, y_train, g_train):
            inner_cv = 5 if int(y_train[f_tr].sum()) >= 50 else 3
            cal_fold = CalibratedClassifierCV(
                estimator=clone(best_pipe),
                method=self.calibration_method,
                cv=inner_cv,
            )
            if best_needs_sw:
                sw = compute_sample_weight("balanced", y_train[f_tr])
                cal_fold.fit(X_train[f_tr], y_train[f_tr], sample_weight=sw)
            else:
                cal_fold.fit(X_train[f_tr], y_train[f_tr])
            oof_cal_proba[f_va] = cal_fold.predict_proba(X_train[f_va])[:, 1]

        self.optimal_threshold, self.tier_thresholds = optimize_thresholds(
            y_train, oof_cal_proba, min_recall=self.min_recall
        )
        oof_cal_metrics = compute_classification_metrics(
            y_train, oof_cal_proba, threshold=self.optimal_threshold
        )
        logger.info(
            f"Calibrated OOF ({best_name}, {self.calibration_method}) | "
            f"opt_th={self.optimal_threshold:.4f}, tiers={self.tier_thresholds} | "
            f"PR-AUC={oof_cal_metrics['pr_auc']:.4f}, Prec={oof_cal_metrics['precision']:.4f}, "
            f"Rec={oof_cal_metrics['recall']:.4f}, LogLoss={oof_cal_metrics['log_loss']:.4f}, "
            f"Brier={oof_cal_metrics['brier_score']:.4f}"
        )

        # 4. Evaluate all candidates + calibrated winner on untouched 20% holdout test set
        for name, (pipe, needs_sw) in candidates.items():
            fitted = self._fit_pipeline(clone(pipe), X_train, y_train, needs_sw)
            test_proba = fitted.predict_proba(X_test)[:, 1]
            self.results[name] = compute_classification_metrics(y_test, test_proba, threshold=0.5)
            self.candidate_pipelines[name] = fitted

        cal_eval = CalibratedClassifierCV(
            estimator=clone(best_pipe),
            method=self.calibration_method,
            cv=5,
        )
        if best_needs_sw:
            cal_eval.fit(X_train, y_train, sample_weight=compute_sample_weight("balanced", y_train))
        else:
            cal_eval.fit(X_train, y_train)

        cal_test_proba = cal_eval.predict_proba(X_test)[:, 1]
        cal_test_metrics = compute_classification_metrics(
            y_test, cal_test_proba, threshold=self.optimal_threshold
        )
        self.results[f"{best_name}_calibrated"] = cal_test_metrics
        # Also overwrite primary entry with calibrated holdout metrics for clean reporting
        self.results[best_name] = cal_test_metrics

        logger.info(
            f"Holdout Test ({best_name} calibrated @ th={self.optimal_threshold:.4f}) | "
            f"PR-AUC={cal_test_metrics['pr_auc']:.4f} | ROC-AUC={cal_test_metrics['roc_auc']:.4f} | "
            f"Prec={cal_test_metrics['precision']:.4f} | Rec={cal_test_metrics['recall']:.4f} | "
            f"F1={cal_test_metrics['f1']:.4f} | LogLoss={cal_test_metrics['log_loss']:.4f} | "
            f"Brier={cal_test_metrics['brier_score']:.4f} | CM={cal_test_metrics['confusion_matrix']}"
        )

        # 5. Permutation feature importance on untouched holdout test set (using PR-AUC)
        self.analyze_importance(cal_eval, X_test, y_test)

        # Store top-level CV summary compatible with existing metadata consumers
        best_cv = self.cv_results[best_name]
        self.cv_metrics = {
            "cv_pr_auc_mean": best_cv["cv_pr_auc_mean"],
            "cv_pr_auc_std": best_cv["cv_pr_auc_std"],
            "cv_roc_auc_mean": best_cv["cv_roc_auc_mean"],
            "cv_roc_auc_std": best_cv["cv_roc_auc_std"],
            "cv_log_loss_mean": best_cv["cv_log_loss_mean"],
            "cv_brier_mean": best_cv["cv_brier_mean"],
            "cv_f1_mean": best_cv["cv_f1_mean"],
            "cv_f1_std": best_cv["cv_f1_std"],
            "cv_accuracy_mean": best_cv["cv_accuracy_mean"],
            "cv_accuracy_std": best_cv["cv_accuracy_std"],
            "oof_calibrated_metrics": {
                k: v for k, v in oof_cal_metrics.items() if k != "classification_report_text"
            },
            "all_candidates": {
                m: {k: v for k, v in vals.items() if k != "oof_metrics"}
                for m, vals in self.cv_results.items()
            },
        }

        # 6. Refit final production models on full (X, y)
        full_candidates = self._build_candidates(y)
        for name, (pipe, needs_sw) in full_candidates.items():
            if name == best_name:
                final_cal = CalibratedClassifierCV(
                    estimator=clone(pipe),
                    method=self.calibration_method,
                    cv=5,
                )
                if needs_sw:
                    final_cal.fit(X, y, sample_weight=compute_sample_weight("balanced", y))
                else:
                    final_cal.fit(X, y)
                self.calibrated_model = final_cal
                self.models[name] = final_cal
            else:
                self.models[name] = self._fit_pipeline(clone(pipe), X, y, needs_sw)

        return best_name

    def analyze_importance(self, estimator: Any, X_eval: np.ndarray, y_eval: np.ndarray) -> pd.DataFrame:
        """Compute permutation feature importances (PR-AUC drop) on held-out data."""
        perm = permutation_importance(
            estimator,
            X_eval,
            y_eval,
            scoring="average_precision",
            n_repeats=5,
            random_state=self.random_state,
            n_jobs=-1,
        )
        raw_imp = np.maximum(perm.importances_mean, 0.0)
        total = float(raw_imp.sum())
        norm_imp = raw_imp / total if total > 0 else raw_imp

        importance_df = pd.DataFrame(
            {"feature": self.feature_names, "importance": norm_imp}
        ).sort_values("importance", ascending=False)

        self.feature_importances = {
            row["feature"]: round(float(row["importance"]), 6)
            for _, row in importance_df.iterrows()
        }
        return importance_df

    def save_model(self, path: Optional[str] = None):
        """Persist calibrated model pipeline, thresholds, metrics, and metadata."""
        if path is None:
            path = os.path.join(AI_ROOT, "models", "emergency_model.pkl")
        os.makedirs(os.path.dirname(path) or ".", exist_ok=True)

        # Strip verbose text fields from stored dicts if needed
        clean_results = {
            name: {k: v for k, v in metrics.items() if k != "classification_report_text"}
            for name, metrics in self.results.items()
        }

        bundle = {
            "models": self.models,
            "scaler": None,  # Preprocessing lives strictly inside each sklearn Pipeline
            "results": clean_results,
            "best_model": self.best_model_name,
            "feature_names": self.feature_names,
            "feature_importances": self.feature_importances,
            "cv_metrics": self.cv_metrics,
            "dataset_summary": self.dataset_summary,
            "optimal_threshold": self.optimal_threshold,
            "tier_thresholds": self.tier_thresholds,
            "calibration_method": self.calibration_method,
            "native_nan_support": True,
        }
        joblib.dump(bundle, path)
        logger.info(f"Saved calibrated model bundle to {path}")

        metrics_json_path = os.path.join(os.path.dirname(path) or ".", "training_metrics.json")
        metrics_payload = {
            "best_model": self.best_model_name,
            "calibration_method": self.calibration_method,
            "optimal_threshold": self.optimal_threshold,
            "tier_thresholds": self.tier_thresholds,
            "dataset_summary": self.dataset_summary,
            "cv_metrics": self.cv_metrics,
            "holdout_results": clean_results,
            "feature_importances": self.feature_importances,
        }
        with open(metrics_json_path, "w") as f:
            json.dump(metrics_payload, f, indent=2)
        logger.info(f"Saved metrics JSON artifact to {metrics_json_path}")

    def generate_report(self):
        """Write human-readable training report alongside model artifacts."""
        best = self.best_model_name
        best_res = self.results[best]
        cm = best_res["confusion_matrix"]
        lines = [
            "================================================================================",
            "                    EMERGENCY PREDICTION MODEL - TRAINING REPORT",
            "================================================================================",
            f"Data Source: {self.dataset_summary.get('source')}",
            f"Total Samples: {self.dataset_summary.get('total_samples', 0)}",
            f"Emergency Cases: {self.dataset_summary.get('emergency_cases', 0)} "
            f"({self.dataset_summary.get('emergency_prevalence', 0) * 100:.1f}%)",
            f"Stable Cases: {self.dataset_summary.get('stable_cases', 0)}",
            f"Group-Stratified CV: {self.dataset_summary.get('uses_group_cv', False)}",
            f"Features ({len(self.feature_names)}): {', '.join(self.feature_names)}",
            "",
            f"Best Model (by CV PR-AUC): {best} (calibrated via {self.calibration_method})",
            f"Optimized Operating Threshold (Recall >= {self.min_recall:.2f}): {self.optimal_threshold:.4f}",
            f"Calibrated Tier Thresholds: {self.tier_thresholds}",
            "",
            "5-Fold Leak-Free CV Comparison:",
        ]
        for cand_name, cand_cv in self.cv_results.items():
            lines.append(
                f"  - {cand_name:22s}: PR-AUC={cand_cv['cv_pr_auc_mean']:.4f}±{cand_cv['cv_pr_auc_std']:.4f}, "
                f"ROC-AUC={cand_cv['cv_roc_auc_mean']:.4f}, "
                f"LogLoss={cand_cv['cv_log_loss_mean']:.4f}, "
                f"Brier={cand_cv['cv_brier_mean']:.4f}"
            )

        lines.extend(
            [
                "",
                f"Untouched Holdout Test Metrics ({best} calibrated @ th={self.optimal_threshold:.4f}):",
                f"  - PR-AUC:      {best_res['pr_auc']:.4f}",
                f"  - ROC-AUC:     {best_res['roc_auc']:.4f}",
                f"  - Precision:   {best_res['precision']:.4f}",
                f"  - Recall:      {best_res['recall']:.4f}",
                f"  - F1:          {best_res['f1']:.4f}",
                f"  - Log-Loss:    {best_res['log_loss']:.4f}",
                f"  - Brier Score: {best_res['brier_score']:.4f}",
                f"  - Confusion Matrix: TN={cm['TN']}, FP={cm['FP']}, FN={cm['FN']}, TP={cm['TP']}",
                "",
                "Classification Report (Holdout):",
                best_res.get("classification_report_text", ""),
                "Top Feature Importances (Holdout Permutation PR-AUC):",
            ]
        )
        for feat, score in list(self.feature_importances.items())[:12]:
            lines.append(f"  - {feat}: {score:.4f}")

        report = "\n".join(lines) + "\n"
        models_dir = os.path.join(AI_ROOT, "models")
        os.makedirs(models_dir, exist_ok=True)
        with open(os.path.join(models_dir, "training_report.txt"), "w") as f:
            f.write(report)
        print(report)


def main():
    csv_arg = sys.argv[1] if len(sys.argv) > 1 else None
    trainer = EmergencyModelTrainer(min_recall=0.85, random_state=42)
    X, y, _ = trainer.load_data(csv_path=csv_arg)
    trainer.train_and_evaluate(X, y)
    trainer.save_model()
    trainer.generate_report()


if __name__ == "__main__":
    main()
