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
    from PIL import Image, ImageOps
    PIL_AVAILABLE = True
except ImportError:
    Image = None
    ImageOps = None
    PIL_AVAILABLE = False

try:
    import pytesseract
    PYTESSERACT_AVAILABLE = True
except ImportError:
    pytesseract = None
    PYTESSERACT_AVAILABLE = False

try:
    import cv2
    import numpy as np
    CV2_AVAILABLE = True
except ImportError:
    cv2 = None
    np = None
    CV2_AVAILABLE = False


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


def _deskew_gray(gray):
    """Estimate and correct small document skew (rotated ECG slips / angled photos)."""
    if not CV2_AVAILABLE:
        return gray
    try:
        # Use (x, y) coordinates of dark text pixels so minAreaRect reports true image-plane skew.
        ys, xs = np.where(gray < 180)
        if xs.shape[0] < 80:
            return gray
        coords = np.column_stack((xs, ys)).astype(np.float32)
        rect = cv2.minAreaRect(coords)
        (_, _), (rw, rh), angle = rect
        # Normalize OpenCV 4.5+/5.x angle in (0, 90] into small skew in [-45, 45].
        if angle > 45:
            angle = angle - 90.0
        elif angle < -45:
            angle = angle + 90.0
        # Only correct plausible page skew, never rotate normal upright scans.
        if 0.5 < abs(angle) < 20:
            h, w = gray.shape[:2]
            matrix = cv2.getRotationMatrix2D((w // 2, h // 2), angle, 1.0)
            gray = cv2.warpAffine(
                gray,
                matrix,
                (w, h),
                flags=cv2.INTER_CUBIC,
                borderMode=cv2.BORDER_REPLICATE,
            )
    except Exception as exc:  # pragma: no cover - defensive
        logger.debug("Deskew skipped: %s", exc)
    return gray


def _preprocess_image_bytes(image_bytes: bytes, warnings: List[str]):
    """Return a contrast-enhanced, deskewed PIL image for OCR (or None)."""
    if not CV2_AVAILABLE or not PIL_AVAILABLE:
        return None
    try:
        with Image.open(io.BytesIO(image_bytes)) as pil_img:
            # Honour EXIF orientation from phone cameras before OpenCV sees it.
            pil_img = ImageOps.exif_transpose(pil_img).convert("RGB")
            rgb = np.array(pil_img)
        bgr = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
        gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
        gray = _deskew_gray(gray)
        # CLAHE lifts faint print / watermarks; adaptive threshold removes shading.
        clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))
        gray = clahe.apply(gray)
        thresholded = cv2.adaptiveThreshold(
            gray,
            255,
            cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
            cv2.THRESH_BINARY,
            31,
            15,
        )
        return Image.fromarray(thresholded)
    except Exception as exc:
        logger.debug("OpenCV preprocessing skipped: %s", exc)
        warnings.append("Image preprocessing was skipped; OCR ran on the original image.")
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
        processed = _preprocess_image_bytes(image_bytes, warnings)
        if processed is not None:
            text = pytesseract.image_to_string(processed) or ""
            if len(text.strip()) >= 20:
                return text
        # Fallback to the untouched image if preprocessing lost the text.
        with Image.open(io.BytesIO(image_bytes)) as img:
            rgb_img = ImageOps.exif_transpose(img).convert("RGB")
            return pytesseract.image_to_string(rgb_img) or ""
    except Exception as exc:
        logger.warning("Image OCR failed: %s", exc)
        warnings.append(f"Image OCR failed: {exc}")
        return ""


