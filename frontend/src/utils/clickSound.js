// frontend/src/utils/clickSound.js
// Tactile Web Audio synthesizer matching SearchLens / PixelTrace / Portfolio UI

class ClickSoundEngine {
  constructor() {
    this.ctx = null;
    try {
      this.enabled = localStorage.getItem("cv_sound") !== "off";
    } catch {
      this.enabled = true;
    }
  }

  _ensureContext() {
    if (typeof window === "undefined") return;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) this.ctx = new AudioCtx();
    }
    if (this.ctx && this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
  }

  play(variant = "soft") {
    if (!this.enabled) return;
    try {
      this._ensureContext();
      if (!this.ctx) return;

      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      const filter = this.ctx.createBiquadFilter();

      filter.type = "bandpass";
      filter.Q.setValueAtTime(1.8, now);

      if (variant === "primary") {
        osc.type = "triangle";
        osc.frequency.setValueAtTime(760, now);
        osc.frequency.exponentialRampToValueAtTime(240, now + 0.038);
        filter.frequency.setValueAtTime(1400, now);
        gain.gain.setValueAtTime(0.075, now);
        gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.042);
      } else if (variant === "toggle") {
        osc.type = "sine";
        osc.frequency.setValueAtTime(920, now);
        osc.frequency.exponentialRampToValueAtTime(420, now + 0.032);
        filter.frequency.setValueAtTime(1700, now);
        gain.gain.setValueAtTime(0.06, now);
        gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.035);
      } else {
        osc.type = "triangle";
        osc.frequency.setValueAtTime(800, now);
        osc.frequency.exponentialRampToValueAtTime(250, now + 0.025);
        filter.frequency.setValueAtTime(1450, now);
        gain.gain.setValueAtTime(0.05, now);
        gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.028);
      }

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + 0.048);
    } catch {
      // Ignore Web Audio errors in headless/test environments
    }
  }

  setEnabled(val) {
    this.enabled = Boolean(val);
    try {
      localStorage.setItem("cv_sound", this.enabled ? "on" : "off");
    } catch {
      // ignore storage errors
    }
  }
}

export const clickAudio = new ClickSoundEngine();
