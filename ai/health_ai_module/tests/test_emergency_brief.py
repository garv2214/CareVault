"""Unit & API tests for NEWS2 scoring, hard guardrails, retrained ICU model, and POST /emergency-brief."""

import asyncio
import os

import ai_server
from health_ai_module.predictive_analytics.emergency_predictor import EmergencyPredictor
from health_ai_module.predictive_analytics.emergency_brief import generate_emergency_brief


def test_news2_scoring_with_fahrenheit_conversion_and_critical_vitals():
    score, breakdown = EmergencyPredictor.compute_news2(
        {
            "spo2": 86,            # +3
            "systolic_bp": 84,     # +3
            "heart_rate": 136,     # +3
            "temperature": 103.1,  # 39.5 C -> +2
            "respiration_rate": 28, # +3
            "consciousness_level": "V", # +3
        }
    )
    assert breakdown["spo2"] == 3
    assert breakdown["systolic_bp"] == 3
    assert breakdown["heart_rate"] == 3
    assert breakdown["temperature"] == 2
    assert breakdown["respiration_rate"] == 3
    assert breakdown["consciousness"] == 3
    assert score == 17


def test_hard_guardrails_elevate_critical_even_from_low_ml_score():
    for label, payload in [
        ("low_spo2", {"spo2": 84}),
        ("hypotension", {"systolic_bp": 82, "diastolic_bp": 52}),
        ("tachycardia", {"heart_rate": 142}),
        ("bradycardia", {"heart_rate": 36}),
        ("acidemia", {"labMetrics": {"ph": 7.21}}),
        ("hyperkalemia", {"labMetrics": {"potassium": 6.2}}),
    ]:
        score, notes = EmergencyPredictor.critical_overrides(0.02, payload)
        assert score >= 0.8, f"Expected CRITICAL score for {label}, got {score}"
        assert len(notes) >= 1

    # Hypercapnia and elevated lactate must elevate to HIGH (>= 0.65)
    pco2_score, pco2_notes = EmergencyPredictor.critical_overrides(0.02, {"labMetrics": {"pco2": 58}})
    assert pco2_score >= 0.7
    assert any("pco2" in n.lower() for n in pco2_notes)

    lac_score, lac_notes = EmergencyPredictor.critical_overrides(0.02, {"labMetrics": {"lactate": 3.2}})
    assert lac_score >= 0.65
    assert any("lactate" in n.lower() for n in lac_notes)


def test_retrained_model_loads_with_extended_features_and_predicts():
    model_path = os.path.join(os.path.dirname(ai_server.__file__), "models", "emergency_model.pkl")
    assert os.path.exists(model_path)
    predictor = EmergencyPredictor(model_path=model_path)
    assert predictor.is_trained
    assert len(predictor.feature_names) == 21
    assert len(predictor.feature_importances) == 21

    stable_score, stable_pred, stable_exp = predictor.predict_emergency(
        {
            "age": 34,
            "heart_rate": 74,
            "blood_pressure_systolic": 120,
            "blood_pressure_diastolic": 78,
            "spo2": 99,
            "temperature": 36.8,
            "respiration_rate": 15,
        }
    )
    assert stable_pred == "STABLE"
    assert stable_exp["risk_level"] == "LOW"
    assert stable_exp["news2_score"] == 0

    crit_score, crit_pred, crit_exp = predictor.predict_emergency(
        {
            "age": 68,
            "heart_rate": 134,
            "blood_pressure_systolic": 84,
            "blood_pressure_diastolic": 54,
            "spo2": 84,
            "temperature": 39.4,
            "respiration_rate": 30,
            "labMetrics": {"wbc": 22500, "lactate": 4.8, "ph": 7.22, "pco2": 56},
        }
    )
    assert crit_pred == "EMERGENCY"
    assert crit_exp["risk_level"] == "CRITICAL"
    assert crit_score >= 0.85
    assert crit_exp["news2_score"] >= 10


def test_emergency_brief_endpoint_priority_sorting_deltas_and_flags():
    payload = ai_server.EmergencyBriefInput(
        patientId="pat-icu-1",
        reason="Acute shortness of breath in ER",
        medications=[
            {"name": "Metformin", "dosage": "500mg", "frequency": "BD", "active": True},
            {"name": "Aspirin", "dosage": "75mg", "frequency": "OD", "active": True},
        ],
        records=[
            {
                "timestamp": "2026-12-15T08:00:00Z",
                "spo2": 96,
                "heart_rate": 84,
                "blood_pressure": "124/80",
                "temperature": 98.6,
                "allergies": "Penicillin",
                "labMetrics": {"wbc": 14210, "pco2": 42, "ph": 7.38, "creatinine": 1.1},
            },
            {
                "timestamp": "2026-12-16T08:00:00Z",
                "spo2": 86,
                "heart_rate": 134,
                "blood_pressure": "86/54",
                "temperature": 102.4,
                "labMetrics": {
                    "wbc": 11060,
                    "pco2": 58,
                    "ph": 7.24,
                    "lactate": 3.4,
                    "potassium": 5.9,
                    "ecgSummary": "Abnormal ECG — ST-T abnormality",
                },
            },
        ],
    )

    brief = asyncio.run(ai_server.emergency_brief(payload))

    assert brief["acuityLevel"] == "CRITICAL"
    assert brief["news2Score"] >= 9
    assert brief["recordsAnalyzed"] == 2
    assert "AI Clinical Decision Support" in brief["disclaimer"]

    # Priority vitals must be strictly ordered CRITICAL -> ABNORMAL -> NORMAL
    order_map = {"CRITICAL": 0, "ABNORMAL": 1, "NORMAL": 2}
    statuses = [order_map[v["status"]] for v in brief["priorityVitals"]]
    assert statuses == sorted(statuses)
    assert brief["priorityVitals"][0]["status"] == "CRITICAL"

    # Verify trend deltas across records
    by_key = {v["key"]: v for v in brief["priorityVitals"]}
    assert by_key["wbc"]["delta"] == "14,210 → 11,060"
    assert by_key["spo2"]["delta"] == "96 → 86"
    assert by_key["spo2"]["status"] == "CRITICAL"
    assert by_key["bloodPressure"]["status"] == "CRITICAL"

    # Verify critical lab flags, summary bullets, attention areas, meds, allergies
    joined_flags = " ".join(brief["criticalLabFlags"])
    assert "pCO2 58" in joined_flags
    assert "pH 7.24" in joined_flags
    assert "K+ 5.9" in joined_flags
    assert "Abnormal ECG" in joined_flags
    assert 2 <= len(brief["clinicalSummary"]) <= 3
    assert len(brief["immediateAttentionAreas"]) >= 2
    assert any("Metformin" in m for m in brief["activeMedications"])
    assert "Penicillin" in brief["allergies"]


def test_emergency_brief_handles_empty_records_gracefully():
    brief = generate_emergency_brief([], medications=[], reason="Collapsed at home")
    assert brief["acuityLevel"] == "MODERATE"
    assert brief["news2Score"] == 0
    assert brief["priorityVitals"] == []
    assert len(brief["clinicalSummary"]) >= 1
    assert "Verify against bedside assessment" in brief["disclaimer"]
