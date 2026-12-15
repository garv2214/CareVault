import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import App from "./App";
import ProfileSetup from "./components/ProfileSetup";
import PatientDashboard from "./components/PatientDashboard";
import Discovery from "./components/Discovery";
import Appointments from "./components/Appointments";
import EmergencyAccess from "./components/EmergencyAccess";
import DoctorDashboard from "./components/DoctorDashboard";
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

test("renders CareVault login screen", () => {
  render(<App />);
  expect(screen.getByText(/Welcome to CareVault/i)).toBeInTheDocument();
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
