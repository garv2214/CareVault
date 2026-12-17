"""
Emergency Clinical Brief Generator.
Produces a doctor-ready, prioritized emergency clinical brief from chronological health records,
active medications, and emergency context using NEWS2 + ML hybrid triage and hard guardrails.
"""

from typing import Any, Dict, List, Optional, Tuple

from health_ai_module.predictive_analytics.emergency_predictor import (
    EmergencyPredictor,
    _to_float,
    extract_bp,
    extract_labs,
    extract_spo2,
    temp_to_celsius,
)

STATUS_ORDER = {"CRITICAL": 0, "ABNORMAL": 1, "NORMAL": 2}
DISCLAIMER = "AI Clinical Decision Support — Verify against bedside assessment"


def _record_timestamp(record: Dict) -> str:
    return str(
        record.get("timestamp")
        or record.get("createdAt")
        or record.get("recordedAt")
        or record.get("date")
        or ""
    )


def _format_num(value: float, decimals: int = 1) -> str:
    if abs(value) >= 1000:
        return f"{value:,.0f}"
    if float(value).is_integer():
        return f"{int(value)}"
    return f"{value:.{decimals}f}".rstrip("0").rstrip(".")


def _format_delta(prev_val: Optional[float], curr_val: float, unit: str = "", decimals: int = 1) -> Tuple[Optional[str], Optional[str]]:
    if prev_val is None:
        return None, None
    diff = curr_val - prev_val
    if abs(diff) < 1e-6:
        return f"{_format_num(prev_val, decimals)} → {_format_num(curr_val, decimals)} (unchanged)", "stable"
    direction = "up" if diff > 0 else "down"
    return f"{_format_num(prev_val, decimals)} → {_format_num(curr_val, decimals)}", direction


def _extract_record_metrics(record: Dict) -> Dict[str, Any]:
    """Flatten vitals and lab metrics from a record dict (supports camelCase and snake_case)."""
    if not isinstance(record, dict):
        return {}
    # Allow records where decrypted payload lives inside `vitals` or `data`
    base = dict(record)
    for nested_key in ("vitals", "data"):
        nested = record.get(nested_key)
        if isinstance(nested, dict):
            for k, v in nested.items():
                if k not in base or base[k] in (None, ""):
                    base[k] = v

    sys_bp, dia_bp = extract_bp(base)
    spo2 = extract_spo2(base)
    hr = _to_float(base.get("heartRate") if base.get("heartRate") is not None else base.get("heart_rate"))
    raw_temp = _to_float(base.get("temperature"))
    temp_c = temp_to_celsius(raw_temp)
    rr = _to_float(base.get("respirationRate") if base.get("respirationRate") is not None else base.get("respiration_rate"))
    labs = extract_labs(base)

    lab_obj = base.get("labMetrics") or base.get("lab_metrics") or {}
    ecg_summary = lab_obj.get("ecgSummary") if isinstance(lab_obj, dict) else None

    return {
        "spo2": spo2,
        "systolic_bp": sys_bp,
        "diastolic_bp": dia_bp,
        "blood_pressure": f"{int(round(sys_bp))}/{int(round(dia_bp))}" if sys_bp is not None and dia_bp is not None else None,
        "heart_rate": hr,
        "temperature_raw": raw_temp,
        "temperature_c": temp_c,
        "respiration_rate": rr,
        "blood_sugar": labs.get("blood_sugar"),
        "wbc": labs.get("wbc"),
        "hemoglobin": labs.get("hemoglobin"),
        "platelets": labs.get("platelets"),
        "creatinine": labs.get("creatinine"),
        "urea": labs.get("urea"),
        "sodium": labs.get("sodium"),
        "potassium": labs.get("potassium"),
        "bilirubinTotal": labs.get("bilirubinTotal"),
        "alt": labs.get("alt"),
        "ast": labs.get("ast"),
        "albumin": labs.get("albumin"),
        "ph": labs.get("ph"),
        "pco2": labs.get("pco2"),
        "po2": labs.get("po2"),
        "hco3": labs.get("hco3"),
        "lactate": labs.get("lactate"),
        "ecgSummary": ecg_summary,
        "symptoms": base.get("symptoms") or "",
        "diagnosis": base.get("diagnosis") or "",
        "allergies": base.get("allergies"),
        "age": _to_float(base.get("age")),
        "consciousness_score": _to_float(base.get("consciousness_score") if base.get("consciousness_score") is not None else base.get("consciousnessScore")),
        "consciousness_level": base.get("consciousness_level") or base.get("consciousnessLevel"),
    }


