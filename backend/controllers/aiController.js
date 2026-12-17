const axios = require("axios");

const AI_SERVICE_URL = process.env.AI_SERVICE_URL || "http://localhost:8001";
const BRIEF_DISCLAIMER = "AI Clinical Decision Support — Verify against bedside assessment";
const STATUS_ORDER = { CRITICAL: 0, ABNORMAL: 1, NORMAL: 2 };

function toNum(value) {
  if (value === undefined || value === null || value === "") return null;
  const cleaned = typeof value === "string" ? value.replace(/,/g, "").trim() : value;
  if (cleaned === "") return null;
  const n = Number(cleaned);
  return Number.isNaN(n) ? null : n;
}

function tempToCelsius(temp) {
  const val = toNum(temp);
  if (val === null) return null;
  return val > 45 ? ((val - 32) * 5) / 9 : val;
}

function extractBp(data = {}) {
  const bpStr = data.blood_pressure || data.bloodPressure;
  let parsedSys = null;
  let parsedDia = null;
  if (typeof bpStr === "string" && bpStr.includes("/")) {
    const [s, d] = bpStr.split("/");
    parsedSys = toNum(s);
    parsedDia = toNum(d);
  }
  const systolic = toNum(data.systolic_bp ?? data.blood_pressure_systolic ?? data.systolicBp) ?? parsedSys;
  const diastolic = toNum(data.diastolic_bp ?? data.blood_pressure_diastolic ?? data.diastolicBp) ?? parsedDia;
  return { systolic, diastolic };
}

function extractSpo2(data = {}) {
  const raw = data.spo2 !== undefined && data.spo2 !== null && data.spo2 !== ""
    ? data.spo2
    : data.oxygen_saturation !== undefined && data.oxygen_saturation !== null && data.oxygen_saturation !== ""
      ? data.oxygen_saturation
      : data.oxygenSaturation;
  return toNum(raw);
}

function extractLabs(data = {}) {
  const labs = data.labMetrics && typeof data.labMetrics === "object" ? data.labMetrics : {};
  const pick = (...keys) => {
    for (const k of keys) {
      const fromLabs = toNum(labs[k]);
      if (fromLabs !== null) return fromLabs;
      const fromTop = toNum(data[k]);
      if (fromTop !== null) return fromTop;
    }
    return null;
  };
  return {
    blood_sugar: pick("blood_sugar", "bloodSugar"),
    wbc: pick("wbc", "tlc"),
    hemoglobin: pick("hemoglobin", "hb"),
    platelets: pick("platelets", "plateletCount"),
    creatinine: pick("creatinine"),
    urea: pick("urea"),
    sodium: pick("sodium"),
    potassium: pick("potassium"),
    bilirubinTotal: pick("bilirubinTotal", "bilirubin_total"),
    alt: pick("alt", "sgpt"),
    ast: pick("ast", "sgot"),
    albumin: pick("albumin"),
    ph: pick("ph"),
    pco2: pick("pco2"),
    po2: pick("po2"),
    hco3: pick("hco3"),
    lactate: pick("lactate"),
    ecgSummary: typeof labs.ecgSummary === "string" ? labs.ecgSummary.trim() : null,
  };
}

function computeNews2Score(vitals = {}) {
  const breakdown = {};
  const spo2 = extractSpo2(vitals);
  if (spo2 !== null) {
    breakdown.spo2 = spo2 <= 91 ? 3 : spo2 <= 93 ? 2 : spo2 <= 95 ? 1 : 0;
  }

  const { systolic } = extractBp(vitals);
  if (systolic !== null) {
    breakdown.systolic_bp = systolic <= 90 || systolic >= 220 ? 3 : systolic <= 100 ? 2 : systolic <= 110 ? 1 : 0;
  }

  const hr = toNum(vitals.heart_rate ?? vitals.heartRate);
  if (hr !== null) {
    breakdown.heart_rate = hr <= 40 || hr >= 131 ? 3 : hr >= 111 ? 2 : hr <= 50 || hr >= 91 ? 1 : 0;
  }

  const tempC = tempToCelsius(vitals.temperature);
  if (tempC !== null) {
    breakdown.temperature = tempC <= 35.0 ? 3 : tempC >= 39.1 ? 2 : tempC <= 36.0 || tempC >= 38.1 ? 1 : 0;
  }

  const rr = toNum(vitals.respiration_rate ?? vitals.respirationRate);
  if (rr !== null) {
    breakdown.respiration_rate = rr <= 8 || rr >= 25 ? 3 : rr >= 21 ? 2 : rr <= 11 ? 1 : 0;
  }

  const level = vitals.consciousness_level || vitals.consciousnessLevel;
  const cScore = toNum(vitals.consciousness_score ?? vitals.consciousnessScore);
  if (typeof level === "string" && level.trim()) {
    const norm = level.trim().toUpperCase();
    breakdown.consciousness = norm === "A" || norm === "ALERT" ? 0 : 3;
  } else if (cScore !== null) {
    breakdown.consciousness = cScore < 8 ? 3 : 0;
  }

  const total = Object.values(breakdown).reduce((acc, v) => acc + v, 0);
  return { news2Score: total, news2Breakdown: breakdown };
}

