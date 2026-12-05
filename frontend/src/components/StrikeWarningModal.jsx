import { useState, useEffect } from "react";
import { ShieldAlert } from "lucide-react";

export const StrikeWarningModal = ({ warning, onAcknowledge }) => {
  const [countdown, setCountdown] = useState(5);

  // Play warning chime on popup
  useEffect(() => {
    try {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (AudioContextClass) {
        const audioCtx = new AudioContextClass();
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = "sawtooth";
        osc.frequency.setValueAtTime(440, audioCtx.currentTime);
        osc.frequency.exponentialRampToValueAtTime(880, audioCtx.currentTime + 0.35);
        gain.gain.setValueAtTime(0.2, audioCtx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.01, audioCtx.currentTime + 0.35);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start();
        osc.stop(audioCtx.currentTime + 0.35);
      }
    } catch {
      /* ignore audio context restrictions */
    }
  }, []);

  useEffect(() => {
    if (countdown > 0) {
      const timer = setTimeout(() => setCountdown(countdown - 1), 1000);
      return () => clearTimeout(timer);
    }
  }, [countdown]);

  if (!warning) return null;

  return (
    <div
      className="modal-backdrop"
      style={{ zIndex: 999 }}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="strike-warning-title"
    >
      <div
        className="modal-panel"
        style={{
          maxWidth: "500px",
          padding: "32px",
          borderTop: "4px solid var(--warning)",
          textAlign: "center",
        }}
      >
        {/* Warning Icon */}
        <div
          style={{
            width: "56px",
            height: "56px",
            borderRadius: "50%",
            background: "var(--warning-bg)",
            border: "1px solid var(--warning-border)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            margin: "0 auto 16px",
          }}
        >
          <ShieldAlert size={28} color="var(--warning)" />
        </div>

        <span className="badge badge-warning" style={{ fontSize: "0.78rem", padding: "5px 12px" }}>
          PROCTORING WARNING — STRIKE {warning.strike} OF 3
        </span>

        <h2
          id="strike-warning-title"
          style={{
            fontSize: "1.45rem",
            fontWeight: 800,
            marginTop: "14px",
            color: "var(--text-primary)",
          }}
        >
          Suspicious Activity Flagged
        </h2>

        <div
          style={{
            background: "var(--warning-bg)",
            border: "1px solid var(--warning-border)",
            borderRadius: "var(--radius-md)",
            padding: "14px 16px",
            margin: "18px 0",
            textAlign: "left",
          }}
        >
          <div
            style={{
              fontSize: "0.75rem",
              color: "var(--warning-text)",
              fontWeight: 700,
              marginBottom: "4px",
              letterSpacing: "0.03em",
            }}
          >
            VIOLATION DETAILS:
          </div>
          <p style={{ color: "var(--text-primary)", fontSize: "0.93rem", lineHeight: 1.5 }}>
            {warning.message || "An irregularity in webcam view or gaze was detected."}
          </p>
          <div style={{ fontSize: "0.78rem", color: "var(--text-secondary)", marginTop: "8px" }}>
            Violation Code:{" "}
            <code
              style={{
                color: "var(--brand-primary)",
                fontFamily: "var(--font-mono)",
                background: "#ffffff",
                padding: "2px 6px",
                borderRadius: "4px",
                border: "1px solid var(--border-subtle)",
              }}
            >
              {warning.anomalyType}
            </code>
          </div>
        </div>

        <p style={{ fontSize: "0.875rem", color: "var(--text-secondary)", marginBottom: "22px", lineHeight: 1.55 }}>
          Please keep your eyes focused on the screen and ensure only you are present in the frame.
          <strong style={{ display: "block", color: "var(--danger-text)", marginTop: "6px" }}>
            Receiving 3 strikes will permanently lock and terminate your test attempt.
          </strong>
        </p>

        <button
          type="button"
          onClick={onAcknowledge}
          disabled={countdown > 0}
          className={countdown > 0 ? "btn-secondary" : "btn-primary"}
          style={{
            width: "100%",
            padding: "12px 16px",
            fontSize: "0.95rem",
            fontWeight: 700,
            background: countdown > 0 ? "var(--bg-secondary)" : "var(--warning)",
            borderColor: countdown > 0 ? "var(--border-subtle)" : "var(--warning)",
            color: countdown > 0 ? "var(--text-muted)" : "#ffffff",
          }}
        >
          {countdown > 0
            ? `Please read warning (${countdown}s)...`
            : "I Understand & Resume Assessment"}
        </button>
      </div>
    </div>
  );
};
