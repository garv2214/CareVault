"""
Emergency Predictor - Hybrid NEWS2 + Calibrated ML emergency triage predictor
with separated hard clinical guardrails and native missing-lab handling.
"""

import logging
import os
from typing import Any, Dict, List, Optional, Tuple

import joblib
import numpy as np

logger = logging.getLogger(__name__)

BASE_FEATURE_NAMES: List[str] = [
    "age",
    "weight_kg",
    "heart_rate",
    "blood_pressure_systolic",
    "blood_pressure_diastolic",
    "oxygen_saturation",
    "temperature",
    "respiration_rate",
    "pain_level",
    "consciousness_score",
    "num_conditions",
]

# Retained for backward compatibility with legacy StandardScaler bundles only.
# Modern HistGradientBoosting pipelines receive np.nan directly for missing labs.
LAB_FEATURE_DEFAULTS: Dict[str, float] = {
    "blood_sugar": 100.0,
    "wbc": 7500.0,
    "hemoglobin": 13.5,
    "platelets": 240000.0,
    "creatinine": 0.9,
    "potassium": 4.2,
    "alt": 28.0,
    "ph": 7.40,
    "pco2": 40.0,
    "lactate": 1.1,
}

LAB_FEATURE_NAMES: List[str] = list(LAB_FEATURE_DEFAULTS.keys())
EXTENDED_FEATURE_NAMES: List[str] = BASE_FEATURE_NAMES + LAB_FEATURE_NAMES

DEFAULT_TIER_THRESHOLDS: Dict[str, float] = {
    "moderate": 0.4,
    "high": 0.6,
    "critical": 0.8,
}

RISK_LEVEL_RANK: Dict[str, int] = {
    "LOW": 0,
    "MODERATE": 1,
    "HIGH": 2,
    "CRITICAL": 3,
}


def _to_float(value) -> Optional[float]:
    if value is None or value == "":
        return None
    try:
        if isinstance(value, str):
            cleaned = value.replace(",", "").strip()
            if not cleaned:
                return None
            val = float(cleaned)
        else:
            val = float(value)
        if np.isnan(val) or np.isinf(val):
            return None
        return val
    except (TypeError, ValueError):
        return None


def temp_to_celsius(temp: Optional[float]) -> Optional[float]:
    """Convert Fahrenheit temperatures (> 45) to Celsius; leave Celsius unchanged."""
    val = _to_float(temp)
    if val is None:
        return None
    if val > 45.0:
        return (val - 32.0) * 5.0 / 9.0
    return val


def extract_bp(health_data: Dict) -> Tuple[Optional[float], Optional[float]]:
    """Extract systolic and diastolic BP from numeric keys or 'sys/dia' strings."""
    bp_str = health_data.get("blood_pressure") or health_data.get("bloodPressure")
    parsed_sys, parsed_dia = None, None
    if isinstance(bp_str, str) and "/" in bp_str:
        parts = bp_str.split("/")
        parsed_sys = _to_float(parts[0])
        parsed_dia = _to_float(parts[1]) if len(parts) > 1 else None

    systolic = _to_float(
        health_data.get("blood_pressure_systolic")
        if health_data.get("blood_pressure_systolic") is not None
        else (
            health_data.get("systolic_bp")
            if health_data.get("systolic_bp") is not None
            else health_data.get("systolicBp")
        )
    )
    diastolic = _to_float(
        health_data.get("blood_pressure_diastolic")
        if health_data.get("blood_pressure_diastolic") is not None
        else (
            health_data.get("diastolic_bp")
            if health_data.get("diastolic_bp") is not None
            else health_data.get("diastolicBp")
        )
    )
    return (
        systolic if systolic is not None else parsed_sys,
        diastolic if diastolic is not None else parsed_dia,
    )


def extract_spo2(health_data: Dict) -> Optional[float]:
    """Read raw SpO2 / oxygen saturation without clamping."""
    val = health_data.get("spo2")
    if val is None or val == "":
        val = health_data.get("oxygen_saturation")
    if val is None or val == "":
        val = health_data.get("oxygenSaturation")
    return _to_float(val)


