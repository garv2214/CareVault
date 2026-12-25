const request = require("supertest");
const { app } = require("../../index");
const { resetDb, getDb, save } = require("../../db/database");
const { createToken } = require("../../middleware/auth");
const blockchainClient = require("../../blockchainClient");
const ipfsClient = require("../../ipfsClient");
const { encrypt } = require("../../utils/encrypt");

describe("Integration: Emergency Break-Glass Protocol & Security", () => {
  let patientToken, responderToken, unauthorizedResponderToken, doctorToken;
  const patientId = "patient-emergency-999";
  const userId = "usr-emergency-patient";
  const responderWallet = "0x5555555555555555555555555555555555555555";
  const doctorWallet = "0x6666666666666666666666666666666666666666";
  const unauthWallet = "0x7777777777777777777777777777777777777777";

  beforeEach(() => {
    resetDb();
    const db = getDb();

    db.users.push(
      {
        id: userId,
        phone: "9112233440",
        name: "Emergency Patient",
        role: "patient",
        patientId,
        walletAddress: "0x4444444444444444444444444444444444444444",
        city: "New York",
      },
      {
        id: "usr-responder-99",
        phone: "9112233441",
        name: "Emergency Medic",
        role: "responder",
        walletAddress: responderWallet,
      },
      {
        id: "usr-responder-unauth",
        phone: "9112233442",
        name: "Unverified Medic",
        role: "responder",
        walletAddress: unauthWallet,
      },
      {
        id: "usr-doctor-er",
        phone: "9112233443",
        name: "Dr. ER Triage",
        role: "doctor",
        doctorId: "doc-001",
        walletAddress: doctorWallet,
      }
    );
    save();

    patientToken = createToken({
      id: userId,
      role: "patient",
      patientId,
      name: "Emergency Patient",
    });

    responderToken = createToken({
      id: "usr-responder-99",
      role: "responder",
      name: "Emergency Medic",
      walletAddress: responderWallet,
    });

    unauthorizedResponderToken = createToken({
      id: "usr-responder-unauth",
      role: "responder",
      name: "Unverified Medic",
      walletAddress: unauthWallet,
    });

    doctorToken = createToken({
      id: "usr-doctor-er",
      role: "doctor",
      doctorId: "doc-001",
      name: "Dr. ER Triage",
      walletAddress: doctorWallet,
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test("Complete Emergency Lifecycle: Add Contacts -> Patient SOS -> Pre-Authorized Responder fetches Summary", async () => {
    // 1. Add Emergency Contacts & pre-authorize responder wallet
    await request(app)
      .post("/api/health/emergency-contacts")
      .set("Authorization", `Bearer ${patientToken}`)
      .send({ patientId, name: "Doctor Contact", phone: "9112233445", relationship: "Physician" })
      .expect(201);

    await request(app)
      .post("/api/health/emergency-contacts")
      .set("Authorization", `Bearer ${patientToken}`)
      .send({ patientId, name: "Family Contact", phone: "9112233446", relationship: "Sibling" })
      .expect(201);

    await request(app)
      .post("/api/health/emergency/authorize-responder")
      .set("Authorization", `Bearer ${patientToken}`)
      .send({ patientId, responderAddress: responderWallet })
      .expect(201);

    // 2. Trigger Patient SOS
    const triggerRes = await request(app)
      .post("/api/health/emergency/trigger")
      .set("Authorization", `Bearer ${patientToken}`)
      .send({
        patientId,
        reason: "Severe Anaphylaxis / Difficulty Breathing",
        location: "Central Park West, Apt 4B",
      });

    expect(triggerRes.status).toBe(200);
    expect(triggerRes.body.success).toBe(true);
    expect(triggerRes.body.alertsSent).toBeGreaterThanOrEqual(2);
    expect(triggerRes.body.grantId).toBeDefined();
    expect(triggerRes.body.expiresAt).toBeDefined();

    // 3. Verify notifications generated in DB
    const db = getDb();
    const patientNotifications = db.notifications.filter((n) => n.userId === userId);
    expect(patientNotifications.length).toBeGreaterThan(0);

    // 4. Add a health record so emergency summary returns 200 with decrypted vitals
    await request(app)
      .post("/api/health")
      .set("Authorization", `Bearer ${patientToken}`)
      .send({
        patientId,
        recordData: { heart_rate: 110, blood_pressure: "140/95" },
      })
      .expect(201);

    // 5. Pre-authorized responder can access summary during active 2-hour SOS window
    const summaryRes = await request(app)
      .get(`/api/health/emergency/${patientId}?grantId=${triggerRes.body.grantId}`)
      .set("Authorization", `Bearer ${responderToken}`);

    expect(summaryRes.status).toBe(200);
    expect(summaryRes.body.summary.emergencyContacts.length).toBe(2);
    expect(summaryRes.body.summary.decryptedSample.heart_rate).toBe(110);
    expect(summaryRes.body.grant.active).toBe(true);
  });

  test("(1) Blocks rejected/skipped wallet and enforces Dual-Path (Path A pre-auth OR Path B recovery token)", async () => {
    await request(app)
      .post("/api/health")
      .set("Authorization", `Bearer ${patientToken}`)
      .send({ patientId, recordData: { heart_rate: 128, spo2: 89 } })
      .expect(201);

    // Case 1a: Wallet skipped and no recovery token -> HTTP 403
    const skippedRes = await request(app)
      .post("/api/health/emergency/trigger")
      .set("Authorization", `Bearer ${unauthorizedResponderToken}`)
      .send({
        patientId,
        reason: "Attempt with skipped wallet",
        walletSkipped: true,
      });
    expect(skippedRes.status).toBe(403);
    expect(skippedRes.body.code).toBe("WALLET_OR_TOKEN_REQUIRED");

    // Case 1b: Connected wallet NOT pre-authorized & no recovery token -> HTTP 403
    const unauthWalletRes = await request(app)
      .post("/api/health/emergency/trigger")
      .set("Authorization", `Bearer ${unauthorizedResponderToken}`)
      .send({
        patientId,
        reason: "Unverified responder wallet",
        walletAddress: unauthWallet,
      });
    expect(unauthWalletRes.status).toBe(403);
    expect(unauthWalletRes.body.code).toBe("DUAL_PATH_AUTH_FAILED");

    // Case 1c: Path B wrong recovery token -> HTTP 403
    await request(app)
      .post("/api/health/emergency/token")
      .set("Authorization", `Bearer ${patientToken}`)
      .send({ patientId, recoveryToken: "PATIENT-BREAKGLASS-SECRET-2026" })
      .expect(201);

    const wrongTokenRes = await request(app)
      .post("/api/health/emergency/trigger")
      .set("Authorization", `Bearer ${unauthorizedResponderToken}`)
      .send({
        patientId,
        reason: "Unconscious patient",
        walletAddress: unauthWallet,
        recoveryToken: "WRONG-TOKEN",
      });
    expect(wrongTokenRes.status).toBe(403);
    expect(wrongTokenRes.body.code).toBe("INVALID_RECOVERY_TOKEN");

    // Case 1d: Path B valid recovery token -> succeeds, grants 2h window, logs audit entry
    const validTokenRes = await request(app)
      .post("/api/health/emergency/trigger")
      .set("Authorization", `Bearer ${unauthorizedResponderToken}`)
      .send({
        patientId,
        reason: "Unconscious patient on highway",
        walletAddress: unauthWallet,
        recoveryToken: "PATIENT-BREAKGLASS-SECRET-2026",
      });
    expect(validTokenRes.status).toBe(200);
    expect(validTokenRes.body.authPath).toBe("BREAK_GLASS");
    expect(validTokenRes.body.grantId).toBeDefined();

    // Now GET summary succeeds with that active grant
    const summaryRes = await request(app)
      .get(`/api/health/emergency/${patientId}?grantId=${validTokenRes.body.grantId}`)
      .set("Authorization", `Bearer ${unauthorizedResponderToken}`);
    expect(summaryRes.status).toBe(200);
    expect(summaryRes.body.summary.decryptedSample.spo2).toBe(89);
  });

  test("(2) Rejects GET /api/health/emergency/:patientId with HTTP 403 once the 2-hour grant expires", async () => {
    await request(app)
      .post("/api/health")
      .set("Authorization", `Bearer ${patientToken}`)
      .send({ patientId, recordData: { heart_rate: 95, blood_pressure: "130/85" } })
      .expect(201);

    await request(app)
      .post("/api/health/emergency/authorize-responder")
      .set("Authorization", `Bearer ${patientToken}`)
      .send({ patientId, responderAddress: doctorWallet })
      .expect(201);

    const triggerRes = await request(app)
      .post("/api/health/emergency/trigger")
      .set("Authorization", `Bearer ${doctorToken}`)
      .send({ patientId, reason: "ER chest pain triage", walletAddress: doctorWallet });
    expect(triggerRes.status).toBe(200);

    // Simulate 2-hour window elapsed on the backend grant record
    const db = getDb();
    const session = db.emergencySessions.find((s) => s.id === triggerRes.body.grantId);
    expect(session).toBeDefined();
    session.expiresAt = Date.now() - 1000;
    session.expiresAtIso = new Date(session.expiresAt).toISOString();
    save();

    const expiredRes = await request(app)
      .get(`/api/health/emergency/${patientId}?grantId=${triggerRes.body.grantId}`)
      .set("Authorization", `Bearer ${doctorToken}`);
    expect(expiredRes.status).toBe(403);
    expect(expiredRes.body.code).toBe("EMERGENCY_GRANT_EXPIRED");
    expect(expiredRes.body.expiresAt).toBeDefined();
  });

  test("(3) Blocks direct Doctor Dashboard GET without active grant, requires audited grant, and avoids duplicate audit on refresh", async () => {
    await request(app)
      .post("/api/health")
      .set("Authorization", `Bearer ${patientToken}`)
      .send({ patientId, recordData: { heart_rate: 118, spo2: 91 } })
      .expect(201);

    // Direct GET without active emergency grant -> HTTP 403
    const directRes = await request(app)
      .get(`/api/health/emergency/${patientId}`)
      .set("Authorization", `Bearer ${doctorToken}`);
    expect(directRes.status).toBe(403);
    expect(directRes.body.code).toBe("EMERGENCY_GRANT_REQUIRED");

    // Pre-authorize doctor wallet and register audited grant
    await request(app)
      .post("/api/health/emergency/authorize-responder")
      .set("Authorization", `Bearer ${patientToken}`)
      .send({ patientId, responderAddress: doctorWallet })
      .expect(201);

    const grantRes = await request(app)
      .post("/api/health/emergency/trigger")
      .set("Authorization", `Bearer ${doctorToken}`)
      .send({
        patientId,
        reason: "Doctor Dashboard emergency brief consultation",
        walletAddress: doctorWallet,
      });
    expect(grantRes.status).toBe(200);

    const db = getDb();
    const auditCountAfterGrant = db.auditLog.filter(
      (a) => a.patientId === patientId && a.triggeredBy === "usr-doctor-er"
    ).length;
    expect(auditCountAfterGrant).toBe(1);

    // Multiple GET refreshes inside the active 2-hour session succeed without adding duplicate audit entries
    await request(app)
      .get(`/api/health/emergency/${patientId}?grantId=${grantRes.body.grantId}`)
      .set("Authorization", `Bearer ${doctorToken}`)
      .expect(200);

    await request(app)
      .get(`/api/health/emergency/${patientId}?grantId=${grantRes.body.grantId}`)
      .set("Authorization", `Bearer ${doctorToken}`)
      .expect(200);

    const auditCountAfterRefresh = db.auditLog.filter(
      (a) => a.patientId === patientId && a.triggeredBy === "usr-doctor-er"
    ).length;
    expect(auditCountAfterRefresh).toBe(1);
  });

  test("(4) Patient SOS deduplication reuses active alert/grant without sending duplicate notifications", async () => {
    await request(app)
      .post("/api/health/emergency-contacts")
      .set("Authorization", `Bearer ${patientToken}`)
      .send({ patientId, name: "Spouse", phone: "9112233449", relationship: "Spouse" })
      .expect(201);

    const firstSos = await request(app)
      .post("/api/health/emergency/alert")
      .set("Authorization", `Bearer ${patientToken}`)
      .send({ patientId, reason: "SOS button activated by patient", location: "Home" });

    expect(firstSos.status).toBe(200);
    expect(firstSos.body.deduplicated).toBe(false);
    expect(firstSos.body.alertsSent).toBe(1);
    const db = getDb();
    const notifCount1 = db.notifications.filter((n) => n.userId === userId).length;
    const auditCount1 = db.auditLog.filter((a) => a.patientId === patientId).length;

    // Second trigger within the active 2-hour window must reuse the existing grant idempotently
    const secondSos = await request(app)
      .post("/api/health/emergency/trigger")
      .set("Authorization", `Bearer ${patientToken}`)
      .send({
        patientId,
        grantId: firstSos.body.grantId,
        reason: "SOS button activated by patient",
        location: "Emergency access screen",
      });

    expect(secondSos.status).toBe(200);
    expect(secondSos.body.deduplicated).toBe(true);
    expect(secondSos.body.reusedExistingAlert).toBe(true);
    expect(secondSos.body.grantId).toBe(firstSos.body.grantId);
    expect(secondSos.body.alertsSent).toBe(0);
    expect(db.notifications.filter((n) => n.userId === userId).length).toBe(notifCount1);
    expect(db.auditLog.filter((a) => a.patientId === patientId).length).toBe(auditCount1);
  });

  test("(5) Logs immutable on-chain event, retrieves encrypted CID from IPFS, and returns 404 with clinical brief when no records exist", async () => {
    // Mock live blockchain to verify immutable on-chain event logging for Path A
    jest.spyOn(blockchainClient, "init").mockResolvedValue(undefined);
    jest.spyOn(blockchainClient, "isEmergencyAuthorized").mockResolvedValue(true);
    jest.spyOn(blockchainClient, "getAdmin").mockResolvedValue("0x0000000000000000000000000000000000000001");
    const emgSpy = jest.spyOn(blockchainClient, "emergencyAccess").mockResolvedValue({ hash: "0xabc123onchain" });
    jest.spyOn(blockchainClient, "getEmergencyGrant").mockResolvedValue({
      active: true,
      grantedAt: Math.floor(Date.now() / 1000),
      expiresAt: Math.floor(Date.now() / 1000) + 7200,
      authPath: "PRE_AUTHORIZED",
      reason: "On-chain test",
    });

    const triggerRes = await request(app)
      .post("/api/health/emergency/trigger")
      .set("Authorization", `Bearer ${doctorToken}`)
      .send({ patientId, reason: "On-chain test", walletAddress: doctorWallet });

    expect(triggerRes.status).toBe(200);
    expect(emgSpy).toHaveBeenCalledWith(patientId, "On-chain test");
    expect(triggerRes.body.onChainLogged).toBe(true);
    expect(triggerRes.body.txHash).toBe("0xabc123onchain");

    // 404 when no medical records exist yet, STILL returning generated emergencyBrief
    const emptyRes = await request(app)
      .get(`/api/health/emergency/${patientId}?grantId=${triggerRes.body.grantId}`)
      .set("Authorization", `Bearer ${doctorToken}`);
    expect(emptyRes.status).toBe(404);
    expect(emptyRes.body.emergencyBrief).toBeDefined();
    expect(emptyRes.body.grant.active).toBe(true);

    // Seed an IPFS-backed record and verify explicit ipfsClient.fetchJSON + AES-256 decryption
    const encryptedPayload = encrypt({ heart_rate: 142, spo2: 85, blood_pressure: "84/52" });
    const db = getDb();
    db.healthRecords.push({
      id: "rec-ipfs-1",
      patientId,
      ipfsHash: "QmTestEncryptedCid1234567890",
      contentHash: "sha256-test",
      encryptedPayload: null, // prove decryption comes directly from IPFS retrieval
      uploadedAt: new Date().toISOString(),
    });
    save();

    const ipfsSpy = jest.spyOn(ipfsClient, "fetchJSON").mockResolvedValue({
      patientId,
      payload: encryptedPayload,
    });

    const okRes = await request(app)
      .get(`/api/health/emergency/${patientId}?grantId=${triggerRes.body.grantId}`)
      .set("Authorization", `Bearer ${doctorToken}`);
    expect(okRes.status).toBe(200);
    expect(ipfsSpy).toHaveBeenCalledWith("QmTestEncryptedCid1234567890", { timeout: 3000 });
    expect(okRes.body.summary.decryptionSource).toBe("ipfs");
    expect(okRes.body.summary.decryptedSample.spo2).toBe(85);
    expect(okRes.body.summary.decryptedSample.heart_rate).toBe(142);
  });
});
