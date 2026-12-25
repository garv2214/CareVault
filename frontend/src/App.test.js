import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import App from "./App";
import ProfileSetup from "./components/ProfileSetup";
import PatientDashboard from "./components/PatientDashboard";
import Discovery from "./components/Discovery";
import Appointments from "./components/Appointments";
import EmergencyAccess from "./components/EmergencyAccess";
import DoctorDashboard from "./components/DoctorDashboard";
import VitalsTrends from "./components/VitalsTrends";
import { api } from "./services/api";

jest.mock("./services/api", () => {
  let token = null;
  let user = null;
  return {
    api: {
      getToken: jest.fn(() => token),
      setToken: jest.fn((t) => { token = t; }),
      getUser: jest.fn(() => user),
      setUser: jest.fn((u) => { user = u; }),
      sendOtp: jest.fn(),
      verifyOtp: jest.fn(),
      register: jest.fn(),
      getAllRecords: jest.fn(),
      addRecord: jest.fn(),
      extractRecord: jest.fn(),
      getRiskPrediction: jest.fn(),
      getEmergencyContacts: jest.fn(),
      getEmergencySummary: jest.fn(),
      triggerEmergency: jest.fn(),
      getAuditLog: jest.fn(),
      getDoctorSchedule: jest.fn(),
      getDoctors: jest.fn(),
      getDoctor: jest.fn(),
      getHospitals: jest.fn(),
      getArticles: jest.fn(),
      getSpecialties: jest.fn(),
      getSlots: jest.fn(),
      getAppointments: jest.fn(),
    },
  };
});

beforeEach(() => {
  jest.clearAllMocks();
  api.setToken(null);
  api.setUser(null);
  api.getAllRecords.mockResolvedValue({ success: true, data: [] });
  api.getEmergencyContacts.mockResolvedValue({ success: true, data: [] });
  api.getDoctorSchedule.mockResolvedValue({ success: true, appointments: [], slots: [] });
  api.getDoctors.mockResolvedValue({ success: true, data: [] });
  api.getDoctor.mockResolvedValue({ success: true, doctor: {} });
  api.getHospitals.mockResolvedValue({ success: true, data: [] });
  api.getArticles.mockResolvedValue({ success: true, data: [] });
  api.getSpecialties.mockResolvedValue({ success: true, data: [] });
  api.getSlots.mockResolvedValue({ success: true, data: [] });
  api.getAppointments.mockResolvedValue({ success: true, data: [] });
  api.getAuditLog.mockResolvedValue({ success: true, data: [] });
  api.triggerEmergency.mockResolvedValue({ success: true, alertsSent: 1 });
  api.getEmergencySummary.mockResolvedValue({
    success: true,
    summary: { patientId: "pat-1", quickSummary: "Stable", aiAssessment: { prediction: "STABLE", risk_level: "LOW" } },
  });
});

test("renders Care Vault login screen with tagline and value highlights", () => {
  render(<App />);
  expect(screen.getByText(/Welcome to Care Vault/i)).toBeInTheDocument();
  expect(screen.getByText(/Every Second Counts\. Your Records Are Ready\./i)).toBeInTheDocument();
  expect(screen.getByText(/Encrypted & On-Chain/i)).toBeInTheDocument();
  expect(screen.getByText(/Instant AI Triage & OCR/i)).toBeInTheDocument();
  expect(screen.getByText(/Break-Glass Ready/i)).toBeInTheDocument();
  expect(screen.getByPlaceholderText(/10-digit mobile number/i)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Send OTP/i })).toBeInTheDocument();
});

