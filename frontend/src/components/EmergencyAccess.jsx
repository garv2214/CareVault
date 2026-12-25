import React, { useState, useEffect, useCallback } from "react";
import { keccak256, toUtf8Bytes } from "ethers";
import { api } from "../services/api";
import EmergencyClinicalBrief from "./EmergencyClinicalBrief";

const BREAK_GLASS_WINDOW_SECONDS = 2 * 60 * 60; // 2 hours

function formatCountdown(totalSeconds) {
  const safe = Math.max(0, totalSeconds);
  const hrs = String(Math.floor(safe / 3600)).padStart(2, "0");
  const mins = String(Math.floor((safe % 3600) / 60)).padStart(2, "0");
  const secs = String(safe % 60).padStart(2, "0");
  return `${hrs}:${mins}:${secs} remaining`;
}

function hashRecoveryToken(rawToken) {
  const cleaned = String(rawToken || "").trim();
  if (!cleaned) return "";
  if (/^0x[a-fA-F0-9]{64}$/.test(cleaned)) return cleaned.toLowerCase();
  return keccak256(toUtf8Bytes(cleaned)).toLowerCase();
}

export default function EmergencyAccess({
  user,
  wallet,
  emergencyTriggered,
  sosDispatchedFor,
  sosGrant,
  onConsumeSos,
}) {
  const [patientId, setPatientId] = useState(user?.patientId || sosGrant?.patientId || "");
  const [reason, setReason] = useState(emergencyTriggered ? "SOS button activated by patient" : "");
  const [recoveryToken, setRecoveryToken] = useState("");
  const [summary, setSummary] = useState(null);
  const [emergencyBrief, setEmergencyBrief] = useState(sosGrant?.emergencyBrief || null);
  const [auditLogs, setAuditLogs] = useState([]);
  const [loading, setLoading] = useState(false);
  const [formError, setFormError] = useState("");
  const [activeGrant, setActiveGrant] = useState(
    sosGrant && sosGrant.patientId
      ? {
          id: sosGrant.grantId || null,
          patientId: sosGrant.patientId,
          expiresAtMs:
            sosGrant.expiresAtMs ||
            (sosGrant.expiresAt ? new Date(sosGrant.expiresAt).getTime() : Date.now() + BREAK_GLASS_WINDOW_SECONDS * 1000),
        }
      : null
  );
  const [sessionActive, setSessionActive] = useState(Boolean(emergencyTriggered || sosGrant?.grantId));
  const [secondsLeft, setSecondsLeft] = useState(() => {
    if (sosGrant?.expiresAtMs) {
      return Math.max(0, Math.floor((sosGrant.expiresAtMs - Date.now()) / 1000));
    }
    return BREAK_GLASS_WINDOW_SECONDS;
  });
  const contract = wallet?.contract;

  useEffect(() => {
    if (emergencyTriggered) {
      setReason((prev) => prev || "SOS button activated by patient");
      setSessionActive(true);
    }
  }, [emergencyTriggered]);

  useEffect(() => {
    if (sosGrant?.patientId) {
      const expiresAtMs =
        sosGrant.expiresAtMs ||
        (sosGrant.expiresAt ? new Date(sosGrant.expiresAt).getTime() : Date.now() + BREAK_GLASS_WINDOW_SECONDS * 1000);
      setActiveGrant({
        id: sosGrant.grantId || null,
        patientId: sosGrant.patientId,
        expiresAtMs,
      });
      setSessionActive(true);
      setSecondsLeft(Math.max(0, Math.floor((expiresAtMs - Date.now()) / 1000)));
      if (sosGrant.emergencyBrief) {
        setEmergencyBrief(sosGrant.emergencyBrief);
      }
    }
  }, [sosGrant]);

  useEffect(() => {
    if (!sessionActive) return undefined;
    const interval = setInterval(() => {
      if (activeGrant?.expiresAtMs) {
        const remaining = Math.max(0, Math.floor((activeGrant.expiresAtMs - Date.now()) / 1000));
        setSecondsLeft(remaining);
        if (remaining === 0) {
          setSummary(null);
          setSessionActive(false);
          setFormError("Emergency 2-hour access window has expired. Re-authorization is required.");
        }
      } else {
        setSecondsLeft((prev) => (prev > 0 ? prev - 1 : 0));
      }
    }, 1000);
    return () => clearInterval(interval);
  }, [sessionActive, activeGrant]);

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

  async function executeOnChainDualPath(targetPatientId, cleanReason, cleanToken) {
    // Path A: Pre-authorized responder / admin with connected wallet
    if (contract && wallet?.account) {
      let preAuthorized = false;
      try {
        const [isAuth, adminAddr] = await Promise.all([
          typeof contract.isEmergencyAuthorized === "function"
            ? contract.isEmergencyAuthorized(targetPatientId, wallet.account)
            : Promise.resolve(false),
          typeof contract.admin === "function"
            ? contract.admin().catch(() => "")
            : Promise.resolve(""),
        ]);
        preAuthorized =
          Boolean(isAuth) ||
          (Boolean(adminAddr) && adminAddr.toLowerCase() === wallet.account.toLowerCase());
      } catch (err) {
        throw new Error(`On-chain authorization check failed: ${err.message}`);
      }

      if (preAuthorized) {
        const tx = await contract.emergencyAccess(targetPatientId, cleanReason);
        const receipt = await tx.wait();
        return {
          authPath: "PRE_AUTHORIZED",
          onChainTxHash: receipt?.hash || receipt?.transactionHash || tx?.hash || null,
          hashedToken: undefined,
        };
      }

      // Path B: Break-Glass Recovery Override on-chain
      if (!cleanToken) {
        throw new Error(
          "Access denied (403): Connected wallet is not pre-authorized for this patient. Provide a valid Break-Glass Recovery Token to continue."
        );
      }
      const tokenHash = hashRecoveryToken(cleanToken);
      const tx = await contract.breakGlassAccess(targetPatientId, tokenHash, cleanReason);
      const receipt = await tx.wait();
      return {
        authPath: "BREAK_GLASS",
        onChainTxHash: receipt?.hash || receipt?.transactionHash || tx?.hash || null,
        hashedToken: tokenHash,
      };
    }

    // No connected wallet: only Path B with a recovery token is permitted (blocking — never silently fall through)
    if (!cleanToken) {
      throw new Error(
        "Access denied (403): Wallet connection skipped or rejected and no Break-Glass Recovery Token provided. Dual-path authorization is required."
      );
    }
    return {
      authPath: "BREAK_GLASS",
      onChainTxHash: null,
      hashedToken: hashRecoveryToken(cleanToken),
    };
  }

  async function handleEmergencyAccess() {
    const targetId = patientId.trim();
    const cleanReason = reason.trim();
    const cleanToken = recoveryToken.trim();

    if (!targetId || !cleanReason) {
      setFormError("Please fill patient ID and reason");
      return;
    }

    setFormError("");
    setLoading(true);
    try {
      const isPatientSelfSos = user?.role === "patient" && user?.patientId === targetId;
      const alreadyDispatchedBySos =
        (sosDispatchedFor && sosDispatchedFor === targetId) ||
        (sosGrant && sosGrant.patientId === targetId && (!sosGrant.expiresAtMs || sosGrant.expiresAtMs > Date.now()));
      const hasExistingActiveGrant =
        activeGrant &&
        activeGrant.patientId === targetId &&
        activeGrant.expiresAtMs > Date.now();

      let currentGrantId =
        (sosGrant?.patientId === targetId ? sosGrant.grantId : null) ||
        (hasExistingActiveGrant ? activeGrant.id : null);
      let currentExpiresAtMs =
        (sosGrant?.patientId === targetId ? sosGrant.expiresAtMs : null) ||
        (hasExistingActiveGrant ? activeGrant.expiresAtMs : null);
      let triggerBrief = sosGrant?.patientId === targetId ? sosGrant.emergencyBrief || null : null;

      if (alreadyDispatchedBySos) {
        // Patient SOS already dispatched an alert & created an active grant — bypass POST /trigger
        if (onConsumeSos) onConsumeSos();
      } else if (!hasExistingActiveGrant) {
        // New emergency session: enforce strict blocking Dual-Path authorization for non-owners
        let dualPath = { onChainTxHash: null, hashedToken: undefined };
        if (!isPatientSelfSos) {
          dualPath = await executeOnChainDualPath(targetId, cleanReason, cleanToken);
        } else if (contract && wallet?.account && typeof contract.patientEmergencySOS === "function") {
          const tx = await contract.patientEmergencySOS(targetId, cleanReason);
          const receipt = await tx.wait();
          dualPath.onChainTxHash = receipt?.hash || receipt?.transactionHash || tx?.hash || null;
        }

        const triggerResp = await api.triggerEmergency({
          patientId: targetId,
          reason: cleanReason,
          location: "Emergency access screen",
          ...(wallet?.account ? { walletAddress: wallet.account } : {}),
          ...(cleanToken ? { recoveryToken: cleanToken } : {}),
          ...(dualPath.hashedToken ? { hashedToken: dualPath.hashedToken } : {}),
          ...(dualPath.onChainTxHash ? { onChainTxHash: dualPath.onChainTxHash } : {}),
        });

        triggerBrief = triggerResp?.emergencyBrief || null;
        currentGrantId = triggerResp?.grantId || triggerResp?.grant?.id || currentGrantId;
        const expiresAtIso = triggerResp?.expiresAt || triggerResp?.grant?.expiresAt;
        currentExpiresAtMs =
          triggerResp?.grant?.expiresAtMs ||
          (expiresAtIso ? new Date(expiresAtIso).getTime() : Date.now() + BREAK_GLASS_WINDOW_SECONDS * 1000);
      }

      if (currentExpiresAtMs) {
        setActiveGrant({ id: currentGrantId, patientId: targetId, expiresAtMs: currentExpiresAtMs });
        setSecondsLeft(Math.max(0, Math.floor((currentExpiresAtMs - Date.now()) / 1000)));
      }
      setSessionActive(true);

      const summaryOptions = {};
      if (currentGrantId) summaryOptions.grantId = currentGrantId;
      if (wallet?.account) summaryOptions.walletAddress = wallet.account;

      try {
        const response =
          Object.keys(summaryOptions).length > 0
            ? await api.getEmergencySummary(targetId, summaryOptions)
            : await api.getEmergencySummary(targetId);

        if (response?.success) {
          setSummary(response.summary);
          setEmergencyBrief(response.summary?.emergencyBrief || response.emergencyBrief || triggerBrief);
          const serverExpiresMs =
            response.grant?.expiresAtMs || response.summary?.grant?.expiresAtMs;
          if (serverExpiresMs) {
            setActiveGrant({
              id: response.grant?.id || response.summary?.grant?.id || currentGrantId,
              patientId: targetId,
              expiresAtMs: serverExpiresMs,
            });
            setSecondsLeft(Math.max(0, Math.floor((serverExpiresMs - Date.now()) / 1000)));
          }
        } else if (triggerBrief) {
          setEmergencyBrief(triggerBrief);
        }
      } catch (summaryErr) {
        if (summaryErr?.status === 404 && (summaryErr?.payload?.emergencyBrief || triggerBrief)) {
          setSummary(null);
          setEmergencyBrief(summaryErr.payload?.emergencyBrief || triggerBrief);
          setFormError("No stored medical records found for this patient; displaying available clinical brief.");
        } else {
          if (summaryErr?.status === 401 || summaryErr?.status === 403) {
            setSummary(null);
            setSessionActive(false);
          }
          throw summaryErr;
        }
      }
      loadAuditLogs(targetId);
    } catch (err) {
      setFormError(err.message || "Emergency authorization denied");
    } finally {
      setLoading(false);
    }
  }

  const isPatientSelf = user?.role === "patient" && user?.patientId === patientId.trim();
  const sosReady =
    (sosDispatchedFor && sosDispatchedFor === patientId.trim()) ||
    (sosGrant && sosGrant.patientId === patientId.trim());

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
          server &amp; on-chain enforced access window. Responders must pass Dual-Path authorization
          (Path A: pre-authorized wallet, or Path B: hash-committed recovery token). An immutable on-chain
          audit entry is written to <span className="mono">HealthRecord.sol</span>.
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

        {!isPatientSelf && (
          <div className="form-group">
            <label htmlFor="emergency-recovery-token">
              Break-Glass Recovery Token (Path B — required if wallet is not pre-authorized)
            </label>
            <input
              id="emergency-recovery-token"
              type="password"
              value={recoveryToken}
              onChange={(e) => setRecoveryToken(e.target.value)}
              placeholder="Enter patient break-glass recovery token"
              autoComplete="off"
            />
          </div>
        )}

        <button
          type="button"
          onClick={handleEmergencyAccess}
          disabled={loading || !patientId || !reason}
          className="btn-emergency"
        >
          {loading
            ? "Authorizing..."
            : sosReady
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
                  <span className={`audit-badge ${String(entry.action || "").includes("EMERGENCY") || String(entry.action || "").includes("BREAK_GLASS") || String(entry.action || "").includes("SOS") ? "audit-badge-danger" : ""}`}>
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