# Header-level PII patterns. Only applied to the top of the document so that
# clinical values further down (which may contain digits) are never touched.
_PII_HEADER_PATTERNS = [
    (r"(?im)^\s*(?:patient\s*name|name\s*of\s*patient|pt\.?\s*name|name)\s*[:\-–]\s*.+$", "Patient Name: [REDACTED]"),
    (r"(?im)^\s*(?:uhid|mrn|hospital\s*id|patient\s*id|abha(?:\s*(?:id|no|number))?|aadhaar(?:\s*(?:no|number))?|reg(?:istration)?\s*(?:no|number|id)?)\s*[:\-–]\s*.+$", "UHID: [REDACTED]"),
    (r"(?im)^\s*(?:mobile|mob\.?|phone|ph\.?|tel(?:ephone)?|contact|cell)\s*(?:no\.?|number)?\s*[:\-–]\s*.+$", "Phone: [REDACTED]"),
    (r"(?im)^\s*(?:e-?mail(?:\s*id)?)\s*[:\-–]\s*.+$", "Email: [REDACTED]"),
    (r"(?im)^\s*(?:address|addr\.?|residence)\s*[:\-–]\s*.+$", "Address: [REDACTED]"),
]


def mask_header_pii(text: str) -> str:
    """Redact common patient identifiers from the header lines of a report."""
    if not text:
        return text
    lines = text.split("\n")
    head_limit = min(len(lines), 25)
    for idx in range(head_limit):
        for pattern, replacement in _PII_HEADER_PATTERNS:
            if re.search(pattern, lines[idx], re.IGNORECASE):
                lines[idx] = replacement
                break
    return "\n".join(lines)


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


LAB_METRIC_KEYS = [
    "wbc",
    "hemoglobin",
    "platelets",
    "neutrophils",
    "urea",
    "creatinine",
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
    "ecgSummary",
]

# Each entry: metric key -> (label regex, numeric-range guard). Only labelled
# lines are parsed so we never pick up unrelated numbers from the report body.
_LAB_NUMERIC_PATTERNS = {
    "wbc": (
        r"\b(?:wbc|tlc|total\s*leucocyte\s*count|total\s*leukocyte\s*count|white\s*blood\s*(?:cell)?\s*count)\b",
        (0.1, 50000.0),
    ),
    "hemoglobin": (
        r"\b(?:hemoglobin|haemoglobin|hgb|hb)\b",
        (2.0, 25.0),
    ),
    "platelets": (
        r"\b(?:platelet(?:s)?\s*count|platelets?|plt)\b",
        (1.0, 1000000.0),
    ),
    "neutrophils": (
        r"\b(?:neutrophils?|neutrophil\s*percentage)\b",
        (0.0, 100.0),
    ),
    "urea": (
        r"\b(?:blood\s*urea|urea|bun)\b",
        (1.0, 400.0),
    ),
    "creatinine": (
        r"\b(?:serum\s*creatinine|creatinine|creat)\b",
        (0.1, 25.0),
    ),
    "sodium": (
        r"\b(?:serum\s*sodium|sodium|na\+?)\b",
        (80.0, 200.0),
    ),
    "potassium": (
        r"\b(?:serum\s*potassium|potassium|k\+?)\b",
        (1.0, 12.0),
    ),
    "bilirubinTotal": (
        r"\b(?:total\s*bilirubin|bilirubin\s*[-–]?\s*total|bilirubin\s*\(total\)|s\.?\s*bilirubin)\b",
        (0.0, 60.0),
    ),
    "alt": (
        r"\b(?:alt|sgpt|s\.?g\.?p\.?t\.?|alanine\s*aminotransferase)\b",
        (0.0, 5000.0),
    ),
    "ast": (
        r"\b(?:ast|sgot|s\.?g\.?o\.?t\.?|aspartate\s*aminotransferase)\b",
        (0.0, 5000.0),
    ),
    "albumin": (
        r"\b(?:serum\s*albumin|albumin)\b",
        (0.5, 8.0),
    ),
    "ph": (
        r"\b(?:arterial\s*)?ph\b",
        (6.5, 8.0),
    ),
    "pco2": (
        r"\b(?:pco2|p\.?c\.?o2|partial\s*pressure\s*of\s*carbon\s*dioxide)\b",
        (5.0, 150.0),
    ),
    "po2": (
        r"\b(?:po2|p\.?o2|partial\s*pressure\s*of\s*oxygen)\b",
        (10.0, 700.0),
    ),
    "hco3": (
        r"\b(?:hco3|bicarbonate|bicarb)\b",
        (1.0, 60.0),
    ),
    "lactate": (
        r"\b(?:lactate|lactic\s*acid)\b",
        (0.0, 30.0),
    ),
}