test("routes a logged-in doctor directly to DoctorDashboard after OTP verification", async () => {
  api.sendOtp.mockResolvedValue({ success: true, devOtp: "123456" });
  api.verifyOtp.mockResolvedValue({
    success: true,
    isNewUser: false,
    token: "doc-token",
    user: { id: "u-doc", name: "Dr. Strange", role: "doctor", doctorId: "doc-001" },
  });

  render(<App />);
  fireEvent.change(screen.getByPlaceholderText(/10-digit mobile number/i), {
    target: { value: "9876543211" },
  });
  fireEvent.click(screen.getByRole("button", { name: /Send OTP/i }));

  const verifyBtn = await screen.findByRole("button", { name: /Verify & Continue/i });
  fireEvent.click(verifyBtn);

  await waitFor(() => {
    expect(screen.getByText(/Doctor Dashboard/i)).toBeInTheDocument();
  });
  expect(screen.queryByText(/My Health Records/i)).not.toBeInTheDocument();
});

test("routes a logged-in admin directly to AdminDashboard after OTP verification", async () => {
  api.sendOtp.mockResolvedValue({ success: true, devOtp: "654321" });
  api.verifyOtp.mockResolvedValue({
    success: true,
    isNewUser: false,
    token: "admin-token",
    user: { id: "u-admin", name: "Root Admin", role: "admin" },
  });

  render(<App />);
  fireEvent.change(screen.getByPlaceholderText(/10-digit mobile number/i), {
    target: { value: "9876543212" },
  });
  fireEvent.click(screen.getByRole("button", { name: /Send OTP/i }));

  const verifyBtn = await screen.findByRole("button", { name: /Verify & Continue/i });
  fireEvent.click(verifyBtn);

  await waitFor(() => {
    expect(screen.getByText(/Admin Dashboard/i)).toBeInTheDocument();
  });
  expect(screen.queryByText(/My Health Records/i)).not.toBeInTheDocument();
});

test("ProfileSetup blocks self-registration as admin", () => {
  render(<ProfileSetup phone="9999999999" onComplete={jest.fn()} />);
  expect(screen.getByRole("option", { name: /Patient/i })).toBeInTheDocument();
  expect(screen.getByRole("option", { name: /Doctor/i })).toBeInTheDocument();
  expect(screen.queryByRole("option", { name: /Admin/i })).not.toBeInTheDocument();
});

test("PatientDashboard shows Copy button and AI Triage empty state when no records exist", async () => {
  Object.assign(navigator, {
    clipboard: { writeText: jest.fn().mockResolvedValue(undefined) },
  });

  render(<PatientDashboard user={{ role: "patient", patientId: "pat-123" }} wallet={null} />);

  expect(await screen.findByText(/Add your first vitals record above/i)).toBeInTheDocument();

  const copyBtn = screen.getByRole("button", { name: /Copy Patient ID/i });
  fireEvent.click(copyBtn);

  await waitFor(() => {
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith("pat-123");
    expect(screen.getByText("Copied!")).toBeInTheDocument();
  });
});

test("Discovery supports Book Appointment button, hospital filtering, and Article Read More modal", async () => {
  const onBookDoctor = jest.fn();
  api.getDoctors.mockResolvedValue({
    success: true,
    data: [{ id: "doc-001", name: "Dr. Ananya Sharma", specialtyName: "Cardiology", city: "Mumbai", rating: "4.8", experience: 10 }],
  });
  api.getHospitals.mockResolvedValue({
    success: true,
    data: [
      { id: "h1", name: "Apollo Hospital", city: "Mumbai", address: "Plot 13" },
      { id: "h2", name: "Manipal Hospital", city: "Bangalore", address: "HAL Road" },
    ],
  });
  api.getArticles.mockResolvedValue({
    success: true,
    data: [{ id: "a1", category: "Heart Health", title: "Blood Pressure 101", summary: "Short summary", content: "Detailed full medical article content." }],
  });

  render(<Discovery user={{ role: "patient", patientId: "pat-1" }} onBookDoctor={onBookDoctor} />);

  const bookBtn = await screen.findByRole("button", { name: /Book Appointment/i });
  fireEvent.click(bookBtn);
  expect(onBookDoctor).toHaveBeenCalledWith(expect.objectContaining({ id: "doc-001" }));

  // Switch to Hospitals and filter by city
  fireEvent.click(screen.getByRole("button", { name: /^Hospitals$/i }));
  expect(screen.getByText("Apollo Hospital")).toBeInTheDocument();
  expect(screen.getByText("Manipal Hospital")).toBeInTheDocument();
  fireEvent.change(screen.getByPlaceholderText(/Filter by city/i), { target: { value: "Bangalore" } });
  expect(screen.queryByText("Apollo Hospital")).not.toBeInTheDocument();
  expect(screen.getByText("Manipal Hospital")).toBeInTheDocument();

  // Switch to Articles and open Read More modal
  fireEvent.click(screen.getByRole("button", { name: /^Articles$/i }));
  fireEvent.click(screen.getByRole("button", { name: /Read More/i }));
  expect(screen.getByText("Detailed full medical article content.")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /^Close$/i }));
  expect(screen.queryByText("Detailed full medical article content.")).not.toBeInTheDocument();
});

