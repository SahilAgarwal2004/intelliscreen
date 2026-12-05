import { CheckCircle2, ArrowRight } from "lucide-react";
import { BrandLogo } from "../components/BrandLogo";

export const ExamSubmitted = ({ result, onHome }) => {
  const { score = 0, totalMarks = 0, percentage = 0 } = result || {};

  return (
    <div
      style={{
        maxWidth: "520px",
        margin: "64px auto",
        padding: "0 20px",
      }}
    >
      <div className="surface-card" style={{ padding: "36px 30px", textAlign: "center", boxShadow: "var(--shadow-md)" }}>
        {/* Success Icon */}
        <div
          style={{
            width: "64px",
            height: "64px",
            borderRadius: "50%",
            background: "var(--success-bg)",
            border: "1px solid var(--success-border)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            margin: "0 auto 18px",
          }}
        >
          <CheckCircle2 size={32} color="var(--success)" />
        </div>

        <span className="badge badge-success" style={{ fontSize: "0.76rem", padding: "4px 12px" }}>
          EXAMINATION COMPLETED
        </span>

        <h1
          style={{
            fontSize: "1.65rem",
            fontWeight: 800,
            marginTop: "14px",
            color: "var(--text-primary)",
            letterSpacing: "-0.02em",
          }}
        >
          Assessment Submitted Successfully
        </h1>

        <p
          style={{
            color: "var(--text-secondary)",
            fontSize: "0.92rem",
            marginTop: "8px",
            lineHeight: 1.55,
          }}
        >
          Your responses and proctoring telemetry have been securely submitted to the educator for
          final review.
        </p>

        {/* Scorecard Box */}
        <div
          className="surface-card-muted"
          style={{
            padding: "22px",
            margin: "24px 0",
            display: "flex",
            justifyContent: "space-around",
            alignItems: "center",
            gap: "12px",
          }}
        >
          <div>
            <div style={{ fontSize: "0.74rem", color: "var(--text-muted)", fontWeight: 700, letterSpacing: "0.04em" }}>
              SCORE OBTAINED
            </div>
            <div style={{ fontSize: "2rem", fontWeight: 800, color: "var(--success-text)", marginTop: "4px" }}>
              {score}{" "}
              <span style={{ fontSize: "0.95rem", color: "var(--text-muted)", fontWeight: 600 }}>
                / {totalMarks}
              </span>
            </div>
          </div>

          <div style={{ width: "1px", height: "42px", background: "var(--border-subtle)" }} />

          <div>
            <div style={{ fontSize: "0.74rem", color: "var(--text-muted)", fontWeight: 700, letterSpacing: "0.04em" }}>
              PERCENTAGE
            </div>
            <div
              style={{
                fontSize: "2rem",
                fontWeight: 800,
                color: percentage >= 60 ? "var(--success-text)" : "var(--warning-text)",
                marginTop: "4px",
              }}
            >
              {percentage}%
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={onHome}
          className="btn-primary"
          style={{ width: "100%", padding: "12px 16px", fontSize: "0.95rem" }}
        >
          Return to Home Portal
          <ArrowRight size={17} />
        </button>

        <div
          style={{
            marginTop: "20px",
            paddingTop: "16px",
            borderTop: "1px solid var(--border-subtle)",
            display: "flex",
            justifyContent: "center",
          }}
        >
          <BrandLogo size="sm" variant="plain" />
        </div>
      </div>
    </div>
  );
};
