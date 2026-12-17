"""
Train Emergency Predictor with balanced synthetic ICU phenotypes (vitals + lab markers).
Covers respiratory failure/hypoxia, sepsis/leukocytosis, acute hepatic/renal injury,
hypertensive crisis, diabetic emergency, and stable outpatient controls.
"""

import logging
import os
import sys
import warnings
from typing import Dict, List, Tuple

import joblib
import numpy as np
import pandas as pd
from sklearn.ensemble import GradientBoostingClassifier, RandomForestClassifier
from sklearn.inspection import permutation_importance
from sklearn.metrics import accuracy_score, f1_score, precision_score, recall_score, roc_auc_score
from sklearn.model_selection import StratifiedKFold, cross_val_score, train_test_split
from sklearn.preprocessing import StandardScaler

warnings.filterwarnings("ignore")

# Ensure package imports work when executed directly from ai/ or ai/health_ai_module/predictive_analytics/
CURRENT_DIR = os.path.dirname(os.path.abspath(__file__))
AI_ROOT = os.path.abspath(os.path.join(CURRENT_DIR, "..", ".."))
if AI_ROOT not in sys.path:
    sys.path.insert(0, AI_ROOT)

from health_ai_module.predictive_analytics.emergency_predictor import EXTENDED_FEATURE_NAMES

try:
    from xgboost import XGBClassifier

    XGB_AVAILABLE = True
except Exception:
    XGB_AVAILABLE = False

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)


