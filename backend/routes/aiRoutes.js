const express = require("express");
const router = express.Router();
const { getPrediction, classify, federatedStatus } = require("../controllers/aiController");
const { authMiddleware } = require("../middleware/auth");
const { validateBody } = require("../middleware/validate");

// Vitals arrive as top-level fields (with several historical aliases). Only
// type-check numbers when present; clinical range handling stays in aiController.
const predictSchema = {
  heart_rate: { type: "number" },
  systolic_bp: { type: "number" },
  diastolic_bp: { type: "number" },
  oxygen_saturation: { type: "number" },
  spo2: { type: "number" },
  temperature: { type: "number" },
  blood_sugar: { type: "number" },
  respiratory_rate: { type: "number" },
};

router.post("/predict", authMiddleware, validateBody(predictSchema), getPrediction);
router.post("/classify", authMiddleware, classify);
router.get("/federated/status", federatedStatus);

module.exports = router;
