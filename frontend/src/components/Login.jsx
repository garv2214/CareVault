import React, { useState } from "react";
import { api } from "../services/api";

export default function Login({ onOtpSent }) {
  const [phone, setPhone] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleSendOtp(e) {
    e.preventDefault();
    if (phone.length < 10) return alert("Enter a valid 10-digit phone number");
    setLoading(true);
    try {
      const res = await api.sendOtp(phone);
      // devOtp is only returned by the backend in demo mode (local dev / OTP_DEMO_MODE=true)
      onOtpSent(phone, res.devOtp || "");
    } catch (err) {
      alert("Failed to send OTP: " + err.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="auth-card">
      <h2>Welcome to Care Vault</h2>
      <p className="auth-subtitle">Sign in with your mobile number to access your encrypted health vault</p>
      <form onSubmit={handleSendOtp}>
        <div className="form-group">
          <label>Mobile Number</label>
          <input
            type="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value.replace(/\D/g, "").slice(0, 10))}
            placeholder="10-digit mobile number"
            required
          />
        </div>
        <button type="submit" className="btn-primary btn-full" disabled={loading}>
          {loading ? "Sending..." : "Send OTP"}
        </button>
      </form>
    </div>
  );
}