test("Appointments renders All Appointments heading for admin users", async () => {
  render(<Appointments user={{ role: "admin" }} />);
  expect(await screen.findByText("All Appointments")).toBeInTheDocument();
});

test("EmergencyAccess shows Break-Glass banner, audit log, and prevents duplicate SOS triggers", async () => {
  const onConsumeSos = jest.fn();
  api.getAuditLog.mockResolvedValue({
    success: true,
    data: [{ id: "aud-1", action: "EMERGENCY_TRIGGERED", detail: "SOS activated", actor: "u1", source: "local", timestamp: new Date().toISOString() }],
  });

  render(
    <EmergencyAccess
      user={{ role: "patient", patientId: "pat-1" }}
      wallet={null}
      emergencyTriggered={true}
      sosDispatchedFor="pat-1"
      onConsumeSos={onConsumeSos}
    />
  );

  expect(screen.getByText(/Break-Glass Emergency Protocol/i)).toBeInTheDocument();
  expect(await screen.findByText(/Recent Access & Audit Log/i)).toBeInTheDocument();
  expect(await screen.findByText("EMERGENCY_TRIGGERED")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: /Load Emergency Summary/i }));

  await waitFor(() => {
    expect(api.getEmergencySummary).toHaveBeenCalledWith("pat-1");
  });
  expect(api.triggerEmergency).not.toHaveBeenCalled();
  expect(onConsumeSos).toHaveBeenCalled();
});

test("DoctorDashboard shows clear inline prompt when checking access without a connected wallet", () => {
  render(<DoctorDashboard user={{ role: "doctor", doctorId: "doc-001" }} wallet={null} />);

  fireEvent.change(screen.getByPlaceholderText(/Enter patient ID/i), { target: { value: "pat-1" } });
  fireEvent.click(screen.getByRole("button", { name: /Check Access/i }));

  expect(screen.getByRole("alert")).toHaveTextContent(/connect your MetaMask wallet/i);
});

