export const LAB_METRIC_META = {
  wbc: { label: "WBC / TLC", unit: "cells/µL" },
  hemoglobin: { label: "Hemoglobin", unit: "g/dL" },
  platelets: { label: "Platelets", unit: "/µL" },
  neutrophils: { label: "Neutrophils", unit: "%" },
  urea: { label: "Urea", unit: "mg/dL" },
  creatinine: { label: "Creatinine", unit: "mg/dL" },
  sodium: { label: "Sodium", unit: "mEq/L" },
  potassium: { label: "Potassium", unit: "mEq/L" },
  bilirubinTotal: { label: "Total Bilirubin", unit: "mg/dL" },
  alt: { label: "ALT / SGPT", unit: "U/L" },
  ast: { label: "AST / SGOT", unit: "U/L" },
  albumin: { label: "Albumin", unit: "g/dL" },
  ph: { label: "pH", unit: "" },
  pco2: { label: "pCO2", unit: "mmHg" },
  po2: { label: "pO2", unit: "mmHg" },
  hco3: { label: "HCO3", unit: "mEq/L" },
  lactate: { label: "Lactate", unit: "mmol/L" },
  ecgSummary: { label: "ECG Summary", unit: "" },
};

export const LAB_METRIC_ORDER = Object.keys(LAB_METRIC_META);

export function formatLabValue(key, value) {
  if (value === null || value === undefined || value === "") return "";
  const meta = LAB_METRIC_META[key];
  if (key === "ecgSummary") return String(value);
  const numeric = Number(value);
  const display = Number.isNaN(numeric) ? String(value) : String(numeric);
  return meta?.unit ? `${display} ${meta.unit}` : display;
}

function classifyValue(key, value) {
  const v = Number(value);
  if (Number.isNaN(v)) return null;
  switch (key) {
    case "wbc": {
      const scaled = v <= 100 ? v * 1000 : v;
      if (scaled > 20000 || scaled < 2000) return "critical";
      if (scaled > 11000 || scaled < 4000) return "elevated";
      return "normal";
    }
    case "hemoglobin":
      if (v < 7 || v > 19) return "critical";
      if (v < 12 || v > 17.5) return "elevated";
      return "normal";
    case "platelets":
      if (v < 50000 || v > 1000000) return "critical";
      if (v < 150000 || v > 450000) return "elevated";
      return "normal";
    case "neutrophils":
      if (v > 85 || v < 30) return "critical";
      if (v > 75 || v < 40) return "elevated";
      return "normal";
    case "urea":
      if (v > 150) return "critical";
      if (v > 60) return "elevated";
      return "normal";
    case "creatinine":
      if (v > 3) return "critical";
      if (v > 1.2) return "elevated";
      return "normal";
    case "sodium":
      if (v < 125 || v > 155) return "critical";
      if (v < 135 || v > 145) return "elevated";
      return "normal";
    case "potassium":
      if (v > 6 || v < 2.5) return "critical";
      if (v > 5.5 || v < 3.5) return "elevated";
      return "normal";
    case "bilirubinTotal":
      if (v > 5) return "critical";
      if (v > 1.2) return "elevated";
      return "normal";
    case "alt":
    case "ast":
      if (v > 200) return "critical";
      if (v > 40) return "elevated";
      return "normal";
    case "albumin":
      if (v < 2.5) return "critical";
      if (v < 3.5) return "elevated";
      return "normal";
    case "ph":
      if (v < 7.3 || v > 7.5) return "critical";
      if (v < 7.35 || v > 7.45) return "elevated";
      return "normal";
    case "pco2":
      if (v > 50 || v < 25) return "critical";
      if (v > 45 || v < 35) return "elevated";
      return "normal";
    case "po2":
      if (v < 60) return "critical";
      if (v < 80) return "elevated";
      return "normal";
    case "hco3":
      if (v < 18 || v > 32) return "critical";
      if (v < 22 || v > 26) return "elevated";
      return "normal";
    case "lactate":
      if (v > 4) return "critical";
      if (v > 2) return "elevated";
      return "normal";
    default:
      return "normal";
  }
}

