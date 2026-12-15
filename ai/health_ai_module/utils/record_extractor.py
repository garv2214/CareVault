"""
Medical Record Extractor - Extracts text from PDFs & images (with OCR fallback)
and maps clinical values into structured CareVault record fields.
"""

import io
import os
import re
import shutil
import logging
from typing import Dict, List, Optional, Tuple

logger = logging.getLogger(__name__)

ALLOWED_MIME_TYPES = {
    "application/pdf",
    "image/jpeg",
    "image/jpg",
    "image/png",
    "image/webp",
}

ALLOWED_EXTENSIONS = {".pdf", ".jpg", ".jpeg", ".png", ".webp"}
MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024  # 10 MB

try:
    from pypdf import PdfReader
    PYPDF_AVAILABLE = True
except ImportError:
    PdfReader = None
    PYPDF_AVAILABLE = False

try:
    from PIL import Image
    PIL_AVAILABLE = True
except ImportError:
    Image = None
    PIL_AVAILABLE = False

try:
    import pytesseract
    PYTESSERACT_AVAILABLE = True
except ImportError:
    pytesseract = None
    PYTESSERACT_AVAILABLE = False


def is_tesseract_available() -> bool:
    """Return True if both pytesseract and the native tesseract binary are available."""
    if not PYTESSERACT_AVAILABLE or not PIL_AVAILABLE:
        return False
    return shutil.which("tesseract") is not None


def _detect_file_kind(filename: Optional[str], content_type: Optional[str]) -> Optional[str]:
    ct = (content_type or "").split(";")[0].strip().lower()
    ext = os.path.splitext((filename or "").lower())[1]

    if ct == "application/pdf" or ext == ".pdf":
        return "pdf"
    if ct in {"image/jpeg", "image/jpg", "image/png", "image/webp"} or ext in {".jpg", ".jpeg", ".png", ".webp"}:
        return "image"
    return None


def _ocr_image_bytes(image_bytes: bytes, warnings: List[str]) -> str:
    if not PIL_AVAILABLE:
        warnings.append("Pillow is not installed; unable to process image files.")
        return ""
    if not is_tesseract_available():
        warnings.append(
            "Image OCR requires the native 'tesseract' binary (e.g., install with 'brew install tesseract' on macOS or 'apt install tesseract-ocr' on Linux). Text-based PDFs still work without Tesseract."
        )
        return ""
    try:
        with Image.open(io.BytesIO(image_bytes)) as img:
            # Convert to RGB for consistent OCR across PNG/WEBP/RGBA modes
            rgb_img = img.convert("RGB")
            return pytesseract.image_to_string(rgb_img) or ""
    except Exception as exc:
        logger.warning("Image OCR failed: %s", exc)
        warnings.append(f"Image OCR failed: {exc}")
        return ""


def _extract_pdf_text(file_bytes: bytes, warnings: List[str]) -> str:
    if not PYPDF_AVAILABLE:
        warnings.append("pypdf is not installed; unable to extract text from PDFs.")
        return ""

    try:
        reader = PdfReader(io.BytesIO(file_bytes))
    except Exception as exc:
        logger.warning("PDF parsing failed: %s", exc)
        warnings.append(f"Could not read PDF file: {exc}")
        return ""

    pages_text: List[str] = []
    for page in reader.pages:
        try:
            txt = page.extract_text() or ""
            if txt.strip():
                pages_text.append(txt)
        except Exception as exc:
            logger.debug("Page text extraction warning: %s", exc)

    combined = "\n".join(pages_text).strip()
    if len(combined) >= 20:
        return combined

    # Sparse/empty selectable text -> likely a scanned PDF; attempt OCR on embedded page images
    ocr_chunks: List[str] = []
    found_images = False
    tesseract_ok = is_tesseract_available()

    for page in reader.pages:
        try:
            images = getattr(page, "images", []) or []
            for img_obj in images:
                found_images = True
                if tesseract_ok and getattr(img_obj, "data", None):
                    chunk = _ocr_image_bytes(img_obj.data, warnings)
                    if chunk.strip():
                        ocr_chunks.append(chunk.strip())
        except Exception as exc:
            logger.debug("PDF image extraction warning: %s", exc)

    if ocr_chunks:
        return "\n".join(ocr_chunks).strip()

    if not combined:
        if found_images and not tesseract_ok:
            warnings.append(
                "This PDF appears to be scanned (no selectable text). Image OCR requires the native 'tesseract' binary."
            )
        else:
            warnings.append(
                "No selectable text was found in this PDF. Please verify the file or enter vitals manually."
            )
    return combined


