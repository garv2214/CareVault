"""Unit tests for PDF/Image medical record extraction and structured field parsing."""

import io
from unittest.mock import patch
import pytest
from PIL import Image, ImageDraw

from health_ai_module.utils.record_extractor import (
    parse_medical_text,
    extract_record_from_bytes,
    is_tesseract_available,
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
