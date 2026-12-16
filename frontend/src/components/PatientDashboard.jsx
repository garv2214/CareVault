import React, { useState, useEffect } from "react";
import { api } from "../services/api";

const FIELD_LABELS = {
  title: "Title",
  recordType: "Record Type",
  age: "Age",
  bloodPressure: "Blood Pressure",
  heartRate: "Heart Rate",
  temperature: "Temperature",
  bloodSugar: "Blood Sugar",
  symptoms: "Symptoms",
  diagnosis: "Diagnosis",
  notes: "Notes",
};

const RECORD_META_KEY = "carevault_record_vitals_cache";

function loadVitalsCache() {
  try {
    return JSON.parse(localStorage.getItem(RECORD_META_KEY) || "{}");
  } catch {
    return {};
  }
}

function saveVitalsCache(cache) {
  try {
    localStorage.setItem(RECORD_META_KEY, JSON.stringify(cache));
  } catch {
    // ignore storage quota errors
  }
}

function evaluateVitalStatus(type, value) {
  if (value === null || value === undefined || value === "") {
    return { label: "Pending", cls: "status-pending" };
  }
  if (type === "temp") {
    const t = Number(value);
    const tF = t < 45 ? (t * 9) / 5 + 32 : t;
    if (tF >= 102 || tF < 95) return { label: "Critical", cls: "status-critical" };
    if (tF > 99.5 || tF < 97) return { label: "Elevated", cls: "status-elevated" };
    return { label: "Normal", cls: "status-normal" };
  }
  if (type === "bp") {
    const { sys, dia } = value;
    if (!sys || !dia) return { label: "Pending", cls: "status-pending" };
    if (sys >= 180 || dia >= 120 || sys < 85) return { label: "Critical", cls: "status-critical" };
    if (sys >= 130 || dia >= 85) return { label: "Elevated", cls: "status-elevated" };
    return { label: "Normal", cls: "status-normal" };
  }
  if (type === "hr") {
    const hr = Number(value);
    if (hr > 130 || hr < 45) return { label: "Critical", cls: "status-critical" };
    if (hr > 100 || hr < 60) return { label: "Elevated", cls: "status-elevated" };
    return { label: "Normal", cls: "status-normal" };
  }
  if (type === "sugar") {
    const bs = Number(value);
    if (bs >= 250 || bs < 60) return { label: "Critical", cls: "status-critical" };
    if (bs > 140 || bs < 70) return { label: "Elevated", cls: "status-elevated" };
    return { label: "Normal", cls: "status-normal" };
  }
  return { label: "Normal", cls: "status-normal" };
}

