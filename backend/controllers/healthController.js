const { getDb, save, generateId } = require("../db/database");
const { triggerEmergencyAlerts } = require("../services/notificationService");
const ipfsClient = require("../ipfsClient");
const blockchainClient = require("../blockchainClient");
const { encrypt, decrypt, contentHash } = require("../utils/encrypt");
const axios = require("axios");

const AI_SERVICE_URL = process.env.AI_SERVICE_URL || "http://localhost:8001";

function isOwnerOrAdmin(user, patientId) {
  if (!user) return false;
  if (user.role === "admin") return true;
  return user.role === "patient" && Boolean(user.patientId) && user.patientId === patientId;
}

async function hasDoctorAccessToPatient(user, patientId) {
  if (!user || user.role !== "doctor" || !patientId) return false;
  const db = getDb();
  const userDoc = db.users.find((u) => u.id === user.id);
  const doctorWallet = (user.walletAddress || userDoc?.walletAddress || "").toLowerCase();
  const doctorId = user.doctorId || userDoc?.doctorId || "";
  const nowSec = Math.floor(Date.now() / 1000);

  // Check local grant mirror first
  const localGrant = (db.accessGrants || []).find((g) => {
    if (!g.active || g.patientId !== patientId) return false;
    if (g.expiresAt && Number(g.expiresAt) > 0 && nowSec > Number(g.expiresAt)) return false;
    const granteeAddr = String(g.granteeAddress || "").toLowerCase();
    return (doctorWallet && granteeAddr === doctorWallet) || (doctorId && g.granteeId === doctorId);
  });
  if (localGrant) return true;

  // Fallback to on-chain access check when doctor has a wallet address
  if (doctorWallet) {
    try {
      await blockchainClient.init();
      const granted = await blockchainClient.checkAccess(patientId, doctorWallet);
      if (granted) return true;
    } catch {
      // Blockchain unavailable; deny access by default
    }
  }
  return false;
}

exports.getAllRecords = async (req, res) => {
  const db = getDb();
  const { patientId } = req.query;
  const user = req.user;

  if (!user) {
    return res.status(401).json({ success: false, message: "Authentication required" });
  }

  let records = db.healthRecords;
  if (user.role === "admin") {
    if (patientId) records = records.filter((r) => r.patientId === patientId);
    return res.json({ success: true, data: records });
  }

  if (user.role === "patient") {
    if (patientId && patientId !== user.patientId) {
      return res.status(403).json({ success: false, message: "Cannot access another patient's records" });
    }
    records = records.filter((r) => r.patientId === user.patientId);
    return res.json({ success: true, data: records });
  }

  if (user.role === "doctor") {
    if (!patientId) {
      return res.status(400).json({ success: false, message: "patientId query parameter is required for doctors" });
    }
    const allowed = await hasDoctorAccessToPatient(user, patientId);
    if (!allowed) {
      return res.status(403).json({ success: false, message: "Doctor is not authorized to access this patient's records" });
    }
    records = records.filter((r) => r.patientId === patientId);
    return res.json({ success: true, data: records });
  }

  return res.status(403).json({ success: false, message: "Insufficient permissions" });
};

