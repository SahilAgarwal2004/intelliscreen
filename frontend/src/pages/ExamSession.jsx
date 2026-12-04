import { useState, useEffect, useCallback, useRef } from "react";
import io from "socket.io-client";
import { Clock, Shield, ChevronLeft, ChevronRight, CheckCircle2, Send } from "lucide-react";
import { candidateApi } from "../api/client";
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
  const isSubmittingRef = useRef(false);
  const [showGazeDiag, setShowGazeDiag] = useState(
    () => import.meta.env.DEV && new URLSearchParams(window.location.search).get("diag") === "1"
  );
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
        const { status, remainingSeconds: serverRemaining, strikes: serverStrikes, answers: serverAnswers } = res.data;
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
          setTerminationReason("Your assessment attempt was terminated due to proctoring policy violations.");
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
    const newSocket = io(window.location.origin, {
      auth: { token: candidateToken },
      transports: ["websocket", "polling"],
    });

    newSocket.on("joined_session", (data) => {
      if (typeof data?.strikes === "number") {
        setStrikes(data.strikes);
      }
      if (data?.sessionStatus === "terminated") {
        setIsTerminated(true);
        setTerminationReason("Your assessment attempt was terminated due to proctoring policy violations.");
      }
    });
    newSocket.on("warning_issued", handleWarningIssued);
    newSocket.on("force_terminate", handleForceTerminate);
    if (import.meta.env.DEV) {
      newSocket.on("gaze_diagnostics", setGazeDiag);
    }

    newSocket.on("connect", () => {
      newSocket.emit("join_proctoring", { attemptId, sessionId, candidateToken });
    });

    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSocket(newSocket);

    return () => {
      newSocket.off("joined_session");
      newSocket.off("warning_issued", handleWarningIssued);
      newSocket.off("force_terminate", handleForceTerminate);
      if (import.meta.env.DEV) {
        newSocket.off("gaze_diagnostics", setGazeDiag);
      }
      newSocket.disconnect();
    };
  }, [attemptId, sessionId, examData.candidateToken, handleWarningIssued, handleForceTerminate]);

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

    // Auto-save answer to backend
    try {
      await candidateApi.saveAnswer(attemptId, currentQuestion._id, optionIndex);
    } catch (err) {
      console.warn("Auto-save answer failed:", err);
    }
  };

  const currentQ = questions[currentQuestionIndex] || {};

  const minutes = Math.floor(remainingSeconds / 60);
  const seconds = remainingSeconds % 60;
  const isTimeCritical = remainingSeconds < 300; // Under 5 min

  return (
    <div style={{ minHeight: "100vh", display: "flex", flexDirection: "column", background: "var(--bg-primary)" }}>
      {/* Top Header Bar */}
      <header style={{
        background: "#161616",
        borderBottom: "1px solid var(--border-strong)",
        padding: "12px 24px",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        position: "sticky",
        top: 0,
        zIndex: 40,
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
          <div style={{
            width: "32px",
            height: "32px",
            borderRadius: "8px",
            background: "linear-gradient(135deg, #7c3aed 0%, #c026d3 100%)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            boxShadow: "0 0 12px rgba(124, 58, 237, 0.4)",
          }}>
            <Shield size={18} color="#fff" />
          </div>
          <div>
            <h2 style={{ fontSize: "1.05rem", fontWeight: 700, color: "#fff" }}>{test?.title}</h2>
            <div style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>
              Question {currentQuestionIndex + 1} of {questions.length}
            </div>
          </div>
        </div>

        {/* Center: Countdown Timer */}
        <div style={{
          display: "flex",
          alignItems: "center",
          gap: "8px",
          padding: "8px 18px",
          background: isTimeCritical ? "rgba(239, 68, 68, 0.15)" : "#1c1c1c",
          border: `1px solid ${isTimeCritical ? "var(--danger)" : "var(--border-strong)"}`,
          borderRadius: "var(--radius-full)",
          color: isTimeCritical ? "#f87171" : "#fff",
          fontWeight: 700,
          fontSize: "1.1rem",
          fontFamily: "var(--font-mono)",
        }}>
          <Clock size={18} color={isTimeCritical ? "var(--danger)" : "#c084fc"} />
          <span>{String(minutes).padStart(2, "0")}:{String(seconds).padStart(2, "0")}</span>
        </div>

        {/* Right: Dev Diagnostics (dev-only), Strikes badge & Submit Button */}
        <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
          {import.meta.env.DEV && (
            <button
              type="button"
              onClick={() => setShowGazeDiag((prev) => !prev)}
              className="btn-secondary"
              style={{ fontSize: "0.72rem", padding: "5px 10px" }}
              title="Toggle development-only gaze diagnostic overlay"
            >
              {showGazeDiag ? "Hide Gaze Diag" : "Gaze Diag"}
            </button>
          )}
          <span
            data-testid="header-strikes-badge"
            className={`badge ${strikes > 0 ? "badge-danger" : "badge-indigo"}`}
            style={{ fontSize: "0.78rem", padding: "6px 12px" }}
          >
            Strikes: {strikes} / {maxStrikes}
          </span>
          <button
            onClick={() => {
              if (window.confirm("Are you sure you want to finish and submit your exam?")) {
                handleFinalSubmit();
              }
            }}
            disabled={isSubmitting}
            className="btn-primary"
            style={{ padding: "8px 18px", fontSize: "0.875rem" }}
          >
            <Send size={15} />
            {isSubmitting ? "Submitting..." : "Submit Exam"}
          </button>
        </div>
      </header>

      {/* Main Examination Area */}
      <div style={{
        flex: 1,
        maxWidth: "1100px",
        width: "100%",
        margin: "0 auto",
        padding: "32px 24px 100px",
        display: "grid",
        gridTemplateColumns: "1fr 280px",
        gap: "30px",
      }}>
        {/* Left: Active Question Card */}
        <div>
          <div className="glass-panel" style={{ padding: "36px", marginBottom: "24px", background: "#1a1a1a" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "16px" }}>
              <span className="badge badge-indigo">Question {currentQuestionIndex + 1}</span>
              <span style={{ fontSize: "0.85rem", color: "var(--text-muted)" }}>
                Worth: <strong style={{ color: "#c084fc" }}>{currentQ.marks || 1} Marks</strong>
              </span>
            </div>

            <h3 style={{ fontSize: "1.35rem", fontWeight: 700, lineHeight: 1.5, marginBottom: "28px", color: "#ffffff" }}>
              {currentQ.questionText}
            </h3>

            {/* Options List */}
            <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
              {currentQ.options?.map((opt, optIdx) => {
                const isSelected = selectedAnswers[currentQ._id] === optIdx;
                return (
                  <div
                    key={optIdx}
                    onClick={() => handleSelectOption(optIdx)}
                    style={{
                      padding: "16px 20px",
                      background: isSelected ? "rgba(124, 58, 237, 0.16)" : "#161616",
                      border: `1.5px solid ${isSelected ? "var(--brand-primary)" : "var(--border-strong)"}`,
                      borderRadius: "var(--radius-lg)",
                      cursor: "pointer",
                      display: "flex",
                      alignItems: "center",
                      gap: "14px",
                      transition: "all var(--transition-fast)",
                      boxShadow: isSelected ? "0 0 18px rgba(124, 58, 237, 0.28)" : "none",
                    }}
                  >
                    <div style={{
                      width: "32px",
                      height: "32px",
                      borderRadius: "50%",
                      background: isSelected ? "linear-gradient(135deg, #7c3aed 0%, #c026d3 100%)" : "#222222",
                      color: isSelected ? "#fff" : "var(--text-muted)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      fontWeight: 700,
                      fontSize: "0.9rem",
                    }}>
                      {String.fromCharCode(65 + optIdx)}
                    </div>
                    <span style={{ fontSize: "1rem", color: isSelected ? "#fff" : "var(--text-primary)" }}>
                      {opt}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Question Action Navigation Buttons */}
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <button
              onClick={() => setCurrentQuestionIndex((prev) => Math.max(0, prev - 1))}
              disabled={currentQuestionIndex === 0}
              className="btn-secondary"
              style={{ padding: "10px 18px", opacity: currentQuestionIndex === 0 ? 0.4 : 1 }}
            >
              <ChevronLeft size={16} />
              Previous
            </button>

            {currentQuestionIndex < questions.length - 1 ? (
              <button
                onClick={() => setCurrentQuestionIndex((prev) => Math.min(questions.length - 1, prev + 1))}
                className="btn-primary"
                style={{ padding: "10px 24px" }}
              >
                Save & Next
                <ChevronRight size={16} />
              </button>
            ) : (
              <button
                onClick={handleFinalSubmit}
                disabled={isSubmitting}
                className="btn-primary"
                style={{ padding: "10px 24px" }}
              >
                Finish & Submit
                <CheckCircle2 size={16} />
              </button>
            )}
          </div>
        </div>

        {/* Right: Question Palette / Progress */}
        <div>
          <div className="glass-panel" style={{ padding: "20px", background: "#1a1a1a" }}>
            <h4 style={{ fontSize: "0.95rem", fontWeight: 700, marginBottom: "14px", color: "#fff" }}>
              Question Palette
            </h4>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "8px" }}>
              {questions.map((q, idx) => {
                const isAnswered = selectedAnswers[q._id] !== undefined;
                const isCurrent = idx === currentQuestionIndex;

                let bg = "#181818";
                let borderColor = "var(--border-subtle)";
                let color = "var(--text-muted)";

                if (isCurrent) {
                  borderColor = "var(--brand-primary)";
                  color = "#fff";
                  bg = "rgba(124, 58, 237, 0.25)";
                } else if (isAnswered) {
                  bg = "rgba(52, 211, 153, 0.14)";
                  borderColor = "var(--success)";
                  color = "#34d399";
                }

                return (
                  <button
                    key={idx}
                    onClick={() => setCurrentQuestionIndex(idx)}
                    style={{
                      padding: "10px 0",
                      borderRadius: "var(--radius-sm)",
                      background: bg,
                      border: `1px solid ${borderColor}`,
                      color: color,
                      fontWeight: 700,
                      fontSize: "0.85rem",
                      cursor: "pointer",
                      transition: "all var(--transition-fast)",
                    }}
                  >
                    {idx + 1}
                  </button>
                );
              })}
            </div>

            <div style={{ marginTop: "20px", borderTop: "1px solid var(--border-subtle)", paddingTop: "14px", fontSize: "0.75rem", color: "var(--text-muted)", display: "flex", flexDirection: "column", gap: "6px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <span style={{ width: "10px", height: "10px", borderRadius: "2px", background: "rgba(52, 211, 153, 0.25)", border: "1px solid var(--success)" }} />
                Answered ({Object.keys(selectedAnswers).length})
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <span style={{ width: "10px", height: "10px", borderRadius: "2px", background: "#181818", border: "1px solid var(--border-subtle)" }} />
                Unanswered ({questions.length - Object.keys(selectedAnswers).length})
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Real-time Floating Proctor Camera (stopped upon termination or submission) */}
      {!isTerminated && !isSubmitting && (
        <ProctorCamera
          socket={socket}
          attemptId={attemptId}
          sessionId={sessionId}
          strikes={strikes}
          maxStrikes={maxStrikes}
          includeDiagnostics={import.meta.env.DEV && showGazeDiag}
        />
      )}

      {/* Development-Only Collapsible Gaze Diagnostics Overlay */}
      {import.meta.env.DEV && showGazeDiag && !isTerminated && !isSubmitting && (
        <div
          style={{
            position: "fixed",
            bottom: "24px",
            left: "24px",
            zIndex: 55,
            width: "340px",
            background: "rgba(18, 18, 22, 0.94)",
            border: "1px solid rgba(192, 132, 252, 0.45)",
            borderRadius: "10px",
            padding: "10px 12px",
            fontFamily: "var(--font-mono)",
            fontSize: "0.7rem",
            color: "#e4e4e7",
            boxShadow: "0 10px 30px rgba(0,0,0,0.45)",
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "6px", fontWeight: 700, color: "#c084fc" }}>
            <span>DEV GAZE DIAGNOSTICS</span>
            <button
              type="button"
              onClick={() => setShowGazeDiag(false)}
              style={{ background: "none", border: "none", color: "#a1a1aa", cursor: "pointer", fontSize: "0.7rem" }}
            >
              [hide]
            </button>
          </div>
          {!gazeDiag ? (
            <div style={{ color: "#a1a1aa" }}>Waiting for next proctoring frame...</div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: "3px", lineHeight: 1.4 }}>
              <div>Base Gaze: ({gazeDiag.baseline_gaze?.yaw}°, {gazeDiag.baseline_gaze?.pitch}°) | Pose: ({gazeDiag.baseline_head_pose?.yaw}°, {gazeDiag.baseline_head_pose?.pitch}°)</div>
              <div>Live Gaze: ({gazeDiag.raw_gaze?.yaw}°, {gazeDiag.raw_gaze?.pitch}°) | Pose: ({gazeDiag.raw_head_pose?.yaw}°, {gazeDiag.raw_head_pose?.pitch}°)</div>
              <div>Rel (smoothed): yaw {gazeDiag.smoothed_gaze?.yaw}° | pitch {gazeDiag.smoothed_gaze?.pitch}°</div>
              <div>Tol: yaw ±{gazeDiag.thresholds?.yaw}° | up +{gazeDiag.thresholds?.pitch_up}° / dn -{gazeDiag.thresholds?.pitch_down}°</div>
              <div>Quality: conf {gazeDiag.landmark_confidence} | EAR {gazeDiag.avg_ear} | blink {String(gazeDiag.is_blinking)} | ok {String(gazeDiag.gaze_reliable)}</div>
              <div>State: {gazeDiag.anomaly_state} | out {String(gazeDiag.gaze_out_of_bounds_instant)} | dur {gazeDiag.temporal_gaze_duration_sec}s</div>
              <div style={{ color: gazeDiag.strike_eligible ? "#f87171" : "#34d399" }}>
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
        <TerminationModal
          reason={terminationReason}
          onExit={onExamTerminated}
        />
      )}
    </div>
  );
};