def _extract_labeled_section(text: str, labels: List[str], max_len: int = 400) -> Optional[str]:
    label_pattern = "|".join(labels)
    # Match label: value up to end of line or next known clinical section label
    pattern = re.compile(
        rf"(?:^|\n)\s*(?:{label_pattern})\s*[:\-–]\s*(.+)",
        re.IGNORECASE,
    )
    match = pattern.search(text)
    if not match:
        return None
    value = re.sub(r"\s+", " ", match.group(1)).strip(" .;,-")
    if not value:
        return None
    return value[:max_len]


def _detect_record_type(text: str) -> Tuple[Optional[str], Optional[str]]:
    known_types = [
        ("Discharge Summary", r"\bdischarge\s+summary\b"),
        ("Lab Report", r"\b(?:lab(?:oratory)?\s+report|pathology\s+report|blood\s+test\s+report|diagnostic\s+report)\b"),
        ("Prescription", r"\b(?:prescription|rx\b|medications?\s+prescribed)\b"),
        ("Radiology Report", r"\b(?:radiology|x-?ray|mri|ct\s+scan|ultrasound)\s+report\b"),
        ("Clinical Summary", r"\b(?:clinical\s+summary|consultation\s+note|outpatient\s+summary|medical\s+report)\b"),
    ]
    for canonical, pat in known_types:
        if re.search(pat, text, re.IGNORECASE):
            return canonical, canonical

    explicit_title = _extract_labeled_section(text, [r"report\s*type", r"document\s*type", r"title"], max_len=100)
    if explicit_title:
        return explicit_title, explicit_title
    return None, None


