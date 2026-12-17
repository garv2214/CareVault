"""
CareVault AI Server - FastAPI service for predictive analytics, classification, and federated learning
"""

import os
import sys
import logging
from typing import Dict, List, Optional

from fastapi import FastAPI, HTTPException, UploadFile, File
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
import uvicorn

# Add parent to path for imports
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from health_ai_module.predictive_analytics.emergency_predictor import EmergencyPredictor
from health_ai_module.predictive_analytics.emergency_brief import generate_emergency_brief
from health_ai_module.data_classifications.tabular_classifier import HealthDataClassifier
from health_ai_module.federated_learning.federated_learning import FederatedTrainer
from health_ai_module.federated_learning.node_manager import NodeManager
from health_ai_module.ai_agents.health_agent import HealthAIAgent
from health_ai_module.utils.data_preprocessor import DataPreprocessor
from health_ai_module.utils.record_extractor import (
    extract_record_from_bytes,
    is_tesseract_available,
)

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

app = FastAPI(title="CareVault AI Service", version="2.0.0")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])

predictor: Optional[EmergencyPredictor] = None
classifier: Optional[HealthDataClassifier] = None
federated_trainer: Optional[FederatedTrainer] = None
node_manager: Optional[NodeManager] = None
health_agent: Optional[HealthAIAgent] = None
preprocessor = DataPreprocessor()


def _port() -> int:
    # Railway/Render inject PORT; AI_PORT kept for local backwards compatibility
    return int(os.environ.get("PORT") or os.environ.get("AI_PORT") or 8001)


class VitalsInput(BaseModel):
    age: Optional[float] = 40
    weight_kg: Optional[float] = 70
    heart_rate: Optional[float] = 80
    systolic_bp: Optional[float] = None
    diastolic_bp: Optional[float] = None
    blood_pressure_systolic: Optional[float] = 120
    blood_pressure_diastolic: Optional[float] = 80
    blood_pressure: Optional[str] = "120/80"
    oxygen_saturation: Optional[float] = 98
    spo2: Optional[float] = None
    labMetrics: Optional[Dict] = None
    temperature: Optional[float] = 37.0
    respiration_rate: Optional[float] = 16
    pain_level: Optional[float] = 0
    consciousness_score: Optional[float] = 10
    num_conditions: Optional[int] = 0
    symptoms: Optional[str] = ""
    diagnosis: Optional[str] = ""


class ClassifyInput(BaseModel):
    features: Dict


class EmergencyBriefInput(BaseModel):
    records: List[Dict] = []
    medications: Optional[List[Dict]] = []
    reason: Optional[str] = ""
    patientId: Optional[str] = None


@app.on_event("startup")
async def startup():
    global predictor, classifier, federated_trainer, node_manager, health_agent
    logger.info("🏥 Starting CareVault AI Service...")

    model_path = os.path.join(os.path.dirname(__file__), "models", "emergency_model.pkl")
    predictor = EmergencyPredictor(model_path if os.path.exists(model_path) else None)

    if not getattr(predictor, 'is_trained', False):
        logger.info("Using rule-based fallback predictor (train with train_model.py for ML model)")

    classifier = HealthDataClassifier(use_tabpfn=True)
    federated_trainer = FederatedTrainer()
    node_manager = NodeManager()
    health_agent = HealthAIAgent(ai_service_url=f"http://localhost:{_port()}")
    logger.info("✅ AI modules initialized")


@app.get("/")
async def root():
    return {"service": "CareVault AI", "status": "running", "version": "2.0.0"}


@app.get("/health")
async def health():
    return {
        "status": "healthy",
        "model_trained": getattr(predictor, 'is_trained', False),
        "ocr_available": is_tesseract_available(),
    }


@app.post("/extract-record")
async def extract_record(file: UploadFile = File(...)):
    try:
        content = await file.read()
        result = extract_record_from_bytes(
            content,
            filename=file.filename,
            content_type=file.content_type,
        )
        return result
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.error(f"Record extraction error: {e}")
        raise HTTPException(status_code=500, detail="Failed to extract medical record")


