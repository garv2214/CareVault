import React, { useState, useRef } from "react";
import { api } from "../services/api";

export default function OTPVerify({ phone, devOtp: initialDevOtp = "", onVerified, onBack }) {
  const [devOtp, setDevOtp] = useState(initialDevOtp);
  const [otp, setOtp] = useState(initialDevOtp);
  const [loading, setLoading] = useState(false);
  const [resending, setResending] = useState(false);
  const inputRefs = useRef([]);

  const digits = Array.from({ length: 6 }, (_, i) => otp[i] || "");

  function handleDigitChange(index, rawValue) {
    const clean = rawValue.replace(/\D/g, "");
    if (!clean) {
      const next = [...digits];
      next[index] = "";
      setOtp(next.join(""));
      return;
    }

    // Handle pasting multiple digits
    if (clean.length > 1) {
      const merged = clean.slice(0, 6);
      setOtp(merged);
      const focusIdx = Math.min(merged.length, 5);
      inputRefs.current[focusIdx]?.focus();
      return;
    }

    const next = [...digits];
    next[index] = clean[0];
    setOtp(next.join(""));
    if (index < 5) {
      inputRefs.current[index + 1]?.focus();
    }
  }

  function handleDigitKeyDown(index, e) {
    if (e.key === "Backspace" && !digits[index] && index > 0) {
      inputRefs.current[index - 1]?.focus();
    } else if (e.key === "ArrowLeft" && index > 0) {
      inputRefs.current[index - 1]?.focus();
    } else if (e.key === "ArrowRight" && index < 5) {
      inputRefs.current[index + 1]?.focus();
    }
  }

  async function handleVerify(e) {
    e.preventDefault();
    if (otp.length < 6) {
      alert("Please enter the full 6-digit OTP");
      return;
    }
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
      <p className="auth-subtitle">Enter the 6-digit verification code sent to <span className="mono">{phone}</span></p>

      {devOtp && (
        <div className="dev-otp" role="status" aria-live="polite">
          <span className="dev-otp-badge">DEMO MODE</span>
          <p>
            Your OTP is <strong className="dev-otp-code">{devOtp}</strong>
          </p>
          <small>No SMS provider is connected, so the code is pre-filled for local testing.</small>
        </div>
      )}

      <form onSubmit={handleVerify}>
        <div className="form-group">
          <label htmlFor="otp-digit-0">One-Time Password</label>
          <div className="otp-digits-row" role="group" aria-label="6-digit OTP">
            {digits.map((digit, idx) => (
              <input
                key={idx}
                id={`otp-digit-${idx}`}
                ref={(el) => { inputRefs.current[idx] = el; }}
                type="text"
                inputMode="numeric"
                autoComplete={idx === 0 ? "one-time-code" : "off"}
                maxLength={6}
                className="otp-digit-box"
                value={digit}
                onChange={(e) => handleDigitChange(idx, e.target.value)}
                onKeyDown={(e) => handleDigitKeyDown(idx, e)}
                aria-label={`OTP digit ${idx + 1}`}
                required
              />
            ))}
          </div>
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
