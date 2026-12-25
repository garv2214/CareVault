const axios = require("axios");
const request = require("supertest");
const { app } = require("../index");
const { getDb, save, resetDb } = require("../db/database");
const { createToken } = require("../middleware/auth");
const { computeFallbackPrediction } = require("../controllers/aiController");

describe("Clinical upgrade: SpO2, lab metrics and document category", () => {
  const patientId = "patient-clinical-1";
  let patientToken;

  beforeEach(() => {
    resetDb();
    patientToken = createToken({
      id: "usr-clinical-1",
      role: "patient",
      patientId,
      name: "Clinical Patient",
    });
  });

  test("POST /api/health persists spo2, documentCategory and labMetrics and GET returns decrypted vitals", async () => {
    const addRes = await request(app)
      .post("/api/health")
      .set("Authorization", `Bearer ${patientToken}`)
      .send({
        patientId,
        recordData: {
          spO2: 92,
          spo2: 92,
          heart_rate: 88,
          documentCategory: "CBC",
          labMetrics: {
            wbc: 12400,
            hemoglobin: 9.2,
            platelets: 120000,
            neutrophils: 82,
            unknownKey: "ignored",
          },
        },
      });

    expect(addRes.status).toBe(201);
    expect(addRes.body.success).toBe(true);

    const getRes = await request(app)
      .get(`/api/health?patientId=${patientId}`)
      .set("Authorization", `Bearer ${patientToken}`);

    expect(getRes.status).toBe(200);
    expect(getRes.body.data.length).toBeGreaterThan(0);
    const record = getRes.body.data[getRes.body.data.length - 1];
    expect(record.vitals).toBeDefined();
    expect(record.vitals.spo2).toBe(92);
    expect(record.vitals.documentCategory).toBe("CBC");
    expect(record.vitals.labMetrics).toEqual({
      wbc: 12400,
      hemoglobin: 9.2,
      platelets: 120000,
      neutrophils: 82,
    });
  });

  test("older records without clinical upgrade fields still save and load", async () => {
    const addRes = await request(app)
      .post("/api/health")
      .set("Authorization", `Bearer ${patientToken}`)
      .send({
        patientId,
        recordData: { heart_rate: 72, blood_pressure: "118/78" },
      });

    expect(addRes.status).toBe(201);

    const getRes = await request(app)
      .get(`/api/health?patientId=${patientId}`)
      .set("Authorization", `Bearer ${patientToken}`);

    expect(getRes.status).toBe(200);
    const record = getRes.body.data[getRes.body.data.length - 1];
    expect(record.vitals.heart_rate).toBe(72);
    expect(record.vitals.spo2).toBeUndefined();
    expect(record.vitals.labMetrics).toBeUndefined();
  });

  test("fallback triage elevates risk for critically low SpO2", () => {
    const low = computeFallbackPrediction({ heart_rate: 80, systolic_bp: 120, spo2: 86 });
    expect(low.risk_score).toBeGreaterThanOrEqual(0.6);
    expect(["HIGH", "CRITICAL"]).toContain(low.risk_level);
    expect(low.prediction).toBe("EMERGENCY");
    expect(low.clinical_notes.some((n) => /spo2/i.test(n))).toBe(true);

    const borderline = computeFallbackPrediction({ heart_rate: 80, systolic_bp: 120, spo2: 92 });
    expect(borderline.risk_level).toBe("MODERATE");
    expect(borderline.clinical_notes.some((n) => /spo2/i.test(n))).toBe(true);
  });

  test("fallback triage flags critical lab and ABG abnormalities", () => {
    const result = computeFallbackPrediction({
      heart_rate: 80,
      systolic_bp: 120,
      spo2: 98,
      labMetrics: { pco2: 56, ph: 7.22, lactate: 3.4, potassium: 6.1, alt: 260 },
    });
    expect(result.risk_score).toBeGreaterThanOrEqual(0.7);
    expect(result.prediction).toBe("EMERGENCY");
    const joined = result.clinical_notes.join(" ");
    expect(joined).toMatch(/pco2|pCO2/i);
    expect(joined).toMatch(/pH/);
    expect(joined).toMatch(/lactate/i);
    expect(joined).toMatch(/hyperkalemia|K\+/i);
    expect(joined).toMatch(/transaminitis|ALT/i);
  });

  test("fallback triage enforces hard guardrails for hypotension and severe tachycardia", () => {
    const shock = computeFallbackPrediction({ heart_rate: 138, systolic_bp: 82, spo2: 96 });
    expect(shock.risk_score).toBeGreaterThanOrEqual(0.85);
    expect(shock.risk_level).toBe("CRITICAL");
    expect(shock.news2_score).toBeGreaterThanOrEqual(6);
  });

  test("GET /api/health/emergency/:patientId and POST /trigger attach emergencyBrief via fallback when AI is offline", async () => {
    const doctorWallet = "0x8888888888888888888888888888888888888888";
    const doctorToken = createToken({
      id: "usr-doc-emerg",
      role: "doctor",
      doctorId: "doc-001",
      name: "Dr. ER",
      walletAddress: doctorWallet,
    });

    // Authorize ER doctor wallet on Path A
    await request(app)
      .post("/api/health/emergency/authorize-responder")
      .set("Authorization", `Bearer ${patientToken}`)
      .send({ patientId, responderAddress: doctorWallet })
      .expect(201);

    // Seed two chronological records + an active medication
    await request(app)
      .post("/api/health")
      .set("Authorization", `Bearer ${patientToken}`)
      .send({
        patientId,
        recordData: {
          spo2: 96,
          heart_rate: 82,
          blood_pressure: "122/78",
          labMetrics: { wbc: 14210, pco2: 40 },
        },
      });

    await request(app)
      .post("/api/health")
      .set("Authorization", `Bearer ${patientToken}`)
      .send({
        patientId,
        recordData: {
          spo2: 86,
          heart_rate: 134,
          blood_pressure: "86/54",
          labMetrics: { wbc: 11060, pco2: 58, ph: 7.24, potassium: 5.9 },
        },
      });

    const db = getDb();
    db.medications.push({
      id: "med-test-1",
      patientId,
      name: "Atorvastatin",
      dosage: "20mg",
      frequency: "OD",
      active: true,
    });
    save();

    const postSpy = jest.spyOn(axios, "post").mockRejectedValue(new Error("AI offline"));
    try {
      const triggerRes = await request(app)
        .post("/api/health/emergency/trigger")
        .set("Authorization", `Bearer ${doctorToken}`)
        .send({ patientId, reason: "Acute respiratory distress" });

      expect(triggerRes.status).toBe(200);
      expect(triggerRes.body.emergencyBrief).toBeDefined();
      expect(triggerRes.body.emergencyBrief.acuityLevel).toBe("CRITICAL");
      expect(triggerRes.body.emergencyBrief.source).toBe("backend-fallback");

      const summaryRes = await request(app)
        .get(`/api/health/emergency/${patientId}`)
        .set("Authorization", `Bearer ${doctorToken}`);

      expect(summaryRes.status).toBe(200);
      const brief = summaryRes.body.summary.emergencyBrief;
      expect(brief).toBeDefined();
      expect(brief.acuityLevel).toBe("CRITICAL");
      expect(brief.news2Score).toBeGreaterThanOrEqual(9);
      expect(brief.priorityVitals[0].status).toBe("CRITICAL");
      const wbcVital = brief.priorityVitals.find((v) => v.key === "wbc");
      expect(wbcVital.delta).toBe("14,210 → 11,060");
      expect(brief.criticalLabFlags.some((f) => /pCO2 58/i.test(f))).toBe(true);
      expect(brief.activeMedications.some((m) => /Atorvastatin/i.test(m))).toBe(true);
      expect(brief.disclaimer).toMatch(/Verify against bedside assessment/i);
    } finally {
      postSpy.mockRestore();
    }
  });

  test("GET /api/health/emergency/:patientId forwards AI service /emergency-brief payload when AI responds", async () => {
    await request(app)
      .post("/api/health")
      .set("Authorization", `Bearer ${patientToken}`)
      .send({ patientId, recordData: { spo2: 88, heart_rate: 128 } });

    const mockAiBrief = {
      acuityLevel: "CRITICAL",
      news2Score: 8,
      priorityVitals: [{ key: "spo2", name: "SpO2", value: "88", unit: "%", status: "CRITICAL", delta: null }],
      criticalLabFlags: ["Hypoxemia"],
      clinicalSummary: ["CRITICAL acuity from AI service."],
      immediateAttentionAreas: ["Repeat pulse oximetry"],
      disclaimer: "AI Clinical Decision Support — Verify against bedside assessment",
      source: "ai-emergency-brief",
    };

    const postSpy = jest.spyOn(axios, "post").mockImplementation((url) => {
      if (String(url).includes("/emergency-brief")) {
        return Promise.resolve({ data: mockAiBrief });
      }
      return Promise.resolve({ data: { prediction: "EMERGENCY", risk_level: "CRITICAL", risk_score: 0.9 } });
    });

    try {
      // Activate patient SOS emergency grant before fetching summary
      await request(app)
        .post("/api/health/emergency/trigger")
        .set("Authorization", `Bearer ${patientToken}`)
        .send({ patientId, reason: "Low SpO2 alert" })
        .expect(200);

      const res = await request(app)
        .get(`/api/health/emergency/${patientId}`)
        .set("Authorization", `Bearer ${patientToken}`);

      expect(res.status).toBe(200);
      expect(res.body.summary.emergencyBrief.source).toBe("ai-emergency-brief");
      expect(res.body.summary.emergencyBrief.news2Score).toBe(8);
    } finally {
      postSpy.mockRestore();
    }
  });
});