def generate_synthetic_icu_dataset(n_samples: int = 6000, random_state: int = 42) -> pd.DataFrame:
    """
    Generate a balanced synthetic clinical dataset covering stable controls and
    5 realistic emergency ICU phenotypes with vitals + key lab markers.
    """
    rng = np.random.default_rng(random_state)

    n_stable = n_samples // 2
    n_emerg_total = n_samples - n_stable
    phenotypes = [
        "respiratory_failure",
        "sepsis_leukocytosis",
        "hepatic_renal_injury",
        "hypertensive_crisis",
        "diabetic_emergency",
    ]
    per_phenotype = n_emerg_total // len(phenotypes)
    counts = [per_phenotype] * len(phenotypes)
    counts[0] += n_emerg_total - sum(counts)

    def _base_normal(k: int) -> Dict[str, np.ndarray]:
        return {
            "age": rng.uniform(18, 82, k),
            "weight_kg": rng.normal(70, 14, k).clip(42, 130),
            "heart_rate": rng.normal(76, 11, k).clip(55, 105),
            "blood_pressure_systolic": rng.normal(122, 13, k).clip(98, 152),
            "blood_pressure_diastolic": rng.normal(78, 9, k).clip(60, 96),
            "oxygen_saturation": rng.normal(98.0, 1.0, k).clip(95.0, 100.0),
            "temperature": rng.normal(36.9, 0.4, k).clip(36.0, 38.0),
            "respiration_rate": rng.normal(16, 2.2, k).clip(12, 20),
            "pain_level": rng.integers(0, 4, k).astype(float),
            "consciousness_score": rng.choice([9.0, 10.0], size=k, p=[0.1, 0.9]),
            "num_conditions": rng.integers(0, 3, k).astype(float),
            "blood_sugar": rng.normal(105, 18, k).clip(72, 165),
            "wbc": rng.normal(7400, 1600, k).clip(4200, 10900),
            "hemoglobin": rng.normal(13.6, 1.3, k).clip(10.8, 16.8),
            "platelets": rng.normal(245000, 55000, k).clip(150000, 410000),
            "creatinine": rng.normal(0.9, 0.2, k).clip(0.5, 1.35),
            "potassium": rng.normal(4.2, 0.35, k).clip(3.5, 5.0),
            "alt": rng.normal(28, 10, k).clip(10, 55),
            "ph": rng.normal(7.40, 0.025, k).clip(7.35, 7.45),
            "pco2": rng.normal(40, 3.0, k).clip(34, 45),
            "lactate": rng.normal(1.1, 0.35, k).clip(0.5, 1.9),
        }

    frames: List[pd.DataFrame] = []

    # 1. Stable / Routine controls (include some mild borderline benign variations for calibration)
    stable = _base_normal(n_stable)
    mild_idx = rng.choice(n_stable, size=n_stable // 6, replace=False)
    stable["temperature"][mild_idx] = rng.uniform(37.6, 38.4, len(mild_idx))
    stable["blood_pressure_systolic"][mild_idx] = rng.uniform(135, 158, len(mild_idx))
    stable["blood_sugar"][mild_idx] = rng.uniform(140, 195, len(mild_idx))
    stable["is_emergency"] = np.zeros(n_stable, dtype=int)
    stable["phenotype"] = np.array(["stable"] * n_stable)
    frames.append(pd.DataFrame(stable))

    # 2. Emergency Phenotypes
    for pheno, k in zip(phenotypes, counts):
        d = _base_normal(k)
        d["age"] = rng.uniform(25, 88, k)
        d["num_conditions"] = rng.integers(1, 5, k).astype(float)

        if pheno == "respiratory_failure":
            d["oxygen_saturation"] = rng.uniform(62, 89.5, k)
            d["respiration_rate"] = rng.uniform(24, 38, k)
            d["heart_rate"] = rng.uniform(102, 142, k)
            d["pco2"] = rng.uniform(48, 78, k)
            d["ph"] = rng.uniform(7.14, 7.33, k)
            d["lactate"] = rng.uniform(1.6, 4.5, k)
            d["consciousness_score"] = rng.choice([5.0, 7.0, 8.0, 9.0], size=k, p=[0.25, 0.35, 0.25, 0.15])
        elif pheno == "sepsis_leukocytosis":
            high_temp = rng.random(k) > 0.2
            d["temperature"] = np.where(high_temp, rng.uniform(38.8, 40.8, k), rng.uniform(34.2, 35.6, k))
            d["heart_rate"] = rng.uniform(112, 152, k)
            d["blood_pressure_systolic"] = rng.uniform(68, 94, k)
            d["blood_pressure_diastolic"] = rng.uniform(40, 62, k)
            d["respiration_rate"] = rng.uniform(22, 34, k)
            d["wbc"] = np.where(rng.random(k) > 0.15, rng.uniform(14500, 32000, k), rng.uniform(1200, 3200, k))
            d["lactate"] = rng.uniform(2.3, 7.8, k)
            d["platelets"] = rng.uniform(35000, 135000, k)
            d["oxygen_saturation"] = rng.uniform(86, 95, k)
        elif pheno == "hepatic_renal_injury":
            d["creatinine"] = rng.uniform(2.5, 8.8, k)
            d["potassium"] = rng.uniform(5.6, 7.5, k)
            d["alt"] = rng.uniform(210, 1550, k)
            d["ph"] = rng.uniform(7.18, 7.33, k)
            d["hemoglobin"] = rng.uniform(6.2, 10.5, k)
            d["platelets"] = rng.uniform(40000, 140000, k)
            d["heart_rate"] = rng.uniform(95, 136, k)
            d["blood_pressure_systolic"] = rng.uniform(84, 165, k)
        elif pheno == "hypertensive_crisis":
            d["blood_pressure_systolic"] = rng.uniform(182, 238, k)
            d["blood_pressure_diastolic"] = rng.uniform(112, 146, k)
            d["heart_rate"] = np.where(rng.random(k) > 0.25, rng.uniform(108, 148, k), rng.uniform(34, 46, k))
            d["pain_level"] = rng.integers(6, 11, k).astype(float)
            d["respiration_rate"] = rng.uniform(20, 30, k)
            d["oxygen_saturation"] = rng.uniform(89, 97, k)
        elif pheno == "diabetic_emergency":
            dka = rng.random(k) > 0.25
            d["blood_sugar"] = np.where(dka, rng.uniform(320, 640, k), rng.uniform(32, 56, k))
            d["ph"] = np.where(dka, rng.uniform(7.04, 7.28, k), rng.uniform(7.32, 7.42, k))
            d["respiration_rate"] = np.where(dka, rng.uniform(24, 36, k), rng.uniform(16, 24, k))
            d["heart_rate"] = rng.uniform(108, 145, k)
            d["potassium"] = np.where(dka, rng.uniform(5.2, 6.8, k), rng.uniform(3.2, 4.6, k))
            d["lactate"] = rng.uniform(2.0, 5.8, k)
            d["consciousness_score"] = rng.choice([4.0, 6.0, 7.0, 8.0], size=k, p=[0.3, 0.35, 0.2, 0.15])

        d["is_emergency"] = np.ones(k, dtype=int)
        d["phenotype"] = np.array([pheno] * k)
        frames.append(pd.DataFrame(d))

    df = pd.concat(frames, ignore_index=True)
    return df.sample(frac=1.0, random_state=random_state).reset_index(drop=True)


class EmergencyModelTrainer:
    """Train, cross-validate, and persist hybrid emergency prediction models."""

    def __init__(self):
        self.scaler = StandardScaler()
        self.models: Dict = {}
        self.results: Dict[str, Dict[str, float]] = {}
        self.feature_names: List[str] = list(EXTENDED_FEATURE_NAMES)
        self.feature_importances: Dict[str, float] = {}
        self.cv_metrics: Dict[str, float] = {}
        self.dataset_summary: Dict = {}

    def load_data(self, csv_path: str = None, n_samples: int = 6000) -> Tuple[np.ndarray, np.ndarray, List[str]]:
        """Generate balanced synthetic ICU phenotype dataset (or load CSV if all extended columns exist)."""
        df = None
        if csv_path and os.path.exists(csv_path):
            candidate = pd.read_csv(csv_path)
            if all(col in candidate.columns for col in EXTENDED_FEATURE_NAMES + ["is_emergency"]):
                df = candidate
                logger.info(f"Loaded dataset from {csv_path} ({len(df)} rows)")

        if df is None:
            df = generate_synthetic_icu_dataset(n_samples=n_samples, random_state=42)
            logger.info(f"Generated balanced synthetic ICU phenotype dataset ({len(df)} rows)")

        self.feature_names = list(EXTENDED_FEATURE_NAMES)
        X = df[self.feature_names].values
        y = df["is_emergency"].values

        phenotype_counts = (
            df["phenotype"].value_counts().to_dict() if "phenotype" in df.columns else {}
        )
        self.dataset_summary = {
            "total_samples": int(len(X)),
            "emergency_cases": int(y.sum()),
            "stable_cases": int((y == 0).sum()),
            "num_features": len(self.feature_names),
            "phenotypes": {str(k): int(v) for k, v in phenotype_counts.items()},
        }
        return X, y, self.feature_names

    def train_models(self, X: np.ndarray, y: np.ndarray) -> str:
        """Train and evaluate candidate models with stratified split."""
        X_train, X_test, y_train, y_test = train_test_split(
            X, y, test_size=0.2, random_state=42, stratify=y
        )

        X_train_scaled = self.scaler.fit_transform(X_train)
        X_test_scaled = self.scaler.transform(X_test)

        candidates = {
            "RandomForest": RandomForestClassifier(
                n_estimators=180,
                max_depth=14,
                min_samples_split=5,
                min_samples_leaf=2,
                class_weight="balanced",
                random_state=42,
                n_jobs=-1,
            ),
            "GradientBoosting": GradientBoostingClassifier(
                n_estimators=150,
                max_depth=5,
                learning_rate=0.08,
                min_samples_split=5,
                random_state=42,
            ),
        }

        if XGB_AVAILABLE:
            pos_weight = (y == 0).sum() / max((y == 1).sum(), 1)
            candidates["XGBoost"] = XGBClassifier(
                n_estimators=150,
                max_depth=5,
                learning_rate=0.08,
                subsample=0.85,
                colsample_bytree=0.85,
                scale_pos_weight=pos_weight,
                random_state=42,
                n_jobs=-1,
            )

        for name, model in candidates.items():
            model.fit(X_train_scaled, y_train)
            y_pred = model.predict(X_test_scaled)
            y_proba = model.predict_proba(X_test_scaled)[:, 1]
            self.models[name] = model
            self.results[name] = {
                "accuracy": float(accuracy_score(y_test, y_pred)),
                "precision": float(precision_score(y_test, y_pred)),
                "recall": float(recall_score(y_test, y_pred)),
                "f1": float(f1_score(y_test, y_pred)),
                "roc_auc": float(roc_auc_score(y_test, y_proba)),
            }
            logger.info(
                f"{name}: acc={self.results[name]['accuracy']:.4f}, "
                f"f1={self.results[name]['f1']:.4f}, auc={self.results[name]['roc_auc']:.4f}"
            )

        best_name = max(self.results, key=lambda m: (self.results[m]["f1"], self.results[m]["roc_auc"]))
        return best_name

    def cross_validate(self, X: np.ndarray, y: np.ndarray, model_name: str) -> Tuple[float, float]:
        """Run 5-fold stratified cross-validation and refit scaler/best model on full dataset."""
        cv = StratifiedKFold(n_splits=5, shuffle=True, random_state=42)
        X_scaled = self.scaler.fit_transform(X)
        model = self.models[model_name]

        cv_accuracy = cross_val_score(model, X_scaled, y, cv=cv, scoring="accuracy")
        cv_f1 = cross_val_score(model, X_scaled, y, cv=cv, scoring="f1")
        cv_auc = cross_val_score(model, X_scaled, y, cv=cv, scoring="roc_auc")

        # Refit best model on full scaled dataset after CV evaluation
        model.fit(X_scaled, y)

        self.cv_metrics = {
            "cv_accuracy_mean": float(cv_accuracy.mean()),
            "cv_accuracy_std": float(cv_accuracy.std()),
            "cv_f1_mean": float(cv_f1.mean()),
            "cv_f1_std": float(cv_f1.std()),
            "cv_roc_auc_mean": float(cv_auc.mean()),
        }
        logger.info(
            f"5-fold CV ({model_name}): acc={self.cv_metrics['cv_accuracy_mean']:.4f} ± {self.cv_metrics['cv_accuracy_std']:.4f}, "
            f"f1={self.cv_metrics['cv_f1_mean']:.4f}"
        )
        return self.cv_metrics["cv_accuracy_mean"], self.cv_metrics["cv_f1_mean"]

    def analyze_importance(self, X_scaled: np.ndarray, y: np.ndarray, model_name: str) -> pd.DataFrame:
        """Compute and persist feature importances for explainability."""
        model = self.models[model_name]
        if hasattr(model, "feature_importances_"):
            importance = model.feature_importances_
        else:
            importance = permutation_importance(
                model, X_scaled, y, n_repeats=5, random_state=42
            ).importances_mean

        importance_df = pd.DataFrame(
            {"feature": self.feature_names, "importance": importance}
        ).sort_values("importance", ascending=False)

        self.feature_importances = {
            row["feature"]: round(float(row["importance"]), 6)
            for _, row in importance_df.iterrows()
        }
        return importance_df

    def save_model(self, path: str = None):
        """Persist models, scaler, feature names, CV metrics, and feature importances."""
        if path is None:
            path = os.path.join(AI_ROOT, "models", "emergency_model.pkl")
        os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
        best_model = max(self.results, key=lambda m: (self.results[m]["f1"], self.results[m]["roc_auc"]))

        joblib.dump(
            {
                "models": self.models,
                "scaler": self.scaler,
                "results": self.results,
                "best_model": best_model,
                "feature_names": self.feature_names,
                "feature_importances": self.feature_importances,
                "cv_metrics": self.cv_metrics,
                "dataset_summary": self.dataset_summary,
            },
            path,
        )
        logger.info(f"Saved model bundle to {path}")

    def generate_report(self):
        """Write training report alongside model artifacts."""
        best = max(self.results, key=lambda m: (self.results[m]["f1"], self.results[m]["roc_auc"]))
        lines = [
            "================================================================================",
            "                    EMERGENCY PREDICTION MODEL - TRAINING REPORT",
            "================================================================================",
            f"Total Samples: {self.dataset_summary.get('total_samples', 0)}",
            f"Emergency Cases: {self.dataset_summary.get('emergency_cases', 0)}",
            f"Stable Cases: {self.dataset_summary.get('stable_cases', 0)}",
            f"Features ({len(self.feature_names)}): {', '.join(self.feature_names)}",
            f"Best Model: {best} (F1={self.results[best]['f1']:.4f}, CV-F1={self.cv_metrics.get('cv_f1_mean', 0):.4f})",
            "",
            "Top Feature Importances:",
        ]
        for feat, score in list(self.feature_importances.items())[:10]:
            lines.append(f"  - {feat}: {score:.4f}")

        report = "\n".join(lines) + "\n"
        models_dir = os.path.join(AI_ROOT, "models")
        os.makedirs(models_dir, exist_ok=True)
        with open(os.path.join(models_dir, "training_report.txt"), "w") as f:
            f.write(report)
        print(report)


def main():
    trainer = EmergencyModelTrainer()
    X, y, _ = trainer.load_data()
    best_model = trainer.train_models(X, y)
    trainer.cross_validate(X, y, best_model)
    trainer.analyze_importance(trainer.scaler.transform(X), y, best_model)
    trainer.save_model()
    trainer.generate_report()


if __name__ == "__main__":
    main()
