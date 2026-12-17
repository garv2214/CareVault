import React, { useState, useEffect, useCallback } from "react";
import { api } from "../services/api";
import EmergencyClinicalBrief from "./EmergencyClinicalBrief";

const BREAK_GLASS_WINDOW_SECONDS = 2 * 60 * 60; // 2 hours

function formatCountdown(totalSeconds) {
  const hrs = String(Math.floor(totalSeconds / 3600)).padStart(2, "0");
  const mins = String(Math.floor((totalSeconds % 3600) / 60)).padStart(2, "0");
  const secs = String(totalSeconds % 60).padStart(2, "0");
  return `${hrs}:${mins}:${secs} remaining`;
}

export default function EmergencyAccess({
  user,
  wallet,
  emergencyTriggered,
  sosDispatchedFor,
  onConsumeSos,
}) {
  const [patientId, setPatientId] = useState(user?.patientId || "");
  const [reason, setReason] = useState(emergencyTriggered ? "SOS button activated by patient" : "");
  const [summary, setSummary] = useState(null);
  const [emergencyBrief, setEmergencyBrief] = useState(null);
  const [auditLogs, setAuditLogs] = useState([]);
  const [loading, setLoading] = useState(false);
  const [formError, setFormError] = useState("");
  const [sessionActive, setSessionActive] = useState(Boolean(emergencyTriggered));
  const [secondsLeft, setSecondsLeft] = useState(BREAK_GLASS_WINDOW_SECONDS);
  const contract = wallet?.contract;

  useEffect(() => {
    if (emergencyTriggered) {
      setReason((prev) => prev || "SOS button activated by patient");
      setSessionActive(true);
    }
  }, [emergencyTriggered]);

  useEffect(() => {
    if (!sessionActive) return undefined;
    const interval = setInterval(() => {
      setSecondsLeft((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(interval);
  }, [sessionActive]);

  const loadAuditLogs = useCallback(async (targetPatientId) => {
    const id = targetPatientId || user?.patientId;
    if (!id) return;
    if (user?.role !== "admin" && user?.patientId !== id) return;
    try {
      const res = await api.getAuditLog(id);
      if (res.success) setAuditLogs(res.data || []);
    } catch (err) {
      console.error("Failed to load audit log:", err);
    }
  }, [user?.patientId, user?.role]);

  useEffect(() => {
    if (user?.patientId) {
      loadAuditLogs(user.patientId);
    }
  }, [user?.patientId, emergencyTriggered, loadAuditLogs]);

  async function handleEmergencyAccess() {
    if (!patientId || !reason) {
      setFormError("Please fill patient ID and reason");
      return;
    }
    setFormError("");
    setLoading(true);
    try {
      if (contract && wallet?.account) {
        try {
          const tx = await contract.emergencyAccess(patientId, reason);
          await tx.wait();
        } catch (err) {
          console.warn("On-chain emergency access:", err.message);
        }
      }

      // Avoid double-triggering emergency alerts if the floating SOS button already dispatched them
      const alreadyDispatchedBySos = sosDispatchedFor && sosDispatchedFor === patientId;
      let triggerBrief = null;
      if (alreadyDispatchedBySos) {
        if (onConsumeSos) onConsumeSos();
      } else {
        const triggerResp = await api.triggerEmergency({ patientId, reason, location: "Emergency access screen" });
        triggerBrief = triggerResp?.emergencyBrief || null;
      }

      setSessionActive(true);
      setSecondsLeft(BREAK_GLASS_WINDOW_SECONDS);

      try {
        const response = await api.getEmergencySummary(patientId);
        if (response?.success) {
          setSummary(response.summary);
          setEmergencyBrief(response.summary?.emergencyBrief || response.emergencyBrief || triggerBrief);
        } else if (triggerBrief) {
          setEmergencyBrief(triggerBrief);
        }
      } catch (summaryErr) {
        if (triggerBrief) {
          setEmergencyBrief(triggerBrief);
        } else {
          throw summaryErr;
        }
      }
      loadAuditLogs(patientId);
    } catch (err) {
      setFormError("Error: " + err.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="dashboard emergency-dashboard">
      <div className="emergency-panel hud-card cv-reveal" style={{ "--stagger-delay": "50ms" }}>
        <span className="hud-corner hud-corner--tl" aria-hidden="true" />
        <span className="hud-corner hud-corner--tr" aria-hidden="true" />
        <span className="hud-corner hud-corner--bl" aria-hidden="true" />
        <span className="hud-corner hud-corner--br" aria-hidden="true" />
        <div className="emergency-panel-header">
          <h2>⚠ BREAK-GLASS EMERGENCY ACCESS</h2>
          {sessionActive && (
            <span className="audit-badge audit-badge-danger">SESSION ACTIVE</span>
          )}
        </div>

        <div className="break-glass-info" role="note">
          <strong>Break-Glass Emergency Protocol — CRITICAL ACCESS REQUESTED:</strong> Temporary 2-hour
          medical team access window to critical patient vitals. A permanent, immutable on-chain audit log
          entry is written to <span className="mono">HealthRecord.sol</span>.
        </div>

        {emergencyTriggered && (
          <div className="emergency-alert-banner">
            Emergency alert has been triggered. Contacts and ambulance service have been notified.
          </div>
        )}

        {formError && (
          <div className="inline-error-banner" role="alert">
            {formError}
          </div>
        )}

        <div className="form-group">
          <label htmlFor="emergency-patient-id">Patient ID</label>
          <input
            id="emergency-patient-id"
            value={patientId}
            onChange={(e) => setPatientId(e.target.value)}
            placeholder="Patient ID"
            required
          />
        </div>

        <div className="form-group">
          <label htmlFor="emergency-reason">Emergency Reason</label>
          <textarea
            id="emergency-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g., Patient unresponsive, ER triage, cardiac emergency"
            rows="3"
            required
          />
        </div>

        <button
          type="button"
          onClick={handleEmergencyAccess}
          disabled={loading || !patientId || !reason}
          className="btn-emergency"
        >
          {loading
            ? "Authorizing..."
            : sosDispatchedFor && sosDispatchedFor === patientId
              ? "🚨 Load Emergency Summary (SOS Dispatched)"
              : "Confirm & Authorize Access"}
        </button>

        {sessionActive && (
          <div className="countdown-timer" role="timer" aria-live="off">
            {formatCountdown(secondsLeft)}
          </div>
        )}
      </div>

      {(emergencyBrief || summary?.emergencyBrief) && (
        <EmergencyClinicalBrief
          brief={emergencyBrief || summary?.emergencyBrief}
          patientId={summary?.patientId || patientId}
          medications={summary?.activeMedications}
        />
      )}

      {summary && (
        <div className="emergency-summary">
          <h3>Emergency Clinical Summary</h3>
          <div className="summary-content">
            <p>
              <strong>Patient:</strong> <span className="mono">{summary.patientId}</span> ·{" "}
              <strong>Status:</strong> {summary.quickSummary}
            </p>
            {summary.aiAssessment && (
              <div className="summary-data">
                <h4>AI Assessment</h4>
                <p>Prediction: <strong>{summary.aiAssessment.prediction}</strong> · Risk Level: <strong>{summary.aiAssessment.risk_level}</strong></p>
              </div>
            )}
            {summary.emergencyContacts?.length > 0 && (
              <div className="summary-data">
                <h4>Notified Contacts</h4>
                {summary.emergencyContacts.map((c) => (
                  <p key={c.id}>{c.name}: <span className="mono">{c.phone}</span></p>
                ))}
              </div>
            )}
            {summary.decryptedSample && (
              <div className="summary-data">
                <h4>Latest Decrypted Vitals</h4>
                <pre>{JSON.stringify(summary.decryptedSample, null, 2)}</pre>
              </div>
            )}
          </div>
        </div>
      )}

      <div className="audit-log-section">
        <div className="audit-log-header">
          <h3>Recent Access &amp; Audit Log</h3>
          <button type="button" className="btn-secondary btn-sm" onClick={() => loadAuditLogs(patientId)}>
            Refresh
          </button>
        </div>
        {auditLogs.length === 0 ? (
          <p className="empty-state">No access or emergency events recorded yet.</p>
        ) : (
          <div className="audit-log-list">
            {auditLogs.slice(0, 15).map((entry, idx) => (
              <div key={entry.id ?? idx} className="audit-item">
                <div className="audit-item-top">
                  <span className={`audit-badge ${String(entry.action || "").includes("EMERGENCY") || String(entry.action || "").includes("BREAK_GLASS") ? "audit-badge-danger" : ""}`}>
                    {entry.action}
                  </span>
                  <span className="text-muted mono">
                    {entry.timestamp ? new Date(entry.timestamp).toLocaleString() : ""}
                  </span>
                </div>
                {entry.detail && <p className="audit-detail">{entry.detail}</p>}
                <small className="text-muted">
                  Actor: <span className="mono">{entry.actor || "system"}</span> · Source: {entry.source || "audit"}
                </small>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