def _find_prev_value(history_metrics: List[Dict[str, Any]], key: str) -> Optional[float]:
    for item in reversed(history_metrics):
        val = item.get(key)
        if val is not None:
            return float(val)
    return None


def _classify_vital_status(key: str, val: float, secondary: Optional[float] = None) -> str:
    if key == "spo2":
        if val < 90:
            return "CRITICAL"
        if val < 95:
            return "ABNORMAL"
        return "NORMAL"
    if key == "systolic_bp":
        dia = secondary or 80.0
        if val < 90 or val >= 180 or dia >= 120:
            return "CRITICAL"
        if val < 100 or val >= 140 or dia >= 90:
            return "ABNORMAL"
        return "NORMAL"
    if key == "heart_rate":
        if val > 130 or val < 40:
            return "CRITICAL"
        if val > 100 or val < 55:
            return "ABNORMAL"
        return "NORMAL"
    if key == "temperature_c":
        if val >= 40.0 or val <= 35.0:
            return "CRITICAL"
        if val >= 38.1 or val < 36.0:
            return "ABNORMAL"
        return "NORMAL"
    if key == "respiration_rate":
        if val >= 25 or val <= 8:
            return "CRITICAL"
        if val >= 21 or val <= 11:
            return "ABNORMAL"
        return "NORMAL"
    if key == "blood_sugar":
        if val < 60 or val > 300:
            return "CRITICAL"
        if val < 70 or val > 180:
            return "ABNORMAL"
        return "NORMAL"
    if key == "wbc":
        if val > 20000 or val < 2500:
            return "CRITICAL"
        if val > 11000 or val < 4000:
            return "ABNORMAL"
        return "NORMAL"
    if key == "hemoglobin":
        if val < 7.0:
            return "CRITICAL"
        if val < 11.5 or val > 17.5:
            return "ABNORMAL"
        return "NORMAL"
    if key == "platelets":
        if val < 50000:
            return "CRITICAL"
        if val < 150000 or val > 450000:
            return "ABNORMAL"
        return "NORMAL"
    if key == "creatinine":
        if val > 2.5:
            return "CRITICAL"
        if val > 1.3:
            return "ABNORMAL"
        return "NORMAL"
    if key == "potassium":
        if val > 5.5 or val < 2.8:
            return "CRITICAL"
        if val > 5.1 or val < 3.5:
            return "ABNORMAL"
        return "NORMAL"
    if key == "ph":
        if val < 7.30 or val > 7.55:
            return "CRITICAL"
        if val < 7.35 or val > 7.45:
            return "ABNORMAL"
        return "NORMAL"
    if key == "pco2":
        if val > 50 or val < 25:
            return "CRITICAL"
        if val > 45 or val < 35:
            return "ABNORMAL"
        return "NORMAL"
    if key == "lactate":
        if val > 4.0:
            return "CRITICAL"
        if val > 2.0:
            return "ABNORMAL"
        return "NORMAL"
    if key in ("alt", "ast"):
        if val > 200:
            return "CRITICAL"
        if val > 45:
            return "ABNORMAL"
        return "NORMAL"
    if key == "bilirubinTotal":
        if val > 3.0:
            return "CRITICAL"
        if val > 1.2:
            return "ABNORMAL"
        return "NORMAL"
    return "NORMAL"