def extract_labs(health_data: Dict) -> Dict[str, Optional[float]]:
    """Extract numeric lab markers from nested labMetrics or top-level keys."""
    labs = health_data.get("labMetrics") or health_data.get("lab_metrics") or {}
    if not isinstance(labs, dict):
        labs = {}

    def _pick(*keys):
        for k in keys:
            v = _to_float(labs.get(k))
            if v is not None:
                return v
            v = _to_float(health_data.get(k))
            if v is not None:
                return v
        return None

    return {
        "blood_sugar": _pick("blood_sugar", "bloodSugar"),
        "wbc": _pick("wbc", "tlc"),
        "hemoglobin": _pick("hemoglobin", "hb"),
        "platelets": _pick("platelets", "plateletCount"),
        "creatinine": _pick("creatinine"),
        "urea": _pick("urea"),
        "sodium": _pick("sodium"),
        "potassium": _pick("potassium"),
        "bilirubinTotal": _pick("bilirubinTotal", "bilirubin_total"),
        "alt": _pick("alt", "sgpt"),
        "ast": _pick("ast", "sgot"),
        "albumin": _pick("albumin"),
        "ph": _pick("ph"),
        "pco2": _pick("pco2"),
        "po2": _pick("po2"),
        "hco3": _pick("hco3"),
        "lactate": _pick("lactate"),
    }


