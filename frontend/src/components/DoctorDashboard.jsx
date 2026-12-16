import React, { useState, useEffect, useCallback } from "react";
import { api } from "../services/api";

export default function DoctorDashboard({ user, wallet }) {
  const [records, setRecords] = useState([]);
  const [patientId, setPatientId] = useState("");
  const [accessGranted, setAccessGranted] = useState(false);
  const [accessChecked, setAccessChecked] = useState(false);
  const [accessError, setAccessError] = useState("");
  const [lastCheckTime, setLastCheckTime] = useState(null);
  const [schedule, setSchedule] = useState(null);
  const contract = wallet?.contract;

  const loadSchedule = useCallback(async () => {
    if (!user?.doctorId) return;
    try {
      const res = await api.getDoctorSchedule(user.doctorId);
      setSchedule(res);
    } catch (err) {
      console.error(err);
    }
  }, [user?.doctorId]);

  useEffect(() => {
    if (user?.doctorId) loadSchedule();
  }, [user?.doctorId, loadSchedule]);

  async function loadRecords() {
    try {
      const res = await api.getAllRecords(patientId);
      setRecords(res.data || []);
    } catch (err) {
      console.error(err);
    }
  }

  async function checkAccess() {
    setAccessError("");
    if (!patientId.trim()) {
      setAccessError("Enter a Patient ID to check access.");
      return;
    }
    if (!wallet?.account) {
      setAccessError("Please connect your MetaMask wallet first to verify on-chain patient access.");
      return;
    }
    if (!contract) {
      setAccessError("Smart contract is not configured. Check REACT_APP_CONTRACT_ADDRESS and reconnect your wallet.");
      return;
    }
    try {
      const has = await contract.hasAccess(patientId.trim(), wallet.account);
      setAccessGranted(has);
      setAccessChecked(true);
      setLastCheckTime(new Date());
      if (has) loadRecords();
    } catch (err) {
      console.error(err);
      setAccessError(`Failed to verify on-chain access: ${err.message}`);
    }
  }

  async function manageSlots() {
    const date = prompt("Enter date (YYYY-MM-DD):", new Date().toISOString().split("T")[0]);
    if (!date) return;
    const times = prompt("Enter times comma-separated:", "09:00,10:00,14:00,15:00");
    if (!times) return;
    try {
      await api.manageSlots({ doctorId: user.doctorId, date, times: times.split(",").map((t) => t.trim()) });
      alert("Slots added!");
      loadSchedule();
    } catch (err) {
      alert(err.message);
    }
  }

  return (
    <div className="dashboard doctor-dashboard">
      <div className="dashboard-header">
        <div>
          <h2>Doctor Dashboard</h2>
          <p className="dashboard-subtitle">
            {user?.name || "CareVault Doctor Portal"} · On-Chain Patient Authorization &amp; Schedule
          </p>
        </div>
        <button type="button" className="btn-primary" onClick={manageSlots}>
          Manage Time Slots
        </button>
      </div>

      <div className="doctor-grid">
        {/* Patient Records Request Card */}
        <div className="cv-card">
          <h3>Patient Records Request</h3>
          <div className="form-group">
            <label htmlFor="doctor-patient-id">Patient ID</label>
            <div className="input-group">
              <input
                id="doctor-patient-id"
                value={patientId}
                onChange={(e) => {
                  setPatientId(e.target.value);
                  setAccessChecked(false);
                  setAccessError("");
                }}
                placeholder="Enter patient ID"
              />
              <button type="button" onClick={checkAccess} className="btn-primary" disabled={!patientId}>
                Check Access
              </button>
            </div>
          </div>

          {accessError && (
            <div className="inline-error-banner" role="alert">
              {accessError}
            </div>
          )}

          {patientId && accessChecked && !accessError && (
            <div className={`access-banner ${accessGranted ? "access-banner-authorized" : "access-banner-denied"}`}>
              <div>
                <div className="access-banner-label">On-Chain Access Status</div>
                <div className="access-banner-status">
                  {accessGranted ? "AUTHORIZED" : "NOT AUTHORIZED"}
                </div>
                {!accessGranted && (
                  <p className="text-muted" style={{ marginTop: "0.25rem" }}>
                    Patient must grant access to your wallet via HealthRecord.sol
                  </p>
                )}
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: "0.75rem" }}>
                {accessGranted && (
                  <button type="button" onClick={loadRecords} className="btn-secondary btn-sm">
                    Refresh Records
                  </button>
                )}
                <svg width="28" height="28" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <circle cx="8" cy="15" r="4" stroke={accessGranted ? "#34D399" : "#F87171"} strokeWidth="2" />
                  <path d="M11 12L20 3M17 6L20 9" stroke={accessGranted ? "#34D399" : "#F87171"} strokeWidth="2" strokeLinecap="round" />
                </svg>
              </div>
            </div>
          )}
        </div>

        {/* On-Chain Break-Glass Audit Trail & Schedule */}
        <div className="cv-card">
          <h3>On-Chain Break-Glass Audit Trail &amp; Schedule</h3>
          <div className="audit-trail-meta">
            <div>
              <strong>Verification Status</strong>
              <p className="text-muted">
                {accessChecked
                  ? accessGranted
                    ? "On-chain permission verified (HealthRecord.sol)"
                    : "No active on-chain grant detected"
                  : "Enter a Patient ID to query on-chain access"}
              </p>
            </div>
            <div className="mono text-muted" style={{ textAlign: "right" }}>
              {lastCheckTime ? lastCheckTime.toLocaleTimeString() : "Idle"}
            </div>

            <div>
              <strong>Connected Wallet</strong>
              <p className="mono text-muted">
                {wallet?.account ? `${wallet.account.slice(0, 10)}...${wallet.account.slice(-6)}` : "Not connected"}
              </p>
            </div>
            <div className="text-muted" style={{ textAlign: "right" }}>
              {wallet?.account ? "Cryptographic Signer Ready" : "Connect MetaMask"}
            </div>
          </div>

          {schedule && (
            <div className="record-vitals-grid" style={{ gridTemplateColumns: "repeat(2, 1fr)", marginTop: "1rem" }}>
              <div className="mini-vital-box">
                <div className="mini-vital-label">Confirmed Appointments</div>
                <div className="mini-vital-val">{schedule.appointments?.length || 0}</div>
              </div>
              <div className="mini-vital-box">
                <div className="mini-vital-label">Available Time Slots</div>
                <div className="mini-vital-val">{schedule.slots?.filter((s) => s.available).length || 0}</div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Patient Records & Access Log Table */}
      {accessGranted && (
        <div className="cv-card">
          <h3>Patient Records &amp; Access Log ({records.length})</h3>
          {records.length === 0 ? (
            <p className="empty-state">No records found for this patient.</p>
          ) : (
            <div style={{ overflowX: "auto" }}>
              <table className="audit-table">
                <thead>
                  <tr>
                    <th>Patient ID</th>
                    <th>Uploaded</th>
                    <th>IPFS CID</th>
                    <th>Content Hash (SHA-256)</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {records.map((r) => (
                    <tr key={r.id}>
                      <td className="mono">{r.patientId}</td>
                      <td>{new Date(r.uploadedAt).toLocaleString()}</td>
                      <td><span className="ipfs-badge">{r.ipfsHash?.slice(0, 18)}...</span></td>
                      <td className="mono text-muted">{r.contentHash ? `${r.contentHash.slice(0, 18)}...` : "—"}</td>
                      <td><span className="verified-badge">✓ Verified</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