function normalizeForAi(vitals = {}) {
  const payload = { ...vitals };
  if (payload.spo2 !== undefined && payload.spo2 !== null && payload.spo2 !== "") {
    const spo2 = Number(payload.spo2);
    if (!Number.isNaN(spo2)) {
      payload.spo2 = spo2;
      if (payload.oxygen_saturation === undefined || payload.oxygen_saturation === null) {
        payload.oxygen_saturation = spo2;
      }
    }
  }
  return payload;
}

exports.getPrediction = async (req, res) => {
  const startedAt = Date.now();
  try {
    const vitals = normalizeForAi(req.body);
    const response = await axios.post(`${AI_SERVICE_URL}/predict`, vitals, { timeout: 10000 });
    return res.json({ success: true, prediction: response.data, decision_latency_ms: Date.now() - startedAt });
  } catch (err) {
    console.error("AI prediction error:", err.message);
    const fallback = computeFallbackPrediction(req.body);
    return res.json({ success: true, prediction: fallback, source: "fallback", decision_latency_ms: Date.now() - startedAt });
  }
};

exports.classify = async (req, res) => {
  try {
    const response = await axios.post(`${AI_SERVICE_URL}/classify`, req.body, { timeout: 10000 });
    return res.json({ success: true, result: response.data });
  } catch (err) {
    return res.status(503).json({ success: false, message: "AI classification service unavailable" });
  }
};

exports.federatedStatus = async (req, res) => {
  try {
    const response = await axios.get(`${AI_SERVICE_URL}/federated/status`, { timeout: 5000 });
    return res.json({ success: true, status: response.data });
  } catch (err) {
    return res.json({ success: true, status: { round: 0, nodes: 0, note: "AI service offline" } });
  }
};

