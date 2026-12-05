import { useState, useEffect } from "react";
import { ArrowLeft, ShieldAlert, CheckCircle, Copy, Link2, Check, FileCheck2 } from "lucide-react";
import { dashboardApi } from "../api/client";
import { buildTestInviteUrl, copyTextToClipboard } from "../utils/testLink";

const EVENT_TYPE_LABELS = {
  prohibited_object: "Prohibited Object",
  identity_mismatch: "Identity Mismatch",
  suspicious_keywords: "Suspicious Keywords",
  whisper_detected: "Whisper Detected",
  speaking_detected: "Speaking Detected",
  excessive_noise: "Excessive Noise",
  head_pose_deviation: "Head Pose Deviation",
  gaze_deviation: "Gaze Deviation",
  tab_switch: "Tab Switch",
  fullscreen_exit: "Fullscreen Exit",
  camera_interruption: "Camera Interruption",
  microphone_interruption: "Microphone Interruption",
  audio_detected: "Audio Detected",
  multiple_faces: "Multiple Faces",
  no_face_detected: "No Face Detected",
  other: "Legacy / Unclassified Event",
};

const formatEventType = (type) =>
  (EVENT_TYPE_LABELS[type] || String(type || "unknown").replace(/_/g, " ")).toUpperCase();