test("PatientDashboard uploads a PDF/image report and auto-fills recognized form fields", async () => {
  api.extractRecord.mockResolvedValue({
    success: true,
    extracted: {
      title: "Lab Report",
      recordType: "Lab Report",
      age: 48,
      bloodPressure: "132/84",
      systolicBp: 132,
      diastolicBp: 84,
      heartRate: 82,
      temperature: 37.2,
      temperatureUnit: "C",
      bloodSugar: 118,
      symptoms: "Mild headache",
      diagnosis: "Borderline Hypertension",
      notes: "Recheck in 2 weeks",
    },
    recognizedFields: ["title", "bloodPressure", "heartRate", "temperature", "bloodSugar", "diagnosis"],
    rawText: "LAB REPORT\nBP: 132/84 mmHg\nHR: 82 bpm\nTemp: 37.2 C\nFBS: 118 mg/dL",
    warnings: [],
    file: { name: "lab.pdf", mimeType: "application/pdf", size: 1200 },
  });

  render(<PatientDashboard user={{ role: "patient", patientId: "pat-123" }} wallet={null} />);

  fireEvent.click(screen.getByRole("button", { name: /Add Record/i }));

  const fileInput = document.getElementById("record-file-upload");
  const mockFile = new File(["%PDF-1.4"], "lab.pdf", { type: "application/pdf" });
  fireEvent.change(fileInput, { target: { files: [mockFile] } });

  await waitFor(() => {
    expect(api.extractRecord).toHaveBeenCalledWith(mockFile);
  });

  expect(await screen.findByText("Lab Report")).toBeInTheDocument();
  expect(screen.getByDisplayValue("132")).toBeInTheDocument();
  expect(screen.getByDisplayValue("84")).toBeInTheDocument();
  expect(screen.getByDisplayValue("82")).toBeInTheDocument();
  // 37.2 °C converted cleanly to 99.0 °F for the Temperature (°F) input
  expect(screen.getByDisplayValue("99.0")).toBeInTheDocument();
  expect(screen.getByDisplayValue("118")).toBeInTheDocument();
  expect(screen.getByDisplayValue("Borderline Hypertension")).toBeInTheDocument();

  // Toggle raw extracted text preview
  fireEvent.click(screen.getByRole("button", { name: /View Extracted Text/i }));
  expect(screen.getByText(/BP: 132\/84 mmHg/i)).toBeInTheDocument();
});

test("clicking Care Vault cube emblem replays the HUD opening sequence", () => {
  render(<App />);
  fireEvent.click(screen.getByRole("button", { name: /Replay Care Vault Intro/i }));
  expect(screen.getByText(/WEB3 \/ SOLIDITY & IPFS/i)).toBeInTheDocument();
  expect(screen.getByText(/Click anywhere to enter/i)).toBeInTheDocument();
});

test("PatientDashboard auto-fills SpO2 and shows extracted CBC lab values for review", async () => {
  api.extractRecord.mockResolvedValue({
    success: true,
    extracted: {
      title: "Lab Report",
      recordType: "Lab Report",
      documentCategory: "CBC",
      bloodPressure: "122/78",
      systolicBp: 122,
      diastolicBp: 78,
      heartRate: 84,
      spo2: 93,
      temperature: 98.6,
      temperatureUnit: "F",
      bloodSugar: null,
      labMetrics: { wbc: 12400, hemoglobin: 9.2, platelets: 120000 },
    },
    recognizedFields: ["spo2", "wbc", "hemoglobin", "platelets"],
    rawText: "COMPLETE BLOOD COUNT\nSpO2: 93%\nHemoglobin: 9.2 g/dL",
    warnings: [],
    file: { name: "cbc.pdf", mimeType: "application/pdf", size: 2000 },
  });

  render(<PatientDashboard user={{ role: "patient", patientId: "pat-cbc" }} wallet={null} />);
  fireEvent.click(screen.getByRole("button", { name: /Add Record/i }));

  const fileInput = document.getElementById("record-file-upload");
  const mockFile = new File(["%PDF-1.4"], "cbc.pdf", { type: "application/pdf" });
  fireEvent.change(fileInput, { target: { files: [mockFile] } });

  await waitFor(() => {
    expect(api.extractRecord).toHaveBeenCalledWith(mockFile);
  });

  expect(await screen.findByDisplayValue("93")).toBeInTheDocument();
  expect(screen.getByText("CBC")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Extracted Lab \/ ABG Values/i })).toBeInTheDocument();
  expect(screen.getByDisplayValue("12400")).toBeInTheDocument();
  expect(screen.getByDisplayValue("9.2")).toBeInTheDocument();
  expect(screen.getByDisplayValue("120000")).toBeInTheDocument();
});