def parse_medical_text(raw_text: str) -> Tuple[Dict, List[str]]:
    """Parse extracted clinical text into CareVault's structured record fields."""
    extracted: Dict[str, Optional[object]] = {
        "title": None,
        "recordType": None,
        "age": None,
        "bloodPressure": None,
        "systolicBp": None,
        "diastolicBp": None,
        "heartRate": None,
        "temperature": None,
        "temperatureUnit": None,
        "bloodSugar": None,
        "symptoms": None,
        "diagnosis": None,
        "notes": None,
    }

    if not raw_text or not raw_text.strip():
        return extracted, []

    text = raw_text.replace("\r\n", "\n").replace("\r", "\n")

    # 1. Title / Record Type
    title, record_type = _detect_record_type(text)
    extracted["title"] = title
    extracted["recordType"] = record_type

    # 2. Age
    age_patterns = [
        r"\bage(?:\s*/\s*(?:sex|gender))?\s*[:\-–]\s*(\d{1,3})\b",
        r"\b(\d{1,3})\s*(?:years?\s*old|yrs?\b|y/o\b)",
    ]
    for pat in age_patterns:
        m = re.search(pat, text, re.IGNORECASE)
        if m:
            val = int(m.group(1))
            if 1 <= val <= 120:
                extracted["age"] = val
                break

    # 3. Blood Pressure (e.g., BP: 130/85 mmHg, Blood Pressure 120/80, 125/82 mmHg)
    bp_patterns = [
        r"\b(?:blood\s*pressure|b\.?\s*p\.?)\s*[:\-–=]?\s*(\d{2,3})\s*/\s*(\d{2,3})(?:\s*mm\s*hg)?\b",
        r"\b(\d{2,3})\s*/\s*(\d{2,3})\s*mm\s*hg\b",
    ]
    for pat in bp_patterns:
        m = re.search(pat, text, re.IGNORECASE)
        if m:
            sys_bp, dia_bp = int(m.group(1)), int(m.group(2))
            if 60 <= sys_bp <= 260 and 30 <= dia_bp <= 180 and sys_bp > dia_bp:
                extracted["bloodPressure"] = f"{sys_bp}/{dia_bp}"
                extracted["systolicBp"] = sys_bp
                extracted["diastolicBp"] = dia_bp
                break

    # 4. Heart Rate (e.g., Heart Rate: 78 bpm, Pulse: 82, HR 76 bpm)
    hr_patterns = [
        r"\b(?:heart\s*rate|pulse\s*rate|pulse|h\.?\s*r\.?)\s*[:\-–=]?\s*(\d{2,3})(?:\s*(?:bpm|beats?/min|/min))?\b",
        r"\b(\d{2,3})\s*bpm\b",
    ]
    for pat in hr_patterns:
        m = re.search(pat, text, re.IGNORECASE)
        if m:
            hr = int(m.group(1))
            if 30 <= hr <= 240:
                extracted["heartRate"] = hr
                break

    # 5. Temperature (e.g., Temp: 98.6 °F, Temperature: 37.2 °C, 99.1 F)
    temp_patterns = [
        r"\b(?:body\s*)?temp(?:erature)?\s*[:\-–=]?\s*(\d{2,3}(?:\.\d{1,2})?)\s*(?:°|deg(?:rees?)?)?\s*([CF])?\b",
        r"\b(\d{2,3}(?:\.\d{1,2})?)\s*°\s*([CF])\b",
        r"\b(\d{2,3}\.\d{1,2})\s*([CF])\b",
    ]
    for pat in temp_patterns:
        m = re.search(pat, text, re.IGNORECASE)
        if m:
            val = float(m.group(1))
            unit = (m.group(2) or "").upper() or None
            if unit == "F" and 85.0 <= val <= 115.0:
                extracted["temperature"] = val
                extracted["temperatureUnit"] = "F"
                break
            if unit == "C" and 32.0 <= val <= 45.0:
                extracted["temperature"] = val
                extracted["temperatureUnit"] = "C"
                break
            if unit is None:
                if 85.0 <= val <= 115.0:
                    extracted["temperature"] = val
                    extracted["temperatureUnit"] = "F"
                    break
                if 32.0 <= val <= 45.0:
                    extracted["temperature"] = val
                    extracted["temperatureUnit"] = "C"
                    break

    # 6. Blood Sugar / Glucose (e.g., Blood Sugar: 110 mg/dL, FBS: 96, RBS 142, Glucose: 118)
    sugar_patterns = [
        r"\b(?:blood\s*sugar|fasting\s*blood\s*sugar|random\s*blood\s*sugar|blood\s*glucose|fasting\s*glucose|glucose|fbs|rbs|ppbs)\s*[:\-–=]?\s*(\d{2,3}(?:\.\d{1,2})?)(?:\s*mg\s*/\s*d[lL])?\b",
        r"\b(\d{2,3})\s*mg\s*/\s*d[lL]\b",
    ]
    for pat in sugar_patterns:
        m = re.search(pat, text, re.IGNORECASE)
        if m:
            val = int(round(float(m.group(1))))
            if 30 <= val <= 700:
                extracted["bloodSugar"] = val
                break

    # 7. Symptoms, Diagnosis, Notes
    extracted["symptoms"] = _extract_labeled_section(
        text,
        [r"symptoms?", r"chief\s+complaints?", r"presenting\s+complaints?", r"c\s*/\s*o"],
    )
    extracted["diagnosis"] = _extract_labeled_section(
        text,
        [r"(?:final\s+|provisional\s+|primary\s+)?diagnosis", r"clinical\s+impression", r"impression", r"assessment"],
    )
    extracted["notes"] = _extract_labeled_section(
        text,
        [r"clinical\s+notes?", r"notes?", r"remarks?", r"advice", r"recommendations?", r"treatment\s+plan", r"plan"],
    )

    primary_keys = [
        "title",
        "recordType",
        "age",
        "bloodPressure",
        "heartRate",
        "temperature",
        "bloodSugar",
        "symptoms",
        "diagnosis",
        "notes",
    ]
    recognized_fields = [k for k in primary_keys if extracted.get(k) is not None]
    return extracted, recognized_fields


def extract_record_from_bytes(
    file_bytes: bytes,
    filename: Optional[str] = None,
    content_type: Optional[str] = None,
) -> Dict:
    """Extract text from a PDF or image upload and parse CareVault medical fields."""
    warnings: List[str] = []

    if not file_bytes:
        raise ValueError("Uploaded file is empty")
    if len(file_bytes) > MAX_FILE_SIZE_BYTES:
        raise ValueError("File exceeds maximum allowed size of 10 MB")

    kind = _detect_file_kind(filename, content_type)
    if kind is None:
        raise ValueError("Unsupported file type. Allowed formats: PDF, JPEG, PNG, WEBP")

    if kind == "pdf":
        raw_text = _extract_pdf_text(file_bytes, warnings)
    else:
        raw_text = _ocr_image_bytes(file_bytes, warnings)

    extracted, recognized_fields = parse_medical_text(raw_text)

    if raw_text.strip() and not recognized_fields:
        warnings.append(
            "Text was extracted, but no structured vital fields were recognized automatically. Review the extracted text and enter fields manually."
        )

    return {
        "extracted": extracted,
        "recognizedFields": recognized_fields,
        "rawText": raw_text.strip(),
        "warnings": warnings,
    }