export function getLabAbnormalities(labMetrics) {
  if (!labMetrics || typeof labMetrics !== "object") return [];
  const results = [];
  for (const key of LAB_METRIC_ORDER) {
    const value = labMetrics[key];
    if (value === null || value === undefined || value === "") continue;
    if (key === "ecgSummary") {
      const text = String(value);
      if (/abnormal|st[-\s]?t|ischemi|infarct|prolonged|arrhythm/i.test(text)) {
        results.push({ key, label: LAB_METRIC_META[key].label, value: text, level: "elevated", unit: "" });
      }
      continue;
    }
    const level = classifyValue(key, value);
    if (level === "elevated" || level === "critical") {
      results.push({
        key,
        label: LAB_METRIC_META[key].label,
        value: formatLabValue(key, value),
        level,
        unit: LAB_METRIC_META[key].unit,
      });
    }
  }
  return results;
}

export function evaluateSpo2(value) {
  if (value === null || value === undefined || value === "") {
    return { label: "Pending", cls: "status-pending" };
  }
  const v = Number(value);
  if (Number.isNaN(v)) return { label: "Pending", cls: "status-pending" };
  if (v < 90) return { label: "Critical", cls: "status-critical" };
  if (v < 95) return { label: "Elevated", cls: "status-elevated" };
  return { label: "Normal", cls: "status-normal" };
}

function readSystolic(v) {
  if (!v) return null;
  if (v.systolic_bp !== undefined && v.systolic_bp !== null && v.systolic_bp !== "") return Number(v.systolic_bp);
  if (v.systolicBp !== undefined && v.systolicBp !== null) return Number(v.systolicBp);
  const bp = v.bloodPressure;
  if (typeof bp === "string" && bp.includes("/")) {
    const sys = Number(bp.split("/")[0]);
    return Number.isNaN(sys) ? null : sys;
  }
  return null;
}

function readNumber(...candidates) {
  for (const c of candidates) {
    if (c !== undefined && c !== null && c !== "") {
      const n = Number(c);
      if (!Number.isNaN(n)) return n;
    }
  }
  return null;
}

const TREND_DEFS = [
  { key: "spo2", label: "SpO2", unit: "%", get: (v) => readNumber(v.spo2, v.oxygen_saturation) },
  { key: "systolic", label: "Systolic BP", unit: "mmHg", get: readSystolic },
  { key: "heartRate", label: "Heart Rate", unit: "bpm", get: (v) => readNumber(v.heart_rate, v.heartRate) },
  { key: "temperature", label: "Temperature", unit: "°F", get: (v) => readNumber(v.temperature) },
  { key: "bloodSugar", label: "Blood Sugar", unit: "mg/dL", get: (v) => readNumber(v.blood_sugar, v.bloodSugar) },
  { key: "wbc", label: "WBC / TLC", unit: "", get: (v) => readNumber(v.labMetrics?.wbc) },
  { key: "hemoglobin", label: "Hemoglobin", unit: "g/dL", get: (v) => readNumber(v.labMetrics?.hemoglobin) },
  { key: "platelets", label: "Platelets", unit: "", get: (v) => readNumber(v.labMetrics?.platelets) },
  { key: "creatinine", label: "Creatinine", unit: "mg/dL", get: (v) => readNumber(v.labMetrics?.creatinine) },
  { key: "alt", label: "ALT / SGPT", unit: "U/L", get: (v) => readNumber(v.labMetrics?.alt) },
];

export function buildTrendSeries(records) {
  if (!Array.isArray(records) || records.length < 2) return [];
  const ordered = records
    .map((r) => {
      const vitals = r.vitals && typeof r.vitals === "object" ? r.vitals : r;
      const rawDate = r.uploadedAt || r.timestamp || r.date || null;
      const time = rawDate ? new Date(rawDate).getTime() : NaN;
      return { vitals, time };
    })
    .filter((item) => !Number.isNaN(item.time))
    .sort((a, b) => a.time - b.time);

  if (ordered.length < 2) return [];

  const series = [];
  for (const def of TREND_DEFS) {
    const points = [];
    for (const item of ordered) {
      const value = def.get(item.vitals);
      if (value !== null && value !== undefined && !Number.isNaN(value)) {
        points.push({ time: item.time, date: new Date(item.time).toLocaleDateString(undefined, { month: "short", day: "numeric" }), value });
      }
    }
    if (points.length >= 2) {
      const first = points[0].value;
      const last = points[points.length - 1].value;
      const delta = last - first;
      let direction = "stable";
      if (Math.abs(delta) > 1e-9) direction = delta > 0 ? "up" : "down";
      series.push({
        key: def.key,
        label: def.label,
        unit: def.unit,
        points,
        latest: last,
        delta,
        direction,
      });
    }
  }
  return series;
}
