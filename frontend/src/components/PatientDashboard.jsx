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

export default function PatientDashboard({ user, wallet }) {
  const [records, setRecords] = useState([]);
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
        setRecords(recRes.data || []);
        setContacts(contRes.data || []);
      } catch (err) {
        console.error(err);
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

      try {
        const pred = await api.getRiskPrediction(recordData);
        if (pred.success) setRiskPrediction(pred.prediction);
      } catch (err) {
        console.error("Prediction error:", err);
      }

      const res = await api.addRecord(patientId, recordData);
      if (res.success) {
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

  return (
    <div className="dashboard patient-dashboard">
      <div className="dashboard-header">
        <h2>My Health Records</h2>
        <div className="header-btns">
          <button onClick={() => setShowGrant(!showGrant)} className="btn-secondary">Grant Access</button>
          <button onClick={() => setShowForm(!showForm)} className="btn-primary">
            {showForm ? "Cancel" : "Add Record"}
          </button>
        </div>
      </div>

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

      {riskPrediction ? (
        <div className={`risk-prediction ${riskPrediction.prediction === "EMERGENCY" ? "risk-high" : ""}`} style={{ marginBottom: "1.5rem" }}>
          <h4>🤖 AI Triage & Risk Assessment</h4>
          <p>
            Status: <strong>{riskPrediction.risk_label || riskPrediction.prediction}</strong> ({(
              (riskPrediction.risk_probability !== undefined ? riskPrediction.risk_probability : riskPrediction.risk_score || 0) * 100
            ).toFixed(1)}% Risk Score) · Risk Level: <strong>{riskPrediction.risk_level || "MODERATE"}</strong> · Confidence: {(
              (riskPrediction.confidence || 0.8) * 100
            ).toFixed(0)}%
          </p>
          <small style={{ color: "#666" }}>Source: {riskPrediction.source === "ml-model" ? "Trained ML Model" : "AI Clinical Triage Engine"}</small>
        </div>
      ) : (
        <div className="risk-prediction risk-empty" style={{ marginBottom: "1.5rem" }}>
          <h4>🤖 AI Triage & Risk Assessment</h4>
          <p>
            {records.length === 0
              ? "Add your first vitals record above to enable real-time AI risk prediction and emergency triage scoring."
              : "Submit a new vitals entry above to compute an updated AI risk prediction."}
          </p>
        </div>
      )}

      {showGrant && (
        <div className="record-form">
          <h3>Grant Doctor Access (Blockchain)</h3>
          <div className="input-group">
            <input placeholder="Doctor wallet address (0x...)" value={grantAddress} onChange={(e) => setGrantAddress(e.target.value)} />
            <button className="btn-primary" onClick={handleGrantAccess}>Grant</button>
          </div>
        </div>
      )}

      {showForm && (
        <form onSubmit={handleSubmit} className="record-form">
          <h3>Add Health Record</h3>

          <div className="upload-extract-box">
            <div className="upload-extract-header">
              <div>
                <strong>📄 Auto-Fill from Medical Report (PDF / Image)</strong>
                <p className="text-muted">Upload a lab report, prescription, or discharge summary (PDF, JPG, PNG, WEBP · max 10 MB)</p>
              </div>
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
              <span>
                {extracting
                  ? `Extracting medical data from ${selectedFileName}...`
                  : selectedFileName
                    ? `Uploaded: ${selectedFileName} (click to replace)`
                    : "Choose PDF or Image to Extract & Auto-Fill"}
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
          {riskPrediction && (
            <div className={`risk-prediction ${riskPrediction.prediction === "EMERGENCY" ? "risk-high" : ""}`}>
              <h4>AI Risk Assessment</h4>
              <p>Risk: <strong>{riskPrediction.risk_label || riskPrediction.prediction}</strong> ({((riskPrediction.risk_probability || riskPrediction.risk_score || 0) * 100).toFixed(1)}%)</p>
            </div>
          )}
          <button type="submit" className="btn-primary" disabled={loading}>{loading ? "Saving..." : "Submit Record"}</button>
        </form>
      )}

      <div className="record-form">
        <h3>Emergency Contacts</h3>
        <form onSubmit={handleAddContact} className="inline-contact-form">
          <div className="form-group"><input placeholder="Name" value={contactForm.name} onChange={(e) => setContactForm({ ...contactForm, name: e.target.value })} required /></div>
          <div className="form-group"><input placeholder="Phone" value={contactForm.phone} onChange={(e) => setContactForm({ ...contactForm, phone: e.target.value })} required /></div>
          <div className="form-group"><input placeholder="Relationship" value={contactForm.relationship} onChange={(e) => setContactForm({ ...contactForm, relationship: e.target.value })} /></div>
          <button type="submit" className="btn-primary btn-contact-add">Add</button>
        </form>
        {contacts.length > 0 && (
          <div className="contacts-list">
            {contacts.map((c) => <p key={c.id}>{c.name} — {c.phone} ({c.relationship})</p>)}
          </div>
        )}
      </div>

      <div className="records-list">
        <h3>Your Records ({records.length})</h3>
        {records.length === 0 ? (
          <p className="empty-state">No records yet. Add your first health record above.</p>
        ) : (
          <div className="records-grid">
            {records.map((r) => (
              <div key={r.id} className="record-card">
                <div className="record-header">
                  <span className="record-id">{r.patientId}</span>
                  <span className="record-date">{new Date(r.uploadedAt).toLocaleDateString()}</span>
                </div>
                <div className="record-hash">IPFS: {r.ipfsHash?.slice(0, 24)}...</div>
                {r.contentHash && <div className="record-hash">Hash: {r.contentHash?.slice(0, 24)}...</div>}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
