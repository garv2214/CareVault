const { getDb, save } = require("../db/database");

const OTP_EXPIRY_MS = 5 * 60 * 1000;
const VERIFIED_PHONE_EXPIRY_MS = 10 * 60 * 1000;

function generateOTP() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

// Demo mode: return the OTP in the API response so the UI can show it (no SMS provider needed).
// - Local/dev (NODE_ENV !== "production"): ON by default
// - Production: OFF unless OTP_DEMO_MODE=true (e.g. a hosted demo for presentations)
// - OTP_DEMO_MODE=false always turns it off
function isDemoMode() {
  const flag = (process.env.OTP_DEMO_MODE || "").toLowerCase();
  if (flag === "true") return true;
  if (flag === "false") return false;
  return process.env.NODE_ENV !== "production";
}

function sendOTP(phone) {
  const db = getDb();
  const otp = generateOTP();
  db.otpStore[phone] = { otp, expiresAt: Date.now() + OTP_EXPIRY_MS };
  save();
  // In production: integrate Twilio/Firebase. For dev, log OTP to server console only.
  if (process.env.NODE_ENV !== "test") {
    console.log(`📱 OTP for ${phone}: ${otp} (valid 5 min)`);
  }
  const result = { success: true, message: "OTP sent successfully" };
  if (isDemoMode()) result.devOtp = otp;
  return result;
}

function verifyOTP(phone, otp) {
  const db = getDb();
  const entry = db.otpStore[phone];
  if (!entry) return { valid: false, message: "No OTP requested for this number" };
  if (Date.now() > entry.expiresAt) {
    delete db.otpStore[phone];
    save();
    return { valid: false, message: "OTP expired" };
  }
  if (entry.otp !== otp) return { valid: false, message: "Invalid OTP" };
  delete db.otpStore[phone];
  db.verifiedPhones = db.verifiedPhones || {};
  db.verifiedPhones[phone] = {
    verifiedAt: Date.now(),
    expiresAt: Date.now() + VERIFIED_PHONE_EXPIRY_MS,
  };
  save();
  return { valid: true };
}

function consumeVerifiedPhone(phone) {
  const db = getDb();
  db.verifiedPhones = db.verifiedPhones || {};
  const entry = db.verifiedPhones[phone];
  if (!entry) return { verified: false, message: "OTP verification required before registration" };
  delete db.verifiedPhones[phone];
  save();
  if (Date.now() > entry.expiresAt) {
    return { verified: false, message: "OTP verification expired. Please request a new OTP." };
  }
  return { verified: true };
}

function clearVerifiedPhone(phone) {
  const db = getDb();
  if (db.verifiedPhones && db.verifiedPhones[phone]) {
    delete db.verifiedPhones[phone];
    save();
  }
}

module.exports = { sendOTP, verifyOTP, consumeVerifiedPhone, clearVerifiedPhone };
