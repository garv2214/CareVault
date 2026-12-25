const crypto = require("crypto");
const { getDb, save, generateId } = require("../db/database");
const { triggerEmergencyAlerts } = require("../services/notificationService");
const ipfsClient = require("../ipfsClient");
const blockchainClient = require("../blockchainClient");
const { encrypt, decrypt, contentHash } = require("../utils/encrypt");
const { generateEmergencyBrief, computeFallbackPrediction } = require("./aiController");
const axios = require("axios");

const AI_SERVICE_URL = process.env.AI_SERVICE_URL || "http://localhost:8001";
const EMERGENCY_WINDOW_MS = 2 * 60 * 60 * 1000; // 2 hours
const ETH_ADDRESS_RE = /^0x[a-fA-F0-9]{40}$/;

const LAB_METRIC_KEYS = new Set([
  "wbc", "hemoglobin", "platelets", "neutrophils",
  "urea", "creatinine", "sodium", "potassium",
  "bilirubinTotal", "alt", "ast", "albumin",
  "ph", "pco2", "po2", "hco3", "lactate",
  "ecgSummary",
]);

function normalizeWallet(addr) {
  const s = String(addr || "").trim();
  return ETH_ADDRESS_RE.test(s) ? s.toLowerCase() : "";
}

function safeHashEqual(a, b) {
  const left = Buffer.from(String(a || "").toLowerCase(), "utf8");
  const right = Buffer.from(String(b || "").toLowerCase(), "utf8");
  if (left.length === 0 || left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function getCallerWallet(user, explicitWallet) {
  const fromBody = normalizeWallet(explicitWallet);
  if (fromBody) return fromBody;
  const fromToken = normalizeWallet(user?.walletAddress);
  if (fromToken) return fromToken;
  if (user?.id) {
    const db = getDb();
    const userDoc = (db.users || []).find((u) => u.id === user.id);
    const fromDb = normalizeWallet(userDoc?.walletAddress);
    if (fromDb) return fromDb;
  }
  return "";
}

function serializeGrant(grant) {
  if (!grant) return null;
  const nowMs = Date.now();
  const expiresAtMs = Number(grant.expiresAt || 0);
  return {
    id: grant.id,
    patientId: grant.patientId,
    actorId: grant.actorId,
    actorRole: grant.actorRole,
    actorWallet: grant.actorWallet || null,
    authPath: grant.authPath,
    reason: grant.reason,
    createdAt: grant.createdAt,
    expiresAt: grant.expiresAtIso || new Date(expiresAtMs).toISOString(),
    expiresAtMs,
    expiresAtUnix: Math.floor(expiresAtMs / 1000),
    remainingSeconds: Math.max(0, Math.floor((expiresAtMs - nowMs) / 1000)),
    active: Boolean(grant.active) && nowMs < expiresAtMs,
    onChainLogged: Boolean(grant.onChainLogged),
    txHash: grant.txHash || null,
    auditId: grant.auditId || null,
  };
}

function normalizeRecordData(recordData) {
  if (!recordData || typeof recordData !== "object" || Array.isArray(recordData)) {
    return recordData;
  }
  const normalized = { ...recordData };

  if (normalized.spo2 !== undefined && normalized.spo2 !== null && normalized.spo2 !== "") {
    const spo2 = Number(normalized.spo2);
    if (!Number.isNaN(spo2) && spo2 >= 0 && spo2 <= 100) normalized.spo2 = spo2;
    else delete normalized.spo2;
  }

  if (normalized.documentCategory !== undefined && normalized.documentCategory !== null) {
    const category = String(normalized.documentCategory).trim();
    if (category) normalized.documentCategory = category.slice(0, 60);
    else delete normalized.documentCategory;
  }

  if (
    normalized.labMetrics !== undefined &&
    normalized.labMetrics !== null &&
    typeof normalized.labMetrics === "object" &&
    !Array.isArray(normalized.labMetrics)
  ) {
    const clean = {};
    for (const [key, rawValue] of Object.entries(normalized.labMetrics)) {
      if (!LAB_METRIC_KEYS.has(key)) continue;
      if (rawValue === undefined || rawValue === null || rawValue === "") continue;
      if (key === "ecgSummary") {
        const summary = String(rawValue).trim();
        if (summary) clean.ecgSummary = summary.slice(0, 500);
      } else {
        const numeric = Number(rawValue);
        if (!Number.isNaN(numeric)) clean[key] = numeric;
      }
    }
    if (Object.keys(clean).length > 0) normalized.labMetrics = clean;
    else delete normalized.labMetrics;
  }

  return normalized;
}

function attachDecryptedVitals(records) {
  return records.map((record) => {
    try {
      if (record && record.encryptedPayload) {
        const vitals = decrypt(record.encryptedPayload);
        if (vitals && typeof vitals === "object" && !Array.isArray(vitals)) {
          return { ...record, vitals };
        }
      }
    } catch {
      // Old/corrupt payloads: return metadata only, never fail the list request.
    }
    return record;
  });
}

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

function isLocalMirrorResponderAuthorized(db, patientId, walletAddress, user) {
  if (!walletAddress) return false;
  const match = (db.emergencyResponders || []).find(
    (r) => r.active !== false && r.patientId === patientId && String(r.walletAddress || "").toLowerCase() === walletAddress
  );
  if (match) return true;
  if (user?.role === "admin") {
    const adminWallet = normalizeWallet(process.env.ADMIN_WALLET_ADDRESS);
    if (!adminWallet || adminWallet === walletAddress) return true;
  }
  return false;
}

/**
 * Strict blocking Dual-Path authorization for emergency access:
 * - Patient owner self-SOS: authorized as PATIENT_SOS.
 * - Non-owner (doctor / responder / admin):
 *   - Path A (Pre-Authorized Responder / Admin): connected wallet verified via
 *     HealthRecord.isEmergencyAuthorized / admin() + emergencyAccess on-chain.
 *   - Path B (Break-Glass Recovery Override): hash-committed recovery token verified
 *     via HealthRecord.breakGlassAccess on-chain.
 *   - If both paths fail or wallet is skipped without a valid token -> hard 403 block.
 */
async function verifyDualPathEmergencyAuth({ user, patientId, reason, walletAddress, recoveryToken, hashedToken, onChainTxHash, walletSkipped }) {
  const db = getDb();
  const requireOnChain = String(process.env.REQUIRE_ONCHAIN_AUDIT || "").toLowerCase() === "true";

  // Try connecting to blockchain once so we know if on-chain enforcement is live
  let chainAvailable = false;
  try {
    await blockchainClient.init();
    chainAvailable = true;
  } catch {
    chainAvailable = false;
  }

  // Owner self-SOS
  if (user.role === "patient" && user.patientId === patientId) {
    let txHash = onChainTxHash || null;
    let onChainLogged = false;
    let onChainExpiresAtMs = null;

    if (chainAvailable) {
      try {
        if (txHash) {
          const verified = await blockchainClient.verifyTransactionReceipt(txHash);
          if (verified) onChainLogged = true;
        }
        if (!onChainLogged) {
          const receipt = await blockchainClient.patientEmergencySOS(patientId, reason);
          txHash = receipt?.hash || receipt?.transactionHash || txHash;
          onChainLogged = Boolean(txHash);
        }
        const ownerWallet = getCallerWallet(user, walletAddress);
        if (ownerWallet) {
          const onChainGrant = await blockchainClient.getEmergencyGrant(patientId, ownerWallet).catch(() => null);
          if (onChainGrant?.active && onChainGrant.expiresAt > 0) {
            onChainExpiresAtMs = onChainGrant.expiresAt * 1000;
          }
        }
      } catch (err) {
        if (requireOnChain) {
          return {
            authorized: false,
            status: 503,
            code: "ONCHAIN_AUDIT_FAILED",
            message: `Immutable on-chain SOS audit failed: ${err.message}`,
          };
        }
      }
    } else if (requireOnChain) {
      return {
        authorized: false,
        status: 503,
        code: "ONCHAIN_AUDIT_REQUIRED",
        message: "Blockchain audit node unavailable; immutable emergency logging is required.",
      };
    }

    return {
      authorized: true,
      authPath: "PATIENT_SOS",
      actorWallet: getCallerWallet(user, walletAddress) || null,
      txHash,
      onChainLogged,
      onChainExpiresAtMs,
    };
  }

  // Non-owner (doctor / responder / admin) MUST pass Path A or Path B — no silent fallthrough!
  const normalizedWallet = walletSkipped ? "" : getCallerWallet(user, walletAddress);
  const rawOrHashedToken = String(hashedToken || recoveryToken || "").trim();

  if (!normalizedWallet && !rawOrHashedToken) {
    return {
      authorized: false,
      status: 403,
      code: "WALLET_OR_TOKEN_REQUIRED",
      message:
        "Access denied: Dual-path authorization required. Connect a pre-authorized wallet (Path A) or provide a valid break-glass recovery token (Path B).",
    };
  }

  // --- Path A: Pre-Authorized Responder / Admin ---
  if (normalizedWallet) {
    let pathAAuthorized = false;
    if (chainAvailable) {
      try {
        const [isAuth, contractAdmin] = await Promise.all([
          blockchainClient.isEmergencyAuthorized(patientId, normalizedWallet),
          blockchainClient.getAdmin().catch(() => ""),
        ]);
        pathAAuthorized = Boolean(isAuth) || (Boolean(contractAdmin) && contractAdmin.toLowerCase() === normalizedWallet);
      } catch {
        pathAAuthorized = false;
      }
    } else if (!requireOnChain) {
      pathAAuthorized = isLocalMirrorResponderAuthorized(db, patientId, normalizedWallet, user);
    }

    if (pathAAuthorized) {
      let txHash = onChainTxHash || null;
      let onChainLogged = false;
      let onChainExpiresAtMs = null;

      if (chainAvailable) {
        try {
          if (txHash) {
            const verified = await blockchainClient.verifyTransactionReceipt(txHash);
            if (verified) onChainLogged = true;
          }
          if (!onChainLogged) {
            const receipt = await blockchainClient.emergencyAccess(patientId, reason);
            txHash = receipt?.hash || receipt?.transactionHash || txHash;
            onChainLogged = Boolean(txHash);
          }
          const onChainGrant = await blockchainClient.getEmergencyGrant(patientId, normalizedWallet).catch(() => null);
          if (onChainGrant?.active && onChainGrant.expiresAt > 0) {
            onChainExpiresAtMs = onChainGrant.expiresAt * 1000;
          }
        } catch (err) {
          return {
            authorized: false,
            status: 403,
            code: "ONCHAIN_PATH_A_FAILED",
            message: `On-chain emergency authorization failed: ${err.message}`,
          };
        }
      } else if (requireOnChain) {
        return {
          authorized: false,
          status: 503,
          code: "ONCHAIN_AUDIT_REQUIRED",
          message: "Blockchain audit node unavailable; immutable emergency logging is required.",
        };
      }

      return {
        authorized: true,
        authPath: "PRE_AUTHORIZED",
        actorWallet: normalizedWallet,
        txHash,
        onChainLogged,
        onChainExpiresAtMs,
      };
    }
  }

  // --- Path B: Break-Glass Recovery Override (hash-committed recovery token) ---
  if (!rawOrHashedToken) {
    return {
      authorized: false,
      status: 403,
      code: "DUAL_PATH_AUTH_FAILED",
      message:
        "Access denied: Wallet is not pre-authorized for this patient (Path A failed) and no break-glass recovery token was supplied (Path B).",
    };
  }

  const tokenHash = blockchainClient.hashEmergencyToken(rawOrHashedToken);
  let txHash = onChainTxHash || null;
  let onChainLogged = false;
  let onChainExpiresAtMs = null;

  if (chainAvailable) {
    try {
      let verifiedOnChain = false;
      if (txHash && normalizedWallet) {
        const receipt = await blockchainClient.verifyTransactionReceipt(txHash);
        const activeGrant = await blockchainClient.hasActiveEmergencyGrant(patientId, normalizedWallet).catch(() => false);
        if (receipt && activeGrant) {
          verifiedOnChain = true;
          onChainLogged = true;
        }
      }
      if (!verifiedOnChain) {
        const receipt = await blockchainClient.breakGlassAccess(patientId, tokenHash, reason);
        txHash = receipt?.hash || receipt?.transactionHash || txHash;
        onChainLogged = Boolean(txHash);
      }
      if (normalizedWallet) {
        const onChainGrant = await blockchainClient.getEmergencyGrant(patientId, normalizedWallet).catch(() => null);
        if (onChainGrant?.active && onChainGrant.expiresAt > 0) {
          onChainExpiresAtMs = onChainGrant.expiresAt * 1000;
        }
      }
    } catch (err) {
      return {
        authorized: false,
        status: 403,
        code: "INVALID_RECOVERY_TOKEN",
        message: `Access denied: Break-glass recovery token verification failed on-chain (${err.reason || err.message}).`,
      };
    }
  } else {
    if (requireOnChain) {
      return {
        authorized: false,
        status: 503,
        code: "ONCHAIN_AUDIT_REQUIRED",
        message: "Blockchain audit node unavailable; immutable break-glass verification is required.",
      };
    }
    const storedHash = (db.emergencyTokens || {})[patientId];
    if (!storedHash || !safeHashEqual(storedHash, tokenHash)) {
      return {
        authorized: false,
        status: 403,
        code: "INVALID_RECOVERY_TOKEN",
        message: "Access denied: Invalid or unconfigured break-glass recovery token.",
      };
    }
  }

  return {
    authorized: true,
    authPath: "BREAK_GLASS",
    actorWallet: normalizedWallet || null,
    txHash,
    onChainLogged,
    onChainExpiresAtMs,
  };
}

function findMatchingGrants(db, { patientId, user, callerWallet, grantId }) {
  const sessions = (db.emergencySessions || []).filter((g) => g.patientId === patientId);
  const byNewest = [...sessions].sort(
    (a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime()
  );

  const matchesCaller = (g) => {
    if (g.actorId && user?.id && g.actorId === user.id) return true;
    if (callerWallet && g.actorWallet && g.actorWallet.toLowerCase() === callerWallet) return true;
    // A pre-authorized responder (or responder presenting the active SOS grantId) may read a patient-initiated SOS
    if (user?.role === "responder" && g.authPath === "PATIENT_SOS") {
      if (grantId && g.id === grantId) return true;
      if (callerWallet && isLocalMirrorResponderAuthorized(db, patientId, callerWallet, user)) return true;
    }
    return false;
  };

  return byNewest.filter((g) => {
    if (grantId && g.id !== grantId) return false;
    return matchesCaller(g);
  });
}

async function resolveActiveEmergencyGrant(user, patientId, { grantId, explicitWallet } = {}) {
  const db = getDb();
  const nowMs = Date.now();
  const callerWallet = getCallerWallet(user, explicitWallet);
  const matching = findMatchingGrants(db, { patientId, user, callerWallet, grantId });

  const activeLocal = matching.find((g) => g.active !== false && nowMs < Number(g.expiresAt || 0));
  if (activeLocal) {
    return { ok: true, grant: activeLocal };
  }

  const expiredLocal = matching.find((g) => nowMs >= Number(g.expiresAt || 0));

  // If no active local grant, check on-chain emergencyGrants in case grant was registered directly via wallet
  if (callerWallet && !grantId) {
    try {
      await blockchainClient.init();
      const onChainGrant = await blockchainClient.getEmergencyGrant(patientId, callerWallet);
      if (onChainGrant?.active && onChainGrant.expiresAt * 1000 > nowMs) {
        const syncedGrant = {
          id: generateId("emg"),
          patientId,
          actorId: user.id,
          actorRole: user.role,
          actorWallet: callerWallet,
          authPath: onChainGrant.authPath || "PRE_AUTHORIZED",
          reason: onChainGrant.reason || "On-chain emergency grant",
          location: "On-chain verified",
          createdAt: new Date(onChainGrant.grantedAt * 1000).toISOString(),
          expiresAt: onChainGrant.expiresAt * 1000,
          expiresAtIso: new Date(onChainGrant.expiresAt * 1000).toISOString(),
          active: true,
          onChainLogged: true,
          txHash: null,
          auditId: null,
        };
        db.emergencySessions = db.emergencySessions || [];
        db.emergencySessions.push(syncedGrant);
        db.auditLog = db.auditLog || [];
        const auditEntry = {
          id: generateId("audit"),
          patientId,
          action: syncedGrant.authPath === "BREAK_GLASS" ? "BREAK_GLASS" : "EMERGENCY_ACCESS",
          authPath: syncedGrant.authPath,
          reason: syncedGrant.reason,
          timestamp: syncedGrant.createdAt,
          expiresAt: syncedGrant.expiresAtIso,
          triggeredBy: user.id,
          actorRole: user.role,
          actorWallet: callerWallet,
          grantId: syncedGrant.id,
          onChainLogged: true,
        };
        syncedGrant.auditId = auditEntry.id;
        db.auditLog.push(auditEntry);
        save();
        return { ok: true, grant: syncedGrant };
      }
    } catch {
      // Blockchain offline; continue to deny below
    }
  }

  if (expiredLocal) {
    return {
      ok: false,
      status: 403,
      code: "EMERGENCY_GRANT_EXPIRED",
      message: "Emergency access grant has expired (2-hour window exceeded). Re-authorization required.",
      expiresAt: expiredLocal.expiresAtIso || new Date(expiredLocal.expiresAt).toISOString(),
    };
  }

  return {
    ok: false,
    status: 403,
    code: "EMERGENCY_GRANT_REQUIRED",
    message:
      "Active emergency access grant required. Trigger and audit break-glass authorization before viewing the emergency summary.",
  };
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
    return res.json({ success: true, data: attachDecryptedVitals(records) });
  }

  if (user.role === "patient") {
    if (patientId && patientId !== user.patientId) {
      return res.status(403).json({ success: false, message: "Cannot access another patient's records" });
    }
    records = records.filter((r) => r.patientId === user.patientId);
    return res.json({ success: true, data: attachDecryptedVitals(records) });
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
    return res.json({ success: true, data: attachDecryptedVitals(records) });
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

    const normalizedRecord = normalizeRecordData(recordData);
    const encrypted = encrypt(normalizedRecord);
    const hash = contentHash(JSON.stringify(normalizedRecord));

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

function decryptPatientRecordsChronologically(entries = []) {
  return [...entries]
    .sort((a, b) => new Date(a.uploadedAt || 0).getTime() - new Date(b.uploadedAt || 0).getTime())
    .map((entry) => {
      try {
        if (entry?.encryptedPayload) {
          const parsed = decrypt(entry.encryptedPayload);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            return { ...parsed, timestamp: parsed.timestamp || entry.uploadedAt };
          }
        }
      } catch {
        // Skip unreadable payload
      }
      return null;
    })
    .filter(Boolean);
}

async function fetchAndDecryptRecordFromIpfs(recordEntry) {
  if (!recordEntry) return { decrypted: null, source: "none" };
  const cid = String(recordEntry.ipfsHash || "").trim();

  if (cid && !cid.startsWith("local-")) {
    try {
      const ipfsDoc = await ipfsClient.fetchJSON(cid, { timeout: 3000 });
      const encryptedPayload = ipfsDoc?.payload || (typeof ipfsDoc === "string" ? ipfsDoc : null);
      if (encryptedPayload) {
        return { decrypted: decrypt(encryptedPayload), source: "ipfs" };
      }
    } catch {
      // Fall back to local AES-256 encrypted mirror below if IPFS gateway is unreachable
    }
  }

  if (recordEntry.encryptedPayload) {
    return { decrypted: decrypt(recordEntry.encryptedPayload), source: "encrypted-mirror" };
  }
  return { decrypted: null, source: "unavailable" };
}

exports.getEmergencySummary = async (req, res) => {
  try {
    const { patientId } = req.params;
    const user = req.user;
    if (!user) {
      return res.status(401).json({ success: false, message: "Authentication required" });
    }

    const canRoleView =
      isOwnerOrAdmin(user, patientId) ||
      user.role === "responder" ||
      user.role === "doctor";
    if (!canRoleView) {
      return res.status(403).json({ success: false, message: "Insufficient permissions to view emergency summary" });
    }

    // Strictly enforce active, non-expired 2-hour emergency grant for this caller + patientId
    const grantCheck = await resolveActiveEmergencyGrant(user, patientId, {
      grantId: req.query?.grantId ? String(req.query.grantId).trim() : undefined,
      explicitWallet: req.headers["x-wallet-address"] || req.query?.walletAddress,
    });
    if (!grantCheck.ok) {
      return res.status(grantCheck.status).json({
        success: false,
        code: grantCheck.code,
        message: grantCheck.message,
        ...(grantCheck.expiresAt ? { expiresAt: grantCheck.expiresAt } : {}),
      });
    }

    const activeGrant = grantCheck.grant;
    const publicGrant = serializeGrant(activeGrant);

    const db = getDb();
    const entries = (db.healthRecords || []).filter((r) => r.patientId === patientId);
    const activeMedications = (db.medications || []).filter(
      (m) => m.patientId === patientId && m.active !== false
    );
    const emergencyContacts = (db.emergencyContacts || []).filter((c) => c.patientId === patientId);
    const emergencyReason = req.query?.reason || activeGrant.reason || "";

    // 404 when no stored medical records exist, while still returning any generated clinical brief
    if (entries.length === 0) {
      const emergencyBrief = await generateEmergencyBrief({
        records: [],
        medications: activeMedications,
        reason: emergencyReason,
        patientId,
      });
      return res.status(404).json({
        success: false,
        message: "No stored medical records found for this patient",
        emergencyBrief,
        activeMedications,
        emergencyContacts,
        grant: publicGrant,
      });
    }

    const latest = entries[entries.length - 1];
    let decrypted = null;
    let decryptionSource = "none";

    try {
      const result = await fetchAndDecryptRecordFromIpfs(latest);
      decrypted = result.decrypted;
      decryptionSource = result.source;
    } catch {
      decrypted = { note: "Could not decrypt medical record payload" };
      decryptionSource = "error";
    }

    const decryptedRecords = decryptPatientRecordsChronologically(entries);
    if (decryptedRecords.length === 0 && decrypted && typeof decrypted === "object") {
      decryptedRecords.push({ ...decrypted, timestamp: latest.uploadedAt });
    }

    const [predictResult, emergencyBrief] = await Promise.all([
      axios
        .post(`${AI_SERVICE_URL}/predict`, decrypted || {}, { timeout: 5000 })
        .then((r) => r.data)
        .catch(() => computeFallbackPrediction(decrypted || {})),
      generateEmergencyBrief({
        records: decryptedRecords,
        medications: activeMedications,
        reason: emergencyReason,
        patientId,
      }),
    ]);
    const aiSummary = predictResult;

    const summary = {
      patientId,
      ipfsCid: latest.ipfsHash,
      contentHash: latest.contentHash,
      decryptionSource,
      decryptedSample: decrypted,
      aiAssessment: aiSummary,
      emergencyBrief,
      activeMedications,
      quickSummary:
        emergencyBrief?.acuityLevel === "CRITICAL" || aiSummary?.prediction === "EMERGENCY"
          ? `CRITICAL: ${emergencyBrief?.acuityLevel || aiSummary?.risk_level} risk detected (NEWS2 ${emergencyBrief?.news2Score ?? 0}). Immediate attention required.`
          : `Patient ${patientId} — vitals reviewed. Status: ${aiSummary?.prediction || "STABLE"}.`,
      emergencyContacts,
      grant: publicGrant,
    };

    return res.json({ success: true, summary, emergencyBrief, grant: publicGrant });
  } catch (err) {
    console.error("getEmergencySummary error:", err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

exports.triggerEmergency = async (req, res) => {
  try {
    const {
      patientId,
      reason,
      location,
      walletAddress,
      recoveryToken,
      hashedToken,
      onChainTxHash,
      grantId,
      walletSkipped,
    } = req.body;

    if (!patientId || !reason) {
      return res.status(400).json({ success: false, message: "patientId and reason required" });
    }
    const user = req.user;
    if (!user) {
      return res.status(401).json({ success: false, message: "Authentication required" });
    }

    const canRoleTrigger =
      isOwnerOrAdmin(user, patientId) ||
      user.role === "responder" ||
      user.role === "doctor";
    if (!canRoleTrigger) {
      return res.status(403).json({ success: false, message: "Cannot trigger emergency for another patient" });
    }

    const db = getDb();
    db.emergencySessions = db.emergencySessions || [];
    db.emergencyRequests = db.emergencyRequests || [];
    db.auditLog = db.auditLog || [];

    // Helper to build brief for response
    const buildBrief = async (briefReason) => {
      const patientEntries = (db.healthRecords || []).filter((r) => r.patientId === patientId);
      const decryptedRecords = decryptPatientRecordsChronologically(patientEntries);
      const activeMedications = (db.medications || []).filter(
        (m) => m.patientId === patientId && m.active !== false
      );
      return generateEmergencyBrief({
        records: decryptedRecords,
        medications: activeMedications,
        reason: briefReason,
        patientId,
      });
    };

    // Idempotent deduplication: reuse active, non-expired emergency grant for the same caller + patientId
    // without dispatching duplicate notifications or writing duplicate audit entries.
    const callerWallet = walletSkipped ? "" : getCallerWallet(user, walletAddress);
    const nowMs = Date.now();
    const existingActive = db.emergencySessions.find((g) => {
      if (!g.active || g.patientId !== patientId || nowMs >= Number(g.expiresAt || 0)) return false;
      if (grantId && g.id === grantId) return true;
      if (g.actorId === user.id) return true;
      if (callerWallet && g.actorWallet && g.actorWallet === callerWallet) return true;
      return false;
    });

    if (existingActive) {
      const emergencyBrief = await buildBrief(existingActive.reason || reason);
      const publicGrant = serializeGrant(existingActive);
      return res.json({
        success: true,
        deduplicated: true,
        reusedExistingAlert: true,
        grantId: existingActive.id,
        grant: publicGrant,
        expiresAt: publicGrant.expiresAt,
        txHash: existingActive.txHash || null,
        onChainLogged: Boolean(existingActive.onChainLogged),
        alertsSent: 0,
        contacts: existingActive.alertResult?.contacts || [],
        ambulanceNotified: Boolean(existingActive.alertResult?.ambulanceNotified),
        emergencyBrief,
      });
    }

    // Strict blocking Dual-Path verification (Path A pre-authorized wallet OR Path B recovery token)
    const authResult = await verifyDualPathEmergencyAuth({
      user,
      patientId,
      reason,
      walletAddress,
      recoveryToken,
      hashedToken,
      onChainTxHash,
      walletSkipped: Boolean(walletSkipped),
    });

    if (!authResult.authorized) {
      return res.status(authResult.status || 403).json({
        success: false,
        code: authResult.code || "ACCESS_DENIED",
        message: authResult.message || "Emergency authorization denied",
      });
    }

    // Dispatch alerts once for this new emergency grant window
    const alertResult = await triggerEmergencyAlerts(patientId, reason, location);

    const createdAtIso = new Date(nowMs).toISOString();
    const expiresAtMs = authResult.onChainExpiresAtMs || (nowMs + EMERGENCY_WINDOW_MS);
    const expiresAtIso = new Date(expiresAtMs).toISOString();
    const newGrantId = generateId("emg");
    const auditId = generateId("audit");

    const auditAction =
      authResult.authPath === "BREAK_GLASS"
        ? "BREAK_GLASS"
        : authResult.authPath === "PATIENT_SOS"
          ? "PATIENT_SOS"
          : "EMERGENCY_ACCESS";

    const auditEntry = {
      id: auditId,
      patientId,
      action: auditAction,
      authPath: authResult.authPath,
      reason,
      location: location || "",
      timestamp: createdAtIso,
      expiresAt: expiresAtIso,
      triggeredBy: user.id,
      actorRole: user.role,
      actorWallet: authResult.actorWallet,
      grantId: newGrantId,
      onChainLogged: Boolean(authResult.onChainLogged),
      txHash: authResult.txHash || null,
    };

    const sessionRecord = {
      id: newGrantId,
      patientId,
      actorId: user.id,
      actorRole: user.role,
      actorWallet: authResult.actorWallet,
      authPath: authResult.authPath,
      reason,
      location: location || "",
      createdAt: createdAtIso,
      expiresAt: expiresAtMs,
      expiresAtIso,
      active: true,
      auditLogged: true,
      auditId,
      onChainLogged: Boolean(authResult.onChainLogged),
      txHash: authResult.txHash || null,
      alertDispatched: true,
      alertResult,
    };

    db.emergencySessions.push(sessionRecord);
    db.emergencyRequests.push({
      id: newGrantId,
      patientId,
      actorId: user.id,
      authPath: authResult.authPath,
      status: "GRANTED",
      createdAt: createdAtIso,
      expiresAt: expiresAtIso,
      txHash: authResult.txHash || null,
    });
    db.auditLog.push(auditEntry);
    save();

    const emergencyBrief = await buildBrief(reason);
    const publicGrant = serializeGrant(sessionRecord);

    return res.json({
      success: true,
      deduplicated: false,
      reusedExistingAlert: false,
      grantId: newGrantId,
      grant: publicGrant,
      expiresAt: expiresAtIso,
      authPath: authResult.authPath,
      txHash: authResult.txHash || null,
      onChainLogged: Boolean(authResult.onChainLogged),
      ...alertResult,
      emergencyBrief,
    });
  } catch (err) {
    console.error("triggerEmergency error:", err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

exports.authorizeEmergencyResponder = async (req, res) => {
  try {
    const { patientId, responderAddress } = req.body;
    const normalized = normalizeWallet(responderAddress);
    if (!patientId || !normalized) {
      return res.status(400).json({ success: false, message: "Valid patientId and responderAddress required" });
    }
    if (!isOwnerOrAdmin(req.user, patientId)) {
      return res.status(403).json({ success: false, message: "Only the patient owner or admin can authorize emergency responders" });
    }

    let txHash = null;
    try {
      await blockchainClient.init();
      const receipt = await blockchainClient.authorizeEmergency(patientId, normalized);
      txHash = receipt?.hash || receipt?.transactionHash || null;
    } catch (err) {
      if (String(process.env.REQUIRE_ONCHAIN_AUDIT || "").toLowerCase() === "true") {
        return res.status(503).json({ success: false, message: `On-chain authorization failed: ${err.message}` });
      }
    }

    const db = getDb();
    db.emergencyResponders = db.emergencyResponders || [];
    const existing = db.emergencyResponders.find(
      (r) => r.patientId === patientId && String(r.walletAddress || "").toLowerCase() === normalized
    );
    if (existing) {
      existing.active = true;
      existing.updatedAt = new Date().toISOString();
      existing.txHash = txHash || existing.txHash;
    } else {
      db.emergencyResponders.push({
        id: generateId("resp"),
        patientId,
        walletAddress: normalized,
        active: true,
        authorizedBy: req.user.id,
        authorizedAt: new Date().toISOString(),
        txHash,
      });
    }
    save();

    return res.status(201).json({ success: true, patientId, responderAddress: normalized, txHash });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

exports.setEmergencyRecoveryToken = async (req, res) => {
  try {
    const { patientId, recoveryToken, hashedToken } = req.body;
    const rawOrHash = String(hashedToken || recoveryToken || "").trim();
    if (!patientId || !rawOrHash) {
      return res.status(400).json({ success: false, message: "patientId and recoveryToken (or hashedToken) required" });
    }
    if (!isOwnerOrAdmin(req.user, patientId)) {
      return res.status(403).json({ success: false, message: "Only the patient owner or admin can configure a break-glass recovery token" });
    }

    const tokenHash = blockchainClient.hashEmergencyToken(rawOrHash);
    let txHash = null;
    try {
      await blockchainClient.init();
      const receipt = await blockchainClient.setEmergencyToken(patientId, tokenHash);
      txHash = receipt?.hash || receipt?.transactionHash || null;
    } catch (err) {
      if (String(process.env.REQUIRE_ONCHAIN_AUDIT || "").toLowerCase() === "true") {
        return res.status(503).json({ success: false, message: `On-chain token commitment failed: ${err.message}` });
      }
    }

    const db = getDb();
    db.emergencyTokens = db.emergencyTokens || {};
    db.emergencyTokens[patientId] = tokenHash;
    save();

    return res.status(201).json({ success: true, patientId, tokenHash, txHash });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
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
      actor: l.actorWallet || l.triggeredBy || "system",
      action: l.action || "AUDIT_EVENT",
      authPath: l.authPath || null,
      detail: l.reason ? `${l.reason}${l.location ? ` (${l.location})` : ""}` : (l.detail || ""),
      timestamp: l.timestamp,
      expiresAt: l.expiresAt || null,
      txHash: l.txHash || null,
      onChainLogged: Boolean(l.onChainLogged),
      source: l.onChainLogged ? "synced-mirror" : "local",
    }));

  let chainLogs = [];
  let chainAvailable = false;
  try {
    await blockchainClient.init();
    const rawChainLogs = await blockchainClient.getAuditLog(patientId);
    chainLogs = rawChainLogs.map((l) => ({
      ...l,
      timestamp: typeof l.timestamp === "number" ? new Date(l.timestamp * 1000).toISOString() : l.timestamp,
      onChainLogged: true,
      source: "blockchain",
    }));
    chainAvailable = true;
  } catch {
    // Blockchain offline; fall back to synced local mirror
  }

  const combined = [...chainLogs, ...localLogs].sort(
    (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
  );
  return res.json({
    success: true,
    data: combined,
    source: chainAvailable ? "hybrid" : "local-mirror",
  });
};
