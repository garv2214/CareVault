import React, { useState } from "react";
import { api } from "../services/api";

export default function OTPVerify({ phone, devOtp: initialDevOtp = "", onVerified, onBack }) {
  const [devOtp, setDevOtp] = useState(initialDevOtp);
  // In demo mode, pre-fill the code so the presenter only has to click "Verify"
  const [otp, setOtp] = useState(initialDevOtp);
  const [loading, setLoading] = useState(false);
  const [resending, setResending] = useState(false);

  async function handleVerify(e) {
    e.preventDefault();
    setLoading(true);
    try {
      const res = await api.verifyOtp(phone, otp);
      if (res.isNewUser) {
        onVerified({ isNewUser: true, phone });
      } else {
        api.setToken(res.token);
        api.setUser(res.user);
        onVerified({ isNewUser: false, user: res.user, token: res.token });
      }
    } catch (err) {
      alert("Verification failed: " + err.message);
    } finally {
      setLoading(false);
    }
  }

  async function handleResend() {
    setResending(true);
    try {
      const res = await api.sendOtp(phone);
      if (res.devOtp) {
        setDevOtp(res.devOtp);
        setOtp(res.devOtp);
      } else {
        alert("A new OTP has been sent.");
      }
    } catch (err) {
      alert("Failed to resend OTP: " + err.message);
    } finally {
      setResending(false);
    }
  }

  return (
    <div className="auth-card">
      <h2>Verify OTP</h2>
      <p className="auth-subtitle">Enter the 6-digit code sent to {phone}</p>

      {devOtp && (
        <div className="dev-otp" role="status" aria-live="polite">
          <span className="dev-otp-badge">Demo mode</span>
          <p>
            Your OTP is <strong className="dev-otp-code">{devOtp}</strong>
          </p>
          <small>No SMS provider is connected, so the code is shown here and filled in for you.</small>
        </div>
      )}

      <form onSubmit={handleVerify}>
        <div className="form-group">
          <label htmlFor="otp-input">One-Time Password</label>
          <input
            id="otp-input"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            value={otp}
            onChange={(e) => setOtp(e.target.value.replace(/\D/g, "").slice(0, 6))}
            placeholder="6-digit OTP"
            maxLength={6}
            required
          />
        </div>
        <button type="submit" className="btn-primary btn-full" disabled={loading}>
          {loading ? "Verifying..." : "Verify & Continue"}
        </button>
        <button type="button" className="btn-link" onClick={handleResend} disabled={resending}>
          {resending ? "Resending..." : "Resend OTP"}
        </button>
        <button type="button" className="btn-link" onClick={onBack}>Change number</button>
      </form>
    </div>
  );
}
