import React from "react";

const DEFAULT_DISCLAIMER = "AI Clinical Decision Support — Verify against bedside assessment";

function normalizeAcuity(level) {
  const upper = String(level || "LOW").toUpperCase();
  if (["CRITICAL", "HIGH", "MODERATE", "LOW"].includes(upper)) return upper;
  return "LOW";
}

function formatMedEntry(med) {
  if (!med) return null;
  if (typeof med === "string") return med.trim();
  const parts = [med.name || med.medication, med.dosage, med.frequency].filter(Boolean);
  return parts.join(" · ") || null;
}

export default function EmergencyClinicalBrief({
  brief,
  patientId,
  medications,
  allergies,
  title = "AI Emergency Clinical Brief",
}) {
  if (!brief) return null;

  const acuity = normalizeAcuity(brief.acuityLevel);
  const acuityClass = `acuity-${acuity.toLowerCase()}`;
  const news2Score = typeof brief.news2Score === "number" ? brief.news2Score : 0;
  const priorityVitals = Array.isArray(brief.priorityVitals) ? brief.priorityVitals : [];
  const criticalLabFlags = Array.isArray(brief.criticalLabFlags) ? brief.criticalLabFlags : [];
  const clinicalSummary = Array.isArray(brief.clinicalSummary) ? brief.clinicalSummary : [];
  const attentionAreas = Array.isArray(brief.immediateAttentionAreas)
    ? brief.immediateAttentionAreas
    : [];

  const medSource = Array.isArray(medications) && medications.length > 0
    ? medications
    : Array.isArray(brief.activeMedications)
      ? brief.activeMedications
      : [];
  const activeMeds = medSource.map(formatMedEntry).filter(Boolean);

  const allergyList = Array.isArray(allergies) && allergies.length > 0
    ? allergies
    : Array.isArray(brief.allergies)
      ? brief.allergies
      : [];

  return (
    <section
      className={`emergency-brief-card hud-card ${acuityClass}`}
      aria-label="AI Emergency Clinical Brief"
    >
      <span className="hud-corner hud-corner--tl" aria-hidden="true" />
      <span className="hud-corner hud-corner--tr" aria-hidden="true" />
      <span className="hud-corner hud-corner--bl" aria-hidden="true" />
      <span className="hud-corner hud-corner--br" aria-hidden="true" />

      <div className="brief-header">
        <div>
          <div className="brief-eyebrow">PRIORITY ER DECISION SUPPORT</div>
          <h3 className="brief-title">{title}</h3>
          <div className="brief-meta">
            {patientId && (
              <span>
                Patient: <span className="mono">{patientId}</span>
              </span>
            )}
            {typeof brief.recordsAnalyzed === "number" && (
              <span>
                {brief.recordsAnalyzed} record{brief.recordsAnalyzed === 1 ? "" : "s"} analyzed
              </span>
            )}
            {brief.reason && <span>Reason: {brief.reason}</span>}
          </div>
        </div>

        <div className="brief-badges">
          <span className={`brief-acuity-badge ${acuityClass}`}>{acuity}</span>
          <span className="brief-news2-pill">NEWS2: {news2Score}</span>
        </div>
      </div>

      {priorityVitals.length > 0 && (
        <div className="brief-section">
          <h4 className="brief-section-title">Priority Vitals &amp; Physiological Trends</h4>
          <div className="brief-vitals-grid">
            {priorityVitals.map((vital, idx) => {
              const statusUpper = String(vital.status || "NORMAL").toUpperCase();
              const statusCls = `brief-status-${statusUpper.toLowerCase()}`;
              return (
                <div key={`${vital.key || vital.name}-${idx}`} className={`brief-vital-tile ${statusCls}`}>
                  <div className="brief-vital-top">
                    <span className="brief-vital-name">{vital.name}</span>
                    <span className={`brief-vital-pill ${statusCls}`}>{statusUpper}</span>
                  </div>
                  <div className="brief-vital-value">
                    {vital.value}
                    {vital.unit ? <span className="brief-vital-unit"> {vital.unit}</span> : null}
                  </div>
                  {vital.delta && (
                    <div className="brief-vital-delta" title="Change from previous recorded value">
                      {vital.direction === "up" ? "▲ " : vital.direction === "down" ? "▼ " : "• "}
                      {vital.delta}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {criticalLabFlags.length > 0 && (
        <div className="brief-section">
          <h4 className="brief-section-title">Critical Lab &amp; Diagnostic Flags</h4>
          <div className="brief-flags-list">
            {criticalLabFlags.map((flag, idx) => (
              <div key={idx} className="brief-flag-chip">
                <span aria-hidden="true">⚠</span>
                <span>{flag}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="brief-two-col">
        {clinicalSummary.length > 0 && (
          <div className="brief-panel">
            <h4 className="brief-section-title">Clinical Summary</h4>
            <ul className="brief-bullet-list">
              {clinicalSummary.map((line, idx) => (
                <li key={idx}>{line}</li>
              ))}
            </ul>
          </div>
        )}

        {attentionAreas.length > 0 && (
          <div className="brief-panel brief-panel-attention">
            <h4 className="brief-section-title">Immediate Attention Areas</h4>
            <ul className="brief-bullet-list">
              {attentionAreas.map((prompt, idx) => (
                <li key={idx}>{prompt}</li>
              ))}
            </ul>
          </div>
        )}
      </div>

      <div className="brief-meds-strip">
        <div className="brief-meds-group">
          <span className="brief-meds-label">Active Medications:</span>
          {activeMeds.length > 0 ? (
            <div className="brief-pill-row">
              {activeMeds.map((med, idx) => (
                <span key={idx} className="brief-med-pill">
                  {med}
                </span>
              ))}
            </div>
          ) : (
            <span className="text-muted">None recorded</span>
          )}
        </div>
        <div className="brief-meds-group">
          <span className="brief-meds-label">Allergies:</span>
          {allergyList.length > 0 ? (
            <div className="brief-pill-row">
              {allergyList.map((allergy, idx) => (
                <span key={idx} className="brief-allergy-pill">
                  {allergy}
                </span>
              ))}
            </div>
          ) : (
            <span className="text-muted">None recorded</span>
          )}
        </div>
      </div>

      <div className="brief-footer">
        <span className="brief-disclaimer-badge">
          {brief.disclaimer || DEFAULT_DISCLAIMER}
        </span>
        {brief.source && (
          <span className="brief-source-tag mono">{brief.source}</span>
        )}
      </div>
    </section>
  );
}
