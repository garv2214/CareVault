const { getDb, save, generateId, replenishSlots } = require("../db/database");
const { sendOTP, verifyOTP, consumeVerifiedPhone, clearVerifiedPhone } = require("../services/otpService");
const { createToken } = require("../middleware/auth");

const ALLOWED_SELF_REGISTER_ROLES = new Set(["patient", "doctor"]);

exports.sendOtp = (req, res) => {
  const { phone } = req.body;
  if (!phone || phone.length < 10) {
    return res.status(400).json({ success: false, message: "Valid phone number required" });
  }
  const result = sendOTP(phone);
  return res.json(result);
};

exports.verifyOtp = (req, res) => {
  const { phone, otp } = req.body;
  if (!phone || !otp) {
    return res.status(400).json({ success: false, message: "Phone and OTP required" });
  }
  const result = verifyOTP(phone, otp);
  if (!result.valid) {
    return res.status(401).json({ success: false, message: result.message });
  }
  const db = getDb();
  const existing = db.users.find((u) => u.phone === phone);
  if (existing) {
    clearVerifiedPhone(phone);
    const token = createToken({
      id: existing.id,
      phone,
      role: existing.role,
      patientId: existing.patientId,
      doctorId: existing.doctorId,
    });
    return res.json({ success: true, isNewUser: false, user: existing, token });
  }
  return res.json({ success: true, isNewUser: true, phone, message: "OTP verified. Complete profile setup." });
};

exports.register = (req, res) => {
  const { phone, name, role, walletAddress, city, patientId, specialty, bio } = req.body;
  if (!phone || !name || !role) {
    return res.status(400).json({ success: false, message: "Phone, name, and role required" });
  }
  if (!ALLOWED_SELF_REGISTER_ROLES.has(role)) {
    return res.status(403).json({
      success: false,
      message: "Self-registration is only permitted for patient or doctor accounts",
    });
  }
  const db = getDb();
  if (db.users.find((u) => u.phone === phone)) {
    return res.status(409).json({ success: false, message: "User already registered" });
  }
  const otpCheck = consumeVerifiedPhone(phone);
  if (!otpCheck.verified) {
    return res.status(403).json({ success: false, message: otpCheck.message });
  }
  const user = {
    id: generateId("user"),
    phone,
    name,
    role,
    walletAddress: walletAddress || "",
    city: city || "",
    patientId: role === "patient" ? (patientId || `patient-${Date.now()}`) : "",
    doctorId: role === "doctor" ? `doc-${Date.now()}` : "",
    createdAt: new Date().toISOString(),
  };
  db.users.push(user);

  // Automatically add newly registered doctors to the provider directory so they are discoverable & bookable
  if (role === "doctor") {
    const specId = specialty || "general";
    const specObj = (db.specialties || []).find((s) => s.id === specId);
    const doctorCity = city || "Mumbai";
    db.doctors = db.doctors || [];
    db.doctors.push({
      id: user.doctorId,
      name: user.name,
      specialty: specId,
      specialtyName: specObj ? specObj.name : "General Medicine",
      city: doctorCity,
      hospitalId: "",
      rating: "4.8",
      experience: 5,
      bio: bio || `Registered ${specObj ? specObj.name : "General Medicine"} specialist in ${doctorCity}.`,
      walletAddress: user.walletAddress || "",
    });
    replenishSlots();
  }

  save();
  const token = createToken({
    id: user.id,
    phone,
    role: user.role,
    patientId: user.patientId,
    doctorId: user.doctorId,
  });
  return res.status(201).json({ success: true, user, token });
};

exports.getProfile = (req, res) => {
  const db = getDb();
  const user = db.users.find((u) => u.id === req.user.id);
  if (!user) return res.status(404).json({ success: false, message: "User not found" });
  return res.json({ success: true, user });
};

exports.updateProfile = (req, res) => {
  const db = getDb();
  const idx = db.users.findIndex((u) => u.id === req.user.id);
  if (idx === -1) return res.status(404).json({ success: false, message: "User not found" });
  const allowed = ["name", "city", "walletAddress", "patientId"];
  for (const key of allowed) {
    if (req.body[key] !== undefined) db.users[idx][key] = req.body[key];
  }
  save();
  return res.json({ success: true, user: db.users[idx] });
};
