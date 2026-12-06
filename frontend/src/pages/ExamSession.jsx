import { useState, useEffect, useCallback, useRef } from "react";
import io from "socket.io-client";
import { Clock, ChevronLeft, ChevronRight, CheckCircle2, Send, AlertCircle } from "lucide-react";
import { candidateApi, getSocketBaseUrl } from "../api/client";
import { BrandMark } from "../components/BrandLogo";
import { ProctorCamera } from "../components/ProctorCamera";
import { StrikeWarningModal } from "../components/StrikeWarningModal";
import { TerminationModal } from "../components/TerminationModal";

export const ExamSession = ({ examData, onExamFinished, onExamTerminated }) => {
  const {
    attemptId,
    sessionId,
    test,
    questions = [],
    answers: initialAnswers = [],
    strikes: initialStrikes = 0,
    maxStrikes = 3,
  } = examData;

  const [currentQuestionIndex, setCurrentQuestionIndex] = useState(0);
  const [selectedAnswers, setSelectedAnswers] = useState(() => {
    const map = {};
    initialAnswers.forEach((a) => {
      map[a.questionId] = a.selectedOption;
    });
    return map;
  });

  const [remainingSeconds, setRemainingSeconds] = useState(() => {
    if (test?.expiresAt) {
      const diff = Math.floor((new Date(test.expiresAt) - new Date()) / 1000);
      return Math.max(0, diff);
    }
    return (test?.durationMinutes || 30) * 60;
  });

  const [strikes, setStrikes] = useState(initialStrikes);
  const [activeWarning, setActiveWarning] = useState(null);
  const [isTerminated, setIsTerminated] = useState(false);
  const [terminationReason, setTerminationReason] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [socket, setSocket] = useState(null);
  const [proctoringStatus, setProctoringStatus] = useState(null); // { status, message }
  const isSubmittingRef = useRef(false);
  const isDiagOptIn =
    import.meta.env.DEV &&
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("diag") === "1";
  const [showGazeDiag, setShowGazeDiag] = useState(() => isDiagOptIn);
  const [gazeDiag, setGazeDiag] = useState(null);

  // Final Submit
  const handleFinalSubmit = useCallback(async () => {
    if (isSubmittingRef.current) return;
    isSubmittingRef.current = true;
    setIsSubmitting(true);
    try {
      const res = await candidateApi.submitTest(attemptId);
      if (res.success) {
        onExamFinished(res.data);
      }
    } catch (err) {
      console.error("Submission failed:", err);
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  }, [attemptId, onExamFinished]);

  // Sync live attempt status on mount/refresh (restores strikes, answers/timer or exits if terminated/submitted)
  useEffect(() => {
    let active = true;
    const syncStatus = async () => {
      try {
        const res = await candidateApi.getAttemptStatus(attemptId);
        if (!active || !res?.success || !res.data) return;
        const {
          status,
          remainingSeconds: serverRemaining,
          strikes: serverStrikes,
          answers: serverAnswers,
        } = res.data;
        if (typeof serverStrikes === "number") {
          setStrikes(serverStrikes);
        }
        if (typeof serverRemaining === "number") {
          setRemainingSeconds(serverRemaining);
        }
        if (Array.isArray(serverAnswers) && serverAnswers.length > 0) {
          const restored = {};
          serverAnswers.forEach((a) => {
            restored[a.questionId] = a.selectedOption;
          });
          setSelectedAnswers(restored);
        }
        if (status === "terminated") {
          setIsTerminated(true);
          setTerminationReason(
            "Your assessment attempt was terminated due to proctoring policy violations."
          );
        } else if (status === "submitted" || status === "expired") {
          onExamTerminated();
        }
      } catch {
        // Keep current session if transient network hiccup
      }
    };
    syncStatus();
    return () => {
      active = false;
    };
  }, [attemptId, onExamTerminated]);

  // Warning Handlers from Socket (memoized so listeners never re-subscribe on timer ticks)
  const handleWarningIssued = useCallback((data) => {
    if (typeof data?.strike === "number") {
      setStrikes(data.strike);
    }
    setActiveWarning(data);
  }, []);

  const handleForceTerminate = useCallback((data) => {
    setStrikes(data?.strikes || 3);
    setActiveWarning(null);
    setIsTerminated(true);
    setTerminationReason(data?.reason || "Maximum 3 proctoring violations exceeded.");
  }, []);

  // Initialize Socket.IO connection and register strike listeners immediately before joining
  useEffect(() => {
    const candidateToken =
      examData.candidateToken || sessionStorage.getItem("intelliscreen_candidate_token");
    const newSocket = io(getSocketBaseUrl(), {
      auth: { token: candidateToken },
      transports: ["websocket", "polling"],
    });

    newSocket.on("joined_session", (data) => {
      if (typeof data?.strikes === "number") {
        setStrikes(data.strikes);
      }
      if (data?.sessionStatus === "terminated") {
        setIsTerminated(true);
        setTerminationReason(
          "Your assessment attempt was terminated due to proctoring policy violations."
        );
      }
      setProctoringStatus(null);
    });
    newSocket.on("proctoring_status", (data) => {
      if (!data || data.status === "connected" || data.status === "reconnected") {
        setProctoringStatus(null);
      } else {
        setProctoringStatus(data);
      }
    });
    newSocket.on("warning_issued", handleWarningIssued);
    newSocket.on("force_terminate", handleForceTerminate);
    if (isDiagOptIn) {
      newSocket.on("gaze_diagnostics", setGazeDiag);
    }

    newSocket.on("connect", () => {
      setProctoringStatus(null);
      newSocket.emit("join_proctoring", { attemptId, sessionId, candidateToken });
    });

    newSocket.on("disconnect", () => {
      if (!isSubmittingRef.current) {
        setProctoringStatus({
          status: "reconnecting",
          message: "Connection to proctoring monitor interrupted. Reconnecting automatically…",
        });
      }
    });

    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSocket(newSocket);

    return () => {
      newSocket.off("joined_session");
      newSocket.off("proctoring_status");
      newSocket.off("warning_issued", handleWarningIssued);
      newSocket.off("force_terminate", handleForceTerminate);
      if (isDiagOptIn) {
        newSocket.off("gaze_diagnostics", setGazeDiag);
      }
      newSocket.disconnect();
    };
  }, [attemptId, sessionId, examData.candidateToken, handleWarningIssued, handleForceTerminate, isDiagOptIn]);

  // Tab switch & Fullscreen violation detection
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.hidden && socket && socket.connected) {
        socket.emit("client_incident", {
          attemptId,
          sessionId,
          incidentType: "tab_switch",
          details: { timestamp: Date.now() },
        });
      }
    };

    const handleFullscreenChange = () => {
      if (!document.fullscreenElement && socket && socket.connected) {
        socket.emit("client_incident", {
          attemptId,
          sessionId,
          incidentType: "fullscreen_exit",
          details: { timestamp: Date.now() },
        });
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    document.addEventListener("fullscreenchange", handleFullscreenChange);

    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
    };
  }, [socket, attemptId, sessionId]);

  // Countdown timer tick
  useEffect(() => {
    const interval = setInterval(() => {
      setRemainingSeconds((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);

    return () => clearInterval(interval);
  }, []);

  // Auto-submit when timer reaches 00:00 (unless already terminated)
  useEffect(() => {
    if (remainingSeconds <= 0 && !isTerminated) {
      const t = setTimeout(handleFinalSubmit, 0);
      return () => clearTimeout(t);
    }
  }, [remainingSeconds, isTerminated, handleFinalSubmit]);

  // Handle Option Selection
  const handleSelectOption = async (optionIndex) => {
    const currentQuestion = questions[currentQuestionIndex];
    if (!currentQuestion) return;

    setSelectedAnswers((prev) => ({
      ...prev,
      [currentQuestion._id]: optionIndex,
    }));

    try {
      await candidateApi.saveAnswer(attemptId, currentQuestion._id, optionIndex);
    } catch (err) {
      console.warn("Auto-save answer failed:", err);
    }
  };

  const currentQ = questions[currentQuestionIndex] || {};
  const minutes = Math.floor(remainingSeconds / 60);
  const seconds = remainingSeconds % 60;
  const isTimeCritical = remainingSeconds < 300;
  const answeredCount = Object.keys(selectedAnswers).length;

  return (
    <div style={{ minHeight: "100vh", display: "flex", flexDirection: "column", background: "var(--bg-primary)" }}>
      {/* Clean Distraction-Free Header */}
      <header
        style={{
          background: "#ffffff",
          borderBottom: "1px solid var(--border-subtle)",
          padding: "12px 24px",
          position: "sticky",
          top: 0,
          zIndex: 40,
        }}
      >
        <div
          style={{
            maxWidth: "1120px",
            margin: "0 auto",
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "12px",
          }}
        >
          {/* Left: Test Name & Progress */}
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <BrandMark size={32} />
            <div>
              <h1 style={{ fontSize: "1rem", fontWeight: 700, color: "var(--text-primary)", lineHeight: 1.25 }}>
                {test?.title}
              </h1>
              <div style={{ fontSize: "0.78rem", color: "var(--text-muted)" }}>
                Question {currentQuestionIndex + 1} of {questions.length}
              </div>
            </div>
          </div>

          {/* Center: Countdown Timer */}
          <div
            aria-label="Time remaining"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "8px",
              padding: "7px 16px",
              background: isTimeCritical ? "var(--danger-bg)" : "var(--bg-primary)",
              border: `1px solid ${isTimeCritical ? "var(--danger-border)" : "var(--border-strong)"}`,
              borderRadius: "var(--radius-full)",
              color: isTimeCritical ? "var(--danger-text)" : "var(--text-primary)",
              fontWeight: 700,
              fontSize: "1rem",
              fontFamily: "var(--font-mono)",
            }}
          >
            <Clock size={16} color={isTimeCritical ? "var(--danger)" : "var(--brand-primary)"} />
            <span>
              {String(minutes).padStart(2, "0")}:{String(seconds).padStart(2, "0")}
            </span>
          </div>

          {/* Right: Dev Diagnostics (explicit ?diag=1 opt-in only), Strikes Badge & Submit */}
          <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
            {isDiagOptIn && (
              <button
                type="button"
                onClick={() => setShowGazeDiag((prev) => !prev)}
                className="btn-secondary"
                style={{ fontSize: "0.75rem", padding: "6px 10px" }}
                title="Toggle development-only gaze diagnostic overlay"
              >
                {showGazeDiag ? "Hide Gaze Diag" : "Gaze Diag"}
              </button>
            )}

            <span
              data-testid="header-strikes-badge"
              className={`badge ${strikes > 0 ? "badge-danger" : "badge-indigo"}`}
              style={{ fontSize: "0.76rem", padding: "6px 12px" }}
            >
              Strikes: {strikes} / {maxStrikes}
            </span>

            <button
              type="button"
              onClick={() => {
                if (window.confirm("Are you sure you want to finish and submit your exam?")) {
                  handleFinalSubmit();
                }
              }}
              disabled={isSubmitting}
              className="btn-primary"
              style={{ padding: "8px 16px", fontSize: "0.86rem" }}
            >
              <Send size={14} />
              {isSubmitting ? "Submitting…" : "Submit Exam"}
            </button>
          </div>
        </div>
      </header>

      {/* Main Examination Workspace */}
      <div className="exam-layout">
        {/* Left: Active Question Card & Navigation */}
        <div>
          {proctoringStatus?.message && (
            <div role="status" className="alert alert-warning" style={{ marginBottom: "16px", alignItems: "center" }}>
              <AlertCircle size={17} style={{ flexShrink: 0 }} />
              <span>
                {proctoringStatus.message} Your answers remain saved and no violation is recorded for service interruptions.
              </span>
            </div>
          )}

          <div className="surface-card" style={{ padding: "30px", marginBottom: "18px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "16px" }}>
              <span className="badge badge-indigo">Question {currentQuestionIndex + 1}</span>
              <span style={{ fontSize: "0.84rem", color: "var(--text-secondary)" }}>
                Worth:{" "}
                <strong style={{ color: "var(--brand-primary)" }}>
                  {currentQ.marks || 1} {currentQ.marks === 1 ? "Mark" : "Marks"}
                </strong>
              </span>
            </div>

            <h2
              style={{
                fontSize: "1.22rem",
                fontWeight: 700,
                lineHeight: 1.5,
                marginBottom: "24px",
                color: "var(--text-primary)",
              }}
            >
              {currentQ.questionText}
            </h2>

            {/* Options List */}
            <div role="group" aria-label="Answer options" style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
              {currentQ.options?.map((opt, optIdx) => {
                const isSelected = selectedAnswers[currentQ._id] === optIdx;
                return (
                  <button
                    key={optIdx}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => handleSelectOption(optIdx)}
                    style={{
                      width: "100%",
                      textAlign: "left",
                      padding: "14px 18px",
                      background: isSelected ? "var(--brand-tint)" : "#ffffff",
                      border: `1.5px solid ${
                        isSelected ? "var(--brand-primary)" : "var(--border-subtle)"
                      }`,
                      borderRadius: "var(--radius-lg)",
                      display: "flex",
                      alignItems: "center",
                      gap: "14px",
                      transition: "all var(--transition-fast)",
                      boxShadow: isSelected ? "0 0 0 3px var(--brand-ring)" : "none",
                    }}
                  >
                    <span
                      style={{
                        width: "30px",
                        height: "30px",
                        borderRadius: "50%",
                        flexShrink: 0,
                        background: isSelected ? "var(--brand-primary)" : "var(--bg-secondary)",
                        color: isSelected ? "#ffffff" : "var(--text-secondary)",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        fontWeight: 700,
                        fontSize: "0.84rem",
                      }}
                    >
                      {String.fromCharCode(65 + optIdx)}
                    </span>
                    <span
                      style={{
                        fontSize: "0.97rem",
                        fontWeight: isSelected ? 600 : 400,
                        color: "var(--text-primary)",
                        lineHeight: 1.45,
                      }}
                    >
                      {opt}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Question Navigation */}
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px" }}>
            <button
              type="button"
              onClick={() => setCurrentQuestionIndex((prev) => Math.max(0, prev - 1))}
              disabled={currentQuestionIndex === 0}
              className="btn-secondary"
              style={{ padding: "10px 18px" }}
            >
              <ChevronLeft size={16} />
              Previous
            </button>

            {currentQuestionIndex < questions.length - 1 ? (
              <button
                type="button"
                onClick={() =>
                  setCurrentQuestionIndex((prev) => Math.min(questions.length - 1, prev + 1))
                }
                className="btn-primary"
                style={{ padding: "10px 22px" }}
              >
                Save & Next
                <ChevronRight size={16} />
              </button>
            ) : (
              <button
                type="button"
                onClick={handleFinalSubmit}
                disabled={isSubmitting}
                className="btn-primary"
                style={{ padding: "10px 22px" }}
              >
                Finish & Submit
                <CheckCircle2 size={16} />
              </button>
            )}
          </div>
        </div>

        {/* Right: Question Palette */}
        <aside>
          <div className="surface-card" style={{ padding: "20px" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "14px" }}>
              <h3 style={{ fontSize: "0.95rem", fontWeight: 700, color: "var(--text-primary)" }}>
                Question Palette
              </h3>
              <span style={{ fontSize: "0.76rem", color: "var(--text-muted)", fontWeight: 600 }}>
                {answeredCount}/{questions.length}
              </span>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "8px" }}>
              {questions.map((q, idx) => {
                const isAnswered = selectedAnswers[q._id] !== undefined;
                const isCurrent = idx === currentQuestionIndex;

                let bg = "var(--bg-primary)";
                let borderColor = "var(--border-subtle)";
                let color = "var(--text-secondary)";

                if (isCurrent) {
                  bg = "var(--brand-primary)";
                  borderColor = "var(--brand-primary)";
                  color = "#ffffff";
                } else if (isAnswered) {
                  bg = "var(--success-bg)";
                  borderColor = "var(--success-border)";
                  color = "var(--success-text)";
                }

                return (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => setCurrentQuestionIndex(idx)}
                    aria-label={`Question ${idx + 1}${isAnswered ? ", answered" : ""}${isCurrent ? ", current" : ""}`}
                    style={{
                      padding: "9px 0",
                      borderRadius: "var(--radius-sm)",
                      background: bg,
                      border: `1px solid ${borderColor}`,
                      color,
                      fontWeight: 700,
                      fontSize: "0.84rem",
                      transition: "all var(--transition-fast)",
                    }}
                  >
                    {idx + 1}
                  </button>
                );
              })}
            </div>

            <div
              style={{
                marginTop: "18px",
                borderTop: "1px solid var(--border-subtle)",
                paddingTop: "14px",
                fontSize: "0.78rem",
                color: "var(--text-secondary)",
                display: "flex",
                flexDirection: "column",
                gap: "7px",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <span
                  style={{
                    width: "11px",
                    height: "11px",
                    borderRadius: "3px",
                    background: "var(--success-bg)",
                    border: "1px solid var(--success)",
                  }}
                />
                Answered ({answeredCount})
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <span
                  style={{
                    width: "11px",
                    height: "11px",
                    borderRadius: "3px",
                    background: "var(--bg-primary)",
                    border: "1px solid var(--border-strong)",
                  }}
                />
                Unanswered ({questions.length - answeredCount})
              </div>
            </div>
          </div>
        </aside>
      </div>

      {/* Real-time Floating Proctor Camera */}
      {!isTerminated && !isSubmitting && (
        <ProctorCamera
          socket={socket}
          attemptId={attemptId}
          sessionId={sessionId}
          strikes={strikes}
          maxStrikes={maxStrikes}
          includeDiagnostics={isDiagOptIn && showGazeDiag}
        />
      )}

      {/* Development-Only Collapsible Gaze Diagnostics Overlay (?diag=1 opt-in only) */}
      {isDiagOptIn && showGazeDiag && !isTerminated && !isSubmitting && (
        <div
          style={{
            position: "fixed",
            bottom: "20px",
            left: "20px",
            zIndex: 55,
            width: "340px",
            background: "#ffffff",
            border: "1px solid var(--brand-border)",
            borderRadius: "var(--radius-md)",
            padding: "10px 12px",
            fontFamily: "var(--font-mono)",
            fontSize: "0.7rem",
            color: "var(--text-primary)",
            boxShadow: "var(--shadow-lg)",
          }}
        >
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              marginBottom: "6px",
              fontWeight: 700,
              color: "var(--brand-primary)",
            }}
          >
            <span>DEV GAZE DIAGNOSTICS</span>
            <button
              type="button"
              onClick={() => setShowGazeDiag(false)}
              style={{ color: "var(--text-muted)", fontSize: "0.7rem" }}
            >
              [hide]
            </button>
          </div>
          {!gazeDiag ? (
            <div style={{ color: "var(--text-muted)" }}>Waiting for next proctoring frame...</div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: "3px", lineHeight: 1.4 }}>
              <div>
                Base Gaze: ({gazeDiag.baseline_gaze?.yaw}°, {gazeDiag.baseline_gaze?.pitch}°) | Pose: (
                {gazeDiag.baseline_head_pose?.yaw}°, {gazeDiag.baseline_head_pose?.pitch}°)
              </div>
              <div>
                Raw Iris: ({gazeDiag.raw_iris?.yaw ?? 0}°, {gazeDiag.raw_iris?.pitch ?? 0}°) | Ratio L/R:{" "}
                {gazeDiag.eye_ratios?.left?.[0] ?? "-"},{gazeDiag.eye_ratios?.left?.[1] ?? "-"} /{" "}
                {gazeDiag.eye_ratios?.right?.[0] ?? "-"},{gazeDiag.eye_ratios?.right?.[1] ?? "-"}
              </div>
              <div>
                Fused Gaze: ({gazeDiag.raw_gaze?.yaw}°, {gazeDiag.raw_gaze?.pitch}°) | Head Pose: (
                {gazeDiag.raw_head_pose?.yaw}°, {gazeDiag.raw_head_pose?.pitch}°)
              </div>
              <div>
                Rel Offset: ({gazeDiag.relative_gaze?.yaw}°, {gazeDiag.relative_gaze?.pitch}°) | Smoothed: (
                {gazeDiag.smoothed_gaze?.yaw}°, {gazeDiag.smoothed_gaze?.pitch}°)
              </div>
              <div>
                Class: {gazeDiag.gaze_direction || "CENTER"} | Tol: ±{gazeDiag.thresholds?.yaw}° / +
                {gazeDiag.thresholds?.pitch_up}° / -{gazeDiag.thresholds?.pitch_down}°
              </div>
              <div>
                Quality: conf {gazeDiag.landmark_confidence} | EAR {gazeDiag.avg_ear} | blink{" "}
                {String(gazeDiag.is_blinking)} | ok {String(gazeDiag.gaze_reliable)}
              </div>
              <div>
                State: {gazeDiag.anomaly_state} | out {String(gazeDiag.gaze_out_of_bounds_instant)}{" "}
                | dur {gazeDiag.temporal_gaze_duration_sec}s | cooldown{" "}
                {gazeDiag.cooldown_suppressed
                  ? "suppressed"
                  : gazeDiag.cooldown_remaining_sec > 0
                  ? `${gazeDiag.cooldown_remaining_sec}s`
                  : "ready"}
              </div>
              <div style={{ color: gazeDiag.strike_eligible ? "var(--danger-text)" : "var(--success-text)" }}>
                Strike Eligible: {String(gazeDiag.strike_eligible)} ({gazeDiag.strike_reason})
              </div>
            </div>
          )}
        </div>
      )}

      {/* Strike 1 & 2 Warning Modal */}
      {activeWarning && (
        <StrikeWarningModal
          warning={activeWarning}
          onAcknowledge={() => setActiveWarning(null)}
        />
      )}

      {/* Strike 3 Force Termination Overlay */}
      {isTerminated && (
        <TerminationModal reason={terminationReason} onExit={onExamTerminated} />
      )}
    </div>
  );
};