def generate_emergency_brief(
    records: List[Dict],
    medications: Optional[List[Dict]] = None,
    reason: str = "",
    predictor: Optional[EmergencyPredictor] = None,
) -> Dict[str, Any]:
    """
    Generate a doctor-ready Emergency Clinical Brief from chronological patient records.
    """
    medications = medications or []
    valid_records = [r for r in (records or []) if isinstance(r, dict)]

    # Order chronologically when timestamps exist; preserve input order on ties/missing timestamps.
    if any(_record_timestamp(r) for r in valid_records):
        indexed = list(enumerate(valid_records))
        indexed.sort(key=lambda pair: (_record_timestamp(pair[1]) or f"{pair[0]:08d}", pair[0]))
        ordered_records = [pair[1] for pair in indexed]
    else:
        ordered_records = list(valid_records)

    parsed_history = [_extract_record_metrics(r) for r in ordered_records]

    # Collect active medications and allergies across records/meds.
    active_meds: List[str] = []
    for med in medications:
        if isinstance(med, str) and med.strip():
            active_meds.append(med.strip())
        elif isinstance(med, dict) and med.get("active", True) is not False:
            name = (med.get("name") or med.get("medication") or "").strip()
            dosage = (med.get("dosage") or "").strip()
            freq = (med.get("frequency") or "").strip()
            if name:
                parts = [p for p in [name, dosage, freq] if p]
                active_meds.append(" · ".join(parts))

    allergies: List[str] = []
    for rec in parsed_history:
        raw_allergy = rec.get("allergies")
        if isinstance(raw_allergy, list):
            for item in raw_allergy:
                if item and str(item).strip() and str(item).strip() not in allergies:
                    allergies.append(str(item).strip())
        elif isinstance(raw_allergy, str) and raw_allergy.strip():
            for part in raw_allergy.split(","):
                cleaned = part.strip()
                if cleaned and cleaned.lower() != "none" and cleaned not in allergies:
                    allergies.append(cleaned)

    if not parsed_history:
        return {
            "acuityLevel": "MODERATE" if reason else "LOW",
            "news2Score": 0,
            "news2Breakdown": {},
            "riskScore": 0.45 if reason else 0.1,
            "priorityVitals": [],
            "criticalLabFlags": [],
            "clinicalSummary": [
                f"Emergency alert raised ({reason}). No prior clinical vitals or lab reports are stored in CareVault yet."
                if reason
                else "No prior clinical vitals or lab reports are stored in CareVault yet.",
                "Perform immediate bedside vital sign capture (SpO2, BP, HR, temperature, respiratory rate) on arrival.",
            ],
            "immediateAttentionAreas": [
                "Obtain baseline bedside vitals and pulse oximetry immediately.",
                "Confirm allergies and medication history directly with patient or accompanying family.",
            ],
            "activeMedications": active_meds,
            "allergies": allergies,
            "reason": reason or "",
            "recordsAnalyzed": 0,
            "disclaimer": DISCLAIMER,
            "source": "ai-emergency-brief",
        }

    # Build a merged latest physiological snapshot (taking the latest available value for each metric
    # while tracking the previous record before that metric for deltas).
    latest = dict(parsed_history[-1])
    prior_records = parsed_history[:-1]

    # If the latest record omitted a key vital/lab that appeared in an earlier record, carry it forward
    # only for labs/vitals context while keeping its own prior comparison accurate.
    def _latest_and_prev(key: str) -> Tuple[Optional[float], Optional[float]]:
        found: List[float] = []
        for item in parsed_history:
            val = item.get(key)
            if val is not None:
                found.append(float(val))
        if not found:
            return None, None
        curr = found[-1]
        prev = found[-2] if len(found) >= 2 else None
        return curr, prev

    # Populate latest snapshot with most recent recorded value per key so an ABG slip followed by a CBC
    # still reflects both critical findings in the emergency brief.
    merged_latest: Dict[str, Any] = dict(latest)
    for k in (
        "spo2",
        "systolic_bp",
        "diastolic_bp",
        "heart_rate",
        "temperature_raw",
        "temperature_c",
        "respiration_rate",
        "blood_sugar",
        "wbc",
        "hemoglobin",
        "platelets",
        "creatinine",
        "urea",
        "sodium",
        "potassium",
        "bilirubinTotal",
        "alt",
        "ast",
        "albumin",
        "ph",
        "pco2",
        "po2",
        "hco3",
        "lactate",
    ):
        curr_v, _ = _latest_and_prev(k)
        if curr_v is not None:
            merged_latest[k] = curr_v

    if not merged_latest.get("ecgSummary"):
        for item in reversed(parsed_history):
            if item.get("ecgSummary"):
                merged_latest["ecgSummary"] = item["ecgSummary"]
                break

    # Build health_data dict for NEWS2 + ML hybrid scoring.
    triage_input: Dict[str, Any] = {
        "age": merged_latest.get("age") or 40,
        "heart_rate": merged_latest.get("heart_rate"),
        "blood_pressure_systolic": merged_latest.get("systolic_bp"),
        "blood_pressure_diastolic": merged_latest.get("diastolic_bp"),
        "spo2": merged_latest.get("spo2"),
        "oxygen_saturation": merged_latest.get("spo2"),
        "temperature": merged_latest.get("temperature_c"),
        "respiration_rate": merged_latest.get("respiration_rate"),
        "consciousness_score": merged_latest.get("consciousness_score"),
        "consciousness_level": merged_latest.get("consciousness_level"),
        "labMetrics": {
            "bloodSugar": merged_latest.get("blood_sugar"),
            "wbc": merged_latest.get("wbc"),
            "hemoglobin": merged_latest.get("hemoglobin"),
            "platelets": merged_latest.get("platelets"),
            "creatinine": merged_latest.get("creatinine"),
            "potassium": merged_latest.get("potassium"),
            "alt": merged_latest.get("alt"),
            "ast": merged_latest.get("ast"),
            "bilirubinTotal": merged_latest.get("bilirubinTotal"),
            "ph": merged_latest.get("ph"),
            "pco2": merged_latest.get("pco2"),
            "po2": merged_latest.get("po2"),
            "hco3": merged_latest.get("hco3"),
            "lactate": merged_latest.get("lactate"),
        },
    }

    news2_score, news2_breakdown = EmergencyPredictor.compute_news2(triage_input)

    ml_score = 0.15
    if predictor is not None and getattr(predictor, "is_trained", False):
        try:
            risk_score, _, explanation = predictor.predict_emergency(triage_input)
            clinical_notes = list(explanation.get("clinical_notes") or [])
        except Exception:
            risk_score, clinical_notes = EmergencyPredictor.critical_overrides(ml_score, triage_input)
    else:
        risk_score, clinical_notes = EmergencyPredictor.critical_overrides(ml_score, triage_input)

    # Assemble priorityVitals with trend deltas.
    priority_vitals: List[Dict[str, Any]] = []

    vital_specs = [
        ("spo2", "SpO2", "%", 0),
        ("heart_rate", "Heart Rate", "bpm", 0),
        ("respiration_rate", "Resp. Rate", "/min", 0),
        ("blood_sugar", "Blood Glucose", "mg/dL", 0),
        ("wbc", "WBC / TLC", "/uL", 0),
        ("hemoglobin", "Hemoglobin", "g/dL", 1),
        ("platelets", "Platelets", "/uL", 0),
        ("creatinine", "Creatinine", "mg/dL", 2),
        ("potassium", "Potassium (K+)", "mEq/L", 1),
        ("ph", "ABG pH", "", 2),
        ("pco2", "ABG pCO2", "mmHg", 1),
        ("lactate", "Lactate", "mmol/L", 1),
        ("alt", "ALT / SGPT", "U/L", 0),
        ("ast", "AST / SGOT", "U/L", 0),
        ("bilirubinTotal", "Total Bilirubin", "mg/dL", 1),
    ]

    # Blood Pressure handled as a combined systolic/diastolic item.
    curr_sys, prev_sys = _latest_and_prev("systolic_bp")
    curr_dia, prev_dia = _latest_and_prev("diastolic_bp")
    if curr_sys is not None:
        dia_val = curr_dia if curr_dia is not None else 80.0
        bp_status = _classify_vital_status("systolic_bp", curr_sys, dia_val)
        bp_delta = None
        bp_dir = None
        if prev_sys is not None:
            p_dia = prev_dia if prev_dia is not None else dia_val
            bp_delta = f"{int(round(prev_sys))}/{int(round(p_dia))} → {int(round(curr_sys))}/{int(round(dia_val))}"
            bp_dir = "up" if curr_sys > prev_sys else "down" if curr_sys < prev_sys else "stable"
        priority_vitals.append(
            {
                "key": "bloodPressure",
                "name": "Blood Pressure",
                "value": f"{int(round(curr_sys))}/{int(round(dia_val))}",
                "unit": "mmHg",
                "status": bp_status,
                "delta": bp_delta,
                "direction": bp_dir,
            }
        )

    # Temperature shown in its recorded unit (°F or °C) while classified in °C.
    curr_temp_c, prev_temp_c = _latest_and_prev("temperature_c")
    curr_temp_raw, prev_temp_raw = _latest_and_prev("temperature_raw")
    if curr_temp_c is not None:
        temp_status = _classify_vital_status("temperature_c", curr_temp_c)
        use_f = curr_temp_raw is not None and curr_temp_raw > 45.0
        unit = "°F" if use_f else "°C"
        display_val = curr_temp_raw if use_f else curr_temp_c
        prev_display = (
            (prev_temp_raw if (prev_temp_raw is not None and prev_temp_raw > 45.0) else (prev_temp_c * 9.0 / 5.0 + 32.0 if prev_temp_c is not None else None))
            if use_f
            else prev_temp_c
        )
        t_delta, t_dir = _format_delta(prev_display, display_val, unit, decimals=1)
        priority_vitals.append(
            {
                "key": "temperature",
                "name": "Temperature",
                "value": _format_num(display_val, 1),
                "unit": unit,
                "status": temp_status,
                "delta": t_delta,
                "direction": t_dir,
            }
        )

    for key, label, unit, decimals in vital_specs:
        curr_v, prev_v = _latest_and_prev(key)
        if curr_v is None:
            continue
        status = _classify_vital_status(key, curr_v)
        delta_str, direction = _format_delta(prev_v, curr_v, unit, decimals=decimals)
        priority_vitals.append(
            {
                "key": key,
                "name": label,
                "value": _format_num(curr_v, decimals),
                "unit": unit,
                "status": status,
                "delta": delta_str,
                "direction": direction,
            }
        )

    # Sort CRITICAL -> ABNORMAL -> NORMAL (preserving clinical priority within each tier).
    priority_vitals.sort(key=lambda item: STATUS_ORDER.get(item["status"], 2))

    # Build criticalLabFlags list from abnormal/critical CBC, KFT, LFT, ABG, ECG values.
    critical_lab_flags: List[str] = []

    def _add_flag(msg: str):
        if msg not in critical_lab_flags:
            critical_lab_flags.append(msg)

    ph = merged_latest.get("ph")
    pco2 = merged_latest.get("pco2")
    po2 = merged_latest.get("po2")
    hco3 = merged_latest.get("hco3")
    lactate = merged_latest.get("lactate")
    potassium = merged_latest.get("potassium")
    sodium = merged_latest.get("sodium")
    creatinine = merged_latest.get("creatinine")
    urea = merged_latest.get("urea")
    alt = merged_latest.get("alt")
    ast = merged_latest.get("ast")
    bili = merged_latest.get("bilirubinTotal")
    wbc = merged_latest.get("wbc")
    hb = merged_latest.get("hemoglobin")
    plt = merged_latest.get("platelets")
    ecg = merged_latest.get("ecgSummary")

    if ph is not None and ph < 7.30:
        _add_flag(f"ABG Acidemia: pH {ph:g} (< 7.30)")
    if ph is not None and ph > 7.50:
        _add_flag(f"ABG Alkalemia: pH {ph:g} (> 7.50)")
    if pco2 is not None and pco2 > 50:
        _add_flag(f"Hypercapnia: pCO2 {pco2:g} mmHg (> 50)")
    if po2 is not None and po2 < 60:
        _add_flag(f"Hypoxemia on ABG: pO2 {po2:g} mmHg (< 60)")
    if hco3 is not None and hco3 < 18:
        _add_flag(f"Low Bicarbonate: HCO3 {hco3:g} mEq/L (< 18)")
    if lactate is not None and lactate > 2.0:
        _add_flag(f"Elevated Lactate: {lactate:g} mmol/L (> 2.0)")
    if potassium is not None and potassium > 5.5:
        _add_flag(f"Hyperkalemia: K+ {potassium:g} mEq/L (> 5.5)")
    if potassium is not None and potassium < 3.0:
        _add_flag(f"Hypokalemia: K+ {potassium:g} mEq/L (< 3.0)")
    if sodium is not None and (sodium < 128 or sodium > 150):
        _add_flag(f"Dysnatremia: Na+ {sodium:g} mEq/L")
    if creatinine is not None and creatinine > 1.5:
        _add_flag(f"Elevated Creatinine: {creatinine:g} mg/dL (AKI risk)")
    if urea is not None and urea > 60:
        _add_flag(f"Elevated Blood Urea: {urea:g} mg/dL")
    if alt is not None and alt > 200:
        _add_flag(f"Markedly Elevated ALT/SGPT: {alt:g} U/L (> 200)")
    if ast is not None and ast > 200:
        _add_flag(f"Markedly Elevated AST/SGOT: {ast:g} U/L (> 200)")
    if bili is not None and bili > 2.0:
        _add_flag(f"Hyperbilirubinemia: Total Bilirubin {bili:g} mg/dL")
    if wbc is not None and wbc > 11000:
        _add_flag(f"Leukocytosis: WBC/TLC {wbc:,.0f} /uL")
    if wbc is not None and wbc < 4000:
        _add_flag(f"Leukopenia: WBC/TLC {wbc:,.0f} /uL")
    if hb is not None and hb < 10.0:
        _add_flag(f"Anemia: Hemoglobin {hb:g} g/dL")
    if plt is not None and plt < 100000:
        _add_flag(f"Thrombocytopenia: Platelets {plt:,.0f} /uL")
    if isinstance(ecg, str) and ecg.strip():
        _add_flag(f"ECG Finding: {ecg.strip()}")

    # Escalate acuity if any critical vital or lab is present.
    has_critical_vital = any(v["status"] == "CRITICAL" for v in priority_vitals)
    if has_critical_vital or news2_score >= 7:
        risk_score = max(risk_score, 0.85)
    elif critical_lab_flags or news2_score >= 5:
        risk_score = max(risk_score, 0.65)

    acuity_level = (
        "CRITICAL"
        if risk_score > 0.8
        else "HIGH"
        if risk_score > 0.6
        else "MODERATE"
        if risk_score > 0.4
        else "LOW"
    )

    # Concise 2-3 factual clinical summary bullets.
    clinical_summary: List[str] = []
    critical_items = [v for v in priority_vitals if v["status"] == "CRITICAL"]
    abnormal_items = [v for v in priority_vitals if v["status"] == "ABNORMAL"]

    if critical_items:
        top_crit = ", ".join(
            f"{v['name']} {v['value']}{(' ' + v['unit']) if v['unit'] else ''}"
            + (f" ({v['delta']})" if v.get("delta") else "")
            for v in critical_items[:3]
        )
        clinical_summary.append(
            f"{acuity_level} acuity (NEWS2 {news2_score}): Immediate physiological red flags detected — {top_crit}."
        )
    elif abnormal_items:
        top_abn = ", ".join(
            f"{v['name']} {v['value']}{(' ' + v['unit']) if v['unit'] else ''}"
            for v in abnormal_items[:3]
        )
        clinical_summary.append(
            f"{acuity_level} acuity (NEWS2 {news2_score}): Abnormal markers noted — {top_abn}."
        )
    else:
        clinical_summary.append(
            f"{acuity_level} acuity (NEWS2 {news2_score}): Recorded baseline vitals are currently within routine ranges."
        )

    if critical_lab_flags:
        clinical_summary.append(
            f"Key lab/diagnostic abnormalities ({len(critical_lab_flags)}): {'; '.join(critical_lab_flags[:3])}."
        )
    elif reason:
        clinical_summary.append(f"Reported emergency context: {reason.strip()}.")

    trend_notes = [
        f"{v['name']} ({v['delta']})"
        for v in priority_vitals
        if v.get("delta") and v.get("direction") in ("up", "down") and v["status"] != "NORMAL"
    ]
    if trend_notes:
        clinical_summary.append(f"Notable multi-record trends across {len(ordered_records)} records: {', '.join(trend_notes[:3])}.")
    elif reason and len(clinical_summary) < 3 and not any(reason.strip() in s for s in clinical_summary):
        clinical_summary.append(f"Triggering emergency reason: {reason.strip()}.")
    elif merged_latest.get("symptoms") and len(clinical_summary) < 3:
        clinical_summary.append(f"Most recent documented symptoms: {str(merged_latest['symptoms']).strip()}.")

    clinical_summary = clinical_summary[:3]

    # Supportive clinical monitoring prompts (decision support, never autonomous diagnosis).
    attention_areas: List[str] = []

    def _add_attention(prompt: str):
        if prompt not in attention_areas:
            attention_areas.append(prompt)

    spo2_val = merged_latest.get("spo2")
    if (spo2_val is not None and spo2_val < 95) or (pco2 is not None and pco2 > 50) or (ph is not None and ph < 7.30):
        _add_attention("Assess airway, oxygenation target, work of breathing, and consider repeat pulse oximetry / ABG.")
    if (curr_sys is not None and curr_sys < 95) or (lactate is not None and lactate > 2.0):
        _add_attention("Monitor hemodynamic perfusion, repeat blood pressure, and evaluate fluid/sepsis status.")
    if (merged_latest.get("heart_rate") is not None and (merged_latest["heart_rate"] > 120 or merged_latest["heart_rate"] < 50)) or (potassium is not None and potassium > 5.5) or ecg:
        _add_attention("Verify continuous ECG rhythm monitoring and correlate with serum electrolytes.")
    if (creatinine is not None and creatinine > 1.5) or (alt is not None and alt > 200) or (ast is not None and ast > 200):
        _add_attention("Review renal/hepatic clearance before dosing medications and monitor repeat KFT/LFT panel.")
    if (wbc is not None and (wbc > 12000 or wbc < 4000)) or (curr_temp_c is not None and (curr_temp_c >= 38.5 or curr_temp_c <= 35.5)):
        _add_attention("Evaluate infectious source, temperature trend, and serial CBC/inflammatory markers.")
    if merged_latest.get("blood_sugar") is not None and (merged_latest["blood_sugar"] < 70 or merged_latest["blood_sugar"] > 250):
        _add_attention("Confirm point-of-care capillary blood glucose and check ketones/electrolytes if hyperglycemic.")
    if not attention_areas:
        _add_attention("Perform bedside vital re-check and review medication list and allergy history.")

    return {
        "acuityLevel": acuity_level,
        "news2Score": news2_score,
        "news2Breakdown": news2_breakdown,
        "riskScore": round(float(risk_score), 4),
        "priorityVitals": priority_vitals,
        "criticalLabFlags": critical_lab_flags,
        "clinicalSummary": clinical_summary,
        "immediateAttentionAreas": attention_areas[:4],
        "clinicalNotes": clinical_notes,
        "activeMedications": active_meds,
        "allergies": allergies,
        "reason": reason or "",
        "recordsAnalyzed": len(ordered_records),
        "disclaimer": DISCLAIMER,
        "source": "ai-emergency-brief",
    }