test("VitalsTrends renders longitudinal sparkline rows for multiple records", () => {
  const records = [
    {
      id: "r1",
      uploadedAt: "2026-01-01T00:00:00Z",
      vitals: { spo2: 92, heart_rate: 90, labMetrics: { hemoglobin: 9.5, platelets: 120000 } },
    },
    {
      id: "r2",
      uploadedAt: "2026-01-03T00:00:00Z",
      vitals: { spo2: 96, heart_rate: 78, labMetrics: { hemoglobin: 11.2, platelets: 150000 } },
    },
  ];
  render(<VitalsTrends records={records} />);
  expect(screen.getByText(/Vitals & Lab Trends/i)).toBeInTheDocument();
  expect(screen.getByText("Hemoglobin")).toBeInTheDocument();
  expect(screen.getByText("Platelets")).toBeInTheDocument();
  expect(screen.getByText(/Longitudinal · 4 markers/i)).toBeInTheDocument();
});

test("EmergencyAccess renders AI Emergency Clinical Brief with acuity, NEWS2, deltas, lab flags, and disclaimer", async () => {
  api.getEmergencySummary.mockResolvedValue({
    success: true,
    summary: {
      patientId: "pat-1",
      quickSummary: "CRITICAL: CRITICAL risk detected (NEWS2 11).",
      aiAssessment: { prediction: "EMERGENCY", risk_level: "CRITICAL" },
      emergencyBrief: {
        acuityLevel: "CRITICAL",
        news2Score: 11,
        recordsAnalyzed: 2,
        priorityVitals: [
          { key: "spo2", name: "SpO2", value: "86", unit: "%", status: "CRITICAL", delta: "96 → 86", direction: "down" },
          { key: "wbc", name: "WBC / TLC", value: "11,060", unit: "/uL", status: "ABNORMAL", delta: "14,210 → 11,060", direction: "down" },
        ],
        criticalLabFlags: ["Hypercapnia: pCO2 58 mmHg (> 50)", "ABG Acidemia: pH 7.24 (< 7.30)"],
        clinicalSummary: ["CRITICAL acuity (NEWS2 11): Immediate physiological red flags detected — SpO2 86 %."],
        immediateAttentionAreas: ["Assess airway, oxygenation target, work of breathing, and consider repeat pulse oximetry / ABG."],
        activeMedications: ["Metformin · 500mg · BD"],
        allergies: ["Penicillin"],
        disclaimer: "AI Clinical Decision Support — Verify against bedside assessment",
        source: "ai-emergency-brief",
      },
    },
  });

  render(
    <EmergencyAccess
      user={{ role: "patient", patientId: "pat-1" }}
      wallet={null}
      emergencyTriggered={true}
      sosDispatchedFor="pat-1"
      onConsumeSos={jest.fn()}
    />
  );

  fireEvent.click(screen.getByRole("button", { name: /Load Emergency Summary/i }));

  expect(await screen.findByText(/AI Emergency Clinical Brief/i)).toBeInTheDocument();
  expect(screen.getByText("NEWS2: 11")).toBeInTheDocument();
  expect(screen.getByText(/14,210 → 11,060/)).toBeInTheDocument();
  expect(screen.getByText(/Hypercapnia: pCO2 58 mmHg/i)).toBeInTheDocument();
  expect(screen.getByText(/Metformin · 500mg · BD/i)).toBeInTheDocument();
  expect(screen.getByText("Penicillin")).toBeInTheDocument();
  expect(screen.getByText(/AI Clinical Decision Support — Verify against bedside assessment/i)).toBeInTheDocument();
});