export const TestAnalytics = ({ test, onBack }) => {
  const [attempts, setAttempts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selectedAttemptId, setSelectedAttemptId] = useState(null);
  const [attemptDetails, setAttemptDetails] = useState(null);
  const [proctoringAudit, setProctoringAudit] = useState(null);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [activeTab, setActiveTab] = useState("questions"); // "questions" | "audit"
  const [copiedType, setCopiedType] = useState(null); // "code" | "link" | null

  useEffect(() => {
    const fetchAttempts = async () => {
      try {
        setLoading(true);
        const res = await dashboardApi.getTestAttempts(test._id);
        if (res.success) {
          setAttempts(res.data.attempts || []);
        }
      } catch (err) {
        console.error("Failed to load attempts:", err);
      } finally {
        setLoading(false);
      }
    };
    fetchAttempts();
  }, [test._id]);

  const handleSelectAttempt = async (attemptId) => {
    setSelectedAttemptId(attemptId);
    setDetailsLoading(true);
    try {
      const [detailRes, auditRes] = await Promise.all([
        dashboardApi.getAttemptDetails(attemptId),
        dashboardApi.getProctoringAudit(attemptId),
      ]);

      if (detailRes.success) setAttemptDetails(detailRes.data);
      if (auditRes.success) setProctoringAudit(auditRes.data);
    } catch (err) {
      console.error("Failed to load attempt details:", err);
    } finally {
      setDetailsLoading(false);
    }
  };

  const terminatedCount = attempts.filter((a) => a.status === "terminated").length;
  const submittedCount = attempts.filter((a) => a.status === "submitted").length;

  return (
    <div className="container-page">
      {/* Back Button */}
      <button
        type="button"
        onClick={onBack}
        className="btn-ghost"
        style={{ paddingLeft: "6px", marginBottom: "14px" }}
      >
        <ArrowLeft size={16} />
        Back to Assessments List
      </button>

      {/* Header Card */}
      <div
        className="surface-card"
        style={{
          padding: "24px",
          marginBottom: "24px",
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "20px",
        }}
      >
        <div>
          <span className="badge badge-indigo" style={{ marginBottom: "8px" }}>
            EXAM AUDIT REPORT
          </span>
          <h1
            style={{
              fontSize: "1.65rem",
              fontWeight: 800,
              color: "var(--text-primary)",
              letterSpacing: "-0.02em",
            }}
          >
            {test.title}
          </h1>
          <p style={{ color: "var(--text-secondary)", fontSize: "0.88rem", marginTop: "4px" }}>
            Code:{" "}
            <code
              style={{
                color: "var(--brand-primary)",
                fontFamily: "var(--font-mono)",
                background: "var(--brand-tint)",
                padding: "2px 6px",
                borderRadius: "4px",
                fontWeight: 600,
              }}
            >
              {test.shareableLink}
            </code>{" "}
            • Duration: {test.duration} min
          </p>

          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px", marginTop: "12px" }}>
            <button
              type="button"
              onClick={async () => {
                await copyTextToClipboard(test.shareableLink);
                setCopiedType("code");
                setTimeout(() => setCopiedType(null), 2000);
              }}
              className="btn-secondary"
              style={{ padding: "6px 11px", fontSize: "0.78rem" }}
            >
              {copiedType === "code" ? <Check size={13} /> : <Copy size={13} />}
              {copiedType === "code" ? "Code copied" : "Copy Code"}
            </button>

            <button
              type="button"
              onClick={async () => {
                await copyTextToClipboard(buildTestInviteUrl(test.shareableLink));
                setCopiedType("link");
                setTimeout(() => setCopiedType(null), 2000);
              }}
              className="btn-secondary"
              style={{ padding: "6px 11px", fontSize: "0.78rem" }}
            >
              {copiedType === "link" ? <Check size={13} /> : <Link2 size={13} />}
              {copiedType === "link" ? "Link copied" : "Copy Link"}
            </button>
          </div>
        </div>

        {/* Summary KPI Pills */}
        <div style={{ display: "flex", flexWrap: "wrap", gap: "12px" }}>
          <div
            className="surface-card-muted"
            style={{ padding: "12px 18px", minWidth: "105px", textAlign: "center" }}
          >
            <div style={{ fontSize: "0.72rem", color: "var(--text-muted)", fontWeight: 700 }}>
              CANDIDATES
            </div>
            <div style={{ fontSize: "1.4rem", fontWeight: 800, color: "var(--text-primary)", marginTop: "2px" }}>
              {attempts.length}
            </div>
          </div>

          <div
            className="surface-card-muted"
            style={{ padding: "12px 18px", minWidth: "105px", textAlign: "center" }}
          >
            <div style={{ fontSize: "0.72rem", color: "var(--text-muted)", fontWeight: 700 }}>
              SUBMITTED
            </div>
            <div style={{ fontSize: "1.4rem", fontWeight: 800, color: "var(--success-text)", marginTop: "2px" }}>
              {submittedCount}
            </div>
          </div>

          <div
            className="surface-card-muted"
            style={{ padding: "12px 18px", minWidth: "105px", textAlign: "center" }}
          >
            <div style={{ fontSize: "0.72rem", color: "var(--text-muted)", fontWeight: 700 }}>
              TERMINATED
            </div>
            <div style={{ fontSize: "1.4rem", fontWeight: 800, color: "var(--danger-text)", marginTop: "2px" }}>
              {terminatedCount}
            </div>
          </div>
        </div>
      </div>

      {/* Main Split: Submissions List (Left) & Inspector (Right) */}
      <div className={selectedAttemptId ? "analytics-layout" : "analytics-layout-single"}>
        {/* Submissions List */}
        <div className="surface-card" style={{ padding: "20px" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "14px" }}>
            <h2 style={{ fontSize: "1.05rem", fontWeight: 700, color: "var(--text-primary)" }}>
              Submissions ({attempts.length})
            </h2>
            {attempts.length > 0 && !selectedAttemptId && (
              <span style={{ fontSize: "0.78rem", color: "var(--text-muted)" }}>
                Select a candidate to inspect details
              </span>
            )}
          </div>

          {loading ? (
            <div style={{ padding: "36px", textAlign: "center", color: "var(--text-muted)" }}>
              Loading candidate submissions…
            </div>
          ) : attempts.length === 0 ? (
            <div style={{ padding: "40px 20px", textAlign: "center", color: "var(--text-muted)" }}>
              No candidates have taken this assessment yet.
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
              {attempts.map((att) => {
                const isSelected = selectedAttemptId === att._id;
                return (
                  <button
                    key={att._id}
                    type="button"
                    onClick={() => handleSelectAttempt(att._id)}
                    style={{
                      width: "100%",
                      textAlign: "left",
                      padding: "14px 16px",
                      background: isSelected ? "var(--brand-tint)" : "var(--bg-primary)",
                      border: `1px solid ${isSelected ? "var(--brand-primary)" : "var(--border-subtle)"}`,
                      borderRadius: "var(--radius-md)",
                      transition: "all var(--transition-fast)",
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "10px" }}>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ fontWeight: 700, fontSize: "0.95rem", color: "var(--text-primary)", overflowWrap: "anywhere" }}>
                          {att.candidateId?.name || "Unknown Candidate"}
                        </div>
                        <div style={{ fontSize: "0.8rem", color: "var(--text-secondary)", marginTop: "2px", overflowWrap: "anywhere" }}>
                          {att.candidateId?.email}
                        </div>
                      </div>

                      <div style={{ textAlign: "right", flexShrink: 0 }}>
                        <div
                          style={{
                            fontSize: "0.95rem",
                            fontWeight: 800,
                            color: att.percentage >= 60 ? "var(--success-text)" : "var(--warning-text)",
                          }}
                        >
                          {att.score} / {att.totalMarks} ({att.percentage}%)
                        </div>
                        <span
                          className={`badge ${
                            att.status === "submitted"
                              ? "badge-success"
                              : att.status === "terminated"
                              ? "badge-danger"
                              : "badge-warning"
                          }`}
                          style={{ fontSize: "0.65rem", marginTop: "4px" }}
                        >
                          {att.status}
                        </span>
                      </div>
                    </div>

                    <div
                      style={{
                        display: "flex",
                        gap: "10px",
                        marginTop: "10px",
                        paddingTop: "8px",
                        borderTop: "1px solid var(--border-subtle)",
                        fontSize: "0.76rem",
                        color: "var(--text-muted)",
                        flexWrap: "wrap",
                      }}
                    >
                      <span>
                        Strikes:{" "}
                        <strong style={{ color: att.strikes > 0 ? "var(--danger-text)" : "var(--success-text)" }}>
                          {att.strikes}/3
                        </strong>
                      </span>
                      <span>•</span>
                      <span>Logged Events: {att.anomalyCount || 0}</span>
                      {(att.rawAnomalyDetections || 0) > (att.anomalyCount || 0) && (
                        <>
                          <span>•</span>
                          <span>Raw Detections: {att.rawAnomalyDetections}</span>
                        </>
                      )}
                      <span>•</span>
                      <span>{new Date(att.startedAt).toLocaleTimeString()}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Detailed Inspector Panel */}
        {selectedAttemptId && (
          <div className="surface-card" style={{ padding: "24px" }}>
            {detailsLoading ? (
              <div style={{ padding: "48px", textAlign: "center", color: "var(--text-muted)" }}>
                Loading assessment and AI audit details…
              </div>
            ) : attemptDetails ? (
              <div>
                {/* Inspector Header */}
                <div
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    justifyContent: "space-between",
                    alignItems: "flex-start",
                    gap: "12px",
                    marginBottom: "18px",
                  }}
                >
                  <div>
                    <h3 style={{ fontSize: "1.18rem", fontWeight: 700, color: "var(--text-primary)" }}>
                      {attemptDetails.attempt.candidate?.name}
                    </h3>
                    <p style={{ fontSize: "0.86rem", color: "var(--text-secondary)", marginTop: "2px" }}>
                      Score:{" "}
                      <strong style={{ color: "var(--text-primary)" }}>
                        {attemptDetails.attempt.score} / {attemptDetails.attempt.totalMarks}
                      </strong>{" "}
                      ({attemptDetails.attempt.percentage}%)
                    </p>
                  </div>

                  <span
                    className={`badge ${
                      attemptDetails.attempt.status === "terminated"
                        ? "badge-danger"
                        : attemptDetails.attempt.status === "submitted"
                        ? "badge-success"
                        : "badge-warning"
                    }`}
                  >
                    {attemptDetails.attempt.status}
                  </span>
                </div>

                {/* View Switcher */}
                <div
                  role="group"
                  aria-label="Inspector sections"
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    gap: "8px",
                    borderBottom: "1px solid var(--border-subtle)",
                    paddingBottom: "12px",
                    marginBottom: "18px",
                  }}
                >
                  <button
                    type="button"
                    aria-pressed={activeTab === "questions"}
                    onClick={() => setActiveTab("questions")}
                    style={{
                      padding: "8px 14px",
                      borderRadius: "var(--radius-md)",
                      fontWeight: 600,
                      fontSize: "0.84rem",
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "6px",
                      background: activeTab === "questions" ? "var(--brand-primary)" : "var(--bg-secondary)",
                      color: activeTab === "questions" ? "#ffffff" : "var(--text-secondary)",
                    }}
                  >
                    <FileCheck2 size={14} />
                    Question Responses ({attemptDetails.questions.length})
                  </button>

                  <button
                    type="button"
                    aria-pressed={activeTab === "audit"}
                    onClick={() => setActiveTab("audit")}
                    style={{
                      padding: "8px 14px",
                      borderRadius: "var(--radius-md)",
                      fontWeight: 600,
                      fontSize: "0.84rem",
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "6px",
                      background: activeTab === "audit" ? "var(--brand-primary)" : "var(--bg-secondary)",
                      color: activeTab === "audit" ? "#ffffff" : "var(--text-secondary)",
                    }}
                  >
                    <ShieldAlert size={14} />
                    AI Proctoring Audit ({proctoringAudit?.logs?.length || 0})
                  </button>
                </div>

                {/* Tab 1: Question Breakdown */}
                {activeTab === "questions" && (
                  <div style={{ display: "flex", flexDirection: "column", gap: "12px", maxHeight: "62vh", overflowY: "auto", paddingRight: "4px" }}>
                    {attemptDetails.questions.map((q, idx) => (
                      <div
                        key={idx}
                        style={{
                          background: "var(--bg-primary)",
                          border: `1px solid ${q.isCorrect ? "var(--success-border)" : "var(--danger-border)"}`,
                          borderRadius: "var(--radius-md)",
                          padding: "14px 16px",
                        }}
                      >
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "10px", marginBottom: "8px" }}>
                          <span style={{ fontWeight: 700, fontSize: "0.9rem", color: "var(--text-primary)" }}>
                            #{q.questionNumber}. {q.questionText}
                          </span>
                          <span
                            className={`badge ${q.isCorrect ? "badge-success" : "badge-danger"}`}
                            style={{ fontSize: "0.68rem", whiteSpace: "nowrap" }}
                          >
                            {q.marksAwarded} / {q.maxMarks} Marks
                          </span>
                        </div>

                        <div style={{ fontSize: "0.84rem", marginTop: "6px", display: "flex", flexDirection: "column", gap: "4px" }}>
                          <div style={{ color: q.isCorrect ? "var(--success-text)" : "var(--danger-text)" }}>
                            <strong>Candidate Answer:</strong>{" "}
                            {q.selectedOptionText ? q.selectedOptionText : "(Not Answered)"}
                          </div>
                          {!q.isCorrect && (
                            <div style={{ color: "var(--brand-primary)" }}>
                              <strong>Correct Answer:</strong> {q.correctOptionText}
                            </div>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* Tab 2: Multimodal AI Proctoring Timeline */}
                {activeTab === "audit" && (
                  <div style={{ display: "flex", flexDirection: "column", gap: "12px", maxHeight: "62vh", overflowY: "auto", paddingRight: "4px" }}>
                    <div
                      style={{
                        background: "var(--bg-primary)",
                        border: "1px solid var(--border-subtle)",
                        padding: "12px 14px",
                        borderRadius: "var(--radius-md)",
                        fontSize: "0.83rem",
                        color: "var(--text-secondary)",
                        display: "flex",
                        flexWrap: "wrap",
                        gap: "10px 18px",
                        justifyContent: "space-between",
                      }}
                    >
                      <span>
                        Strikes Enforced:{" "}
                        <strong style={{ color: "var(--text-primary)" }}>
                          {proctoringAudit?.session?.strikes || 0} / 3
                        </strong>
                      </span>
                      <span>
                        Logged Events:{" "}
                        <strong style={{ color: "var(--text-primary)" }}>
                          {proctoringAudit?.logs?.length || 0}
                        </strong>
                      </span>
                      <span>
                        Suppressed (Cooldown):{" "}
                        <strong style={{ color: "var(--text-primary)" }}>
                          {proctoringAudit?.anomalySummary?.suppressedEvents ??
                            proctoringAudit?.logs?.filter((l) => !l.strikeIssued).length ??
                            0}
                        </strong>
                      </span>
                      <span>
                        Raw Detections:{" "}
                        <strong style={{ color: "var(--text-primary)" }}>
                          {proctoringAudit?.anomalySummary?.rawDetections ??
                            proctoringAudit?.logs?.length ??
                            0}
                        </strong>
                      </span>
                    </div>

                    {proctoringAudit?.logs?.length === 0 ? (
                      <div
                        style={{
                          padding: "32px 20px",
                          textAlign: "center",
                          background: "var(--success-bg)",
                          border: "1px solid var(--success-border)",
                          borderRadius: "var(--radius-md)",
                          color: "var(--success-text)",
                        }}
                      >
                        <CheckCircle size={30} style={{ margin: "0 auto 8px", display: "block" }} />
                        <p style={{ fontWeight: 700 }}>Clean Proctoring Record</p>
                        <span style={{ fontSize: "0.82rem", color: "var(--text-secondary)" }}>
                          No gaze, face, or audio anomalies were logged for this candidate.
                        </span>
                      </div>
                    ) : (
                      proctoringAudit?.logs?.map((log, idx) => (
                        <div
                          key={idx}
                          style={{
                            background: "#ffffff",
                            border: "1px solid var(--border-subtle)",
                            borderLeft: `4px solid ${log.strikeIssued ? "var(--danger)" : "var(--warning)"}`,
                            borderRadius: "var(--radius-md)",
                            padding: "12px 14px",
                          }}
                        >
                          <div
                            style={{
                              display: "flex",
                              flexWrap: "wrap",
                              justifyContent: "space-between",
                              alignItems: "center",
                              gap: "8px",
                              marginBottom: "6px",
                            }}
                          >
                            <span
                              style={{
                                fontWeight: 700,
                                fontSize: "0.82rem",
                                color: log.strikeIssued ? "var(--danger-text)" : "var(--warning-text)",
                              }}
                            >
                              {formatEventType(log.type)}
                            </span>

                            <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                              {(log.metadata?.occurrences || 1) > 1 && (
                                <span className="badge badge-neutral" style={{ fontSize: "0.65rem" }}>
                                  x{log.metadata.occurrences} detections
                                </span>
                              )}
                              {log.strikeIssued ? (
                                <span className="badge badge-danger" style={{ fontSize: "0.65rem" }}>
                                  Strike {log.strikeNumber}
                                </span>
                              ) : (
                                <span className="badge badge-warning" style={{ fontSize: "0.65rem" }}>
                                  Cooldown Suppressed
                                </span>
                              )}
                            </div>
                          </div>

                          <p style={{ fontSize: "0.86rem", color: "var(--text-primary)", lineHeight: 1.5 }}>
                            {log.message}
                          </p>
                          <div style={{ fontSize: "0.75rem", color: "var(--text-muted)", marginTop: "6px" }}>
                            Detected at: {new Date(log.detectedAt).toLocaleTimeString()}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
};