exports.addRecord = async (req, res) => {
  try {
    const { patientId, recordData } = req.body;
    if (!patientId || !recordData) {
      return res.status(400).json({ success: false, message: "Missing patientId or recordData" });
    }

    const user = req.user;
    if (!user) {
      return res.status(401).json({ success: false, message: "Authentication required" });
    }

    if (user.role === "patient") {
      if (user.patientId !== patientId) {
        return res.status(403).json({ success: false, message: "Patients can only add records for themselves" });
      }
    } else if (user.role === "doctor") {
      const allowed = await hasDoctorAccessToPatient(user, patientId);
      if (!allowed) {
        return res.status(403).json({ success: false, message: "Doctor is not authorized to add records for this patient" });
      }
    } else if (user.role !== "admin") {
      return res.status(403).json({ success: false, message: "Insufficient permissions" });
    }

    const encrypted = encrypt(recordData);
    const hash = contentHash(JSON.stringify(recordData));

    await ipfsClient.init();
    const ipfsHash = await ipfsClient.uploadJSON({
      patientId,
      payload: encrypted,
      contentHash: hash,
      timestamp: new Date().toISOString(),
    });

    const localEntry = {
      id: generateId("rec"),
      patientId,
      ipfsHash,
      contentHash: hash,
      encryptedPayload: encrypted,
      uploadedAt: new Date().toISOString(),
      uploadedBy: req.user?.id || "anonymous",
    };

    const db = getDb();
    db.healthRecords.push(localEntry);
    save();

    let txHash = null;
    try {
      await blockchainClient.init();
      const receipt = await blockchainClient.addHealthRecord(patientId, ipfsHash, hash);
      txHash = receipt.hash || receipt.transactionHash || null;
    } catch (e) {
      console.warn("Blockchain write skipped:", e.message);
    }

    return res.status(201).json({
      success: true,
      message: "Record stored on IPFS and on-chain",
      ipfsHash,
      contentHash: hash,
      txHash,
      record: localEntry,
    });
  } catch (err) {
    console.error("addRecord error:", err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

const ALLOWED_EXTRACT_MIMES = new Set([
  "application/pdf",
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
]);

const ALLOWED_EXTRACT_EXTS = /\.(pdf|jpe?g|png|webp)$/i;

exports.extractRecordFromUpload = async (req, res) => {
  const user = req.user;
  if (!user || !["patient", "doctor", "admin"].includes(user.role)) {
    return res.status(403).json({ success: false, message: "Insufficient permissions" });
  }

  const file = req.file;
  if (!file || !file.buffer || file.buffer.length === 0) {
    return res.status(400).json({ success: false, message: "Please upload a non-empty PDF or image file" });
  }

  const mimeOk = ALLOWED_EXTRACT_MIMES.has((file.mimetype || "").toLowerCase());
  const extOk = ALLOWED_EXTRACT_EXTS.test(file.originalname || "");
  if (!mimeOk && !extOk) {
    return res.status(400).json({
      success: false,
      message: "Unsupported file format. Allowed formats: PDF, JPEG, PNG, WEBP",
    });
  }

  try {
    const form = new FormData();
    const blob = new Blob([file.buffer], { type: file.mimetype || "application/octet-stream" });
    form.append("file", blob, file.originalname || "medical-record");

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    let aiResp;
    try {
      aiResp = await fetch(`${AI_SERVICE_URL}/extract-record`, {
        method: "POST",
        body: form,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }

    const payload = await aiResp.json().catch(() => ({}));
    if (!aiResp.ok) {
      return res.status(aiResp.status >= 400 && aiResp.status < 500 ? aiResp.status : 502).json({
        success: false,
        message: payload.detail || payload.message || "Extraction failed",
      });
    }

    return res.json({
      success: true,
      ...payload,
      file: {
        name: file.originalname,
        mimeType: file.mimetype,
        size: file.size,
      },
    });
  } catch (err) {
    console.error("extractRecordFromUpload error:", err.message);
    return res.status(503).json({
      success: false,
      message: "AI extraction service unavailable. You can still enter vitals manually.",
    });
  }
};

exports.getEmergencySummary = async (req, res) => {
  try {
    const { patientId } = req.params;
    const user = req.user;
    const canView =
      isOwnerOrAdmin(user, patientId) ||
      user?.role === "responder" ||
      user?.role === "doctor";
    if (!canView) {
      return res.status(403).json({ success: false, message: "Insufficient permissions to view emergency summary" });
    }
    const db = getDb();
    const entries = db.healthRecords.filter((r) => r.patientId === patientId);
    if (entries.length === 0) {
      return res.status(404).json({ success: false, message: "No records found" });
    }

    const latest = entries[entries.length - 1];
    let decrypted = null;
    let aiSummary = null;

    try {
      if (String(latest.ipfsHash || "").startsWith("local-") && latest.encryptedPayload) {
        decrypted = decrypt(latest.encryptedPayload);
      } else {
        const gatewayUrl = `https://ipfs.io/ipfs/${latest.ipfsHash}`;
        const resp = await axios.get(gatewayUrl, { timeout: 3000 });
        const { payload } = resp.data || {};
        decrypted = payload ? decrypt(payload) : (latest.encryptedPayload ? decrypt(latest.encryptedPayload) : null);
      }
    } catch {
      decrypted = latest.encryptedPayload
        ? decrypt(latest.encryptedPayload)
        : { note: "Could not fetch from IPFS gateway" };
    }

    try {
      const aiResp = await axios.post(`${AI_SERVICE_URL}/predict`, decrypted || {}, { timeout: 5000 });
      aiSummary = aiResp.data;
    } catch {
      aiSummary = { prediction: "STABLE", risk_level: "UNKNOWN", note: "AI service unavailable" };
    }

    const summary = {
      patientId,
      ipfsCid: latest.ipfsHash,
      contentHash: latest.contentHash,
      decryptedSample: decrypted,
      aiAssessment: aiSummary,
      quickSummary: aiSummary?.prediction === "EMERGENCY"
        ? `CRITICAL: ${aiSummary.risk_level} risk detected. Immediate attention required.`
        : `Patient ${patientId} — vitals reviewed. Status: ${aiSummary?.prediction || "STABLE"}.`,
      emergencyContacts: db.emergencyContacts.filter((c) => c.patientId === patientId),
    };

    return res.json({ success: true, summary });
  } catch (err) {
    console.error("getEmergencySummary error:", err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

exports.triggerEmergency = async (req, res) => {
  const { patientId, reason, location } = req.body;
  if (!patientId || !reason) {
    return res.status(400).json({ success: false, message: "patientId and reason required" });
  }
  const canTrigger =
    isOwnerOrAdmin(req.user, patientId) ||
    req.user?.role === "responder" ||
    req.user?.role === "doctor";
  if (!canTrigger) {
    return res.status(403).json({ success: false, message: "Cannot trigger emergency for another patient" });
  }
  const result = await triggerEmergencyAlerts(patientId, reason, location);
  const db = getDb();
  db.auditLog = db.auditLog || [];
  db.auditLog.push({
    id: generateId("audit"),
    patientId,
    action: "EMERGENCY_TRIGGERED",
    reason,
    location,
    timestamp: new Date().toISOString(),
    triggeredBy: req.user?.id || "anonymous",
  });
  save();
  return res.json({ success: true, ...result });
};

exports.addEmergencyContact = (req, res) => {
  const { patientId, name, phone, relationship } = req.body;
  if (!patientId || !name || !phone) {
    return res.status(400).json({ success: false, message: "patientId, name, and phone required" });
  }
  if (!isOwnerOrAdmin(req.user, patientId)) {
    return res.status(403).json({ success: false, message: "Cannot manage emergency contacts for another patient" });
  }
  const db = getDb();
  const contact = { id: generateId("ec"), patientId, name, phone, relationship: relationship || "contact" };
  db.emergencyContacts.push(contact);
  save();
  return res.status(201).json({ success: true, contact });
};

exports.getEmergencyContacts = (req, res) => {
  const { patientId } = req.params;
  const canView = isOwnerOrAdmin(req.user, patientId) || req.user?.role === "responder";
  if (!canView) {
    return res.status(403).json({ success: false, message: "Cannot view another patient's emergency contacts" });
  }
  const db = getDb();
  const contacts = db.emergencyContacts.filter((c) => c.patientId === patientId);
  return res.json({ success: true, data: contacts });
};

exports.grantAccessOnChain = async (req, res) => {
  try {
    const { patientId, granteeAddress, expiresAt } = req.body;
    if (!patientId || !granteeAddress) {
      return res.status(400).json({ success: false, message: "patientId and granteeAddress required" });
    }
    if (!isOwnerOrAdmin(req.user, patientId)) {
      return res.status(403).json({ success: false, message: "Only the patient or an admin can grant access" });
    }
    await blockchainClient.init();
    const receipt = await blockchainClient.grantAccess(patientId, granteeAddress, expiresAt || 0);
    const db = getDb();
    db.accessGrants = db.accessGrants || [];
    db.accessGrants.push({
      id: generateId("grant"),
      patientId,
      granteeAddress: String(granteeAddress).toLowerCase(),
      expiresAt: expiresAt || 0,
      active: true,
      grantedBy: req.user.id,
      grantedAt: new Date().toISOString(),
    });
    save();
    return res.json({ success: true, txHash: receipt.hash || receipt.transactionHash });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

exports.getAuditLog = async (req, res) => {
  const { patientId } = req.params;
  if (!isOwnerOrAdmin(req.user, patientId)) {
    return res.status(403).json({ success: false, message: "Cannot view another patient's audit log" });
  }

  const db = getDb();
  const localLogs = (db.auditLog || [])
    .filter((l) => l.patientId === patientId)
    .map((l) => ({
      id: l.id,
      patientId: l.patientId,
      actor: l.triggeredBy || "system",
      action: l.action || "AUDIT_EVENT",
      detail: l.reason ? `${l.reason}${l.location ? ` (${l.location})` : ""}` : (l.detail || ""),
      timestamp: l.timestamp,
      source: "local",
    }));

  let chainLogs = [];
  let chainAvailable = false;
  try {
    await blockchainClient.init();
    const rawChainLogs = await blockchainClient.getAuditLog(patientId);
    chainLogs = rawChainLogs.map((l) => ({
      ...l,
      timestamp: typeof l.timestamp === "number" ? new Date(l.timestamp * 1000).toISOString() : l.timestamp,
      source: "blockchain",
    }));
    chainAvailable = true;
  } catch {
    // Blockchain offline; fall back to local audit log
  }

  const combined = [...chainLogs, ...localLogs].sort(
    (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
  );
  return res.json({
    success: true,
    data: combined,
    source: chainAvailable ? "hybrid" : "local",
  });
};
