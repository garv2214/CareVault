const express = require("express");
const multer = require("multer");
const router = express.Router();
const {
  getAllRecords, addRecord, extractRecordFromUpload, getEmergencySummary, triggerEmergency,
  addEmergencyContact, getEmergencyContacts, grantAccessOnChain, getAuditLog,
} = require("../controllers/healthController");
const { authMiddleware } = require("../middleware/auth");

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
router.post("/emergency/trigger", authMiddleware, triggerEmergency);
router.post("/emergency-contacts", authMiddleware, addEmergencyContact);
router.get("/emergency-contacts/:patientId", authMiddleware, getEmergencyContacts);
router.post("/grant-access", authMiddleware, grantAccessOnChain);
router.get("/audit/:patientId", authMiddleware, getAuditLog);

module.exports = router;
