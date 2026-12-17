import React, { useEffect, useState, useCallback } from "react";

export function CareVaultCubeEmblem({ size = 34, animated = false }) {
  return (
    <svg
      className={animated ? "cv-intro-emblem" : "cv-nav-emblem"}
      width={size}
      height={size}
      viewBox="0 0 160 160"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <defs>
        <radialGradient id="cvHaloGrad" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#8B5CF6" stopOpacity="0.46" />
          <stop offset="50%" stopColor="#4C1D95" stopOpacity="0.18" />
          <stop offset="100%" stopColor="#0B0914" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="cvCubeFill" x1="40" y1="36" x2="120" y2="124" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#A78BFA" stopOpacity="0.45" />
          <stop offset="100%" stopColor="#4C1D95" stopOpacity="0.22" />
        </linearGradient>
      </defs>

      {animated && (
        <>
          <circle cx="80" cy="80" r="74" fill="url(#cvHaloGrad)" />
          <g className="cv-spin-slow">
            <circle cx="80" cy="80" r="68" stroke="#E0E7FF" strokeOpacity="0.22" strokeWidth="1" />
            <line x1="80" y1="5" x2="80" y2="14" stroke="#F6C444" strokeOpacity="0.65" strokeWidth="1.3" />
            <line x1="80" y1="146" x2="80" y2="155" stroke="#F6C444" strokeOpacity="0.65" strokeWidth="1.3" />
            <line x1="5" y1="80" x2="14" y2="80" stroke="#F6C444" strokeOpacity="0.65" strokeWidth="1.3" />
            <line x1="146" y1="80" x2="155" y2="80" stroke="#F6C444" strokeOpacity="0.65" strokeWidth="1.3" />
          </g>
          <g className="cv-spin-slow-reverse">
            <circle cx="80" cy="80" r="52" stroke="#A78BFA" strokeOpacity="0.34" strokeWidth="1" strokeDasharray="5 7" />
          </g>
        </>
      )}

      {/* Isometric Care Vault Cube + Gold Center Core (Matching Portfolio Poster) */}
      <polygon
        points="80,38 116,59 116,101 80,122 44,101 44,59"
        fill="url(#cvCubeFill)"
        stroke="#E9E4FF"
        strokeWidth={animated ? "2.4" : "5.5"}
        strokeLinejoin="round"
      />
      <polyline
        points="44,59 80,80 116,59"
        fill="none"
        stroke="#C4B5FD"
        strokeWidth={animated ? "1.9" : "4.2"}
        strokeLinejoin="round"
      />
      <line
        x1="80"
        y1="80"
        x2="80"
        y2="122"
        stroke="#C4B5FD"
        strokeWidth={animated ? "1.9" : "4.2"}
      />
      <circle cx="80" cy="80" r={animated ? "6.2" : "10"} fill="#F6C444" />
      {animated && <circle cx="80" cy="80" r="11.5" stroke="#F6C444" strokeOpacity="0.45" strokeWidth="1.2" />}
    </svg>
  );
}