def _to_float(raw: str) -> Optional[float]:
    try:
        return float(str(raw).replace(",", "").strip())
    except (TypeError, ValueError):
        return None


def _parse_lab_metrics(text: str) -> Dict[str, Optional[float]]:
    """Extract CBC / KFT / LFT / ABG numeric markers from labelled lines."""
    metrics: Dict[str, Optional[float]] = {key: None for key in LAB_METRIC_KEYS if key != "ecgSummary"}
    for key, (label_re, (low, high)) in _LAB_NUMERIC_PATTERNS.items():
        # Value may sit on the same line as the label, optionally with units.
        pattern = re.compile(
            rf"{label_re}[^\n\d]{{0,24}}?(\d[\d,]*(?:\.\d+)?)",
            re.IGNORECASE,
        )
        for match in pattern.finditer(text):
            value = _to_float(match.group(1))
            if value is not None and low <= value <= high:
                metrics[key] = value
                break
    return metrics


def _parse_ecg_summary(text: str) -> Optional[str]:
    """Capture a printed ECG impression / rhythm statement when present."""
    patterns = [
        r"(?im)^[^\n]*\b(?:abnormal\s+ecg|st[-\s]?t\s+abnormality|qtc\s*(?:prolonged|shortened)?)\b[^\n]*$",
        r"(?im)\becg\s*(?:impression|findings?|report|diagnosis)\s*[:\-–]\s*([^\n]+)",
        r"(?im)\b(?:sinus\s+(?:tachycardia|bradycardia|arrhythmia|rhythm))\b[^\n]*",
    ]
    for pattern in patterns:
        match = re.search(pattern, text, re.IGNORECASE)
        if match:
            value = match.group(1) if match.lastindex else match.group(0)
            value = re.sub(r"\s+", " ", value).strip(" .;,-")
            if value:
                return value[:200]
    return None


def _detect_document_category(text: str, metrics: Dict[str, Optional[float]]) -> str:
    """Infer the Indian-hospital report category from headers and parsed values."""
    lower = text.lower()
    has_ecg = bool(re.search(r"\b(?:ecg|ekg|electrocardiogram)\b", lower))
    if has_ecg or metrics.get("ecgSummary"):
        return "ECG"
    if re.search(r"\b(?:arterial\s*blood\s*gas|abg|blood\s*gas)\b", lower) or any(
        metrics.get(k) is not None for k in ("ph", "pco2", "po2", "hco3", "lactate")
    ):
        return "ABG"
    if re.search(r"\b(?:complete\s*blood\s*count|cbc|haemogram|hemogram)\b", lower) or any(
        metrics.get(k) is not None for k in ("wbc", "hemoglobin", "platelets", "neutrophils")
    ):
        return "CBC"
    if re.search(
        r"\b(?:kidney\s*function|liver\s*function|kft|lft|renal\s*(?:function|profile)|hepatic\s*(?:function|profile))\b",
        lower,
    ) or any(
        metrics.get(k) is not None
        for k in ("urea", "creatinine", "sodium", "potassium", "bilirubinTotal", "alt", "ast", "albumin")
    ):
        return "KFT/LFT"
    if re.search(r"\b(?:emergency|casualty|er\s*sheet|opd|out[-\s]?patient|triage)\b", lower):
        return "ER/OPD Sheet"
    return "General"


