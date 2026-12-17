"""Unit tests for PDF/Image medical record extraction and structured field parsing."""

import io
from unittest.mock import patch
import pytest
from PIL import Image, ImageDraw

from health_ai_module.utils.record_extractor import (
    parse_medical_text,
    extract_record_from_bytes,
    is_tesseract_available,
    mask_header_pii,
    _preprocess_image_bytes,
    CV2_AVAILABLE,
)


def _build_minimal_pdf(text: str) -> bytes:
    """Create a valid minimal single-page PDF containing selectable text."""
    escaped = text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
    lines = escaped.split("\n")
    content_ops = ["BT", "/F1 12 Tf", "50 750 Td"]
    for idx, line in enumerate(lines):
        if idx > 0:
            content_ops.append("0 -16 Td")
        content_ops.append(f"({line}) Tj")
    content_ops.append("ET")
    stream_bytes = "\n".join(content_ops).encode("latin-1")

    objs = [
        b"1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
        b"2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n",
        b"3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n",
        f"4 0 obj << /Length {len(stream_bytes)} >> stream\n".encode("latin-1") + stream_bytes + b"\nendstream endobj\n",
        b"5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n",
    ]

    buf = io.BytesIO()
    buf.write(b"%PDF-1.4\n")
    offsets = [0]
    for obj in objs:
        offsets.append(buf.tell())
        buf.write(obj)
    xref_start = buf.tell()
    buf.write(f"xref\n0 {len(offsets)}\n".encode("latin-1"))
    buf.write(b"0000000000 65535 f \n")
    for off in offsets[1:]:
        buf.write(f"{off:010d} 00000 n \n".encode("latin-1"))
    buf.write(
        f"trailer << /Size {len(offsets)} /Root 1 0 R >>\nstartxref\n{xref_start}\n%%EOF\n".encode("latin-1")
    )
    return buf.getvalue()


def test_parse_medical_text_extracts_all_structured_fields():
    sample = """
    LAB REPORT
    Patient Age: 52 yrs
    BP: 138/86 mmHg
    Pulse: 84 bpm
    Temperature: 99.4 °F
    FBS: 126 mg/dL
    Symptoms: Mild chest tightness and fatigue
    Diagnosis: Stage 1 Hypertension
    Notes: Continue low-sodium diet and recheck in 2 weeks.
    """
    extracted, recognized = parse_medical_text(sample)

    assert extracted["title"] == "Lab Report"
    assert extracted["recordType"] == "Lab Report"
    assert extracted["age"] == 52
    assert extracted["bloodPressure"] == "138/86"
    assert extracted["systolicBp"] == 138
    assert extracted["diastolicBp"] == 86
    assert extracted["heartRate"] == 84
    assert extracted["temperature"] == 99.4
    assert extracted["temperatureUnit"] == "F"
    assert extracted["bloodSugar"] == 126
    assert "chest tightness" in extracted["symptoms"]
    assert "Hypertension" in extracted["diagnosis"]
    assert "low-sodium" in extracted["notes"]
    assert "bloodPressure" in recognized
    assert "heartRate" in recognized
    assert "bloodSugar" in recognized


def test_parse_medical_text_leaves_unrecognized_fields_null_and_parses_celsius():
    sample = "Temp: 37.2 °C\nHeart Rate: 72 bpm"
    extracted, recognized = parse_medical_text(sample)

    assert extracted["temperature"] == 37.2
    assert extracted["temperatureUnit"] == "C"
    assert extracted["heartRate"] == 72
    assert extracted["bloodPressure"] is None
    assert extracted["bloodSugar"] is None
    assert extracted["symptoms"] is None
    assert extracted["notes"] is None
    assert set(recognized) == {"heartRate", "temperature"}


def test_extract_record_from_pdf_bytes():
    pdf_bytes = _build_minimal_pdf(
        "Discharge Summary\nAge: 46\nBP: 124/80 mmHg\nHeart Rate: 76 bpm\nTemperature: 98.6 F\nBlood Sugar: 108 mg/dL\nDiagnosis: Stable Recovery"
    )
    res = extract_record_from_bytes(pdf_bytes, filename="report.pdf", content_type="application/pdf")

    assert res["extracted"]["title"] == "Discharge Summary"
    assert res["extracted"]["bloodPressure"] == "124/80"
    assert res["extracted"]["heartRate"] == 76
    assert res["extracted"]["temperature"] == 98.6
    assert res["extracted"]["bloodSugar"] == 108
    assert res["extracted"]["diagnosis"] == "Stable Recovery"
    assert res["warnings"] == []
    assert "Discharge Summary" in res["rawText"]