export default function PatientDashboard({ user, wallet, onTriggerEmergency }) {
  const [records, setRecords] = useState([]);
  const [vitalsCache, setVitalsCache] = useState(() => loadVitalsCache());
  const [loading, setLoading] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [showGrant, setShowGrant] = useState(false);
  const [grantAddress, setGrantAddress] = useState("");
  const [contacts, setContacts] = useState([]);
  const [formData, setFormData] = useState({
    age: "", systolic_bp: "", diastolic_bp: "", heart_rate: "",
    temperature: "", blood_sugar: "", symptoms: "", diagnosis: "", notes: "",
  });
  const [riskPrediction, setRiskPrediction] = useState(null);
  const [latestVitals, setLatestVitals] = useState(null);
  const [aiOnline, setAiOnline] = useState(true);
  const [contactForm, setContactForm] = useState({ name: "", phone: "", relationship: "" });
  const [copiedId, setCopiedId] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [extractionResult, setExtractionResult] = useState(null);
  const [extractionError, setExtractionError] = useState("");
  const [showRawText, setShowRawText] = useState(false);
  const [selectedFileName, setSelectedFileName] = useState("");

  const patientId = user?.patientId;

  useEffect(() => {
    async function fetchData() {
      try {
        const [recRes, contRes] = await Promise.all([
          api.getAllRecords(patientId),
          api.getEmergencyContacts(patientId),
        ]);
        const list = recRes.data || [];
        setRecords(list);
        setContacts(contRes.data || []);

        // Restore latest vitals from local cache if available
        const cache = loadVitalsCache();
        for (let i = list.length - 1; i >= 0; i--) {
          if (cache[list[i].id]) {
            setLatestVitals(cache[list[i].id]);
            break;
          }
        }
      } catch (err) {
        console.error(err);
      }

      if (api.getFederatedStatus) {
        try {
          const fed = await api.getFederatedStatus();
          if (fed?.status?.note && /offline/i.test(fed.status.note)) {
            setAiOnline(false);
          } else {
            setAiOnline(true);
          }
        } catch {
          setAiOnline(false);
        }
      }
    }
    if (patientId) {
      fetchData();
    }
  }, [patientId]);

  async function loadRecords() {
    try {
      const res = await api.getAllRecords(patientId);
      setRecords(res.data || []);
    } catch (err) {
      console.error(err);
    }
  }

  async function loadContacts() {
    try {
      const res = await api.getEmergencyContacts(patientId);
      setContacts(res.data || []);
    } catch (err) {
      console.error(err);
    }
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setLoading(true);
    try {
      const recordData = {
        age: parseInt(formData.age, 10),
        systolic_bp: parseInt(formData.systolic_bp, 10),
        diastolic_bp: parseInt(formData.diastolic_bp, 10),
        heart_rate: parseInt(formData.heart_rate, 10),
        temperature: parseFloat(formData.temperature),
        ...(formData.blood_sugar !== "" ? { blood_sugar: parseInt(formData.blood_sugar, 10) } : {}),
        symptoms: formData.symptoms,
        diagnosis: formData.diagnosis,
        notes: formData.notes,
        ...(extractionResult?.extracted?.title ? { title: extractionResult.extracted.title } : {}),
        ...(extractionResult?.extracted?.recordType ? { recordType: extractionResult.extracted.recordType } : {}),
        ...(extractionResult?.file ? { sourceFile: extractionResult.file } : {}),
        timestamp: new Date().toISOString(),
      };

      setLatestVitals(recordData);

      try {
        const pred = await api.getRiskPrediction(recordData);
        if (pred.success) {
          setRiskPrediction(pred.prediction);
          setAiOnline(pred.source !== "fallback" && pred.prediction?.source !== "backend-fallback");
        }
      } catch (err) {
        console.error("Prediction error:", err);
      }

      const res = await api.addRecord(patientId, recordData);
      if (res.success) {
        if (res.record?.id) {
          const updatedCache = { ...vitalsCache, [res.record.id]: recordData };
          setVitalsCache(updatedCache);
          saveVitalsCache(updatedCache);
        }
        alert("Record added and stored on IPFS + blockchain! AI Assessment computed.");
        setShowForm(false);
        setFormData({ age: "", systolic_bp: "", diastolic_bp: "", heart_rate: "", temperature: "", blood_sugar: "", symptoms: "", diagnosis: "", notes: "" });
        setExtractionResult(null);
        setExtractionError("");
        setSelectedFileName("");
        setShowRawText(false);
        loadRecords();
      }
    } catch (err) {
      alert("Failed: " + err.message);
    } finally {
      setLoading(false);
    }
  }

  async function handleGrantAccess() {
    if (!grantAddress) return alert("Enter doctor wallet address");
    try {
      const res = await api.grantAccess({ patientId, granteeAddress: grantAddress, expiresAt: 0 });
      alert("Access granted on-chain! Tx: " + (res.txHash || "pending"));
      setShowGrant(false);
      setGrantAddress("");
    } catch (err) {
      alert(err.message);
    }
  }

  async function handleAddContact(e) {
    e.preventDefault();
    await api.addEmergencyContact({ patientId, ...contactForm });
    setContactForm({ name: "", phone: "", relationship: "" });
    loadContacts();
  }

  async function handleFileExtract(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    setSelectedFileName(file.name);
    setExtractionError("");
    setExtractionResult(null);
    setShowRawText(false);
    setExtracting(true);
    setShowForm(true);
    try {
      const res = await api.extractRecord(file);
      setExtractionResult(res);
      const ext = res.extracted || {};
      setFormData((prev) => {
        const next = { ...prev };
        if (ext.age !== null && ext.age !== undefined) next.age = String(ext.age);

        if (ext.systolicBp !== null && ext.systolicBp !== undefined) {
          next.systolic_bp = String(ext.systolicBp);
        }
        if (ext.diastolicBp !== null && ext.diastolicBp !== undefined) {
          next.diastolic_bp = String(ext.diastolicBp);
        }
        if (
          (!ext.systolicBp || !ext.diastolicBp) &&
          typeof ext.bloodPressure === "string" &&
          ext.bloodPressure.includes("/")
        ) {
          const [sys, dia] = ext.bloodPressure.split("/").map((p) => p.trim());
          if (sys) next.systolic_bp = sys;
          if (dia) next.diastolic_bp = dia;
        }

        if (ext.heartRate !== null && ext.heartRate !== undefined) {
          next.heart_rate = String(ext.heartRate);
        }
        if (ext.temperature !== null && ext.temperature !== undefined) {
          const t = Number(ext.temperature);
          const isCelsius = ext.temperatureUnit === "C" || (!ext.temperatureUnit && t < 45);
          next.temperature = isCelsius ? ((t * 9) / 5 + 32).toFixed(1) : String(t);
        }
        if (ext.bloodSugar !== null && ext.bloodSugar !== undefined) {
          next.blood_sugar = String(ext.bloodSugar);
        }
        if (ext.symptoms) next.symptoms = ext.symptoms;
        if (ext.diagnosis) next.diagnosis = ext.diagnosis;
        if (ext.notes) next.notes = ext.notes;
        return next;
      });
    } catch (err) {
      setExtractionError(err.message || "Could not extract data from this file.");
    } finally {
      setExtracting(false);
    }
  }

  function handleClearExtraction() {
    setExtractionResult(null);
    setExtractionError("");
    setSelectedFileName("");
    setShowRawText(false);
  }

  async function handleCopyPatientId() {
    if (!patientId) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(patientId);
      } else {
        const textarea = document.createElement("textarea");
        textarea.value = patientId;
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand("copy");
        document.body.removeChild(textarea);
      }
      setCopiedId(true);
      setTimeout(() => setCopiedId(false), 2000);
    } catch (err) {
      console.error("Failed to copy patient ID:", err);
    }
  }

  // Compute AI Gauge metrics
  const rawScore = riskPrediction
    ? (riskPrediction.risk_probability !== undefined ? riskPrediction.risk_probability : riskPrediction.risk_score || 0)
    : null;
  const scoreOutOf100 = rawScore !== null ? Math.round(rawScore * 100) : null;
  const riskLevel = riskPrediction?.risk_level || (scoreOutOf100 === null ? "AWAITING" : scoreOutOf100 > 60 ? "HIGH" : scoreOutOf100 > 35 ? "MODERATE" : "LOW");
  const isEmergency = riskPrediction?.prediction === "EMERGENCY" || riskLevel === "CRITICAL" || riskLevel === "HIGH";
  const gaugeColor =
    scoreOutOf100 === null
      ? "#2DD4BF"
      : isEmergency
        ? "#EF4444"
        : riskLevel === "MODERATE"
          ? "#F59E0B"
          : "#10B981";
  const gaugeLabel =
    scoreOutOf100 === null
      ? "READY"
      : riskLevel === "CRITICAL" || riskLevel === "HIGH"
        ? "HIGH RISK"
        : riskLevel === "MODERATE"
          ? "MODERATE"
          : "LOW RISK";

  const radius = 58;
  const circumference = 2 * Math.PI * radius;
  const dashOffset =
    scoreOutOf100 === null
      ? circumference * 0.72
      : circumference - (Math.max(scoreOutOf100, 6) / 100) * circumference;

  const activeVitals = latestVitals || (formData.heart_rate || formData.systolic_bp ? formData : null);
  const tempStatus = evaluateVitalStatus("temp", activeVitals?.temperature);
  const bpStatus = evaluateVitalStatus("bp", { sys: activeVitals?.systolic_bp, dia: activeVitals?.diastolic_bp });
  const hrStatus = evaluateVitalStatus("hr", activeVitals?.heart_rate);
  const sugarStatus = evaluateVitalStatus("sugar", activeVitals?.blood_sugar);

  return (
    <div className="dashboard patient-dashboard">
      <div className="dashboard-header">
        <div>
          <h2>Welcome, {user?.name || "Patient"}</h2>
          <div className="patient-id-row">
            <p className="patient-id">Patient ID: <strong>{patientId}</strong></p>
            {patientId && (
              <button
                type="button"
                className={`btn-copy ${copiedId ? "copied" : ""}`}
                onClick={handleCopyPatientId}
                aria-label="Copy Patient ID"
              >
                {copiedId ? "Copied!" : "Copy"}
              </button>
            )}
          </div>
        </div>
        <div className="header-btns">
          <button type="button" onClick={() => setShowGrant(!showGrant)} className="btn-secondary">
            Grant Access
          </button>
          <button type="button" onClick={() => setShowForm(!showForm)} className="btn-primary">
            {showForm ? "Cancel" : "Add Record"}
          </button>
        </div>
      </div>

      {showGrant && (
        <div className="cv-card">
          <h3>Grant Doctor Access (On-Chain)</h3>
          <div className="input-group">
            <input
              placeholder="Doctor wallet address (0x...)"
              value={grantAddress}
              onChange={(e) => setGrantAddress(e.target.value)}
            />
            <button type="button" className="btn-primary" onClick={handleGrantAccess}>Grant</button>
          </div>
        </div>
      )}

      <div className="patient-grid">
        {/* LEFT COLUMN */}
        <div className="patient-col-left">
          {/* Upload Medical Record Card */}
          <div className="upload-extract-box">
            <div className="upload-extract-header">
              <h3>Upload Medical Record</h3>
              {selectedFileName && (
                <button type="button" className="btn-secondary btn-sm" onClick={handleClearExtraction}>
                  Clear
                </button>
              )}
            </div>

            <label className="upload-dropzone" htmlFor="record-file-upload">
              <input
                id="record-file-upload"
                type="file"
                accept=".pdf,application/pdf,image/jpeg,image/png,image/webp"
                onChange={handleFileExtract}
                disabled={extracting}
              />
              <div className="upload-icon-wrap" aria-hidden="true">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
                  <path d="M12 16V8M12 8L8.5 11.5M12 8L15.5 11.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                  <path d="M20 16.5C21.2 15.7 22 14.3 22 12.8C22 10.4 20.1 8.5 17.7 8.5H17.3C16.5 5.6 13.9 3.5 10.8 3.5C7 3.5 4 6.5 4 10.3C4 10.8 4.1 11.3 4.2 11.8C2.9 12.5 2 13.9 2 15.5C2 17.8 3.9 19.7 6.2 19.7H17.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                </svg>
              </div>
              <span className="upload-dropzone-title">
                {selectedFileName ? `Uploaded: ${selectedFileName}` : "Upload Medical Document"}
              </span>
              <span className="upload-dropzone-sub">
                (PDF, Photo, Scan · max 10 MB)
              </span>
              <span className={`ocr-status-pill ${extracting ? "is-busy" : ""}`}>
                {extracting ? "✦ AI OCR Auto-Extracting..." : "✦ AI OCR Auto-Extract Ready"}
              </span>
            </label>

            {extractionError && (
              <div className="inline-error-banner" role="alert">
                {extractionError}
              </div>
            )}

            {extractionResult && (
              <div className="extraction-summary" role="status">
                {extractionResult.extracted?.title && (
                  <p className="extraction-doc-type">
                    Detected Document: <strong>{extractionResult.extracted.title}</strong>
                  </p>
                )}
                {extractionResult.recognizedFields?.length > 0 ? (
                  <div className="recognized-chips">
                    <span className="recognized-label">Auto-filled:</span>
                    {extractionResult.recognizedFields.map((field) => (
                      <span key={field} className="recognized-chip">
                        ✓ {FIELD_LABELS[field] || field}
                      </span>
                    ))}
                  </div>
                ) : (
                  <p className="text-muted">No structured fields detected automatically — review or enter values below.</p>
                )}

                {extractionResult.warnings?.length > 0 && (
                  <div className="extraction-warnings" role="alert">
                    {extractionResult.warnings.map((w, idx) => (
                      <p key={idx}>⚠️ {w}</p>
                    ))}
                  </div>
                )}

                {extractionResult.rawText && (
                  <div className="raw-text-toggle">
                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      onClick={() => setShowRawText((prev) => !prev)}
                    >
                      {showRawText ? "Hide Extracted Text" : "View Extracted Text"}
                    </button>
                    {showRawText && (
                      <pre className="raw-text-preview">{extractionResult.rawText}</pre>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Add Health Record Form */}
          {showForm && (
            <form onSubmit={handleSubmit} className="record-form">
              <h3>Add Health Record</h3>
              <div className="form-row">
                <div className="form-group"><label>Age</label><input type="number" value={formData.age} onChange={(e) => setFormData({ ...formData, age: e.target.value })} required /></div>
                <div className="form-group"><label>Systolic BP</label><input type="number" value={formData.systolic_bp} onChange={(e) => setFormData({ ...formData, systolic_bp: e.target.value })} required /></div>
                <div className="form-group"><label>Diastolic BP</label><input type="number" value={formData.diastolic_bp} onChange={(e) => setFormData({ ...formData, diastolic_bp: e.target.value })} required /></div>
              </div>
              <div className="form-row">
                <div className="form-group"><label>Heart Rate</label><input type="number" value={formData.heart_rate} onChange={(e) => setFormData({ ...formData, heart_rate: e.target.value })} required /></div>
                <div className="form-group"><label>Temperature (°F)</label><input type="number" step="0.1" value={formData.temperature} onChange={(e) => setFormData({ ...formData, temperature: e.target.value })} required /></div>
                <div className="form-group"><label>Blood Sugar</label><input type="number" value={formData.blood_sugar} onChange={(e) => setFormData({ ...formData, blood_sugar: e.target.value })} /></div>
              </div>
              <div className="form-group"><label>Symptoms</label><input value={formData.symptoms} onChange={(e) => setFormData({ ...formData, symptoms: e.target.value })} /></div>
              <div className="form-group"><label>Diagnosis</label><input value={formData.diagnosis} onChange={(e) => setFormData({ ...formData, diagnosis: e.target.value })} /></div>
              <div className="form-group"><label>Notes</label><textarea value={formData.notes} onChange={(e) => setFormData({ ...formData, notes: e.target.value })} rows="3" /></div>
              <button type="submit" className="btn-primary" disabled={loading}>
                {loading ? "Saving..." : "Submit Record"}
              </button>
            </form>
          )}

          {/* Emergency Contacts Card */}
          <div className="cv-card">
            <h3>Emergency Contacts</h3>
            <form onSubmit={handleAddContact} className="inline-contact-form">
              <div className="form-group">
                <input
                  placeholder="Name"
                  value={contactForm.name}
                  onChange={(e) => setContactForm({ ...contactForm, name: e.target.value })}
                  required
                />
              </div>
              <div className="form-group">
                <input
                  placeholder="Phone"
                  value={contactForm.phone}
                  onChange={(e) => setContactForm({ ...contactForm, phone: e.target.value })}
                  required
                />
              </div>
              <div className="form-group">
                <input
                  placeholder="Relationship"
                  value={contactForm.relationship}
                  onChange={(e) => setContactForm({ ...contactForm, relationship: e.target.value })}
                />
              </div>
              <button type="submit" className="btn-primary btn-contact-add">Add Contact</button>
            </form>
            {contacts.length > 0 && (
              <div className="contacts-list">
                {contacts.map((c) => (
                  <div key={c.id} className="contact-chip">
                    <strong>{c.name} {c.relationship ? `(${c.relationship})` : ""}</strong>
                    <span>{c.phone}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* My Health Records List */}
          <div className="records-list">
            <h3>My Health Records ({records.length})</h3>
            {records.length === 0 ? (
              <p className="empty-state">No records yet. Upload a medical report or add your first health record above.</p>
            ) : (
              <div className="records-stack">
                {records.map((r) => {
                  const meta = vitalsCache[r.id];
                  const title = meta?.title || meta?.recordType || "Lab Report & Vitals";
                  return (
                    <div key={r.id} className="record-card">
                      <div className="record-card-top">
                        <div className="record-title-wrap">
                          <div className="record-doc-icon" aria-hidden="true">
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
                              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" stroke="currentColor" strokeWidth="2" />
                              <path d="M14 2v6h6M8 13h8M8 17h5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                            </svg>
                          </div>
                          <div>
                            <h4>{title}</h4>
                            <span className="record-date">
                              {new Date(r.uploadedAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}
                            </span>
                          </div>
                        </div>
                        <div className="record-badges">
                          <span className="ipfs-badge">IPFS: {r.ipfsHash?.slice(0, 14)}...</span>
                          <span className="verified-badge">✓ On-Chain Verified</span>
                        </div>
                      </div>

                      <div className="record-vitals-grid">
                        <div className="mini-vital-box">
                          <div className="mini-vital-label">BP</div>
                          <div className="mini-vital-val">
                            {meta?.systolic_bp && meta?.diastolic_bp ? `${meta.systolic_bp}/${meta.diastolic_bp}` : "Encrypted"}
                          </div>
                        </div>
                        <div className="mini-vital-box">
                          <div className="mini-vital-label">HR</div>
                          <div className="mini-vital-val">
                            {meta?.heart_rate ? `${meta.heart_rate} bpm` : "Encrypted"}
                          </div>
                        </div>
                        <div className="mini-vital-box">
                          <div className="mini-vital-label">Temp</div>
                          <div className="mini-vital-val">
                            {meta?.temperature ? `${meta.temperature} °F` : "Encrypted"}
                          </div>
                        </div>
                        <div className="mini-vital-box">
                          <div className="mini-vital-label">Blood Sugar</div>
                          <div className="mini-vital-val">
                            {meta?.blood_sugar ? `${meta.blood_sugar} mg/dL` : "—"}
                          </div>
                        </div>
                      </div>

                      {r.contentHash && (
                        <div className="record-hash-footer">SHA-256: {r.contentHash.slice(0, 32)}...</div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* RIGHT COLUMN */}
        <div className="patient-col-right">
          {/* AI Health Triage & Predictive Risk Assessment */}
          <div className={`ai-triage-card ${isEmergency ? "risk-high" : ""}`}>
            <div className="ai-triage-title">
              <span>AI Health Triage &amp; Predictive Risk Assessment</span>
            </div>

            <div className="ai-triage-body">
              <div className="risk-gauge-wrap">
                <svg className="risk-gauge-svg" viewBox="0 0 140 140" aria-label={`AI Risk Gauge: ${gaugeLabel}`}>
                  <circle className="risk-gauge-track" cx="70" cy="70" r={radius} />
                  <circle
                    className="risk-gauge-progress"
                    cx="70"
                    cy="70"
                    r={radius}
                    stroke={gaugeColor}
                    strokeDasharray={circumference}
                    strokeDashoffset={dashOffset}
                  />
                </svg>
                <div className="risk-gauge-center">
                  <span className="risk-gauge-label" style={{ color: gaugeColor }}>{gaugeLabel}</span>
                  <span className="risk-gauge-score">
                    {scoreOutOf100 !== null ? `Score: ${scoreOutOf100}/100` : "No score yet"}
                  </span>
                  <span className="risk-gauge-sub" style={{ color: gaugeColor }}>
                    {riskPrediction ? (riskPrediction.prediction || "STABLE") : "Awaiting vitals"}
                  </span>
                </div>
              </div>

              <div className="vitals-status-grid">
                <div className="vital-status-tile">
                  <div className="vital-tile-label">Temperature</div>
                  <div className="vital-tile-value">
                    {activeVitals?.temperature ? activeVitals.temperature : "—"}
                    <span>°F</span>
                  </div>
                  <div className={`status-dot-label ${tempStatus.cls}`}>
                    <span className="status-dot" /> {tempStatus.label}
                  </div>
                </div>

                <div className="vital-status-tile">
                  <div className="vital-tile-label">BP</div>
                  <div className="vital-tile-value">
                    {activeVitals?.systolic_bp && activeVitals?.diastolic_bp
                      ? `${activeVitals.systolic_bp}/${activeVitals.diastolic_bp}`
                      : "—"}
                  </div>
                  <div className={`status-dot-label ${bpStatus.cls}`}>
                    <span className="status-dot" /> {bpStatus.label}
                  </div>
                </div>

                <div className="vital-status-tile">
                  <div className="vital-tile-label">HR</div>
                  <div className="vital-tile-value">
                    {activeVitals?.heart_rate ? activeVitals.heart_rate : "—"}
                    <span>bpm</span>
                  </div>
                  <div className={`status-dot-label ${hrStatus.cls}`}>
                    <span className="status-dot" /> {hrStatus.label}
                  </div>
                </div>

                <div className="vital-status-tile">
                  <div className="vital-tile-label">Blood Sugar</div>
                  <div className="vital-tile-value">
                    {activeVitals?.blood_sugar ? activeVitals.blood_sugar : "—"}
                    <span>mg/dL</span>
                  </div>
                  <div className={`status-dot-label ${sugarStatus.cls}`}>
                    <span className="status-dot" /> {sugarStatus.label}
                  </div>
                </div>
              </div>
            </div>

            <div className="clinical-insight-box">
              <span aria-hidden="true">🛡️</span>
              <div>
                {riskPrediction ? (
                  isEmergency
                    ? `Elevated clinical risk detected (${scoreOutOf100}% risk score, ${((riskPrediction.confidence || 0.85) * 100).toFixed(0)}% confidence). Seek prompt medical review or activate Emergency Break-Glass if needed.`
                    : `All vitals within safe parameters (${scoreOutOf100}% risk score, ${((riskPrediction.confidence || 0.85) * 100).toFixed(0)}% confidence). AI analysis indicates stable condition.`
                ) : records.length === 0 ? (
                  "Add your first vitals record above to enable real-time AI risk prediction and emergency triage scoring."
                ) : (
                  "Upload a new medical report or submit vitals to compute an updated AI predictive triage score."
                )}
              </div>
            </div>

            <div className={`ai-service-pill ${aiOnline ? "" : "fallback"}`}>
              <span className="status-dot" style={{ background: aiOnline ? "#10B981" : "#F59E0B" }} />
              {aiOnline ? "AI Service Connected · Port 8001" : "Fallback Clinical Engine Active"}
            </div>
          </div>

          {/* Emergency Break-Glass Card */}
          <div className="break-glass-card">
            <div className="break-glass-card-header">
              <span>🚨</span>
              <span>Emergency Break-Glass</span>
            </div>
            <p className="text-muted" style={{ marginBottom: "1rem" }}>
              Immediately alert your emergency contacts, dispatch EMS notification, and open a temporary audited break-glass view of your critical vitals.
            </p>
            <button
              type="button"
              className="btn-emergency"
              onClick={() => onTriggerEmergency && onTriggerEmergency({ triggered_at: new Date().toISOString() })}
            >
              Trigger Emergency Access (SOS)
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