@app.post("/predict")
async def predict(vitals: VitalsInput):
    raw_data = vitals.model_dump()
    normalized = preprocessor.normalize_vitals(raw_data)
    # Preserve raw SpO2 for NEWS2 and critical clinical guardrails (e.g. SpO2 < 75%)
    if raw_data.get("spo2") is not None:
        normalized["spo2"] = raw_data["spo2"]
    elif raw_data.get("oxygen_saturation") is not None:
        normalized["spo2"] = raw_data["oxygen_saturation"]

    if predictor and getattr(predictor, 'is_trained', False):
        try:
            risk_score, prediction, explanation = predictor.predict_emergency(normalized)
            return {
                "risk_score": explanation["risk_score"],
                "risk_level": explanation["risk_level"],
                "prediction": explanation["prediction"],
                "risk_label": explanation["prediction"],
                "risk_probability": explanation["risk_score"],
                "news2_score": explanation.get("news2_score", 0),
                "news2_breakdown": explanation.get("news2_breakdown", {}),
                "confidence": explanation["confidence"],
                "clinical_notes": explanation.get("clinical_notes", []),
                "warnings": explanation.get("clinical_notes", []),
                "source": "ml-model",
            }
        except Exception as e:
            logger.warning(f"ML prediction failed, using fallback: {e}")

    return _rule_based_predict(normalized)


@app.post("/emergency-brief")
async def emergency_brief(payload: EmergencyBriefInput):
    try:
        return generate_emergency_brief(
            records=payload.records,
            medications=payload.medications or [],
            reason=payload.reason or "",
            predictor=predictor,
        )
    except Exception as e:
        logger.error(f"Emergency brief generation error: {e}")
        raise HTTPException(status_code=500, detail="Failed to generate emergency clinical brief")


@app.post("/classify")
async def classify(input_data: ClassifyInput):
    if not classifier or not classifier.is_trained:
        return {"prediction": 0, "confidence": 0.5, "note": "Classifier not trained — returning default"}
    try:
        return classifier.classify(input_data.features)
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.get("/federated/status")
async def federated_status():
    return {
        "round": federated_trainer.current_round if federated_trainer else 0,
        "nodes": len(node_manager.nodes) if node_manager else 0,
        "is_trained": federated_trainer.is_trained if federated_trainer else False,
        "clusters": node_manager.get_cluster_summary() if node_manager else {},
    }


@app.post("/federated/register-node")
async def register_node(node_id: str, cluster_id: str = "default"):
    node_manager.register_node(node_id, cluster_id)
    return {"success": True, "node_id": node_id, "cluster": cluster_id}


@app.post("/agent/device-data")
async def receive_device_data(patient_id: str, device_type: str, readings: Dict):
    result = health_agent.process_device_data(patient_id, device_type, readings)
    return result


def _rule_based_predict(data: Dict) -> Dict:
    news2_score, news2_breakdown = EmergencyPredictor.compute_news2(data)
    base_risk = 0.0
    hr = data.get("heart_rate", 80)
    sys = data.get("blood_pressure_systolic", 120)
    temp = data.get("temperature", 37.0)
    pain = data.get("pain_level", 0)
    consciousness = data.get("consciousness_score", 10)

    if hr > 120 or hr < 50: base_risk += 0.2
    if sys > 180 or sys < 90: base_risk += 0.25
    if temp > 38.5 or temp < 36: base_risk += 0.15
    if pain >= 8: base_risk += 0.15
    if consciousness < 7: base_risk += 0.25

    risk, clinical_notes = EmergencyPredictor.critical_overrides(min(base_risk, 1.0), data)
    prediction = "EMERGENCY" if risk > 0.5 else "STABLE"
    level = "CRITICAL" if risk > 0.8 else "HIGH" if risk > 0.6 else "MODERATE" if risk > 0.4 else "LOW"

    return {
        "risk_score": risk,
        "risk_level": level,
        "prediction": prediction,
        "risk_label": prediction,
        "risk_probability": risk,
        "news2_score": news2_score,
        "news2_breakdown": news2_breakdown,
        "confidence": 0.75 + risk * 0.2,
        "clinical_notes": clinical_notes,
        "warnings": clinical_notes,
        "source": "rule-based",
    }


if __name__ == "__main__":
    port = _port()
    uvicorn.run("ai_server:app", host="0.0.0.0", port=port, reload=False)