def test_extract_image_graceful_fallback_when_tesseract_missing():
    img = Image.new("RGB", (200, 80), color="white")
    draw = ImageDraw.Draw(img)
    draw.text((10, 20), "BP: 120/80", fill="black")
    buf = io.BytesIO()
    img.save(buf, format="PNG")

    with patch("health_ai_module.utils.record_extractor.is_tesseract_available", return_value=False):
        res = extract_record_from_bytes(buf.getvalue(), filename="scan.png", content_type="image/png")

    assert res["rawText"] == ""
    assert res["recognizedFields"] == []
    assert any("tesseract" in w.lower() for w in res["warnings"])


def test_extract_rejects_unsupported_file_type_and_empty_file():
    with pytest.raises(ValueError, match="Unsupported file type"):
        extract_record_from_bytes(b"hello", filename="notes.txt", content_type="text/plain")

    with pytest.raises(ValueError, match="empty"):
        extract_record_from_bytes(b"", filename="empty.pdf", content_type="application/pdf")


@pytest.mark.skipif(not is_tesseract_available(), reason="Tesseract binary not installed")
def test_extract_image_ocr_runs_cleanly_when_tesseract_available():
    img = Image.new("RGB", (320, 120), color="white")
    draw = ImageDraw.Draw(img)
    draw.text((20, 30), "BP: 130/85 mmHg", fill="black")
    buf = io.BytesIO()
    img.save(buf, format="PNG")

    res = extract_record_from_bytes(buf.getvalue(), filename="vitals.png", content_type="image/png")
    assert "extracted" in res
    assert "recognizedFields" in res
    assert "warnings" in res


def test_parse_cbc_report_extracts_lab_metrics_and_category():
    sample = """
    COMPLETE BLOOD COUNT
    Hemoglobin: 9.2 g/dL
    Total Leucocyte Count: 12,400 /uL
    Platelet Count: 1,20,000
    Neutrophils: 82%
    """
    extracted, recognized = parse_medical_text(sample)
    assert extracted["documentCategory"] == "CBC"
    labs = extracted["labMetrics"]
    assert labs["hemoglobin"] == 9.2
    assert labs["wbc"] == 12400.0
    assert labs["platelets"] == 120000.0
    assert labs["neutrophils"] == 82.0
    assert "labMetrics" not in recognized
    assert {"wbc", "hemoglobin", "platelets", "neutrophils"}.issubset(set(recognized))


def test_parse_kft_lft_report_extracts_lab_metrics():
    sample = """
    KIDNEY FUNCTION TEST
    Urea: 78 mg/dL
    Serum Creatinine: 2.4 mg/dL
    Sodium: 132 mEq/L
    Potassium: 5.8 mEq/L
    LIVER FUNCTION TEST
    Total Bilirubin: 2.1 mg/dL
    ALT/SGPT: 245 U/L
    AST/SGOT: 210 U/L
    Albumin: 3.1 g/dL
    """
    extracted, _ = parse_medical_text(sample)
    assert extracted["documentCategory"] == "KFT/LFT"
    labs = extracted["labMetrics"]
    assert labs["urea"] == 78.0
    assert labs["creatinine"] == 2.4
    assert labs["sodium"] == 132.0
    assert labs["potassium"] == 5.8
    assert labs["bilirubinTotal"] == 2.1
    assert labs["alt"] == 245.0
    assert labs["ast"] == 210.0
    assert labs["albumin"] == 3.1
    # Urea/bilirubin in mg/dL must not be mistaken for blood sugar
    assert extracted["bloodSugar"] is None


def test_parse_abg_report_extracts_spo2_and_blood_gas_metrics():
    sample = """
    ARTERIAL BLOOD GAS
    pH: 7.26
    pCO2: 55 mmHg
    pO2: 62 mmHg
    HCO3: 19 mEq/L
    Lactate: 3.4 mmol/L
    SpO2: 88% on RA
    """
    extracted, recognized = parse_medical_text(sample)
    assert extracted["documentCategory"] == "ABG"
    assert extracted["spo2"] == 88
    assert "spo2" in recognized
    labs = extracted["labMetrics"]
    assert labs["ph"] == 7.26
    assert labs["pco2"] == 55.0
    assert labs["po2"] == 62.0
    assert labs["hco3"] == 19.0
    assert labs["lactate"] == 3.4


def test_parse_ecg_report_captures_summary_and_category():
    sample = """
    ECG REPORT
    ECG Impression: Abnormal ECG
    ST-T abnormality noted in leads II, III, aVF
    QTc: 480 ms
    """
    extracted, recognized = parse_medical_text(sample)
    assert extracted["documentCategory"] == "ECG"
    assert "Abnormal ECG" in extracted["labMetrics"]["ecgSummary"]
    assert "ecgSummary" in recognized