def parse_medical_text(raw_text: str) -> Tuple[Dict, List[str]]:
    """Parse extracted clinical text into CareVault's structured record fields."""
    extracted: Dict[str, Optional[object]] = {
        "title": None,
        "recordType": None,
        "documentCategory": "General",
        "age": None,
        "bloodPressure": None,
        "systolicBp": None,
        "diastolicBp": None,
        "heartRate": None,
        "spo2": None,
        "temperature": None,
        "temperatureUnit": None,
        "bloodSugar": None,
        "symptoms": None,
        "diagnosis": None,
        "notes": None,
        "labMetrics": None,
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

    # 4b. SpO2 / Oxygen Saturation (e.g., SpO2: 94%, SPO2: 48% on RA, SO2c 91%)
    spo2_patterns = [
        r"\b(?:sp\s*o2|sao2|so2\s*c?|oxygen\s*saturation|o2\s*sat(?:uration)?)\s*[:\-–=]?\s*(\d{1,3}(?:\.\d+)?)\s*%?",
        r"\b(\d{2,3})\s*%\s*(?:on\s*(?:ra|room\s*air)|spo2|sao2)\b",
        r"\b(?:spo2|sao2)\b[^\n\d]{0,20}(\d{2,3})\b",
    ]
    for pat in spo2_patterns:
        m = re.search(pat, text, re.IGNORECASE)
        if m:
            val = int(round(float(m.group(1))))
            if 30 <= val <= 100:
                extracted["spo2"] = val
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
        r"\b(?:blood\s*sugar|fasting\s*blood\s*sugar|random\s*blood\s*sugar|blood\s*glucose|fasting\s*glucose|random\s*glucose|post[\s-]*prandial\s*glucose|glucose|fbs|rbs|ppbs|grbs)\s*[:\-–=]?\s*(\d{2,3}(?:\.\d{1,2})?)(?:\s*mg\s*/\s*d[lL])?\b",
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
        [r"clinical\s*notes?", r"notes?", r"remarks?", r"advice", r"recommendations?", r"treatment\s*plan", r"plan"],
    )

    # 8. Lab / ABG / ECG metrics (only populate recognised values)
    lab_metrics = _parse_lab_metrics(text)
    ecg_summary = _parse_ecg_summary(text)
    if ecg_summary:
        lab_metrics["ecgSummary"] = ecg_summary
    if any(value is not None for value in lab_metrics.values()):
        extracted["labMetrics"] = lab_metrics

    # 9. Document category (CBC / KFT/LFT / ABG / ECG / ER-OPD / General)
    extracted["documentCategory"] = _detect_document_category(text, lab_metrics)

    primary_keys = [
        "title",
        "recordType",
        "age",
        "bloodPressure",
        "heartRate",
        "spo2",
        "temperature",
        "bloodSugar",
        "symptoms",
        "diagnosis",
        "notes",
    ]
    recognized_fields = [k for k in primary_keys if extracted.get(k) is not None]
    if extracted.get("labMetrics"):
        for key in LAB_METRIC_KEYS:
            if extracted["labMetrics"].get(key) is not None:
                recognized_fields.append(key)
    return extracted, recognized_fields


def extract_record_from_bytes(
    file_bytes: bytes,
    filename: Optional[str] = None,
    content_type: Optional[str] = None,
    mask_pii: bool = True,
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

    # Strip header identifiers (name / UHID / phone / address) before the text
    # leaves the service, while keeping all clinical values intact.
    if mask_pii and raw_text.strip():
        raw_text = mask_header_pii(raw_text)

    extracted, recognized_fields = parse_medical_text(raw_text)

    ocr_failed = any(
        "image ocr failed" in w.lower() or "tesseract" in w.lower()
        for w in warnings
    )
    if kind == "image" and not ocr_failed and len(raw_text.strip()) < 40:
        warnings.append(
            "This image appears handwritten or low-resolution, so few values were recognised. Please review the document and enter key vitals manually."
        )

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
