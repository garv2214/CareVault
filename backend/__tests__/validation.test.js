const axios = require("axios");
const request = require("supertest");
const { app } = require("../index");
const { resetDb } = require("../db/database");
const { createToken } = require("../middleware/auth");

describe("API request validation", () => {
  const patientId = "patient-validation-1";
  let token;

  beforeEach(() => {
    resetDb();
    token = createToken({ id: "usr-validation-1", role: "patient", patientId, name: "Validation Patient" });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test("emergency trigger rejects a missing reason", async () => {
    const res = await request(app)
      .post("/api/health/emergency/trigger")
      .set("Authorization", `Bearer ${token}`)
      .send({ patientId });

    expect(res.status).toBe(400);
    expect(res.body.message).toBe("Validation failed");
    expect(res.body.errors).toContain("reason is required");
  });

  test("emergency trigger rejects a non-string reason", async () => {
    const res = await request(app)
      .post("/api/health/emergency/trigger")
      .set("Authorization", `Bearer ${token}`)
      .send({ patientId, reason: 42 });

    expect(res.status).toBe(400);
    expect(res.body.errors).toContain("reason must be a string");
  });

  test("emergency contacts rejects missing phone", async () => {
    const res = await request(app)
      .post("/api/health/emergency-contacts")
      .set("Authorization", `Bearer ${token}`)
      .send({ patientId, name: "Mom" });

    expect(res.status).toBe(400);
    expect(res.body.errors).toContain("phone is required");
  });

  test("valid emergency trigger payload still succeeds", async () => {
    jest.spyOn(axios, "get").mockRejectedValue(new Error("AI offline"));
    const res = await request(app)
      .post("/api/health/emergency/trigger")
      .set("Authorization", `Bearer ${token}`)
      .send({ patientId, reason: "Chest pain", location: "Home" });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.emergencyBrief).toBeDefined();
  });

  test("AI predict rejects non-numeric vitals", async () => {
    const res = await request(app)
      .post("/api/ai/predict")
      .set("Authorization", `Bearer ${token}`)
      .send({ heart_rate: "not-a-number", systolic_bp: 120, oxygen_saturation: 98 });

    expect(res.status).toBe(400);
    expect(res.body.errors).toContain("heart_rate must be a number");
  });

  test("AI predict accepts numeric strings", async () => {
    jest.spyOn(axios, "post").mockRejectedValue(new Error("AI offline"));
    const res = await request(app)
      .post("/api/ai/predict")
      .set("Authorization", `Bearer ${token}`)
      .send({ heart_rate: "80", systolic_bp: 120, oxygen_saturation: 98 });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });
});