test("DoctorDashboard blocks unlogged direct Emergency Brief GET, enforces Dual-Path authorization, and refreshes inside active session without re-triggering", async () => {
  api.triggerEmergency.mockResolvedValue({
    success: true,
    grantId: "emg-doc-1",
    expiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
    grant: { id: "emg-doc-1", expiresAtMs: Date.now() + 2 * 60 * 60 * 1000 },
  });
  api.getEmergencySummary.mockResolvedValue({
    success: true,
    summary: {
      patientId: "pat-er-9",
      emergencyBrief: {
        acuityLevel: "HIGH",
        news2Score: 6,
        recordsAnalyzed: 2,
        priorityVitals: [
          { key: "bloodPressure", name: "Blood Pressure", value: "192/118", unit: "mmHg", status: "CRITICAL", delta: "150/94 → 192/118", direction: "up" },
        ],
        criticalLabFlags: ["Elevated Creatinine: 2.6 mg/dL (AKI risk)"],
        clinicalSummary: ["HIGH acuity (NEWS2 6): Hypertensive crisis markers detected."],
        immediateAttentionAreas: ["Monitor hemodynamic perfusion and repeat blood pressure."],
        activeMedications: ["Amlodipine · 5mg"],
        allergies: [],
        disclaimer: "AI Clinical Decision Support — Verify against bedside assessment",
        source: "ai-emergency-brief",
      },
    },
  });

  const mockContract = {
    isEmergencyAuthorized: jest.fn().mockResolvedValue(true),
    admin: jest.fn().mockResolvedValue("0x0000000000000000000000000000000000000001"),
    emergencyAccess: jest.fn().mockResolvedValue({ hash: "0xtxdoc1", wait: jest.fn().mockResolvedValue({ hash: "0xtxdoc1" }) }),
  };

  render(
    <DoctorDashboard
      user={{ role: "doctor", doctorId: "doc-001" }}
      wallet={{ account: "0x6666666666666666666666666666666666666666", contract: mockContract }}
    />
  );
  fireEvent.change(screen.getByPlaceholderText(/Enter patient ID/i), { target: { value: "pat-er-9" } });

  // First click with no active grant must NOT call GET directly — opens audited auth prompt
  fireEvent.click(screen.getByRole("button", { name: /^Emergency Brief$/i }));
  expect(api.getEmergencySummary).not.toHaveBeenCalled();
  expect(screen.getByLabelText(/Emergency Clinical Reason/i)).toBeInTheDocument();

  // Provide clinical reason and authorize via Path A on-chain wallet
  fireEvent.change(screen.getByLabelText(/Emergency Clinical Reason/i), { target: { value: "Hypertensive crisis in ER" } });
  fireEvent.click(screen.getByRole("button", { name: /Authorize & Load Emergency Brief/i }));

  expect(await screen.findByText(/AI Emergency Clinical Brief/i)).toBeInTheDocument();
  expect(mockContract.emergencyAccess).toHaveBeenCalledWith("pat-er-9", "Hypertensive crisis in ER");
  expect(api.triggerEmergency).toHaveBeenCalledTimes(1);
  expect(api.getEmergencySummary).toHaveBeenCalledWith(
    "pat-er-9",
    expect.objectContaining({ grantId: "emg-doc-1" })
  );
  expect(screen.getByText("NEWS2: 6")).toBeInTheDocument();
  expect(screen.getByText("192/118")).toBeInTheDocument();
  expect(screen.getByText(/Elevated Creatinine: 2.6 mg\/dL/i)).toBeInTheDocument();

  // Refresh inside active 2-hour session calls GET without calling triggerEmergency again
  fireEvent.click(screen.getByRole("button", { name: /Refresh Emergency Brief/i }));
  await waitFor(() => {
    expect(api.getEmergencySummary).toHaveBeenCalledTimes(2);
  });
  expect(api.triggerEmergency).toHaveBeenCalledTimes(1);
});

