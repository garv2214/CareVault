const express = require("express");
const multer = require("multer");
const router = express.Router();
const {
  getAllRecords,
  addRecord,
  extractRecordFromUpload,
  getEmergencySummary,
  triggerEmergency,
  authorizeEmergencyResponder,
  setEmergencyRecoveryToken,
  addEmergencyContact,
  getEmergencyContacts,
  grantAccessOnChain,
  getAuditLog,
} = require("../controllers/healthController");
const { authMiddleware } = require("../middleware/auth");
const { validateBody } = require("../middleware/validate");

const triggerEmergencySchema = {
  patientId: { required: true, type: "string", minLength: 1, maxLength: 128 },
  reason: { required: true, type: "string", minLength: 1, maxLength: 1000 },
  location: { type: "string", maxLength: 500 },
  walletAddress: { type: "string", maxLength: 64 },
  recoveryToken: { type: "string", maxLength: 256 },
  hashedToken: { type: "string", maxLength: 128 },
  onChainTxHash: { type: "string", maxLength: 128 },
  grantId: { type: "string", maxLength: 128 },
  walletSkipped: { type: "boolean" },
};

const authorizeResponderSchema = {
  patientId: { required: true, type: "string", minLength: 1, maxLength: 128 },
  responderAddress: { required: true, type: "string", minLength: 42, maxLength: 64 },
};

const emergencyTokenSchema = {
  patientId: { required: true, type: "string", minLength: 1, maxLength: 128 },
  recoveryToken: { type: "string", minLength: 4, maxLength: 256 },
  hashedToken: { type: "string", minLength: 66, maxLength: 66 },
};

const emergencyContactSchema = {
  patientId: { required: true, type: "string", minLength: 1, maxLength: 128 },
  name: { required: true, type: "string", minLength: 1, maxLength: 120 },
  phone: { required: true, type: "string", minLength: 3, maxLength: 32 },
  relationship: { type: "string", maxLength: 80 },
};

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB
});

function handleSingleFileUpload(req, res, next) {
  upload.single("file")(req, res, (err) => {
    if (err) {
      const msg = err.code === "LIMIT_FILE_SIZE"
        ? "File exceeds maximum allowed size of 10 MB"
        : err.message || "File upload failed";
      return res.status(400).json({ success: false, message: msg });
    }
    next();
  });
}

router.get("/", authMiddleware, getAllRecords);
router.post("/", authMiddleware, addRecord);
router.post("/extract", authMiddleware, handleSingleFileUpload, extractRecordFromUpload);
router.get("/emergency/:patientId", authMiddleware, getEmergencySummary);
router.post("/emergency/trigger", authMiddleware, validateBody(triggerEmergencySchema), triggerEmergency);
router.post("/emergency/alert", authMiddleware, validateBody(triggerEmergencySchema), triggerEmergency);
router.post("/emergency/authorize-responder", authMiddleware, validateBody(authorizeResponderSchema), authorizeEmergencyResponder);
router.post("/emergency/token", authMiddleware, validateBody(emergencyTokenSchema), setEmergencyRecoveryToken);
router.post("/emergency-contacts", authMiddleware, validateBody(emergencyContactSchema), addEmergencyContact);
router.get("/emergency-contacts/:patientId", authMiddleware, getEmergencyContacts);
router.post("/grant-access", authMiddleware, grantAccessOnChain);
router.get("/audit/:patientId", authMiddleware, getAuditLog);

module.exports = router;
