import React, { useState, useEffect, useCallback } from "react";
import { api } from "../services/api";
import VitalsTrends from "./VitalsTrends";
import EmergencyClinicalBrief from "./EmergencyClinicalBrief";
import { LAB_METRIC_ORDER, LAB_METRIC_META, formatLabValue, getLabAbnormalities } from "../utils/vitals";

export default function DoctorDashboard({ user, wallet }) {
  const [records, setRecords] = useState([]);
  const [patientId, setPatientId] = useState("");
  const [accessGranted, setAccessGranted] = useState(false);
  const [accessChecked, setAccessChecked] = useState(false);
  const [accessError, setAccessError] = useState("");
  const [lastCheckTime, setLastCheckTime] = useState(null);
  const [schedule, setSchedule] = useState(null);
  const [emergencyBrief, setEmergencyBrief] = useState(null);
  const [emergencyMedications, setEmergencyMedications] = useState([]);
  const [briefLoading, setBriefLoading] = useState(false);
  const [briefError, setBriefError] = useState("");
  const [showSlotForm, setShowSlotForm] = useState(false);
  const [slotDate, setSlotDate] = useState(() => new Date().toISOString().split("T")[0]);
  const [slotTimes, setSlotTimes] = useState("09:00,10:00,14:00,15:00");
  const [slotSaving, setSlotSaving] = useState(false);
  const [slotMessage, setSlotMessage] = useState("");
  const [slotError, setSlotError] = useState("");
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

  async function loadEmergencyBrief(targetId) {
    const id = (targetId || patientId || "").trim();
    if (!id) return;
    setBriefLoading(true);
    setBriefError("");
    try {
      const res = await api.getEmergencySummary(id);
      if (res?.success) {
        setEmergencyBrief(res.summary?.emergencyBrief || res.emergencyBrief || null);
        setEmergencyMedications(res.summary?.activeMedications || []);
      }
    } catch (err) {
      setEmergencyBrief(null);
      setBriefError(err.message || "Could not load emergency clinical brief");
    } finally {
      setBriefLoading(false);
    }
  }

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
      if (has) {
        loadRecords();
        loadEmergencyBrief(patientId.trim());
      }
    } catch (err) {
      console.error(err);
      setAccessError(`Failed to verify on-chain access: ${err.message}`);
    }
  }

  async function submitSlots(e) {
    if (e) e.preventDefault();
    setSlotMessage("");
    setSlotError("");
    const date = slotDate.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      setSlotError("Enter a valid date (YYYY-MM-DD).");
      return;
    }
    const times = slotTimes.split(",").map((t) => t.trim()).filter(Boolean);
    if (times.length === 0) {
      setSlotError("Enter at least one time (e.g. 09:00, 14:00).");
      return;
    }
    setSlotSaving(true);
    try {
      await api.manageSlots({ doctorId: user.doctorId, date, times });
      setSlotMessage("Slots added.");
      loadSchedule();
    } catch (err) {
      setSlotError(err.message || "Could not add slots.");
    } finally {
      setSlotSaving(false);
    }
  }

  function toggleSlotForm() {
    setSlotMessage("");
    setSlotError("");
    setShowSlotForm((open) => !open);
  }

  return (
    <div className="dashboard doctor-dashboard">
      <div className="dashboard-header">
        <div>
          <h2>Doctor Dashboard</h2>
          <p className="dashboard-subtitle">
            {user?.name || "Care Vault Doctor Portal"} · Every Second Counts. Verified On-Chain Patient Access
          </p>
        </div>
        <button type="button" className="btn-primary" onClick={toggleSlotForm}>
          {showSlotForm ? "Close Slot Form" : "Manage Time Slots"}
        </button>
      </div>

      {showSlotForm && (
        <div className="cv-card cv-reveal">
          <h3>Add Time Slots</h3>
          <form onSubmit={submitSlots} noValidate>
            <div className="form-group">
              <label htmlFor="slot-date">Date</label>
              <input
                id="slot-date"
                type="date"
                value={slotDate}
                onChange={(e) => setSlotDate(e.target.value)}
              />
            </div>
            <div className="form-group">
              <label htmlFor="slot-times">Times (comma-separated)</label>
              <input
                id="slot-times"
                value={slotTimes}
                onChange={(e) => setSlotTimes(e.target.value)}
                placeholder="09:00,10:00,14:00,15:00"
              />
            </div>
            {slotError && (
              <div className="inline-error-banner" role="alert">
                {slotError}
              </div>
            )}
            {slotMessage && (
              <div className="inline-success-banner" role="status">
                {slotMessage}
              </div>
            )}
            <div style={{ display: "flex", gap: "0.75rem", marginTop: "0.75rem" }}>
              <button type="submit" className="btn-primary" disabled={slotSaving}>
                {slotSaving ? "Saving..." : "Add Slots"}
              </button>
              <button type="button" className="btn-secondary" onClick={toggleSlotForm}>
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}

      <div className="doctor-grid">
        {/* Patient Records Request Card */}
        <div className="cv-card hud-card cv-reveal" style={{ "--stagger-delay": "60ms" }}>
          <span className="hud-corner hud-corner--tl" aria-hidden="true" />
          <span className="hud-corner hud-corner--tr" aria-hidden="true" />
          <span className="hud-corner hud-corner--bl" aria-hidden="true" />
          <span className="hud-corner hud-corner--br" aria-hidden="true" />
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
                  setBriefError("");
                }}
                placeholder="Enter patient ID"
              />
              <button type="button" onClick={checkAccess} className="btn-primary" disabled={!patientId}>
                Check Access
              </button>
              <button
                type="button"
                onClick={() => loadEmergencyBrief(patientId)}
                className="btn-secondary"
                disabled={!patientId || briefLoading}
              >
                {briefLoading ? "Loading Brief..." : "Emergency Brief"}
              </button>
            </div>
          </div>

          {briefError && (
            <div className="inline-error-banner" role="status">
              {briefError}
            </div>
          )}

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

      {emergencyBrief && (
        <EmergencyClinicalBrief
          brief={emergencyBrief}
          patientId={patientId.trim()}
          medications={emergencyMedications}
        />
      )}

      {/* Patient Records & Access Log Table */}
      {accessGranted && (
        <>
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
                      <th>Category</th>
                      <th>Key Vitals / Labs</th>
                      <th>IPFS CID</th>
                      <th>Content Hash (SHA-256)</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {records.map((r) => {
                      const v = r.vitals || {};
                      const spo2 = v.spo2 ?? v.oxygen_saturation;
                      const labs = v.labMetrics && typeof v.labMetrics === "object" ? v.labMetrics : null;
                      const labEntries = labs
                        ? LAB_METRIC_ORDER.filter((k) => labs[k] !== undefined && labs[k] !== null && labs[k] !== "").map((k) => ({
                            key: k,
                            label: LAB_METRIC_META[k].label,
                            value: formatLabValue(k, labs[k]),
                            abnormal: getLabAbnormalities({ [k]: labs[k] }).length > 0,
                          }))
                        : [];
                      const spo2Abnormal = spo2 !== undefined && spo2 !== null && spo2 !== "" && Number(spo2) < 94;
                      return (
                        <tr key={r.id}>
                          <td className="mono">{r.patientId}</td>
                          <td>{new Date(r.uploadedAt).toLocaleString()}</td>
                          <td>
                            {v.documentCategory && v.documentCategory !== "General" ? (
                              <span className="doc-category-badge">{v.documentCategory}</span>
                            ) : (
                              <span className="text-muted">—</span>
                            )}
                          </td>
                          <td>
                            <div className="doctor-vitals-cell">
                              {spo2 !== undefined && spo2 !== null && spo2 !== "" && (
                                <span className={`lab-pill ${spo2Abnormal ? "lab-pill-elevated" : "lab-pill-normal"}`}>
                                  SpO2: {spo2}%
                                </span>
                              )}
                              {labEntries.slice(0, 4).map((item) => (
                                <span
                                  key={item.key}
                                  className={`lab-pill ${item.abnormal ? "lab-pill-elevated" : "lab-pill-normal"}`}
                                >
                                  {item.label}: {item.value}
                                </span>
                              ))}
                              {labEntries.length > 4 && (
                                <span className="lab-pill lab-pill-more">+{labEntries.length - 4} more</span>
                              )}
                              {!spo2 && labEntries.length === 0 && (
                                <span className="text-muted">—</span>
                              )}
                            </div>
                          </td>
                          <td><span className="ipfs-badge">{r.ipfsHash?.slice(0, 18)}...</span></td>
                          <td className="mono text-muted">{r.contentHash ? `${r.contentHash.slice(0, 18)}...` : "—"}</td>
                          <td><span className="verified-badge">✓ Verified</span></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <VitalsTrends records={records} title="Patient Vitals & Lab Trends" />
        </>
      )}
    </div>
  );
}
