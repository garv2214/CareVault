"""
Emergency Predictor - Hybrid NEWS2 + ML emergency triage predictor with clinical guardrails.
"""

import logging
import os
from typing import Dict, List, Optional, Tuple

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

EXTENDED_FEATURE_NAMES: List[str] = BASE_FEATURE_NAMES + list(LAB_FEATURE_DEFAULTS.keys())


def _to_float(value) -> Optional[float]:
    if value is None or value == "":
        return None
    try:
        if isinstance(value, str):
            cleaned = value.replace(",", "").strip()
            if not cleaned:
                return None
            return float(cleaned)
        return float(value)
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
        or health_data.get("systolic_bp")
        or health_data.get("systolicBp")
    )
    diastolic = _to_float(
        health_data.get("blood_pressure_diastolic")
        or health_data.get("diastolic_bp")
        or health_data.get("diastolicBp")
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
    """Production-ready hybrid NEWS2 + ML emergency predictor."""

    def __init__(self, model_path: Optional[str] = None):
        """Initialize with optional pre-trained model."""
        self.model_path = model_path or "models/emergency_model.pkl"
        self.is_trained = False
        self.models = {}
        self.scaler = None
        self.results = {}
        self.best_model_name = None
        self.feature_names: List[str] = list(BASE_FEATURE_NAMES)
        self.feature_importances: Dict[str, float] = {}
        self.cv_metrics: Dict[str, float] = {}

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

        hr = _to_float(health_data.get("heart_rate") if health_data.get("heart_rate") is not None else health_data.get("heartRate"))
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
            breakdown["consciousness"] = 3 if c_score < 8 else 0

        return int(sum(breakdown.values())), breakdown

    def preprocess_data(self, health_data: Dict) -> np.ndarray:
        """Extract and scale feature vector matching the loaded model."""
        features = self._extract_features(health_data)
        features_array = np.array(features, dtype=float).reshape(1, -1)
        return self.scaler.transform(features_array)

    def _extract_features(self, health_data: Dict) -> List[float]:
        """Extract ordered features matching self.feature_names (11 base by default)."""
        systolic, diastolic = extract_bp(health_data)
        systolic = systolic if systolic is not None else 120.0
        diastolic = diastolic if diastolic is not None else 80.0

        oxygen = extract_spo2(health_data)
        if oxygen is None:
            oxygen = 98.0

        temp_c = temp_to_celsius(health_data.get("temperature"))
        if temp_c is None:
            temp_c = 37.0

        hr = _to_float(health_data.get("heart_rate") if health_data.get("heart_rate") is not None else health_data.get("heartRate"))
        rr = _to_float(health_data.get("respiration_rate") if health_data.get("respiration_rate") is not None else health_data.get("respirationRate"))
        labs = extract_labs(health_data)

        values: Dict[str, float] = {
            "age": _to_float(health_data.get("age")) or 40.0,
            "weight_kg": _to_float(health_data.get("weight_kg")) or 70.0,
            "heart_rate": hr if hr is not None else 80.0,
            "blood_pressure_systolic": systolic,
            "blood_pressure_diastolic": diastolic,
            "oxygen_saturation": oxygen,
            "temperature": temp_c,
            "respiration_rate": rr if rr is not None else 16.0,
            "pain_level": _to_float(health_data.get("pain_level")) or 0.0,
            "consciousness_score": _to_float(health_data.get("consciousness_score")) if health_data.get("consciousness_score") is not None else 10.0,
            "num_conditions": _to_float(health_data.get("num_conditions")) or 0.0,
        }

        for lab_key, default_val in LAB_FEATURE_DEFAULTS.items():
            lab_val = labs.get(lab_key)
            values[lab_key] = lab_val if lab_val is not None else default_val

        return [float(values.get(name, 0.0)) for name in self.feature_names]

    @staticmethod
    def critical_overrides(risk_score: float, health_data: Dict) -> Tuple[float, List[str]]:
        """
        Apply NEWS2 + hard clinical red-flag guardrails on top of the ML probability.
        Guarantees CRITICAL/HIGH elevation for life-threatening physiology regardless of ML score.
        """
        notes: List[str] = []
        score = float(risk_score)

        news2_score, breakdown = EmergencyPredictor.compute_news2(health_data)
        if news2_score >= 7:
            score = max(score, 0.85)
            notes.append(f"High NEWS2 aggregate score ({news2_score}) — urgent clinical escalation advised.")
        elif news2_score >= 5:
            score = max(score, 0.66)
            notes.append(f"Elevated NEWS2 aggregate score ({news2_score}) — prompt clinical review advised.")
        elif any(v >= 3 for v in breakdown.values()):
            score = max(score, 0.62)

        oxygen = extract_spo2(health_data)
        if oxygen is not None:
            if oxygen < 90:
                score = max(score, 0.88)
                notes.append(f"Critically low SpO2 ({oxygen:g}%) — immediate oxygen/ER assessment advised.")
            elif oxygen < 95:
                score = max(score, 0.48)
                notes.append(f"Borderline low SpO2 ({oxygen:g}%) — monitor closely.")

        systolic, diastolic = extract_bp(health_data)
        if systolic is not None:
            if systolic < 90:
                score = max(score, 0.86)
                notes.append(f"Hypotension (Systolic BP {systolic:g} mmHg) — hemodynamic instability / shock risk.")
            elif systolic >= 180 or (diastolic is not None and diastolic >= 120):
                score = max(score, 0.72)
                notes.append(f"Severe hypertension (BP {systolic:g}/{diastolic:g} mmHg) — hypertensive crisis risk." if diastolic is not None else f"Severe hypertension (Systolic BP {systolic:g} mmHg).")

        hr = _to_float(health_data.get("heart_rate") if health_data.get("heart_rate") is not None else health_data.get("heartRate"))
        if hr is not None:
            if hr > 130:
                score = max(score, 0.85)
                notes.append(f"Severe tachycardia (HR {hr:g} bpm) — urgent cardiac/hemodynamic review advised.")
            elif hr < 40:
                score = max(score, 0.85)
                notes.append(f"Severe bradycardia (HR {hr:g} bpm) — urgent rhythm assessment advised.")

        temp_c = temp_to_celsius(health_data.get("temperature"))
        if temp_c is not None:
            if temp_c >= 40.0 or temp_c <= 35.0:
                score = max(score, 0.72)
                notes.append(f"Extreme core temperature ({temp_c:.1f} °C) — thermal/sepsis risk.")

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
            score = max(score, 0.76)
            notes.append(f"Elevated pCO2 ({pco2:g} mmHg) — possible hypercapnic respiratory failure.")
        if ph is not None and ph < 7.30:
            score = max(score, 0.84)
            notes.append(f"Acidemia (pH {ph:g}) — urgent acid-base & ventilation review advised.")
        if lactate is not None and lactate > 2.0:
            score = max(score, 0.85 if lactate > 4.0 else 0.70)
            notes.append(f"Elevated lactate ({lactate:g} mmol/L) — tissue hypoperfusion / sepsis risk.")
        if potassium is not None and potassium > 5.5:
            score = max(score, 0.82)
            notes.append(f"Hyperkalemia (K+ {potassium:g} mEq/L) — immediate ECG & cardiac monitoring advised.")
        if (alt is not None and alt > 200) or (ast is not None and ast > 200):
            score = max(score, 0.62)
            notes.append("Marked transaminitis (ALT/AST > 200 U/L) — acute hepatic injury review advised.")
        if creatinine is not None and creatinine > 2.5:
            score = max(score, 0.62)
            notes.append(f"Elevated serum creatinine ({creatinine:g} mg/dL) — acute kidney injury risk.")
        if wbc is not None and (wbc > 15000 or wbc < 3000):
            score = max(score, 0.65 if (wbc > 20000 or wbc < 2500) else 0.52)
            notes.append(f"Abnormal WBC/TLC ({wbc:,.0f} /uL) — infection/sepsis evaluation advised.")
        if platelets is not None and platelets < 50000:
            score = max(score, 0.74)
            notes.append(f"Severe thrombocytopenia (Platelets {platelets:,.0f}) — bleeding risk.")
        if hemoglobin is not None and hemoglobin < 7.0:
            score = max(score, 0.82)
            notes.append(f"Severe anemia (Hemoglobin {hemoglobin:g} g/dL) — urgent transfusion evaluation advised.")
        if blood_sugar is not None and (blood_sugar < 60 or blood_sugar > 300):
            score = max(score, 0.76)
            notes.append(f"Critical blood glucose ({blood_sugar:g} mg/dL) — glycemic emergency management advised.")

        return min(score, 1.0), notes

    def predict_emergency(self, health_data: Dict) -> Tuple[float, str, Dict]:
        """Predict emergency risk combining ML probability, NEWS2 score, and clinical guardrails."""
        if not self.is_trained:
            raise ValueError("Model not trained. Run train_model.py first.")

        scaled_features = self.preprocess_data(health_data)
        best_model = self.models[self.best_model_name]

        probs = best_model.predict_proba(scaled_features)[0]
        ml_risk_score = float(probs[1])
        news2_score, news2_breakdown = self.compute_news2(health_data)
        risk_score, clinical_notes = self.critical_overrides(ml_risk_score, health_data)
        prediction = "EMERGENCY" if risk_score > 0.5 else "STABLE"

        risk_level = (
            "CRITICAL"
            if risk_score > 0.8
            else "HIGH"
            if risk_score > 0.6
            else "MODERATE"
            if risk_score > 0.4
            else "LOW"
        )

        explanation = {
            "risk_score": float(risk_score),
            "ml_risk_score": ml_risk_score,
            "news2_score": news2_score,
            "news2_breakdown": news2_breakdown,
            "risk_level": risk_level,
            "prediction": prediction,
            "confidence": float(max(probs.max(), risk_score if risk_score > 0.7 else probs.max())),
            "clinical_notes": clinical_notes,
        }

        return risk_score, prediction, explanation

    def load_model(self, path: str):
        """Load pre-trained model and metadata."""
        data = joblib.load(path)
        self.models = data["models"]
        self.scaler = data["scaler"]
        self.results = data["results"]
        self.best_model_name = data["best_model"]
        self.feature_names = list(data.get("feature_names") or BASE_FEATURE_NAMES)
        self.feature_importances = dict(data.get("feature_importances") or {})
        self.cv_metrics = dict(data.get("cv_metrics") or {})
        self.is_trained = True

    def save_model(self, path: str):
        """Save model and metadata."""
        joblib.dump(
            {
                "models": self.models,
                "scaler": self.scaler,
                "results": self.results,
                "best_model": self.best_model_name,
                "feature_names": self.feature_names,
                "feature_importances": self.feature_importances,
                "cv_metrics": self.cv_metrics,
            },
            path,
        )