test("EmergencyAccess halts immediately on skipped or rejected wallet without silent fallthrough", async () => {
  // Case 1: Wallet skipped and no recovery token -> blocks before any backend call
  const { unmount } = render(
    <EmergencyAccess
      user={{ role: "responder", id: "resp-1" }}
      wallet={null}
      emergencyTriggered={false}
    />
  );

  fireEvent.change(screen.getByLabelText(/Patient ID/i), { target: { value: "pat-99" } });
  fireEvent.change(screen.getByLabelText(/Emergency Reason/i), { target: { value: "Cardiac arrest" } });
  fireEvent.click(screen.getByRole("button", { name: /Confirm & Authorize Access/i }));

  expect(await screen.findByRole("alert")).toHaveTextContent(/Access denied \(403\)/i);
  expect(api.triggerEmergency).not.toHaveBeenCalled();
  expect(api.getEmergencySummary).not.toHaveBeenCalled();
  unmount();

  // Case 2: Connected wallet rejects MetaMask transaction -> halts immediately
  const rejectingContract = {
    isEmergencyAuthorized: jest.fn().mockResolvedValue(true),
    admin: jest.fn().mockResolvedValue("0x0000000000000000000000000000000000000001"),
    emergencyAccess: jest.fn().mockRejectedValue(new Error("User rejected transaction")),
  };
  render(
    <EmergencyAccess
      user={{ role: "responder", id: "resp-1" }}
      wallet={{ account: "0x5555555555555555555555555555555555555555", contract: rejectingContract }}
      emergencyTriggered={false}
    />
  );

  fireEvent.change(screen.getByLabelText(/Patient ID/i), { target: { value: "pat-99" } });
  fireEvent.change(screen.getByLabelText(/Emergency Reason/i), { target: { value: "Cardiac arrest" } });
  fireEvent.click(screen.getByRole("button", { name: /Confirm & Authorize Access/i }));

  expect(await screen.findByRole("alert")).toHaveTextContent(/User rejected transaction/i);
  expect(api.triggerEmergency).not.toHaveBeenCalled();
  expect(api.getEmergencySummary).not.toHaveBeenCalled();
});

test("EmergencyAccess passes active SOS grantId directly to GET /summary bypassing POST /trigger", async () => {
  const onConsumeSos = jest.fn();
  render(
    <EmergencyAccess
      user={{ role: "patient", patientId: "pat-sos-1" }}
      wallet={null}
      emergencyTriggered={true}
      sosDispatchedFor="pat-sos-1"
      sosGrant={{
        patientId: "pat-sos-1",
        grantId: "emg-sos-42",
        expiresAtMs: Date.now() + 2 * 60 * 60 * 1000,
      }}
      onConsumeSos={onConsumeSos}
    />
  );

  fireEvent.click(screen.getByRole("button", { name: /Load Emergency Summary/i }));

  await waitFor(() => {
    expect(api.getEmergencySummary).toHaveBeenCalledWith("pat-sos-1", { grantId: "emg-sos-42" });
  });
  expect(api.triggerEmergency).not.toHaveBeenCalled();
  expect(onConsumeSos).toHaveBeenCalled();
});

test("PatientDashboard preserves manually entered fields when extraction returns nulls and does not auto-submit", async () => {
  api.extractRecord.mockResolvedValue({
    success: true,
    extracted: {
      title: null,
      documentCategory: "General",
      age: null,
      bloodPressure: null,
      systolicBp: null,
      diastolicBp: null,
      heartRate: 88,
      spo2: null,
      temperature: null,
      bloodSugar: null,
      symptoms: null,
      diagnosis: null,
      notes: null,
      labMetrics: null,
    },
    recognizedFields: ["heartRate"],
    rawText: "Pulse: 88 bpm",
    warnings: [],
    file: { name: "partial.png", mimeType: "image/png", size: 512 },
  });

  render(<PatientDashboard user={{ role: "patient", patientId: "pat-preserve" }} wallet={null} />);
  fireEvent.click(screen.getByRole("button", { name: /Add Record/i }));

  const form = document.querySelector(".record-form");
  const numberInputs = form.querySelectorAll('input[type="number"]');
  fireEvent.change(numberInputs[0], { target: { value: "44" } });
  fireEvent.change(numberInputs[1], { target: { value: "126" } });

  const fileInput = document.getElementById("record-file-upload");
  const mockFile = new File(["img"], "partial.png", { type: "image/png" });
  fireEvent.change(fileInput, { target: { files: [mockFile] } });

  await waitFor(() => {
    expect(api.extractRecord).toHaveBeenCalledWith(mockFile);
  });

  expect(await screen.findByDisplayValue("88")).toBeInTheDocument();
  expect(screen.getByDisplayValue("44")).toBeInTheDocument();
  expect(screen.getByDisplayValue("126")).toBeInTheDocument();
  expect(api.addRecord).not.toHaveBeenCalled();
});