class EmergencyPredictor:
    """Production-ready hybrid NEWS2 + calibrated ML emergency predictor."""

    def __init__(self, model_path: Optional[str] = None):
        """Initialize with optional pre-trained model."""
        self.model_path = model_path or "models/emergency_model.pkl"
        self.is_trained = False
        self.models: Dict[str, Any] = {}
        self.scaler = None
        self.results: Dict[str, Any] = {}
        self.best_model_name: Optional[str] = None
        self.feature_names: List[str] = list(BASE_FEATURE_NAMES)
        self.feature_importances: Dict[str, float] = {}
        self.cv_metrics: Dict[str, Any] = {}
        self.optimal_threshold: float = 0.5
        self.tier_thresholds: Dict[str, float] = dict(DEFAULT_TIER_THRESHOLDS)
        self.calibration_method: Optional[str] = None
        self.native_nan_support: bool = True

        if model_path and os.path.exists(model_path):
            self.load_model(model_path)
            logger.info(f"✅ Loaded pre-trained model from {model_path}")
        else:
            logger.warning("⚠️  No pre-trained model found. Using rule-based fallback.")

    @staticmethod
    def compute_news2(health_data: Dict) -> Tuple[int, Dict[str, int]]:
        """
        Compute a standardized NEWS2-inspired aggregate physiological score.
        Returns (total_score, per_parameter_scores).
        """
        breakdown: Dict[str, int] = {}

        spo2 = extract_spo2(health_data)
        if spo2 is not None:
            if spo2 <= 91:
                breakdown["spo2"] = 3
            elif spo2 <= 93:
                breakdown["spo2"] = 2
            elif spo2 <= 95:
                breakdown["spo2"] = 1
            else:
                breakdown["spo2"] = 0

        systolic, _ = extract_bp(health_data)
        if systolic is not None:
            if systolic <= 90 or systolic >= 220:
                breakdown["systolic_bp"] = 3
            elif systolic <= 100:
                breakdown["systolic_bp"] = 2
            elif systolic <= 110:
                breakdown["systolic_bp"] = 1
            else:
                breakdown["systolic_bp"] = 0

        hr = _to_float(
            health_data.get("heart_rate")
            if health_data.get("heart_rate") is not None
            else health_data.get("heartRate")
        )
        if hr is not None:
            if hr <= 40 or hr >= 131:
                breakdown["heart_rate"] = 3
            elif hr >= 111:
                breakdown["heart_rate"] = 2
            elif hr <= 50 or hr >= 91:
                breakdown["heart_rate"] = 1
            else:
                breakdown["heart_rate"] = 0

        temp_c = temp_to_celsius(health_data.get("temperature"))
        if temp_c is not None:
            if temp_c <= 35.0:
                breakdown["temperature"] = 3
            elif temp_c >= 39.1:
                breakdown["temperature"] = 2
            elif temp_c <= 36.0 or temp_c >= 38.1:
                breakdown["temperature"] = 1
            else:
                breakdown["temperature"] = 0

        rr = _to_float(
            health_data.get("respiration_rate")
            if health_data.get("respiration_rate") is not None
            else health_data.get("respirationRate")
        )
        if rr is not None:
            if rr <= 8 or rr >= 25:
                breakdown["respiration_rate"] = 3
            elif rr >= 21:
                breakdown["respiration_rate"] = 2
            elif rr <= 11:
                breakdown["respiration_rate"] = 1
            else:
                breakdown["respiration_rate"] = 0

        level = health_data.get("consciousness_level") or health_data.get("consciousnessLevel")
        c_score = _to_float(
            health_data.get("consciousness_score")
            if health_data.get("consciousness_score") is not None
            else health_data.get("consciousnessScore")
        )
        if isinstance(level, str) and level.strip():
            norm_level = level.strip().upper()
            breakdown["consciousness"] = 0 if norm_level in ("A", "ALERT") else 3
        elif c_score is not None:
            # On a 0-10 consciousness scale, < 6.0 reflects genuine acute mental-status alteration (ACVPU != A)
            breakdown["consciousness"] = 3 if c_score < 6.0 else 0

        return int(sum(breakdown.values())), breakdown

    def preprocess_data(self, health_data: Dict) -> np.ndarray:
        """
        Extract feature vector matching the loaded model.
        When using a modern sklearn Pipeline (scaler is None), np.nan values for missing labs
        are passed directly to HistGradientBoostingClassifier without default imputation.
        """
        features = self._extract_features(health_data)
        features_array = np.array(features, dtype=float).reshape(1, -1)
        if self.scaler is not None:
            return self.scaler.transform(features_array)
        return features_array

    def _extract_features(self, health_data: Dict) -> List[float]:
        """Extract ordered features matching self.feature_names (missing labs -> np.nan)."""
        systolic, diastolic = extract_bp(health_data)
        systolic = systolic if systolic is not None else 120.0
        diastolic = diastolic if diastolic is not None else 80.0

        oxygen = extract_spo2(health_data)
        if oxygen is None:
            oxygen = 98.0

        temp_c = temp_to_celsius(health_data.get("temperature"))
        if temp_c is None:
            temp_c = 37.0

        hr = _to_float(
            health_data.get("heart_rate")
            if health_data.get("heart_rate") is not None
            else health_data.get("heartRate")
        )
        rr = _to_float(
            health_data.get("respiration_rate")
            if health_data.get("respiration_rate") is not None
            else health_data.get("respirationRate")
        )
        labs = extract_labs(health_data)

        age_val = _to_float(health_data.get("age"))
        weight_val = _to_float(health_data.get("weight_kg"))
        pain_val = _to_float(health_data.get("pain_level"))
        c_val = _to_float(
            health_data.get("consciousness_score")
            if health_data.get("consciousness_score") is not None
            else health_data.get("consciousnessScore")
        )
        cond_val = _to_float(health_data.get("num_conditions"))

        values: Dict[str, float] = {
            "age": age_val if age_val is not None else 40.0,
            "weight_kg": weight_val if weight_val is not None else 70.0,
            "heart_rate": hr if hr is not None else 80.0,
            "blood_pressure_systolic": systolic,
            "blood_pressure_diastolic": diastolic,
            "oxygen_saturation": oxygen,
            "temperature": temp_c,
            "respiration_rate": rr if rr is not None else 16.0,
            "pain_level": pain_val if pain_val is not None else 0.0,
            "consciousness_score": c_val if c_val is not None else 10.0,
            "num_conditions": cond_val if cond_val is not None else 0.0,
        }

        use_nan_for_missing_labs = self.native_nan_support and (self.scaler is None)
        for lab_key, default_val in LAB_FEATURE_DEFAULTS.items():
            lab_val = labs.get(lab_key)
            if lab_val is not None:
                values[lab_key] = lab_val
            else:
                values[lab_key] = float(np.nan) if use_nan_for_missing_labs else default_val

        return [float(values.get(name, np.nan if use_nan_for_missing_labs else 0.0)) for name in self.feature_names]

    @staticmethod
    def evaluate_clinical_guardrails(health_data: Dict) -> Dict[str, Any]:
        """
        Evaluate hard life-threatening clinical red flags separately from soft advisory warnings.
        Returns a structured dict so callers can keep ML probabilities calibrated and inspect
        hard overrides independently.
        """
        hard_flags: List[str] = []
        advisory_notes: List[str] = []
        hard_floor = 0.0
        advisory_floor = 0.0
        severity: Optional[str] = None

        def _trigger_hard(floor: float, msg: str, sev: str):
            nonlocal hard_floor, severity
            hard_flags.append(msg)
            hard_floor = max(hard_floor, floor)
            if severity is None or RISK_LEVEL_RANK[sev] > RISK_LEVEL_RANK[severity]:
                severity = sev

        news2_score, breakdown = EmergencyPredictor.compute_news2(health_data)
        if news2_score >= 7:
            _trigger_hard(
                0.85,
                f"High NEWS2 aggregate score ({news2_score}) — urgent clinical escalation advised.",
                "CRITICAL",
            )
        elif news2_score >= 5:
            _trigger_hard(
                0.66,
                f"Elevated NEWS2 aggregate score ({news2_score}) — prompt clinical review advised.",
                "HIGH",
            )

        oxygen = extract_spo2(health_data)
        if oxygen is not None:
            if oxygen < 90:
                _trigger_hard(
                    0.88,
                    f"Critically low SpO2 ({oxygen:g}%) — immediate oxygen/ER assessment advised.",
                    "CRITICAL",
                )
            elif oxygen < 95:
                advisory_floor = max(advisory_floor, 0.48)
                advisory_notes.append(f"Borderline low SpO2 ({oxygen:g}%) — monitor closely.")

        systolic, diastolic = extract_bp(health_data)
        if systolic is not None:
            if systolic < 90:
                _trigger_hard(
                    0.86,
                    f"Hypotension (Systolic BP {systolic:g} mmHg) — hemodynamic instability / shock risk.",
                    "CRITICAL",
                )
            elif systolic >= 180 or (diastolic is not None and diastolic >= 120):
                bp_msg = (
                    f"Severe hypertension (BP {systolic:g}/{diastolic:g} mmHg) — hypertensive crisis risk."
                    if diastolic is not None
                    else f"Severe hypertension (Systolic BP {systolic:g} mmHg)."
                )
                _trigger_hard(0.72, bp_msg, "HIGH")

        hr = _to_float(
            health_data.get("heart_rate")
            if health_data.get("heart_rate") is not None
            else health_data.get("heartRate")
        )
        if hr is not None:
            if hr > 130:
                _trigger_hard(
                    0.85,
                    f"Severe tachycardia (HR {hr:g} bpm) — urgent cardiac/hemodynamic review advised.",
                    "CRITICAL",
                )
            elif hr < 40:
                _trigger_hard(
                    0.85,
                    f"Severe bradycardia (HR {hr:g} bpm) — urgent rhythm assessment advised.",
                    "CRITICAL",
                )

        temp_c = temp_to_celsius(health_data.get("temperature"))
        if temp_c is not None:
            if temp_c >= 40.0 or temp_c <= 35.0:
                _trigger_hard(
                    0.72,
                    f"Extreme core temperature ({temp_c:.1f} °C) — thermal/sepsis risk.",
                    "HIGH",
                )

        labs = extract_labs(health_data)
        pco2 = labs.get("pco2")
        ph = labs.get("ph")
        lactate = labs.get("lactate")
        potassium = labs.get("potassium")
        alt = labs.get("alt")
        ast = labs.get("ast")
        creatinine = labs.get("creatinine")
        wbc = labs.get("wbc")
        platelets = labs.get("platelets")
        hemoglobin = labs.get("hemoglobin")
        blood_sugar = labs.get("blood_sugar")

        if pco2 is not None and pco2 > 50:
            _trigger_hard(
                0.76,
                f"Elevated pCO2 ({pco2:g} mmHg) — possible hypercapnic respiratory failure.",
                "HIGH",
            )
        if ph is not None and ph < 7.30:
            _trigger_hard(
                0.84,
                f"Acidemia (pH {ph:g}) — urgent acid-base & ventilation review advised.",
                "CRITICAL",
            )
        if lactate is not None and lactate > 2.0:
            _trigger_hard(
                0.85 if lactate > 4.0 else 0.70,
                f"Elevated lactate ({lactate:g} mmol/L) — tissue hypoperfusion / sepsis risk.",
                "CRITICAL" if lactate > 4.0 else "HIGH",
            )
        if potassium is not None and potassium > 5.5:
            _trigger_hard(
                0.82,
                f"Hyperkalemia (K+ {potassium:g} mEq/L) — immediate ECG & cardiac monitoring advised.",
                "CRITICAL",
            )
        if (alt is not None and alt > 200) or (ast is not None and ast > 200):
            _trigger_hard(
                0.62,
                "Marked transaminitis (ALT/AST > 200 U/L) — acute hepatic injury review advised.",
                "HIGH",
            )
        if creatinine is not None and creatinine > 2.5:
            _trigger_hard(
                0.62,
                f"Elevated serum creatinine ({creatinine:g} mg/dL) — acute kidney injury risk.",
                "HIGH",
            )
        if wbc is not None and (wbc > 15000 or wbc < 3000):
            if wbc > 20000 or wbc < 2500:
                _trigger_hard(
                    0.65,
                    f"Abnormal WBC/TLC ({wbc:,.0f} /uL) — infection/sepsis evaluation advised.",
                    "HIGH",
                )
            else:
                advisory_floor = max(advisory_floor, 0.52)
                advisory_notes.append(
                    f"Abnormal WBC/TLC ({wbc:,.0f} /uL) — infection/sepsis evaluation advised."
                )
        if platelets is not None and platelets < 50000:
            _trigger_hard(
                0.74,
                f"Severe thrombocytopenia (Platelets {platelets:,.0f}) — bleeding risk.",
                "HIGH",
            )
        if hemoglobin is not None and hemoglobin < 7.0:
            _trigger_hard(
                0.82,
                f"Severe anemia (Hemoglobin {hemoglobin:g} g/dL) — urgent transfusion evaluation advised.",
                "CRITICAL",
            )
        if blood_sugar is not None and (blood_sugar < 60 or blood_sugar > 300):
            _trigger_hard(
                0.76,
                f"Critical blood glucose ({blood_sugar:g} mg/dL) — glycemic emergency management advised.",
                "HIGH",
            )

        return {
            "news2_score": news2_score,
            "news2_breakdown": breakdown,
            "override_triggered": len(hard_flags) > 0,
            "override_flags": hard_flags,
            "override_severity": severity,
            "hard_floor": hard_floor,
            "advisory_notes": advisory_notes,
            "advisory_floor": advisory_floor,
            "all_notes": hard_flags + advisory_notes,
        }

    @staticmethod
    def critical_overrides(risk_score: float, health_data: Dict) -> Tuple[float, List[str]]:
        """
        Apply NEWS2 + clinical red-flag guardrails on top of a base score.
        Preserves backward-compatible guardrail scoring for rule-based fallback and direct tests.
        """
        g = EmergencyPredictor.evaluate_clinical_guardrails(health_data)
        score = max(float(risk_score), g["hard_floor"], g["advisory_floor"])
        return min(score, 1.0), g["all_notes"]

    def _risk_level_from_probability(self, prob: float) -> str:
        """Map calibrated probability to LOW / MODERATE / HIGH / CRITICAL using dynamic tier thresholds."""
        mod_th = float(self.tier_thresholds.get("moderate", 0.4))
        high_th = float(self.tier_thresholds.get("high", max(self.optimal_threshold, 0.6)))
        crit_th = float(self.tier_thresholds.get("critical", 0.8))

        if prob >= crit_th:
            return "CRITICAL"
        if prob >= high_th:
            return "HIGH"
        if prob >= mod_th:
            return "MODERATE"
        return "LOW"

    def predict_emergency(self, health_data: Dict) -> Tuple[float, str, Dict]:
        """
        Predict emergency risk using calibrated ML probability + dynamic operating threshold,
        with hard clinical override flags separated from soft advisory notes so probabilities
        stay well-calibrated and free of false-positive inflation.
        """
        if not self.is_trained:
            raise ValueError("Model not trained. Run train_model.py first.")

        features = self.preprocess_data(health_data)
        best_model = self.models[self.best_model_name]

        probs = best_model.predict_proba(features)[0]
        ml_risk_score = float(probs[1])

        guardrails = self.evaluate_clinical_guardrails(health_data)
        news2_score = guardrails["news2_score"]
        news2_breakdown = guardrails["news2_breakdown"]
        override_triggered = guardrails["override_triggered"]
        override_flags = guardrails["override_flags"]
        override_severity = guardrails["override_severity"]
        advisory_notes = guardrails["advisory_notes"]
        clinical_notes = guardrails["all_notes"]

        # Keep the probability score strictly calibrated (never inflated by guardrails).
        # Hard clinical overrides are surfaced via override_triggered/override_flags and
        # escalate risk_level & prediction independently for bedside safety.
        risk_score = ml_risk_score

        ml_risk_level = self._risk_level_from_probability(ml_risk_score)
        risk_level = ml_risk_level
        if override_triggered and override_severity is not None:
            if RISK_LEVEL_RANK[override_severity] > RISK_LEVEL_RANK[risk_level]:
                risk_level = override_severity

        # Decision uses the optimized operating threshold OR a hard clinical override
        is_emergency = (ml_risk_score >= self.optimal_threshold) or override_triggered
        prediction = "EMERGENCY" if is_emergency else "STABLE"

        confidence = float(max(probs.max(), 0.90 if (override_triggered and override_severity == "CRITICAL") else probs.max()))

        explanation = {
            "risk_score": float(min(risk_score, 1.0)),
            "ml_risk_score": ml_risk_score,
            "news2_score": news2_score,
            "news2_breakdown": news2_breakdown,
            "risk_level": risk_level,
            "ml_risk_level": ml_risk_level,
            "prediction": prediction,
            "confidence": confidence,
            "clinical_notes": clinical_notes,
            "override_triggered": override_triggered,
            "override_flags": override_flags,
            "override_severity": override_severity,
            "advisory_notes": advisory_notes,
            "threshold": float(self.optimal_threshold),
            "tier_thresholds": dict(self.tier_thresholds),
        }

        return explanation["risk_score"], prediction, explanation

    def load_model(self, path: str):
        """Load pre-trained calibrated model, dynamic thresholds, and metadata."""
        data = joblib.load(path)
        self.models = data["models"]
        self.scaler = data.get("scaler")
        self.results = data.get("results", {})
        self.best_model_name = data["best_model"]
        self.feature_names = list(data.get("feature_names") or BASE_FEATURE_NAMES)
        self.feature_importances = dict(data.get("feature_importances") or {})
        self.cv_metrics = dict(data.get("cv_metrics") or {})
        self.optimal_threshold = float(data.get("optimal_threshold", 0.5))
        self.tier_thresholds = dict(data.get("tier_thresholds") or DEFAULT_TIER_THRESHOLDS)
        self.calibration_method = data.get("calibration_method")
        self.native_nan_support = bool(data.get("native_nan_support", self.scaler is None))
        self.is_trained = True

    def save_model(self, path: str):
        """Save model, dynamic thresholds, and metadata."""
        joblib.dump(
            {
                "models": self.models,
                "scaler": self.scaler,
                "results": self.results,
                "best_model": self.best_model_name,
                "feature_names": self.feature_names,
                "feature_importances": self.feature_importances,
                "cv_metrics": self.cv_metrics,
                "optimal_threshold": self.optimal_threshold,
                "tier_thresholds": self.tier_thresholds,
                "calibration_method": self.calibration_method,
                "native_nan_support": self.native_nan_support,
            },
            path,
        )