export default function CareVaultIntro({ active, onComplete }) {
  const [exiting, setExiting] = useState(false);

  const dismiss = useCallback(() => {
    setExiting(true);
    setTimeout(() => {
      setExiting(false);
      if (onComplete) onComplete();
    }, 460);
  }, [onComplete]);

  useEffect(() => {
    if (!active) return undefined;
    setExiting(false);

    const autoTimer = setTimeout(dismiss, 2250);
    const onKey = (e) => {
      if (e.key === "Escape" || e.key === "Enter" || e.key === " ") dismiss();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      clearTimeout(autoTimer);
      window.removeEventListener("keydown", onKey);
    };
  }, [active, dismiss]);

  if (!active) return null;

  return (
    <div
      className={`cv-intro is-playing ${exiting ? "is-exiting" : ""}`}
      role="presentation"
      aria-label="Care Vault Opening Sequence — Click anywhere to skip"
      onClick={dismiss}
    >
      <div className="cv-intro-backdrop" aria-hidden="true" />
      <div className="cv-intro-scan-beam" aria-hidden="true" />

      {/* Sweeping Bezier Network Curves + Gold Orbital Ring & Nodes */}
      <svg
        className="cv-intro-waves"
        viewBox="0 0 1600 900"
        preserveAspectRatio="none"
        fill="none"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id="cvWaveViolet" x1="0%" y1="50%" x2="100%" y2="50%">
            <stop offset="0%" stopColor="#A78BFA" stopOpacity="0.06" />
            <stop offset="30%" stopColor="#C4B5FD" stopOpacity="0.42" />
            <stop offset="50%" stopColor="#E9E4FF" stopOpacity="0.62" />
            <stop offset="70%" stopColor="#C4B5FD" stopOpacity="0.42" />
            <stop offset="100%" stopColor="#A78BFA" stopOpacity="0.06" />
          </linearGradient>
          <linearGradient id="cvWaveGold" x1="0%" y1="50%" x2="100%" y2="50%">
            <stop offset="0%" stopColor="#F6C444" stopOpacity="0.05" />
            <stop offset="38%" stopColor="#C4B5FD" stopOpacity="0.32" />
            <stop offset="50%" stopColor="#F6C444" stopOpacity="0.54" />
            <stop offset="62%" stopColor="#C4B5FD" stopOpacity="0.32" />
            <stop offset="100%" stopColor="#F6C444" stopOpacity="0.05" />
          </linearGradient>
        </defs>

        <line x1="0" y1="430" x2="1600" y2="430" stroke="#2B2450" strokeOpacity="0.65" strokeWidth="1" />
        <line x1="800" y1="0" x2="800" y2="900" stroke="#2B2450" strokeOpacity="0.65" strokeWidth="1" />

        <path
          d="M-40 190 C340 190, 540 398, 800 430 C1060 462, 1260 190, 1640 190"
          stroke="url(#cvWaveViolet)"
          strokeWidth="1.5"
          className="cv-intro-wave"
          style={{ "--wave-delay": "0ms" }}
        />
        <path
          d="M-40 670 C340 670, 540 462, 800 430 C1060 398, 1260 670, 1640 670"
          stroke="url(#cvWaveGold)"
          strokeWidth="1.35"
          className="cv-intro-wave"
          style={{ "--wave-delay": "140ms" }}
        />

        {/* Signature Right Gold Orbital Target Node from Portfolio Poster */}
        <g className="cv-intro-node" style={{ "--node-delay": "300ms" }}>
          <circle cx="1220" cy="365" r="44" stroke="#F6C444" strokeOpacity="0.72" strokeWidth="1.4" />
          <circle cx="1220" cy="365" r="4" fill="#F6C444" />
        </g>

        <circle cx="320" cy="240" r="3.4" fill="#E9E4FF" className="cv-intro-node" style={{ "--node-delay": "220ms" }} />
        <circle cx="395" cy="590" r="2.8" fill="#E9E4FF" fillOpacity="0.88" className="cv-intro-node" style={{ "--node-delay": "340ms" }} />
        <circle cx="1208" cy="248" r="3.2" fill="#F6C444" className="cv-intro-node" style={{ "--node-delay": "280ms" }} />
        <circle cx="1150" cy="600" r="3.0" fill="#E9E4FF" fillOpacity="0.88" className="cv-intro-node" style={{ "--node-delay": "400ms" }} />
      </svg>

      {/* Expanding Concentric Ripples */}
      <div className="cv-intro-ripples" aria-hidden="true">
        <div className="cv-intro-ripple cv-intro-ripple--violet" style={{ "--ripple-delay": "160ms" }} />
        <div className="cv-intro-ripple cv-intro-ripple--gold" style={{ "--ripple-delay": "460ms" }} />
      </div>

      {/* Viewport-Edge Gold Viewfinder Brackets */}
      <div className="cv-intro-bracket cv-intro-bracket--tl" aria-hidden="true" />
      <div className="cv-intro-bracket cv-intro-bracket--tr" aria-hidden="true" />
      <div className="cv-intro-bracket cv-intro-bracket--bl" aria-hidden="true" />
      <div className="cv-intro-bracket cv-intro-bracket--br" aria-hidden="true" />

      {/* Top HUD Telemetry */}
      <div className="cv-intro-hud cv-intro-hud--top" aria-hidden="true">
        <span>SYS // CARE VAULT</span>
        <span className="cv-intro-hud-desktop">SOLIDITY &bull; IPFS &bull; AES-256 &bull; AI TRIAGE</span>
      </div>

      {/* Centerpiece Brand Reveal */}
      <div className="cv-intro-center">
        <p className="cv-intro-eyebrow cv-intro-text" style={{ "--text-delay": "120ms", "--target-tracking": "0.42em" }}>
          PATIENT-OWNED HEALTH RECORDS
        </p>

        <div className="cv-intro-emblem-wrap">
          <CareVaultCubeEmblem size={172} animated />
        </div>

        <h1 className="cv-intro-wordmark cv-intro-text" style={{ "--text-delay": "320ms", "--target-tracking": "-0.025em" }}>
          Care Vault
        </h1>
        <p className="cv-intro-sub cv-intro-text" style={{ "--text-delay": "440ms", "--target-tracking": "0.36em" }}>
          WEB3 / SOLIDITY &amp; IPFS
        </p>
      </div>

      {/* Bottom HUD Bar */}
      <div className="cv-intro-hud cv-intro-hud--bottom" aria-hidden="true">
        <span>Every Second Counts. Your Records Are Ready.</span>
        <span className="cv-intro-skip-hint">Click anywhere to enter →</span>
      </div>

      <div className="cv-intro-progress-track" aria-hidden="true">
        <div className="cv-intro-progress-fill" />
      </div>
    </div>
  );
}
