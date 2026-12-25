"""Unit tests for emergency predictor and fallback rule-based predictions."""

import pytest
import numpy as np
from health_ai_module.predictive_analytics.emergency_predictor import EmergencyPredictor
from health_ai_module.utils.data_preprocessor import DataPreprocessor


def test_emergency_predictor_initialization():
    predictor = EmergencyPredictor(model_path=None)
    assert not predictor.is_trained
    assert predictor.models == {}


def test_feature_extraction():
    predictor = EmergencyPredictor(model_path=None)
    health_data = {
        "age": 45,
        "weight_kg": 75,
        "heart_rate": 85,
        "blood_pressure": "130/85",
        "oxygen_saturation": 97,
        "temperature": 37.2,
        "respiration_rate": 18,
        "pain_level": 2,
        "consciousness_score": 10,
        "num_conditions": 1,
    }
    features = predictor._extract_features(health_data)
    assert len(features) == 11
    assert features[0] == 45
    assert features[3] == 130
    assert features[4] == 85


def test_missing_labs_passed_as_nan_and_dynamic_thresholds_loaded():
    import os

    model_path = os.path.join(
        os.path.dirname(os.path.dirname(os.path.dirname(__file__))),
        "models",
        "emergency_model.pkl",
    )
    predictor = EmergencyPredictor(model_path=model_path)
    assert predictor.best_model_name == "HistGradientBoosting"
    assert predictor.scaler is None
    assert predictor.native_nan_support is True
    assert 0.0 < predictor.optimal_threshold < 1.0
    assert set(predictor.tier_thresholds.keys()) == {"moderate", "high", "critical"}

    vitals_only = {
        "age": 42,
        "heart_rate": 76,
        "blood_pressure": "120/78",
        "oxygen_saturation": 98,
        "temperature": 36.9,
        "respiration_rate": 16,
    }
    vec = predictor.preprocess_data(vitals_only)
    assert vec.shape == (1, 21)
    # All 10 lab columns (indices 11..20) must be NaN, not imputed with healthy defaults
    assert np.isnan(vec[0, 11:]).all()

    risk_score, pred_label, exp = predictor.predict_emergency(vitals_only)
    assert pred_label == "STABLE"
    assert exp["override_triggered"] is False
    assert exp["override_flags"] == []
    assert risk_score == exp["ml_risk_score"]
    assert exp["threshold"] == predictor.optimal_threshold


def test_calibrated_probability_separated_from_hard_override_flags():
    import os

    model_path = os.path.join(
        os.path.dirname(os.path.dirname(os.path.dirname(__file__))),
        "models",
        "emergency_model.pkl",
    )
    predictor = EmergencyPredictor(model_path=model_path)

    # Borderline SpO2 (93%) with otherwise normal vitals: advisory note only, no hard override inflation
    borderline = {
        "age": 35,
        "heart_rate": 78,
        "blood_pressure": "120/78",
        "spo2": 93,
        "temperature": 36.8,
        "respiration_rate": 16,
    }
    score_b, _, exp_b = predictor.predict_emergency(borderline)
    assert exp_b["override_triggered"] is False
    assert score_b == exp_b["ml_risk_score"]
    assert any("spo2" in n.lower() for n in exp_b["advisory_notes"])

    # Hard critical override (SpO2 84%): escalates prediction & risk_level while keeping ml_risk_score calibrated
    critical = {
        "age": 35,
        "heart_rate": 78,
        "blood_pressure": "120/78",
        "spo2": 84,
        "temperature": 36.8,
        "respiration_rate": 16,
    }
    score_c, pred_c, exp_c = predictor.predict_emergency(critical)
    assert pred_c == "EMERGENCY"
    assert exp_c["risk_level"] == "CRITICAL"
    assert exp_c["override_triggered"] is True
    assert len(exp_c["override_flags"]) >= 1
    assert score_c == exp_c["ml_risk_score"]