function computeFallbackPrediction(vitals = {}) {
  let risk = 0;
  const clinicalNotes = [];
  const { news2Score, news2Breakdown } = computeNews2Score(vitals);

  const hr = toNum(vitals.heart_rate ?? vitals.heartRate) ?? 80;
  const { systolic, diastolic } = extractBp(vitals);
  const sys = systolic ?? 120;
  const o2 = extractSpo2(vitals) ?? 98;
  const temp = tempToCelsius(vitals.temperature) ?? 37.0;
  const pain = toNum(vitals.pain_level) ?? 0;
  const consciousness = toNum(vitals.consciousness_score) ?? 10;

  if (news2Score >= 7) {
    risk = Math.max(risk, 0.85);
    clinicalNotes.push(`High NEWS2 aggregate score (${news2Score}) — urgent clinical escalation advised.`);
  } else if (news2Score >= 5) {
    risk = Math.max(risk, 0.66);
    clinicalNotes.push(`Elevated NEWS2 aggregate score (${news2Score}) — prompt clinical review advised.`);
  } else if (Object.values(news2Breakdown).some((v) => v >= 3)) {
    risk = Math.max(risk, 0.62);
  }

  if (hr > 130 || hr < 40) {
    risk = Math.max(risk, 0.85);
    clinicalNotes.push(`Critical heart rate (${hr} bpm) — urgent cardiac/hemodynamic review advised.`);
  } else if (hr > 120 || hr < 50) {
    risk += 0.2;
  }

  if (sys < 90) {
    risk = Math.max(risk, 0.86);
    clinicalNotes.push(`Hypotension (Systolic BP ${sys} mmHg) — hemodynamic instability risk.`);
  } else if (sys >= 180 || (diastolic !== null && diastolic >= 120)) {
    risk = Math.max(risk, 0.72);
    clinicalNotes.push(`Severe hypertension (Systolic BP ${sys} mmHg) — hypertensive crisis risk.`);
  }

  if (o2 < 90) {
    risk = Math.max(risk, 0.88);
    clinicalNotes.push(`Critically low SpO2 (${o2}%) — immediate oxygen/ER assessment advised.`);
  } else if (o2 < 95) {
    risk = Math.max(risk, 0.48);
    clinicalNotes.push(`Borderline low SpO2 (${o2}%) — monitor closely.`);
  }

  if (temp >= 40.0 || temp <= 35.0) {
    risk = Math.max(risk, 0.72);
  } else if (temp > 38.5 || temp < 36.0) {
    risk += 0.15;
  }
  if (pain >= 8) risk += 0.15;
  if (consciousness < 7) risk += 0.25;

  const labs = extractLabs(vitals);
  if (labs.pco2 !== null && labs.pco2 > 50) {
    risk = Math.max(risk, 0.76);
    clinicalNotes.push(`Elevated pCO2 (${labs.pco2} mmHg) — possible hypercapnic respiratory failure.`);
  }
  if (labs.ph !== null && labs.ph < 7.3) {
    risk = Math.max(risk, 0.84);
    clinicalNotes.push(`Acidemia (pH ${labs.ph}) — urgent clinical review advised.`);
  }
  if (labs.lactate !== null && labs.lactate > 2.0) {
    risk = Math.max(risk, labs.lactate > 4.0 ? 0.85 : 0.7);
    clinicalNotes.push(`Elevated lactate (${labs.lactate} mmol/L) — tissue hypoperfusion risk.`);
  }
  if (labs.potassium !== null && labs.potassium > 5.5) {
    risk = Math.max(risk, 0.82);
    clinicalNotes.push(`Hyperkalemia (K+ ${labs.potassium} mEq/L) — cardiac monitoring advised.`);
  }
  if ((labs.alt !== null && labs.alt > 200) || (labs.ast !== null && labs.ast > 200)) {
    risk = Math.max(risk, 0.62);
    clinicalNotes.push("Marked transaminitis (ALT/AST > 200 U/L) — hepatic injury review advised.");
  }

  const score = Math.min(risk, 1.0);
  const prediction = score > 0.5 ? "EMERGENCY" : "STABLE";
  const level = score > 0.8 ? "CRITICAL" : score > 0.6 ? "HIGH" : score > 0.4 ? "MODERATE" : "LOW";

  return {
    risk_score: score,
    risk_level: level,
    prediction,
    risk_label: prediction,
    risk_probability: score,
    news2_score: news2Score,
    news2_breakdown: news2Breakdown,
    confidence: 0.75 + score * 0.2,
    clinical_notes: clinicalNotes,
    warnings: clinicalNotes,
    source: "backend-fallback",
  };
}

function formatNumber(val, decimals = 1) {
  if (Math.abs(val) >= 1000) return Math.round(val).toLocaleString("en-US");
  if (Number.isInteger(val)) return String(val);
  return Number(val.toFixed(decimals)).toString();
}

function classifyStatus(key, val, secondary = null) {
  switch (key) {
    case "spo2":
      return val < 90 ? "CRITICAL" : val < 95 ? "ABNORMAL" : "NORMAL";
    case "systolic_bp": {
      const dia = secondary ?? 80;
      if (val < 90 || val >= 180 || dia >= 120) return "CRITICAL";
      if (val < 100 || val >= 140 || dia >= 90) return "ABNORMAL";
      return "NORMAL";
    }
    case "heart_rate":
      return val > 130 || val < 40 ? "CRITICAL" : val > 100 || val < 55 ? "ABNORMAL" : "NORMAL";
    case "temperature_c":
      return val >= 40.0 || val <= 35.0 ? "CRITICAL" : val >= 38.1 || val < 36.0 ? "ABNORMAL" : "NORMAL";
    case "respiration_rate":
      return val >= 25 || val <= 8 ? "CRITICAL" : val >= 21 || val <= 11 ? "ABNORMAL" : "NORMAL";
    case "blood_sugar":
      return val < 60 || val > 300 ? "CRITICAL" : val < 70 || val > 180 ? "ABNORMAL" : "NORMAL";
    case "wbc":
      return val > 20000 || val < 2500 ? "CRITICAL" : val > 11000 || val < 4000 ? "ABNORMAL" : "NORMAL";
    case "hemoglobin":
      return val < 7.0 ? "CRITICAL" : val < 11.5 || val > 17.5 ? "ABNORMAL" : "NORMAL";
    case "platelets":
      return val < 50000 ? "CRITICAL" : val < 150000 || val > 450000 ? "ABNORMAL" : "NORMAL";
    case "creatinine":
      return val > 2.5 ? "CRITICAL" : val > 1.3 ? "ABNORMAL" : "NORMAL";
    case "potassium":
      return val > 5.5 || val < 2.8 ? "CRITICAL" : val > 5.1 || val < 3.5 ? "ABNORMAL" : "NORMAL";
    case "ph":
      return val < 7.3 || val > 7.55 ? "CRITICAL" : val < 7.35 || val > 7.45 ? "ABNORMAL" : "NORMAL";
    case "pco2":
      return val > 50 || val < 25 ? "CRITICAL" : val > 45 || val < 35 ? "ABNORMAL" : "NORMAL";
    case "lactate":
      return val > 4.0 ? "CRITICAL" : val > 2.0 ? "ABNORMAL" : "NORMAL";
    case "alt":
    case "ast":
      return val > 200 ? "CRITICAL" : val > 45 ? "ABNORMAL" : "NORMAL";
    case "bilirubinTotal":
      return val > 3.0 ? "CRITICAL" : val > 1.2 ? "ABNORMAL" : "NORMAL";
    default:
      return "NORMAL";
  }
}

