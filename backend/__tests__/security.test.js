const request = require("supertest");
const { app } = require("../index");
const { resetDb, getDb, save } = require("../db/database");
const { createToken } = require("../middleware/auth");
const { sendOTP } = require("../services/otpService");

describe("Security, Auth & Resource Ownership Enforcement", () => {
  let patientAToken, patientBToken, doctorToken, otherDoctorToken, adminToken;
  let patientA, patientB, doctorUser, otherDoctorUser;

  beforeEach(() => {
    resetDb();
    const db = getDb();

    patientA = {
      id: "user-pat-a",
      phone: "9000000010",
      name: "Alice Patient",
      role: "patient",
      patientId: "patient-A",
      walletAddress: "0x1111111111111111111111111111111111111111",
    };
    patientB = {
      id: "user-pat-b",
      phone: "9000000011",
      name: "Bob Patient",
      role: "patient",
      patientId: "patient-B",
      walletAddress: "0x2222222222222222222222222222222222222222",
    };
    doctorUser = {
      id: "user-doc-1",
      phone: "9000000012",
      name: "Dr. Authorized",
      role: "doctor",
      doctorId: db.doctors[0].id,
      walletAddress: "0x3333333333333333333333333333333333333333",
    };
    otherDoctorUser = {
      id: "user-doc-2",
      phone: "9000000013",
      name: "Dr. Other",
      role: "doctor",
      doctorId: db.doctors[1].id,
      walletAddress: "0x4444444444444444444444444444444444444444",
    };

    db.users.push(patientA, patientB, doctorUser, otherDoctorUser);
    save();

    patientAToken = createToken({ id: patientA.id, role: "patient", patientId: patientA.patientId });
    patientBToken = createToken({ id: patientB.id, role: "patient", patientId: patientB.patientId });
    doctorToken = createToken({
      id: doctorUser.id,
      role: "doctor",
      doctorId: doctorUser.doctorId,
      walletAddress: doctorUser.walletAddress,
    });
    otherDoctorToken = createToken({
      id: otherDoctorUser.id,
      role: "doctor",
      doctorId: otherDoctorUser.doctorId,
      walletAddress: otherDoctorUser.walletAddress,
    });
    adminToken = createToken({ id: "user-admin", role: "admin" });
  });

  describe("Registration OTP & Role Restrictions", () => {
    test("rejects registration without prior OTP verification", async () => {
      const res = await request(app)
        .post("/api/auth/register")
        .send({ phone: "9888877771", name: "Unverified", role: "patient" });
      expect(res.status).toBe(403);
      expect(res.body.message).toMatch(/OTP verification required/i);
    });

    test("blocks self-registration as admin even with verified OTP", async () => {
      const phone = "9888877772";
      sendOTP(phone);
      const otp = getDb().otpStore[phone].otp;
      await request(app).post("/api/auth/verify-otp").send({ phone, otp }).expect(200);

      const res = await request(app)
        .post("/api/auth/register")
        .send({ phone, name: "Attacker", role: "admin" });
      expect(res.status).toBe(403);
      expect(res.body.message).toMatch(/patient or doctor/i);
    });

    test("prevents OTP verification replay across multiple registrations", async () => {
      const phone = "9888877773";
      sendOTP(phone);
      const otp = getDb().otpStore[phone].otp;
      await request(app).post("/api/auth/verify-otp").send({ phone, otp }).expect(200);

      await request(app)
        .post("/api/auth/register")
        .send({ phone, name: "Valid Doctor", role: "doctor" })
        .expect(201);

      expect(getDb().verifiedPhones[phone]).toBeUndefined();
    });
  });

  describe("Health Records Auth & Authorization", () => {
    test("rejects unauthenticated GET and POST /api/health", async () => {
      const getRes = await request(app).get("/api/health");
      expect(getRes.status).toBe(401);

      const postRes = await request(app)
        .post("/api/health")
        .send({ patientId: "patient-A", recordData: { heart_rate: 80 } });
      expect(postRes.status).toBe(401);
    });

    test("blocks patient from reading or writing another patient's records", async () => {
      await request(app)
        .post("/api/health")
        .set("Authorization", `Bearer ${patientAToken}`)
        .send({ patientId: "patient-A", recordData: { heart_rate: 72 } })
        .expect(201);

      // Patient B cannot read Patient A's records
      const readRes = await request(app)
        .get("/api/health?patientId=patient-A")
        .set("Authorization", `Bearer ${patientBToken}`);
      expect(readRes.status).toBe(403);

      // Patient B cannot write a record under Patient A
      const writeRes = await request(app)
        .post("/api/health")
        .set("Authorization", `Bearer ${patientBToken}`)
        .send({ patientId: "patient-A", recordData: { heart_rate: 100 } });
      expect(writeRes.status).toBe(403);
    });

    test("allows doctor access to patient records only when authorized", async () => {
      await request(app)
        .post("/api/health")
        .set("Authorization", `Bearer ${patientAToken}`)
        .send({ patientId: "patient-A", recordData: { heart_rate: 76 } })
        .expect(201);

      // Without patientId query -> 400
      await request(app)
        .get("/api/health")
        .set("Authorization", `Bearer ${doctorToken}`)
        .expect(400);

      // Without grant -> 403 for both GET and POST
      await request(app)
        .get("/api/health?patientId=patient-A")
        .set("Authorization", `Bearer ${doctorToken}`)
        .expect(403);

      await request(app)
        .post("/api/health")
        .set("Authorization", `Bearer ${doctorToken}`)
        .send({ patientId: "patient-A", recordData: { heart_rate: 82 } })
        .expect(403);

      // Add active grant in mirror for doctorUser's wallet
      const db = getDb();
      db.accessGrants.push({
        id: "grant-1",
        patientId: "patient-A",
        granteeAddress: doctorUser.walletAddress.toLowerCase(),
        expiresAt: 0,
        active: true,
      });
      save();

      // Authorized doctor succeeds
      const okRead = await request(app)
        .get("/api/health?patientId=patient-A")
        .set("Authorization", `Bearer ${doctorToken}`);
      expect(okRead.status).toBe(200);
      expect(okRead.body.data.length).toBe(1);

      const okWrite = await request(app)
        .post("/api/health")
        .set("Authorization", `Bearer ${doctorToken}`)
        .send({ patientId: "patient-A", recordData: { heart_rate: 84 } });
      expect(okWrite.status).toBe(201);

      // Unrelated doctor still blocked
      await request(app)
        .get("/api/health?patientId=patient-A")
        .set("Authorization", `Bearer ${otherDoctorToken}`)
        .expect(403);
    });

    test("POST /api/health/extract enforces auth, role, and file validation", async () => {
      // Unauthenticated -> 401
      await request(app)
        .post("/api/health/extract")
        .attach("file", Buffer.from("%PDF-1.4\n"), { filename: "test.pdf", contentType: "application/pdf" })
        .expect(401);

      // Responder role -> 403
      const responderToken = createToken({ id: "resp-1", role: "responder" });
      await request(app)
        .post("/api/health/extract")
        .set("Authorization", `Bearer ${responderToken}`)
        .attach("file", Buffer.from("%PDF-1.4\n"), { filename: "test.pdf", contentType: "application/pdf" })
        .expect(403);

      // Missing file -> 400
      await request(app)
        .post("/api/health/extract")
        .set("Authorization", `Bearer ${patientAToken}`)
        .expect(400);

      // Unsupported file format -> 400
      await request(app)
        .post("/api/health/extract")
        .set("Authorization", `Bearer ${patientAToken}`)
        .attach("file", Buffer.from("plain text"), { filename: "notes.txt", contentType: "text/plain" })
        .expect(400);
    });
  });

  describe("Emergency Contacts Ownership", () => {
    test("prevents cross-patient access and creation of emergency contacts", async () => {
      await request(app)
        .post("/api/health/emergency-contacts")
        .set("Authorization", `Bearer ${patientAToken}`)
        .send({ patientId: "patient-A", name: "Mom", phone: "9111111111" })
        .expect(201);

      // Patient B cannot add a contact to Patient A
      await request(app)
        .post("/api/health/emergency-contacts")
        .set("Authorization", `Bearer ${patientBToken}`)
        .send({ patientId: "patient-A", name: "Fake", phone: "9222222222" })
        .expect(403);

      // Patient B cannot read Patient A's contacts
      await request(app)
        .get("/api/health/emergency-contacts/patient-A")
        .set("Authorization", `Bearer ${patientBToken}`)
        .expect(403);

      // Patient A and Admin can read
      await request(app)
        .get("/api/health/emergency-contacts/patient-A")
        .set("Authorization", `Bearer ${patientAToken}`)
        .expect(200);

      await request(app)
        .get("/api/health/emergency-contacts/patient-A")
        .set("Authorization", `Bearer ${adminToken}`)
        .expect(200);
    });
  });

  describe("Appointments Ownership", () => {
    test("prevents cross-user booking, viewing, cancelling, and schedule snooping", async () => {
      const db = getDb();
      const slot = db.timeSlots.find((s) => s.doctorId === doctorUser.doctorId && s.available);

      // Patient B cannot book under Patient A's patientId
      await request(app)
        .post("/api/appointments/book")
        .set("Authorization", `Bearer ${patientBToken}`)
        .send({ doctorId: slot.doctorId, slotId: slot.id, patientId: "patient-A" })
        .expect(403);

      // Patient A books legitimately
      const bookRes = await request(app)
        .post("/api/appointments/book")
        .set("Authorization", `Bearer ${patientAToken}`)
        .send({ doctorId: slot.doctorId, slotId: slot.id, patientId: "patient-A" })
        .expect(201);

      const apptId = bookRes.body.appointment.id;

      // Patient B cannot list Patient A's appointments or cancel them
      await request(app)
        .get("/api/appointments?patientId=patient-A")
        .set("Authorization", `Bearer ${patientBToken}`)
        .expect(403);

      await request(app)
        .delete(`/api/appointments/${apptId}`)
        .set("Authorization", `Bearer ${patientBToken}`)
        .expect(403);

      // Other doctor cannot view doctorUser's schedule or cancel their appointment
      await request(app)
        .get(`/api/appointments/schedule/${doctorUser.doctorId}`)
        .set("Authorization", `Bearer ${otherDoctorToken}`)
        .expect(403);

      await request(app)
        .delete(`/api/appointments/${apptId}`)
        .set("Authorization", `Bearer ${otherDoctorToken}`)
        .expect(403);

      // Assigned doctor can view own schedule
      const schedRes = await request(app)
        .get(`/api/appointments/schedule/${doctorUser.doctorId}`)
        .set("Authorization", `Bearer ${doctorToken}`);
      expect(schedRes.status).toBe(200);
      expect(schedRes.body.appointments.length).toBe(1);
    });
  });

  describe("Medications Ownership", () => {
    test("prevents cross-patient reading, adding, modifying, or deleting medications", async () => {
      // Patient B cannot add medication for Patient A
      await request(app)
        .post("/api/content/medications")
        .set("Authorization", `Bearer ${patientBToken}`)
        .send({ patientId: "patient-A", name: "Aspirin", dosage: "100mg" })
        .expect(403);

      // Patient A adds own medication
      const createRes = await request(app)
        .post("/api/content/medications")
        .set("Authorization", `Bearer ${patientAToken}`)
        .send({ patientId: "patient-A", name: "Metformin", dosage: "500mg" })
        .expect(201);

      const medId = createRes.body.medication.id;

      // Patient B cannot read, update, or delete Patient A's medication
      await request(app)
        .get("/api/content/medications?patientId=patient-A")
        .set("Authorization", `Bearer ${patientBToken}`)
        .expect(403);

      await request(app)
        .put(`/api/content/medications/${medId}`)
        .set("Authorization", `Bearer ${patientBToken}`)
        .send({ dosage: "9999mg" })
        .expect(403);

      await request(app)
        .delete(`/api/content/medications/${medId}`)
        .set("Authorization", `Bearer ${patientBToken}`)
        .expect(403);

      // Patient A can update and delete own medication
      await request(app)
        .put(`/api/content/medications/${medId}`)
        .set("Authorization", `Bearer ${patientAToken}`)
        .send({ active: false })
        .expect(200);

      await request(app)
        .delete(`/api/content/medications/${medId}`)
        .set("Authorization", `Bearer ${patientAToken}`)
        .expect(200);
    });
  });
});