def test_spo2_variants_are_parsed():
    for text, expected in [
        ("SpO2: 94%", 94),
        ("SPO2: 48% on RA", 48),
        ("SO2c 91%", 91),
    ]:
        extracted, _ = parse_medical_text(text)
        assert extracted["spo2"] == expected


def test_mask_header_pii_redacts_identifiers_but_keeps_clinical_values():
    text = (
        "Patient Name: Ramesh Kumar\n"
        "UHID: 12345678\n"
        "Mobile: 9876543210\n"
        "Address: 12 MG Road, Mumbai\n"
        "BP: 132/84 mmHg\n"
    )
    masked = mask_header_pii(text)
    assert "Ramesh Kumar" not in masked
    assert "12345678" not in masked
    assert "9876543210" not in masked
    assert "MG Road" not in masked
    assert "BP: 132/84 mmHg" in masked


def test_extract_record_from_pdf_masks_pii_in_raw_text():
    pdf_bytes = _build_minimal_pdf(
        "Patient Name: Sita Devi\nUHID: 99887766\nMobile: 9123456780\n"
        "LAB REPORT\nBP: 122/78 mmHg\nHeart Rate: 74 bpm\n"
    )
    res = extract_record_from_bytes(pdf_bytes, filename="lab.pdf", content_type="application/pdf")
    assert "Sita Devi" not in res["rawText"]
    assert "99887766" not in res["rawText"]
    assert "9123456780" not in res["rawText"]
    assert res["extracted"]["bloodPressure"] == "122/78"
    assert res["extracted"]["heartRate"] == 74


@pytest.mark.skipif(not CV2_AVAILABLE, reason="OpenCV not installed")
def test_opencv_preprocessing_returns_enhanced_image():
    # Build a slightly rotated synthetic lab slip to exercise deskew + threshold.
    img = Image.new("RGB", (420, 220), color="white")
    draw = ImageDraw.Draw(img)
    draw.text((20, 40), "Hemoglobin: 11.4 g/dL", fill="black")
    draw.text((20, 80), "Platelets: 180000", fill="black")
    rotated = img.rotate(4, expand=True, fillcolor="white")
    buf = io.BytesIO()
    rotated.save(buf, format="PNG")

    warnings = []
    processed = _preprocess_image_bytes(buf.getvalue(), warnings)
    assert processed is not None
    assert processed.size == rotated.size
    assert processed.mode in ("L", "RGB")


def test_low_spo2_elevates_critical_triage_risk():
    from health_ai_module.predictive_analytics.emergency_predictor import EmergencyPredictor

    critical_score, critical_notes = EmergencyPredictor.critical_overrides(0.05, {"spo2": 85})
    assert critical_score >= 0.8
    assert any("spo2" in note.lower() for note in critical_notes)

    moderate_score, moderate_notes = EmergencyPredictor.critical_overrides(0.05, {"spo2": 92})
    assert moderate_score >= 0.4
    assert moderate_score < 0.8
    assert any("spo2" in note.lower() for note in moderate_notes)

    lab_score, lab_notes = EmergencyPredictor.critical_overrides(
        0.05, {"spo2": 98, "labMetrics": {"pco2": 58, "ph": 7.22, "lactate": 3.5, "potassium": 6.1, "alt": 260}}
    )
    assert lab_score >= 0.7
    assert len(lab_notes) >= 4


def test_mask_header_pii_redacts_short_name_ph_email_and_abha():
    text = (
        "Name: Rajeshwar Rao\n"
        "ABHA ID: 12-3456-7890-1234\n"
        "Ph: +91 9876543210\n"
        "Email: rajesh@example.com\n"
        "BP: 128/82 mmHg\n"
    )
    masked = mask_header_pii(text)
    assert "Rajeshwar" not in masked
    assert "12-3456-7890-1234" not in masked
    assert "9876543210" not in masked
    assert "rajesh@example.com" not in masked
    assert "BP: 128/82 mmHg" in masked


def test_corrupted_pdf_and_image_return_warnings_without_crashing():
    pdf_res = extract_record_from_bytes(b"%PDF-1.4\nCORRUPT", filename="bad.pdf", content_type="application/pdf")
    assert pdf_res["recognizedFields"] == []
    assert any("could not read pdf" in w.lower() for w in pdf_res["warnings"])

    img_res = extract_record_from_bytes(b"\x89PNG\r\n\x1a\nCORRUPT", filename="bad.png", content_type="image/png")
    assert img_res["recognizedFields"] == []
    assert not any("handwritten" in w.lower() for w in img_res["warnings"])
