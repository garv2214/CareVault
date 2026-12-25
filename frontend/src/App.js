import React, { useState, useEffect } from "react";
import "./App.css";
import { api } from "./services/api";
import { clickAudio } from "./utils/clickSound";
import CareVaultIntro, { CareVaultCubeEmblem } from "./components/CareVaultIntro";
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

function getInitials(name) {
  if (!name) return "CV";
  return name
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0].toUpperCase())
    .join("");
}

function shouldPlayIntroInitially() {
  if (process.env.NODE_ENV === "test") return false;
  if (typeof window === "undefined") return false;
  if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    return false;
  }
  try {
    if (sessionStorage.getItem("cv_intro_seen") === "1") return false;
    sessionStorage.setItem("cv_intro_seen", "1");
  } catch {
    // ignore storage restrictions
  }
  return true;
}

function HudCorners() {
  return (
    <>
      <span className="hud-corner hud-corner--tl" aria-hidden="true" />
      <span className="hud-corner hud-corner--tr" aria-hidden="true" />
      <span className="hud-corner hud-corner--bl" aria-hidden="true" />
      <span className="hud-corner hud-corner--br" aria-hidden="true" />
    </>
  );
}

function App() {
  const [showIntro, setShowIntro] = useState(() => shouldPlayIntroInitially());
  const [soundEnabled, setSoundEnabled] = useState(() => clickAudio.enabled);
  const [scrollProgress, setScrollProgress] = useState(0);
  const [authStep, setAuthStep] = useState("login");
  const [phone, setPhone] = useState("");
  const [devOtp, setDevOtp] = useState("");
  const [user, setUser] = useState(null);
  const [wallet, setWallet] = useState(null);
  const [activeTab, setActiveTab] = useState("home");
  const [emergencyModal, setEmergencyModal] = useState(false);
  const [sosDispatchedFor, setSosDispatchedFor] = useState(null);
  const [sosGrant, setSosGrant] = useState(null);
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

  // Scroll progress gold bar (Portfolio parity)
  useEffect(() => {
    const onScroll = () => {
      const h = document.documentElement.scrollHeight - window.innerHeight;
      setScrollProgress(h > 0 ? Math.min(1, Math.max(0, window.scrollY / h)) : 0);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  // Global tactile click audio (SearchLens / Portfolio parity)
  useEffect(() => {
    const onPointerDown = (e) => {
      const target = e.target?.closest?.("button, a, .record-card.clickable, .tab-btn, .upload-dropzone");
      if (!target) return;
      const variant = target.classList.contains("btn-primary") || target.classList.contains("btn-emergency")
        ? "primary"
        : target.classList.contains("nav-btn") || target.classList.contains("tab-btn")
          ? "toggle"
          : "soft";
      clickAudio.play(variant);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, []);

  function toggleSound() {
    const next = !soundEnabled;
    setSoundEnabled(next);
    clickAudio.setEnabled(next);
    if (next) clickAudio.play("toggle");
  }

  function handleLogout() {
    api.setToken(null);
    api.setUser(null);
    setUser(null);
    setWallet(null);
    setEmergencyModal(false);
    setSosDispatchedFor(null);
    setSosGrant(null);
    setPreselectedDoctorId("");
    setAuthStep("login");
    setActiveTab("home");
  }

  async function handleEmergencyTrigger() {
    setEmergencyModal(true);
    setActiveTab("emergency");
    if (user?.patientId) {
      // Deduplicate Patient SOS if an active, non-expired grant is already open for this patient
      const existingExpiresMs = sosGrant?.expiresAtMs || (sosGrant?.expiresAt ? new Date(sosGrant.expiresAt).getTime() : 0);
      if (sosGrant?.patientId === user.patientId && existingExpiresMs > Date.now()) {
        setSosDispatchedFor(user.patientId);
        return;
      }
      try {
        const resp = await api.triggerEmergency({
          patientId: user.patientId,
          reason: "SOS button activated by patient",
          location: "Current location (GPS pending)",
          ...(wallet?.account ? { walletAddress: wallet.account } : {}),
        });
        const expiresAtIso = resp?.expiresAt || resp?.grant?.expiresAt || null;
        const expiresAtMs = resp?.grant?.expiresAtMs || (expiresAtIso ? new Date(expiresAtIso).getTime() : Date.now() + 2 * 60 * 60 * 1000);
        setSosDispatchedFor(user.patientId);
        setSosGrant({
          patientId: user.patientId,
          grantId: resp?.grantId || resp?.grant?.id || null,
          expiresAt: expiresAtIso,
          expiresAtMs,
          emergencyBrief: resp?.emergencyBrief || null,
        });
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
        <CareVaultIntro active={showIntro} onComplete={() => setShowIntro(false)} />

        <div className="auth-header cv-reveal" style={{ "--stagger-delay": "40ms" }}>
          <span className="auth-eyebrow">PATIENT-OWNED HEALTH RECORDS</span>
          <button
            type="button"
            className="brand-group"
            onClick={() => setShowIntro(true)}
            title="Replay Care Vault HUD Intro"
            aria-label="Replay Care Vault Intro"
          >
            <CareVaultCubeEmblem size={68} animated />
          </button>
          <h1>Care Vault</h1>
          <p className="auth-tagline">Every Second Counts. Your Records Are Ready.</p>
          <p className="auth-subcopy">
            Encrypted decentralized health records, instant AI triage, and audited break-glass emergency access.
          </p>
        </div>

        <div className="hud-card cv-reveal" style={{ "--stagger-delay": "110ms", width: "100%", maxWidth: "440px" }}>
          <HudCorners />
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

        <div className="auth-value-grid cv-reveal" style={{ "--stagger-delay": "180ms" }} aria-label="Care Vault Highlights">
          <div className="auth-value-card hud-card">
            <HudCorners />
            <span className="value-icon value-icon-teal">🔐</span>
            <h3>Encrypted &amp; On-Chain</h3>
            <p>AES-256 encrypted records pinned to IPFS with verifiable smart-contract integrity.</p>
          </div>
          <div className="auth-value-card hud-card">
            <HudCorners />
            <span className="value-icon value-icon-blue">🤖</span>
            <h3>Instant AI Triage &amp; OCR</h3>
            <p>Upload PDFs or scans to auto-fill vitals and receive predictive emergency risk scoring.</p>
          </div>
          <div className="auth-value-card hud-card">
            <HudCorners />
            <span className="value-icon value-icon-crimson">🚨</span>
            <h3>Break-Glass Ready</h3>
            <p>Time-limited emergency access and instant SOS alerts backed by an immutable audit trail.</p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="App">
      <CareVaultIntro active={showIntro} onComplete={() => setShowIntro(false)} />
      <div
        className="cv-scroll-progress"
        style={{ transform: `scaleX(${scrollProgress})` }}
        aria-hidden="true"
      />

      <header className="app-navbar">
        <div className="navbar-inner">
          <button
            type="button"
            className="brand-group"
            onClick={() => setShowIntro(true)}
            title="Click to replay Care Vault HUD opening sequence"
          >
            <div className="brand-logo">
              <CareVaultCubeEmblem size={26} />
            </div>
            <div className="brand-text">
              <h1>Care Vault</h1>
              <span className="brand-subtitle">Every Second Counts. Your Records Are Ready.</span>
            </div>
          </button>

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
            <button
              type="button"
              className={`btn-sound-toggle ${soundEnabled ? "" : "muted"}`}
              onClick={toggleSound}
              title={soundEnabled ? "Mute UI click sounds" : "Enable UI click sounds"}
              aria-label={soundEnabled ? "Mute UI click sounds" : "Enable UI click sounds"}
            >
              {soundEnabled ? (
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                  <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                  <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
                </svg>
              ) : (
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                  <line x1="23" y1="9" x2="17" y2="15" />
                  <line x1="17" y1="9" x2="23" y2="15" />
                </svg>
              )}
            </button>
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
            sosGrant={sosGrant}
            onConsumeSos={() => setSosDispatchedFor(null)}
          />
        )}
        {activeTab === "admin" && <AdminDashboard />}
      </main>

      <EmergencyButton user={user} onEmergency={handleEmergencyTrigger} />

      <footer className="app-footer">
        <p>Care Vault — Every Second Counts. Your Records Are Ready. · Web3 Solidity · IPFS · Predictive AI</p>
      </footer>
    </div>
  );
}

export default App;
