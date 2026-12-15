import React, { useState, useEffect, useCallback } from "react";
import { api } from "../services/api";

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
  const [auditLogs, setAuditLogs] = useState([]);
  const [loading, setLoading] = useState(false);
  const contract = wallet?.contract;

  useEffect(() => {
    if (emergencyTriggered) {
      setReason((prev) => prev || "SOS button activated by patient");
    }
  }, [emergencyTriggered]);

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
      alert("Please fill patient ID and reason");
      return;
    }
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
      if (alreadyDispatchedBySos) {
        if (onConsumeSos) onConsumeSos();
      } else {
        await api.triggerEmergency({ patientId, reason, location: "Emergency access screen" });
      }

      const response = await api.getEmergencySummary(patientId);
      if (response.success) setSummary(response.summary);
      loadAuditLogs(patientId);
    } catch (err) {
      alert("Error: " + err.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="dashboard emergency-dashboard">
      <div className="dashboard-header">
        <h2>🚨 Emergency Access</h2>
      </div>

      <div className="break-glass-info" role="note">
        <strong>Break-Glass Emergency Protocol:</strong> Grants time-limited access to critical patient vitals
        during life-threatening situations. Every emergency request and record lookup is permanently recorded in
        the immutable on-chain &amp; system audit trail.
      </div>

      {emergencyTriggered && (
        <div className="emergency-alert-banner">
          Emergency alert has been triggered. Contacts and ambulance service have been notified.
        </div>
      )}

      <div className="emergency-form">
        <div className="form-group">
          <label>Patient ID</label>
          <input value={patientId} onChange={(e) => setPatientId(e.target.value)} placeholder="Patient ID" required />
        </div>
        <div className="form-group">
          <label>Emergency Reason</label>
          <textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g., Patient unconscious, cardiac arrest" rows="3" required />
        </div>
        <button onClick={handleEmergencyAccess} disabled={loading || !patientId || !reason} className="btn-emergency">
          {loading
            ? "Accessing..."
            : sosDispatchedFor && sosDispatchedFor === patientId
              ? "🚨 Load Emergency Summary (SOS Dispatched)"
              : "🚨 Trigger Emergency Access"}
        </button>
      </div>

      {summary && (
        <div className="emergency-summary">
          <h3>Emergency Summary</h3>
          <div className="summary-content">
            <p><strong>Patient:</strong> {summary.patientId}</p>
            <p><strong>Status:</strong> {summary.quickSummary}</p>
            {summary.aiAssessment && (
              <div className="summary-data">
                <h4>AI Assessment</h4>
                <p>Prediction: <strong>{summary.aiAssessment.prediction}</strong></p>
                <p>Risk Level: {summary.aiAssessment.risk_level}</p>
              </div>
            )}
            {summary.emergencyContacts?.length > 0 && (
              <div className="summary-data">
                <h4>Notified Contacts</h4>
                {summary.emergencyContacts.map((c) => <p key={c.id}>{c.name}: {c.phone}</p>)}
              </div>
            )}
            {summary.decryptedSample && (
              <div className="summary-data">
                <h4>Latest Vitals</h4>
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
                  <span className="text-muted">
                    {entry.timestamp ? new Date(entry.timestamp).toLocaleString() : ""}
                  </span>
                </div>
                {entry.detail && <p className="audit-detail">{entry.detail}</p>}
                <small className="text-muted">
                  Actor: {entry.actor || "system"} · Source: {entry.source || "audit"}
                </small>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
