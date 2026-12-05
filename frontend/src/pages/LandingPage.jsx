import { useState } from "react";
import {
  ShieldCheck,
  Eye,
  Mic,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ClipboardCheck,
  FileSearch,
  Lock,
} from "lucide-react";
import { BrandLogo } from "../components/BrandLogo";

export const LandingPage = ({ onGoToAuth, onGoToCandidate, onTestCodeSubmit }) => {
  const [testCodeInput, setTestCodeInput] = useState("");

  const handleCodeSubmit = (e) => {
    e.preventDefault();
    if (testCodeInput.trim()) {
      let clean = testCodeInput.trim().split("?")[0].split("#")[0];
      if (clean.includes("/")) {
        const parts = clean.split("/").filter(Boolean);
        clean = parts[parts.length - 1];
      }
      onTestCodeSubmit(clean.trim());
    }
  };

  return (
    <div>
      {/* Hero Section */}
      <section
        style={{
          background: "#ffffff",
          borderBottom: "1px solid var(--border-subtle)",
          padding: "64px 24px 72px",
        }}
      >
        <div style={{ maxWidth: "920px", margin: "0 auto", textAlign: "center" }}>
          <div
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "7px",
              padding: "5px 14px",
              borderRadius: "var(--radius-full)",
              background: "var(--brand-tint)",
              border: "1px solid var(--brand-border)",
              color: "var(--brand-primary)",
              fontSize: "0.8rem",
              fontWeight: 600,
              marginBottom: "22px",
            }}
          >
            <ShieldCheck size={15} />
            Context-Aware Multimodal AI Proctoring
          </div>

          <h1
            style={{
              fontSize: "clamp(2.1rem, 4.5vw, 3.35rem)",
              fontWeight: 800,
              lineHeight: 1.14,
              letterSpacing: "-0.03em",
              color: "var(--text-primary)",
              marginBottom: "18px",
            }}
          >
            Trusted Online Assessments with{" "}
            <span style={{ color: "var(--brand-primary)" }}>Explainable AI Proctoring</span>
          </h1>

          <p
            style={{
              maxWidth: "650px",
              margin: "0 auto 32px",
              fontSize: "1.0625rem",
              color: "var(--text-secondary)",
              lineHeight: 1.65,
            }}
          >
            IntelliScreen helps universities and hiring teams deliver secure technical exams using
            server-side computer vision, voice activity detection, and a transparent 3-strike audit trail.
          </p>

          {/* Primary Actions */}
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "center",
              gap: "12px",
              marginBottom: "28px",
            }}
          >
            <button
              type="button"
              onClick={onGoToAuth}
              className="btn-primary"
              style={{ padding: "12px 24px", fontSize: "0.95rem" }}
            >
              Educator / Admin Portal
              <ArrowRight size={17} />
            </button>

            <button
              type="button"
              onClick={onGoToCandidate}
              className="btn-secondary"
              style={{ padding: "12px 24px", fontSize: "0.95rem" }}
            >
              Candidate Portal
            </button>
          </div>

          {/* Direct Test Code Join Box */}
          <form
            onSubmit={handleCodeSubmit}
            style={{
              maxWidth: "480px",
              margin: "0 auto 28px",
              display: "flex",
              gap: "8px",
              background: "var(--bg-primary)",
              padding: "6px",
              borderRadius: "var(--radius-lg)",
              border: "1px solid var(--border-strong)",
              boxShadow: "var(--shadow-sm)",
            }}
          >
            <input
              type="text"
              aria-label="Test invitation code or link"
              placeholder="Have a test link code? (e.g. 191b853741e5)"
              value={testCodeInput}
              onChange={(e) => setTestCodeInput(e.target.value)}
              style={{
                flex: 1,
                minWidth: 0,
                background: "transparent",
                border: "none",
                padding: "9px 12px",
                color: "var(--text-primary)",
                fontSize: "0.9rem",
                outline: "none",
              }}
            />
            <button
              type="submit"
              className="btn-primary"
              style={{ padding: "9px 18px", fontSize: "0.875rem", whiteSpace: "nowrap" }}
            >
              Open Exam
            </button>
          </form>

          {/* Trust Highlights Strip */}
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              justifyContent: "center",
              gap: "12px 28px",
              fontSize: "0.84rem",
              color: "var(--text-muted)",
            }}
          >
            {[
              "Server-side AI verification",
              "Real-time gaze & audio monitoring",
              "Timestamped audit reports",
            ].map((item) => (
              <span key={item} style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                <CheckCircle2 size={15} color="var(--success)" />
                <span>{item}</span>
              </span>
            ))}
          </div>
        </div>
      </section>

      {/* Core Capabilities Section */}
      <section className="container-page" style={{ paddingBottom: "40px" }}>
        <div style={{ maxWidth: "620px", marginBottom: "28px" }}>
          <span className="badge badge-purple" style={{ marginBottom: "10px" }}>
            Platform Capabilities
          </span>
          <h2
            style={{
              fontSize: "1.65rem",
              fontWeight: 800,
              letterSpacing: "-0.02em",
              color: "var(--text-primary)",
            }}
          >
            Built for Fairness, Accuracy, and Auditability
          </h2>
          <p style={{ color: "var(--text-secondary)", marginTop: "6px", fontSize: "0.95rem" }}>
            Every detection runs server-side with temporal smoothing and cooldown suppression to
            minimize false positives.
          </p>
        </div>

        <div className="grid-3">
          <div className="surface-card" style={{ padding: "28px" }}>
            <div
              style={{
                width: "42px",
                height: "42px",
                borderRadius: "10px",
                background: "var(--brand-tint)",
                border: "1px solid var(--brand-border)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                marginBottom: "18px",
              }}
            >
              <Eye size={20} color="var(--brand-primary)" />
            </div>
            <h3 style={{ fontSize: "1.08rem", fontWeight: 700, marginBottom: "8px", color: "var(--text-primary)" }}>
              Vision Anomaly Perception
            </h3>
            <p style={{ color: "var(--text-secondary)", fontSize: "0.9rem", lineHeight: 1.6 }}>
              Server-side AI runs continuous face verification, calibrated gaze tracking, head pose
              deviation checks, and prohibited object or multi-person detection.
            </p>
          </div>

          <div className="surface-card" style={{ padding: "28px" }}>
            <div
              style={{
                width: "42px",
                height: "42px",
                borderRadius: "10px",
                background: "var(--brand-tint)",
                border: "1px solid var(--brand-border)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                marginBottom: "18px",
              }}
            >
              <Mic size={20} color="var(--brand-primary)" />
            </div>
            <h3 style={{ fontSize: "1.08rem", fontWeight: 700, marginBottom: "8px", color: "var(--text-primary)" }}>
              Voice Activity & Audio AI
            </h3>
            <p style={{ color: "var(--text-secondary)", fontSize: "0.9rem", lineHeight: 1.6 }}>
              Independent audio slices are inspected for speech activity, whispers, secondary
              speakers, and sustained background disturbances during the test.
            </p>
          </div>

          <div className="surface-card" style={{ padding: "28px" }}>
            <div
              style={{
                width: "42px",
                height: "42px",
                borderRadius: "10px",
                background: "var(--warning-bg)",
                border: "1px solid var(--warning-border)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                marginBottom: "18px",
              }}
            >
              <AlertTriangle size={20} color="var(--warning)" />
            </div>
            <h3 style={{ fontSize: "1.08rem", fontWeight: 700, marginBottom: "8px", color: "var(--text-primary)" }}>
              Server-Side 3-Strike Rule
            </h3>
            <p style={{ color: "var(--text-secondary)", fontSize: "0.9rem", lineHeight: 1.6 }}>
              Strikes 1 and 2 deliver clear interactive warnings so candidates can self-correct.
              Strike 3 locks the session immediately and logs the full evidence record.
            </p>
          </div>
        </div>
      </section>

      {/* How It Works Section */}
      <section className="container-page" style={{ paddingTop: "12px", paddingBottom: "72px" }}>
        <div
          className="surface-card"
          style={{ padding: "32px", background: "#ffffff" }}
        >
          <div style={{ marginBottom: "24px" }}>
            <span className="badge badge-neutral" style={{ marginBottom: "10px" }}>
              Workflow
            </span>
            <h2
              style={{
                fontSize: "1.45rem",
                fontWeight: 800,
                letterSpacing: "-0.02em",
                color: "var(--text-primary)",
              }}
            >
              How IntelliScreen Works
            </h2>
          </div>

          <div className="grid-3">
            {[
              {
                step: "01",
                icon: <ClipboardCheck size={18} color="var(--brand-primary)" />,
                title: "Create & Share Assessment",
                desc: "Educators configure timed MCQ exams, set attempt limits, and distribute a unique join code or direct invitation URL.",
              },
              {
                step: "02",
                icon: <Lock size={18} color="var(--brand-primary)" />,
                title: "Identity & Gaze Check-In",
                desc: "Candidates verify camera and microphone access, capture a validated face baseline photo, and calibrate screen gaze.",
              },
              {
                step: "03",
                icon: <FileSearch size={18} color="var(--brand-primary)" />,
                title: "Proctored Exam & Audit",
                desc: "Responses auto-save in a distraction-free workspace while educators inspect scores, strikes, and suppressed logs afterward.",
              },
            ].map((item) => (
              <div
                key={item.step}
                style={{
                  padding: "20px",
                  borderRadius: "var(--radius-md)",
                  background: "var(--bg-primary)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    marginBottom: "12px",
                  }}
                >
                  <span
                    style={{
                      fontFamily: "var(--font-mono)",
                      fontSize: "0.75rem",
                      fontWeight: 700,
                      color: "var(--brand-primary)",
                      background: "var(--brand-tint)",
                      padding: "3px 8px",
                      borderRadius: "var(--radius-sm)",
                    }}
                  >
                    STEP {item.step}
                  </span>
                  {item.icon}
                </div>
                <h3 style={{ fontSize: "1rem", fontWeight: 700, color: "var(--text-primary)", marginBottom: "6px" }}>
                  {item.title}
                </h3>
                <p style={{ fontSize: "0.875rem", color: "var(--text-secondary)", lineHeight: 1.55 }}>
                  {item.desc}
                </p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Footer */}
      <footer
        style={{
          background: "#ffffff",
          borderTop: "1px solid var(--border-subtle)",
          padding: "24px",
        }}
      >
        <div
          style={{
            maxWidth: "1180px",
            margin: "0 auto",
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "12px",
            fontSize: "0.83rem",
            color: "var(--text-muted)",
          }}
        >
          <div style={{ display: "inline-flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
            <BrandLogo size="sm" />
            <span>— Explainable AI-Proctored Assessment Platform</span>
          </div>
          <div style={{ display: "flex", gap: "18px" }}>
            <button
              type="button"
              onClick={onGoToAuth}
              style={{ color: "var(--text-secondary)", fontWeight: 500 }}
            >
              Educator Portal
            </button>
            <button
              type="button"
              onClick={onGoToCandidate}
              style={{ color: "var(--text-secondary)", fontWeight: 500 }}
            >
              Candidate Portal
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
};