function buildFallbackEmergencyBrief({ records = [], medications = [], reason = "" } = {}) {
  const validRecords = Array.isArray(records) ? records.filter((r) => r && typeof r === "object") : [];
  const activeMedications = (Array.isArray(medications) ? medications : [])
    .filter((m) => m && m.active !== false)
    .map((m) => {
      if (typeof m === "string") return m.trim();
      const parts = [m.name || m.medication, m.dosage, m.frequency].filter(Boolean);
      return parts.join(" · ");
    })
    .filter(Boolean);

  const allergies = [];
  const parsedHistory = validRecords.map((rec) => {
    const base = { ...(rec.vitals || {}), ...rec };
    const { systolic, diastolic } = extractBp(base);
    const labs = extractLabs(base);
    const rawTemp = toNum(base.temperature);
    if (Array.isArray(base.allergies)) {
      base.allergies.forEach((a) => {
        const s = String(a || "").trim();
        if (s && s.toLowerCase() !== "none" && !allergies.includes(s)) allergies.push(s);
      });
    } else if (typeof base.allergies === "string" && base.allergies.trim()) {
      base.allergies.split(",").forEach((a) => {
        const s = a.trim();
        if (s && s.toLowerCase() !== "none" && !allergies.includes(s)) allergies.push(s);
      });
    }
    return {
      spo2: extractSpo2(base),
      systolic_bp: systolic,
      diastolic_bp: diastolic,
      heart_rate: toNum(base.heart_rate ?? base.heartRate),
      temperature_raw: rawTemp,
      temperature_c: tempToCelsius(rawTemp),
      respiration_rate: toNum(base.respiration_rate ?? base.respirationRate),
      ...labs,
      symptoms: base.symptoms || "",
      consciousness_score: toNum(base.consciousness_score ?? base.consciousnessScore),
      consciousness_level: base.consciousness_level || base.consciousnessLevel,
    };
  });

  if (parsedHistory.length === 0) {
    return {
      acuityLevel: reason ? "MODERATE" : "LOW",
      news2Score: 0,
      news2Breakdown: {},
      riskScore: reason ? 0.45 : 0.1,
      priorityVitals: [],
      criticalLabFlags: [],
      clinicalSummary: [
        reason
          ? `Emergency alert raised (${reason}). No prior clinical vitals or lab reports are stored yet.`
          : "No prior clinical vitals or lab reports are stored yet.",
        "Perform immediate bedside vital sign capture (SpO2, BP, HR, temperature, respiratory rate) on arrival.",
      ],
      immediateAttentionAreas: [
        "Obtain baseline bedside vitals and pulse oximetry immediately.",
        "Confirm allergies and active medications with patient or family.",
      ],
      activeMedications,
      allergies,
      reason: reason || "",
      recordsAnalyzed: 0,
      disclaimer: BRIEF_DISCLAIMER,
      source: "backend-fallback",
    };
  }

  const latestAndPrev = (key) => {
    const vals = parsedHistory.map((item) => item[key]).filter((v) => v !== null && v !== undefined);
    if (vals.length === 0) return { curr: null, prev: null };
    return { curr: vals[vals.length - 1], prev: vals.length >= 2 ? vals[vals.length - 2] : null };
  };

  const mergedLatest = {};
  const metricKeys = [
    "spo2", "systolic_bp", "diastolic_bp", "heart_rate", "temperature_raw", "temperature_c",
    "respiration_rate", "blood_sugar", "wbc", "hemoglobin", "platelets", "creatinine", "urea",
    "sodium", "potassium", "bilirubinTotal", "alt", "ast", "albumin", "ph", "pco2", "po2", "hco3", "lactate",
  ];
  for (const k of metricKeys) {
    const { curr } = latestAndPrev(k);
    if (curr !== null) mergedLatest[k] = curr;
  }
  const latestEcg = [...parsedHistory].reverse().find((r) => r.ecgSummary)?.ecgSummary || null;

  const triagePred = computeFallbackPrediction({
    heart_rate: mergedLatest.heart_rate,
    systolic_bp: mergedLatest.systolic_bp,
    diastolic_bp: mergedLatest.diastolic_bp,
    spo2: mergedLatest.spo2,
    temperature: mergedLatest.temperature_c,
    respiration_rate: mergedLatest.respiration_rate,
    consciousness_score: parsedHistory[parsedHistory.length - 1].consciousness_score,
    consciousness_level: parsedHistory[parsedHistory.length - 1].consciousness_level,
    labMetrics: mergedLatest,
  });

  const priorityVitals = [];

  const { curr: currSys, prev: prevSys } = latestAndPrev("systolic_bp");
  const { curr: currDia, prev: prevDia } = latestAndPrev("diastolic_bp");
  if (currSys !== null) {
    const dia = currDia ?? 80;
    let delta = null;
    let direction = null;
    if (prevSys !== null) {
      const pDia = prevDia ?? dia;
      delta = `${Math.round(prevSys)}/${Math.round(pDia)} → ${Math.round(currSys)}/${Math.round(dia)}`;
      direction = currSys > prevSys ? "up" : currSys < prevSys ? "down" : "stable";
    }
    priorityVitals.push({
      key: "bloodPressure",
      name: "Blood Pressure",
      value: `${Math.round(currSys)}/${Math.round(dia)}`,
      unit: "mmHg",
      status: classifyStatus("systolic_bp", currSys, dia),
      delta,
      direction,
    });
  }

  const { curr: currTempC, prev: prevTempC } = latestAndPrev("temperature_c");
  const { curr: currTempRaw, prev: prevTempRaw } = latestAndPrev("temperature_raw");
  if (currTempC !== null) {
    const useF = currTempRaw !== null && currTempRaw > 45;
    const displayVal = useF ? currTempRaw : currTempC;
    const prevDisplay = prevTempC === null ? null : useF
      ? (prevTempRaw !== null && prevTempRaw > 45 ? prevTempRaw : (prevTempC * 9) / 5 + 32)
      : prevTempC;
    priorityVitals.push({
      key: "temperature",
      name: "Temperature",
      value: formatNumber(displayVal, 1),
      unit: useF ? "°F" : "°C",
      status: classifyStatus("temperature_c", currTempC),
      delta: prevDisplay !== null ? `${formatNumber(prevDisplay, 1)} → ${formatNumber(displayVal, 1)}` : null,
      direction: prevDisplay === null ? null : displayVal > prevDisplay ? "up" : displayVal < prevDisplay ? "down" : "stable",
    });
  }

  const specs = [
    ["spo2", "SpO2", "%", 0],
    ["heart_rate", "Heart Rate", "bpm", 0],
    ["respiration_rate", "Resp. Rate", "/min", 0],
    ["blood_sugar", "Blood Glucose", "mg/dL", 0],
    ["wbc", "WBC / TLC", "/uL", 0],
    ["hemoglobin", "Hemoglobin", "g/dL", 1],
    ["platelets", "Platelets", "/uL", 0],
    ["creatinine", "Creatinine", "mg/dL", 2],
    ["potassium", "Potassium (K+)", "mEq/L", 1],
    ["ph", "ABG pH", "", 2],
    ["pco2", "ABG pCO2", "mmHg", 1],
    ["lactate", "Lactate", "mmol/L", 1],
    ["alt", "ALT / SGPT", "U/L", 0],
    ["ast", "AST / SGOT", "U/L", 0],
    ["bilirubinTotal", "Total Bilirubin", "mg/dL", 1],
  ];

  for (const [key, name, unit, decimals] of specs) {
    const { curr, prev } = latestAndPrev(key);
    if (curr === null) continue;
    priorityVitals.push({
      key,
      name,
      value: formatNumber(curr, decimals),
      unit,
      status: classifyStatus(key, curr),
      delta: prev !== null ? `${formatNumber(prev, decimals)} → ${formatNumber(curr, decimals)}` : null,
      direction: prev === null ? null : curr > prev ? "up" : curr < prev ? "down" : "stable",
    });
  }

  priorityVitals.sort((a, b) => (STATUS_ORDER[a.status] ?? 2) - (STATUS_ORDER[b.status] ?? 2));

  const criticalLabFlags = [];
  const flag = (cond, msg) => {
    if (cond && !criticalLabFlags.includes(msg)) criticalLabFlags.push(msg);
  };
  flag(mergedLatest.ph !== undefined && mergedLatest.ph < 7.3, `ABG Acidemia: pH ${mergedLatest.ph} (< 7.30)`);
  flag(mergedLatest.pco2 !== undefined && mergedLatest.pco2 > 50, `Hypercapnia: pCO2 ${mergedLatest.pco2} mmHg (> 50)`);
  flag(mergedLatest.po2 !== undefined && mergedLatest.po2 < 60, `Hypoxemia on ABG: pO2 ${mergedLatest.po2} mmHg (< 60)`);
  flag(mergedLatest.lactate !== undefined && mergedLatest.lactate > 2.0, `Elevated Lactate: ${mergedLatest.lactate} mmol/L (> 2.0)`);
  flag(mergedLatest.potassium !== undefined && mergedLatest.potassium > 5.5, `Hyperkalemia: K+ ${mergedLatest.potassium} mEq/L (> 5.5)`);
  flag(mergedLatest.creatinine !== undefined && mergedLatest.creatinine > 1.5, `Elevated Creatinine: ${mergedLatest.creatinine} mg/dL (AKI risk)`);
  flag(mergedLatest.alt !== undefined && mergedLatest.alt > 200, `Markedly Elevated ALT/SGPT: ${mergedLatest.alt} U/L (> 200)`);
  flag(mergedLatest.ast !== undefined && mergedLatest.ast > 200, `Markedly Elevated AST/SGOT: ${mergedLatest.ast} U/L (> 200)`);
  flag(mergedLatest.wbc !== undefined && mergedLatest.wbc > 11000, `Leukocytosis: WBC/TLC ${Math.round(mergedLatest.wbc).toLocaleString("en-US")} /uL`);
  flag(mergedLatest.hemoglobin !== undefined && mergedLatest.hemoglobin < 10.0, `Anemia: Hemoglobin ${mergedLatest.hemoglobin} g/dL`);
  flag(mergedLatest.platelets !== undefined && mergedLatest.platelets < 100000, `Thrombocytopenia: Platelets ${Math.round(mergedLatest.platelets).toLocaleString("en-US")} /uL`);
  if (latestEcg) flag(true, `ECG Finding: ${latestEcg}`);

  let riskScore = triagePred.risk_score;
  if (priorityVitals.some((v) => v.status === "CRITICAL") || triagePred.news2_score >= 7) {
    riskScore = Math.max(riskScore, 0.85);
  } else if (criticalLabFlags.length > 0 || triagePred.news2_score >= 5) {
    riskScore = Math.max(riskScore, 0.65);
  }
  const acuityLevel = riskScore > 0.8 ? "CRITICAL" : riskScore > 0.6 ? "HIGH" : riskScore > 0.4 ? "MODERATE" : "LOW";

  const criticalItems = priorityVitals.filter((v) => v.status === "CRITICAL");
  const abnormalItems = priorityVitals.filter((v) => v.status === "ABNORMAL");
  const clinicalSummary = [];
  if (criticalItems.length > 0) {
    const top = criticalItems.slice(0, 3).map((v) => `${v.name} ${v.value}${v.unit ? ` ${v.unit}` : ""}`).join(", ");
    clinicalSummary.push(`${acuityLevel} acuity (NEWS2 ${triagePred.news2_score}): Immediate physiological red flags detected — ${top}.`);
  } else if (abnormalItems.length > 0) {
    const top = abnormalItems.slice(0, 3).map((v) => `${v.name} ${v.value}${v.unit ? ` ${v.unit}` : ""}`).join(", ");
    clinicalSummary.push(`${acuityLevel} acuity (NEWS2 ${triagePred.news2_score}): Abnormal markers noted — ${top}.`);
  } else {
    clinicalSummary.push(`${acuityLevel} acuity (NEWS2 ${triagePred.news2_score}): Recorded baseline vitals are currently within routine ranges.`);
  }
  if (criticalLabFlags.length > 0) {
    clinicalSummary.push(`Key lab/diagnostic abnormalities (${criticalLabFlags.length}): ${criticalLabFlags.slice(0, 3).join("; ")}.`);
  } else if (reason) {
    clinicalSummary.push(`Reported emergency context: ${reason}.`);
  }
  const trendItems = priorityVitals.filter((v) => v.delta && v.status !== "NORMAL").slice(0, 3);
  if (trendItems.length > 0) {
    clinicalSummary.push(`Multi-record trends across ${parsedHistory.length} records: ${trendItems.map((v) => `${v.name} (${v.delta})`).join(", ")}.`);
  } else if (reason && clinicalSummary.length < 3 && !clinicalSummary.some((s) => s.includes(reason))) {
    clinicalSummary.push(`Triggering emergency reason: ${reason}.`);
  }

  const immediateAttentionAreas = [];
  const addAttention = (msg) => {
    if (!immediateAttentionAreas.includes(msg)) immediateAttentionAreas.push(msg);
  };
  if ((mergedLatest.spo2 !== undefined && mergedLatest.spo2 < 95) || (mergedLatest.pco2 !== undefined && mergedLatest.pco2 > 50) || (mergedLatest.ph !== undefined && mergedLatest.ph < 7.3)) {
    addAttention("Assess airway, oxygenation target, work of breathing, and consider repeat pulse oximetry / ABG.");
  }
  if ((currSys !== null && currSys < 95) || (mergedLatest.lactate !== undefined && mergedLatest.lactate > 2.0)) {
    addAttention("Monitor hemodynamic perfusion, repeat blood pressure, and evaluate fluid/sepsis status.");
  }
  if ((mergedLatest.heart_rate !== undefined && (mergedLatest.heart_rate > 120 || mergedLatest.heart_rate < 50)) || (mergedLatest.potassium !== undefined && mergedLatest.potassium > 5.5) || latestEcg) {
    addAttention("Verify continuous ECG rhythm monitoring and correlate with serum electrolytes.");
  }
  if ((mergedLatest.creatinine !== undefined && mergedLatest.creatinine > 1.5) || (mergedLatest.alt !== undefined && mergedLatest.alt > 200) || (mergedLatest.ast !== undefined && mergedLatest.ast > 200)) {
    addAttention("Review renal/hepatic clearance before dosing medications and monitor repeat KFT/LFT panel.");
  }
  if (immediateAttentionAreas.length === 0) {
    addAttention("Perform bedside vital re-check and review medication list and allergy history.");
  }

  return {
    acuityLevel,
    news2Score: triagePred.news2_score,
    news2Breakdown: triagePred.news2_breakdown,
    riskScore: Number(riskScore.toFixed(4)),
    priorityVitals,
    criticalLabFlags,
    clinicalSummary: clinicalSummary.slice(0, 3),
    immediateAttentionAreas: immediateAttentionAreas.slice(0, 4),
    clinicalNotes: triagePred.clinical_notes,
    activeMedications,
    allergies,
    reason: reason || "",
    recordsAnalyzed: parsedHistory.length,
    disclaimer: BRIEF_DISCLAIMER,
    source: "backend-fallback",
  };
}

async function generateEmergencyBrief({ records = [], medications = [], reason = "", patientId = null } = {}) {
  try {
    const response = await axios.post(
      `${AI_SERVICE_URL}/emergency-brief`,
      { records, medications, reason, patientId },
      { timeout: 5000 }
    );
    if (response?.data && response.data.acuityLevel) {
      return response.data;
    }
  } catch (err) {
    // AI service offline or timed out — use deterministic clinical fallback
  }
  return buildFallbackEmergencyBrief({ records, medications, reason });
}

exports.computeNews2Score = computeNews2Score;
exports.computeFallbackPrediction = computeFallbackPrediction;
exports.buildFallbackEmergencyBrief = buildFallbackEmergencyBrief;
exports.generateEmergencyBrief = generateEmergencyBrief;
