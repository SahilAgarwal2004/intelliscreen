import { Lock } from "lucide-react";

export const TerminationModal = ({ reason, onExit }) => {
  return (
    <div
      className="modal-backdrop"
      style={{ zIndex: 1000 }}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="termination-title"
    >
      <div
        className="modal-panel"
        style={{
          maxWidth: "520px",
          padding: "36px 32px",
          borderTop: "4px solid var(--danger)",
          textAlign: "center",
        }}
      >
        {/* Lock Icon */}
        <div
          style={{
            width: "64px",
            height: "64px",
            borderRadius: "50%",
            background: "var(--danger-bg)",
            border: "1px solid var(--danger-border)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            margin: "0 auto 18px",
          }}
        >
          <Lock size={30} color="var(--danger)" />
        </div>

        <span className="badge badge-danger" style={{ fontSize: "0.78rem", padding: "5px 14px" }}>
          EXAM SESSION TERMINATED — 3/3 STRIKES
        </span>

        <h2
          id="termination-title"
          style={{
            fontSize: "1.65rem",
            fontWeight: 800,
            marginTop: "14px",
            color: "var(--text-primary)",
          }}
        >
          Assessment Session Locked
        </h2>

        <div
          style={{
            background: "var(--danger-bg)",
            border: "1px solid var(--danger-border)",
            borderRadius: "var(--radius-md)",
            padding: "16px",
            margin: "20px 0",
            textAlign: "left",
          }}
        >
          <div
            style={{
              fontSize: "0.75rem",
              color: "var(--danger-text)",
              fontWeight: 700,
              marginBottom: "4px",
              letterSpacing: "0.03em",
            }}
          >
            TERMINATION REASON:
          </div>
          <p style={{ color: "var(--text-primary)", fontSize: "0.95rem", fontWeight: 500, lineHeight: 1.5 }}>
            {reason ||
              "Your assessment has been automatically terminated due to exceeding the maximum allowed proctoring violations (3 strikes)."}
          </p>
        </div>

        <p style={{ fontSize: "0.875rem", color: "var(--text-secondary)", marginBottom: "26px", lineHeight: 1.55 }}>
          An audit report containing timestamps, anomaly logs, and sensor activity has been recorded
          for review by the examination administrator.
        </p>

        <button
          type="button"
          onClick={onExit}
          className="btn-danger"
          style={{
            width: "100%",
            padding: "12px 16px",
            fontSize: "0.95rem",
            fontWeight: 700,
          }}
        >
          Exit Assessment Portal
        </button>
      </div>
    </div>
  );
};
