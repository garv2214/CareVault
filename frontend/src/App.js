import React, { useState, useEffect } from "react";
import "./App.css";
import { api } from "./services/api";
import WalletConnect from "./components/WalletConnect";
import Login from "./components/Login";
import OTPVerify from "./components/OTPVerify";
import ProfileSetup from "./components/ProfileSetup";
import PatientDashboard from "./components/PatientDashboard";
import DoctorDashboard from "./components/DoctorDashboard";
import EmergencyAccess from "./components/EmergencyAccess";
import Discovery from "./components/Discovery";
import Appointments from "./components/Appointments";
import MedicationReminders from "./components/MedicationReminders";
import AdminDashboard from "./components/AdminDashboard";
import EmergencyButton from "./components/EmergencyButton";

function getDefaultTab(role) {
  if (role === "admin") return "admin";
  if (role === "doctor") return "doctor";
  return "home";
}

function ShieldLogo() {
  return (
    <div className="brand-logo" aria-hidden="true">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
        <path
          d="M12 2L4 5.5V11.5C4 16.8 7.4 21.4 12 23C16.6 21.4 20 16.8 20 11.5V5.5L12 2Z"
          stroke="#ffffff"
          strokeWidth="1.8"
          fill="rgba(255,255,255,0.14)"
        />
        <path d="M12 8V15M8.5 11.5H15.5" stroke="#ffffff" strokeWidth="2.2" strokeLinecap="round" />
      </svg>
    </div>
  );
}

function getInitials(name) {
  if (!name) return "CV";
  return name
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0].toUpperCase())
    .join("");
}

function App() {
  const [authStep, setAuthStep] = useState("login");
  const [phone, setPhone] = useState("");
  const [devOtp, setDevOtp] = useState("");
  const [user, setUser] = useState(null);
  const [wallet, setWallet] = useState(null);
  const [activeTab, setActiveTab] = useState("home");
  const [emergencyModal, setEmergencyModal] = useState(false);
  const [sosDispatchedFor, setSosDispatchedFor] = useState(null);
  const [preselectedDoctorId, setPreselectedDoctorId] = useState("");

  useEffect(() => {
    const saved = api.getUser();
    const token = api.getToken();
    if (saved && token) {
      setUser(saved);
      setAuthStep("done");
      setActiveTab(getDefaultTab(saved.role));
    }
  }, []);

  function handleLogout() {
    api.setToken(null);
    api.setUser(null);
    setUser(null);
    setWallet(null);
    setEmergencyModal(false);
    setSosDispatchedFor(null);
    setPreselectedDoctorId("");
    setAuthStep("login");
    setActiveTab("home");
  }

  async function handleEmergencyTrigger() {
    setEmergencyModal(true);
    setActiveTab("emergency");
    if (user?.patientId) {
      try {
        await api.triggerEmergency({
          patientId: user.patientId,
          reason: "SOS button activated by patient",
          location: "Current location (GPS pending)",
        });
        setSosDispatchedFor(user.patientId);
      } catch (err) {
        console.error("Emergency trigger error:", err);
      }
    }
  }

  function handleBookDoctor(doctor) {
    setPreselectedDoctorId(doctor.id);
    setActiveTab("appointments");
  }

  const patientTabs = [
    { id: "home", label: "Records" },
    { id: "discover", label: "Discover" },
    { id: "appointments", label: "Appointments" },
    { id: "medications", label: "Medications" },
    { id: "emergency", label: "Emergency" },
  ];
  const doctorTabs = [
    { id: "doctor", label: "Patients" },
    { id: "appointments", label: "Schedule" },
    { id: "discover", label: "Directory" },
  ];
  const adminTabs = [
    { id: "admin", label: "Admin" },
    { id: "discover", label: "Directory" },
    { id: "appointments", label: "Appointments" },
  ];

  const tabs = user?.role === "admin" ? adminTabs : user?.role === "doctor" ? doctorTabs : patientTabs;

  if (authStep !== "done") {
    return (
      <div className="App auth-screen">
        <div className="auth-header">
          <ShieldLogo />
          <h1>CareVault</h1>
          <p>Decentralized Health Records &amp; Emergency Access</p>
        </div>
        {authStep === "login" && (
          <Login
            onOtpSent={(p, code) => {
              setPhone(p);
              setDevOtp(code || "");
              setAuthStep("otp");
            }}
          />
        )}
        {authStep === "otp" && (
          <OTPVerify
            phone={phone}
            devOtp={devOtp}
            onBack={() => setAuthStep("login")}
            onVerified={(data) => {
              if (data.isNewUser) setAuthStep("profile");
              else {
                setUser(data.user);
                setActiveTab(getDefaultTab(data.user?.role));
                setAuthStep("done");
              }
            }}
          />
        )}
        {authStep === "profile" && (
          <ProfileSetup
            phone={phone}
            onComplete={(u) => {
              setUser(u);
              setActiveTab(getDefaultTab(u?.role));
              setAuthStep("done");
            }}
          />
        )}
      </div>
    );
  }

  return (
    <div className="App">
      <header className="app-navbar">
        <div className="navbar-inner">
          <div className="brand-group">
            <ShieldLogo />
            <div className="brand-text">
              <h1>CareVault</h1>
              <span className="brand-subtitle">Decentralized Health Records</span>
            </div>
          </div>

          <nav className="navbar-tabs" aria-label="Primary Navigation">
            {tabs.map((t) => (
              <button
                key={t.id}
                className={activeTab === t.id ? "nav-btn active" : "nav-btn"}
                onClick={() => setActiveTab(t.id)}
              >
                {t.label}
              </button>
            ))}
          </nav>

          <div className="navbar-right">
            <WalletConnect onConnect={setWallet} onDisconnect={() => setWallet(null)} />
            <div className="user-pill">
              <div className="user-avatar" aria-hidden="true">{getInitials(user?.name)}</div>
              <div className="user-pill-info">
                <span className="user-pill-name">{user?.name}</span>
                <span className="user-pill-role">({user?.role})</span>
              </div>
            </div>
            <button className="btn-logout" onClick={handleLogout}>Logout</button>
          </div>
        </div>
      </header>

      <main className="app-main">
        {activeTab === "home" && (
          <PatientDashboard
            user={user}
            wallet={wallet}
            onTriggerEmergency={handleEmergencyTrigger}
          />
        )}
        {activeTab === "doctor" && <DoctorDashboard user={user} wallet={wallet} />}
        {activeTab === "discover" && <Discovery user={user} onBookDoctor={handleBookDoctor} />}
        {activeTab === "appointments" && (
          <Appointments
            user={user}
            preselectedDoctorId={preselectedDoctorId}
            onClearPreselected={() => setPreselectedDoctorId("")}
          />
        )}
        {activeTab === "medications" && <MedicationReminders user={user} />}
        {activeTab === "emergency" && (
          <EmergencyAccess
            user={user}
            wallet={wallet}
            emergencyTriggered={emergencyModal}
            sosDispatchedFor={sosDispatchedFor}
            onConsumeSos={() => setSosDispatchedFor(null)}
          />
        )}
        {activeTab === "admin" && <AdminDashboard />}
      </main>

      <EmergencyButton user={user} onEmergency={handleEmergencyTrigger} />

      <footer className="app-footer">
        <p>CareVault · Powered by Ethereum Smart Contracts · IPFS · Predictive AI Triage</p>
      </footer>
    </div>
  );
}

export default App;
