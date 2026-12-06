import React, { useState, useEffect, useRef, useCallback } from "react";
import {
  Camera,
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Clock,
  RefreshCw,
  UserCheck,
  User,
  Eye,
} from "lucide-react";
import { candidateApi, systemApi } from "../api/client";
import { BrandMark } from "../components/BrandLogo";

// ─── Step constants ──────────────────────────────────────────────────────────
const STEP_CODE = 1; // Enter invitation code
const STEP_INFO = 2; // Candidate details
const STEP_CAMERA = 3; // Grant camera + capture photo
const STEP_CONFIRM = 4; // "Is this you?" confirmation
const STEP_READY = 5; // About to start (submit happens here)

const StepIndicator = ({ step }) => (
  <nav
    aria-label="Check-in steps"
    style={{
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      gap: "8px",
      marginBottom: "28px",
      flexWrap: "wrap",
    }}
  >
    {[
      { n: 1, label: "Code" },
      { n: 2, label: "Info" },
      { n: 3, label: "Camera" },
      { n: 4, label: "Confirm" },
      { n: 5, label: "Start" },
    ].map(({ n, label }, i, arr) => {
      const isActive = step === n;
      const isDone = step > n;
      return (
        <React.Fragment key={n}>
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "5px", minWidth: "46px" }}>
            <div
              style={{
                width: "32px",
                height: "32px",
                borderRadius: "50%",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontSize: "0.8rem",
                fontWeight: 700,
                background: isActive
                  ? "var(--brand-primary)"
                  : isDone
                  ? "var(--success-bg)"
                  : "#ffffff",
                border: isActive
                  ? "1px solid var(--brand-primary)"
                  : isDone
                  ? "1px solid var(--success)"
                  : "1px solid var(--border-strong)",
                color: isActive ? "#ffffff" : isDone ? "var(--success-text)" : "var(--text-muted)",
                boxShadow: isActive ? "0 0 0 3px var(--brand-ring)" : "none",
              }}
            >
              {isDone ? "✓" : n}
            </div>
            <span
              style={{
                fontSize: "0.72rem",
                fontWeight: isActive ? 700 : 500,
                color: isActive
                  ? "var(--brand-primary)"
                  : isDone
                  ? "var(--text-primary)"
                  : "var(--text-muted)",
              }}
            >
              {label}
            </span>
          </div>
          {i < arr.length - 1 && (
            <div
              style={{
                flex: 1,
                height: "2px",
                minWidth: "16px",
                maxWidth: "48px",
                background: isDone ? "var(--success-border)" : "var(--border-subtle)",
                marginBottom: "20px",
              }}
            />
          )}
        </React.Fragment>
      );
    })}
  </nav>
);

export const CandidatePortal = ({ initialShareableLink, onStartExam }) => {
  const [step, setStep] = useState(STEP_CODE);

  // Step 1 state
  const [shareableLink, setShareableLink] = useState(initialShareableLink || "");
  const [testInfo, setTestInfo] = useState(null);

  // Step 2 state
  const [candidateName, setCandidateName] = useState("");
  const [candidateEmail, setCandidateEmail] = useState("");
  const [candidatePhone, setCandidatePhone] = useState("");

  // Step 3 state
  const [cameraGranted, setCameraGranted] = useState(false);
  const [micGranted, setMicGranted] = useState(false);
  const [captureState, setCaptureState] = useState("idle"); // idle | validating | capturing | captured | failed
  const [baselinePhoto, setBaselinePhoto] = useState(null);
  const [baselineStatus, setBaselineStatus] = useState({
    valid: false,
    code: "IDLE",
    message: "Position your face within the frame.",
  });

  // Step 4 & 5 state
  const [photoConfirmed, setPhotoConfirmed] = useState(false);
  const [calibrationFrames, setCalibrationFrames] = useState([]);
  const [calibrationStatus, setCalibrationStatus] = useState({
    state: "idle", // idle | calibrating | ready | fallback
    message: "Look naturally at the screen to calibrate gaze tolerance.",
  });

  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [serviceReadiness, setServiceReadiness] = useState({
    state: "checking", // checking | ready | initializing | unavailable
    message: "",
  });

  const previewVideoRef = useRef(null);
  const calibrationVideoRef = useRef(null);
  const mediaStreamRef = useRef(null);
  const stableValidCountRef = useRef(0);
  const captureInFlightRef = useRef(false);

  const checkServiceReadiness = useCallback(async () => {
    try {
      const res = await systemApi.getReadiness();
      if (res.ready) {
        setServiceReadiness({ state: "ready", message: "" });
        return true;
      }
      const aiStatus = res.aiService?.status;
      setServiceReadiness({
        state: "initializing",
        message:
          aiStatus === "initializing" || res.status === 503
            ? "Proctoring AI services are initializing after a cold start. Please wait a moment before starting."
            : "Proctoring services are completing startup checks. Please wait a moment.",
      });
      return false;
    } catch {
      setServiceReadiness({
        state: "unavailable",
        message: "Unable to verify proctoring service readiness right now. Please retry shortly.",
      });
      return false;
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    let retryTimer = null;

    const verify = async () => {
      const ok = await checkServiceReadiness();
      if (!cancelled && !ok) {
        retryTimer = setTimeout(verify, 4000);
      }
    };

    const initialTimer = setTimeout(verify, 0);
    return () => {
      cancelled = true;
      clearTimeout(initialTimer);
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [checkServiceReadiness]);

  // ── Helpers ────────────────────────────────────────────────────────────────

  const extractCode = (raw) => {
    if (!raw) return "";
    let clean = raw.trim().split("?")[0].split("#")[0];
    if (clean.includes("/")) {
      const parts = clean.split("/").filter(Boolean);
      clean = parts[parts.length - 1];
    }
    return clean.trim();
  };

  // ── Step 1: Load test ─────────────────────────────────────────────────────

  const fetchTestDetails = useCallback(async (code) => {
    const cleanCode = extractCode(code);
    if (!cleanCode) return;
    setError("");
    setLoading(true);
    try {
      const res = await candidateApi.getTestInfo(cleanCode);
      if (res.success) {
        setTestInfo(res.data);
        setStep(STEP_INFO);
      }
    } catch (err) {
      setTestInfo(null);
      setError(err.message || "Invalid or inactive test link");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (initialShareableLink) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      fetchTestDetails(initialShareableLink);
    }
  }, [initialShareableLink, fetchTestDetails]);

  // Re-attach media stream when returning to the Camera step
  useEffect(() => {
    if (step === STEP_CAMERA && previewVideoRef.current && mediaStreamRef.current) {
      if (previewVideoRef.current.srcObject !== mediaStreamRef.current) {
        previewVideoRef.current.srcObject = mediaStreamRef.current;
        previewVideoRef.current.play().catch(() => {});
      }
    }
  }, [step]);

  // Release check-in camera/mic stream on unmount before ExamSession mounts ProctorCamera
  useEffect(() => {
    return () => {
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((track) => track.stop());
        mediaStreamRef.current = null;
      }
    };
  }, []);

  // ── Step 2 → 3 ───────────────────────────────────────────────────────────

  const handleInfoNext = (e) => {
    e.preventDefault();
    if (!candidateName.trim() || !candidateEmail.trim()) {
      setError("Full name and email are required.");
      return;
    }
    setError("");
    setStep(STEP_CAMERA);
  };

  // ── Step 3: Camera permission + photo capture ─────────────────────────────

  const captureFromVideo = useCallback((video) => {
    if (!video || video.videoWidth === 0 || video.videoHeight === 0) {
      return null;
    }
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 480;
    const ctx = canvas.getContext("2d");
    // Capture in raw camera orientation so baseline metrics match ProctorCamera frames
    ctx.drawImage(video, 0, 0, 640, 480);
    return canvas.toDataURL("image/jpeg", 0.88);
  }, []);

  const captureSnapshotDataUrl = useCallback(
    () => captureFromVideo(previewVideoRef.current),
    [captureFromVideo]
  );

  const captureAndValidatePhoto = useCallback(
    async ({ isAuto = false } = {}) => {
      if (captureInFlightRef.current) return false;
      const snapshot = captureSnapshotDataUrl();
      if (!snapshot) {
        setCaptureState("failed");
        setBaselineStatus({
          valid: false,
          code: "CAMERA_NOT_READY",
          message: "Camera feed is initializing. Please wait a moment and try again.",
        });
        return false;
      }

      captureInFlightRef.current = true;
      setCaptureState("capturing");
      if (!isAuto) setError("");

      try {
        const res = await candidateApi.validateBaseline(snapshot);
        const validation = res?.data;
        if (validation?.valid) {
          setBaselinePhoto(snapshot);
          setPhotoConfirmed(false);
          setCaptureState("captured");
          setBaselineStatus({
            valid: true,
            code: "VALID",
            message: "Identity baseline photo verified and captured.",
          });
          setError("");
          return true;
        }

        stableValidCountRef.current = 0;
        setBaselinePhoto(null);
        setPhotoConfirmed(false);
        setCaptureState("failed");
        const rejectMsg =
          validation?.message || "Face not clearly visible. Please remove any obstructions.";
        setBaselineStatus({
          valid: false,
          code: validation?.code || "INVALID_BASELINE",
          message: rejectMsg,
        });
        if (!isAuto) setError(rejectMsg);
        return false;
      } catch (err) {
        stableValidCountRef.current = 0;
        setBaselinePhoto(null);
        setPhotoConfirmed(false);
        setCaptureState("failed");
        const errMsg = err.message || "Unable to verify identity photo with AI proctoring service.";
        setBaselineStatus({
          valid: false,
          code: "VALIDATION_ERROR",
          message: errMsg,
        });
        if (!isAuto) setError(errMsg);
        return false;
      } finally {
        captureInFlightRef.current = false;
      }
    },
    [captureSnapshotDataUrl]
  );

  // Live preview validation loop (~1.5 FPS) with 2-frame stability window before auto-capture
  useEffect(() => {
    if (step !== STEP_CAMERA || !cameraGranted || captureState === "captured") {
      return undefined;
    }

    let cancelled = false;
    let timerId = null;

    const scheduleNext = (delayMs) => {
      if (!cancelled) {
        timerId = setTimeout(runCheck, delayMs);
      }
    };

    const runCheck = async () => {
      if (cancelled) return;
      if (captureInFlightRef.current) {
        scheduleNext(500);
        return;
      }

      const frameDataUrl = captureSnapshotDataUrl();
      if (!frameDataUrl) {
        setBaselineStatus({
          valid: false,
          code: "CAMERA_NOT_READY",
          message: "Position your face within the frame.",
        });
        scheduleNext(450);
        return;
      }

      try {
        const res = await candidateApi.validateBaseline(frameDataUrl);
        if (cancelled) return;
        const validation = res?.data;

        if (validation?.valid) {
          stableValidCountRef.current += 1;
          setCaptureState((prev) => (prev === "captured" ? prev : "validating"));
          if (stableValidCountRef.current >= 2) {
            setBaselineStatus({
              valid: true,
              code: "CAPTURING",
              message: "Face verified. Capturing baseline photo...",
            });
            const ok = await captureAndValidatePhoto({ isAuto: true });
            if (ok || cancelled) return;
          } else {
            setBaselineStatus({
              valid: true,
              code: "HOLD_STEADY",
              message: "Face detected clearly. Hold steady for capture...",
            });
          }
        } else {
          stableValidCountRef.current = 0;
          setCaptureState((prev) => (prev === "captured" ? prev : "validating"));
          setBaselineStatus({
            valid: false,
            code: validation?.code || "INVALID_BASELINE",
            message: validation?.message || "Position your face within the frame.",
          });
        }
      } catch (err) {
        if (cancelled) return;
        stableValidCountRef.current = 0;
        setBaselineStatus({
          valid: false,
          code: "VALIDATION_UNAVAILABLE",
          message: err.message || "Waiting for AI face verification service...",
        });
      }

      scheduleNext(600);
    };

    stableValidCountRef.current = 0;
    timerId = setTimeout(runCheck, 500);

    return () => {
      cancelled = true;
      if (timerId) clearTimeout(timerId);
    };
  }, [step, cameraGranted, captureState, captureSnapshotDataUrl, captureAndValidatePhoto]);

  const requestMediaPermissions = async () => {
    setError("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 } },
        audio: true,
      });
      mediaStreamRef.current = stream;
      if (previewVideoRef.current) {
        previewVideoRef.current.srcObject = stream;
        previewVideoRef.current.play().catch(() => {});
      }
      stableValidCountRef.current = 0;
      setBaselinePhoto(null);
      setPhotoConfirmed(false);
      setCaptureState("validating");
      setBaselineStatus({
        valid: false,
        code: "CHECKING",
        message: "Checking camera frame...",
      });
      setCameraGranted(true);
      setMicGranted(true);
    } catch (err) {
      console.error("Media permission error:", err);
      setError(
        "Please grant camera and microphone permissions to proceed with this AI-proctored assessment."
      );
    }
  };

  const capturePhoto = () => {
    captureAndValidatePhoto({ isAuto: false });
  };

  const retakePhoto = () => {
    setError("");
    stableValidCountRef.current = 0;
    setBaselinePhoto(null);
    setPhotoConfirmed(false);
    setCaptureState("validating");
    setBaselineStatus({
      valid: false,
      code: "RETRY",
      message: "Position your face within the frame.",
    });
  };

  const proceedToConfirm = () => {
    if (captureState !== "captured" || !baselinePhoto) {
      setError(baselineStatus.message || "Please capture a valid identity photo before continuing.");
      return;
    }
    setError("");
    setStep(STEP_CONFIRM);
  };

  // ── Step 4: Confirm identity ──────────────────────────────────────────────

  const handleConfirmIdentity = () => {
    setPhotoConfirmed(true);
    setStep(STEP_READY);
  };

  const handleRetakeFromConfirm = () => {
    setError("");
    stableValidCountRef.current = 0;
    setBaselinePhoto(null);
    setPhotoConfirmed(false);
    setCaptureState("validating");
    setBaselineStatus({
      valid: false,
      code: "RETRY",
      message: "Position your face within the frame.",
    });
    setStep(STEP_CAMERA);
  };

  // Step 5 lightweight multi-frame screen-viewing gaze calibration
  const runScreenGazeCalibration = useCallback(async () => {
    const stream = mediaStreamRef.current;
    const video = calibrationVideoRef.current;
    if (!stream || !video || !cameraGranted) {
      setCalibrationStatus({
        state: "fallback",
        message: "Using confirmed baseline photo for screen gaze reference.",
      });
      return;
    }

    if (video.srcObject !== stream) {
      video.srcObject = stream;
    }
    video.play().catch(() => {});

    setCalibrationStatus({
      state: "calibrating",
      message: "Look naturally at the screen to calibrate your viewing angle...",
    });

    const sampled = [];
    for (let i = 0; i < 4; i += 1) {
      await new Promise((r) => setTimeout(r, i === 0 ? 250 : 300));
      const snap = captureFromVideo(calibrationVideoRef.current);
      if (snap) sampled.push(snap);
    }

    if (sampled.length === 0) {
      setCalibrationStatus({
        state: "fallback",
        message: "Using confirmed baseline photo for screen gaze reference.",
      });
      return;
    }

    setCalibrationFrames(sampled);
    try {
      const calRes = await candidateApi.calibrateGaze(sampled);
      const data = calRes?.data;
      if (data?.calibrated) {
        setCalibrationStatus({
          state: "ready",
          message: `Screen gaze calibrated (${data.samples_used} samples).`,
        });
      } else {
        setCalibrationStatus({
          state: "fallback",
          message: "Using baseline photo reference (look straight ahead if you recalibrate).",
        });
      }
    } catch {
      setCalibrationStatus({
        state: "fallback",
        message: "Using confirmed baseline photo for screen gaze reference.",
      });
    }
  }, [cameraGranted, captureFromVideo]);

  useEffect(() => {
    if (step !== STEP_READY) return undefined;
    const timer = setTimeout(() => {
      runScreenGazeCalibration();
    }, 150);
    return () => clearTimeout(timer);
  }, [step, runScreenGazeCalibration]);

  // ── Step 5: Start exam ────────────────────────────────────────────────────

  const handleStartExam = async (e) => {
    e.preventDefault();
    const cleanCode = extractCode(shareableLink);
    if (!testInfo || !cleanCode) {
      setError("Please enter a valid test link code.");
      return;
    }
    if (!cameraGranted || !micGranted) {
      setError("Webcam and microphone access are strictly required for proctoring.");
      return;
    }
    if (!photoConfirmed || !baselinePhoto) {
      setError("Please capture and confirm a valid identity photo before starting.");
      return;
    }

    setLoading(true);
    setError("");
    try {
      const res = await candidateApi.startAttempt({
        shareableLink: cleanCode,
        name: candidateName.trim(),
        email: candidateEmail.trim(),
        phone: candidatePhone.trim() || undefined,
        baselinePhoto,
        calibrationFrames: calibrationFrames.length > 0 ? calibrationFrames : undefined,
      });
      if (res.success) {
        if (document.documentElement.requestFullscreen) {
          document.documentElement.requestFullscreen().catch(() => {});
        }
        onStartExam(res.data);
      }
    } catch (err) {
      if (document.fullscreenElement && document.exitFullscreen) {
        document.exitFullscreen().catch(() => {});
      }
      setError(err.message || "Failed to start assessment attempt");
      if (err.status === 503) {
        checkServiceReadiness();
      } else if (err.status === 422) {
        stableValidCountRef.current = 0;
        setBaselinePhoto(null);
        setPhotoConfirmed(false);
        setCaptureState("failed");
        setBaselineStatus({
          valid: false,
          code: "INVALID_BASELINE",
          message: err.message || "Invalid baseline photo. Please capture a clear face photo.",
        });
        setStep(STEP_CAMERA);
      }
    } finally {
      setLoading(false);
    }
  };

  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <div className="container-narrow">
      {/* Header */}
      <div style={{ textAlign: "center", marginBottom: "24px" }}>
        <div style={{ display: "inline-flex", marginBottom: "12px" }}>
          <BrandMark size={44} />
        </div>
        <h1
          style={{
            fontSize: "1.65rem",
            fontWeight: 800,
            color: "var(--text-primary)",
            letterSpacing: "-0.02em",
          }}
        >
          Candidate Assessment Check-In
        </h1>
        <p style={{ color: "var(--text-secondary)", fontSize: "0.9rem", marginTop: "4px" }}>
          Complete each verification step to begin your AI-proctored examination.
        </p>
      </div>

      <StepIndicator step={step} />

      {/* Service readiness notice (shown only when services are initializing or unavailable) */}
      {(step === STEP_CAMERA || step === STEP_READY) &&
        (serviceReadiness.state === "initializing" || serviceReadiness.state === "unavailable") && (
          <div
            role="status"
            className="alert alert-warning"
            style={{
              marginBottom: "18px",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "12px",
              flexWrap: "wrap",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "10px", flex: "1 1 260px" }}>
              <AlertCircle size={18} style={{ flexShrink: 0 }} />
              <span>{serviceReadiness.message}</span>
            </div>
            <button
              type="button"
              onClick={checkServiceReadiness}
              className="btn-secondary"
              style={{ padding: "6px 12px", fontSize: "0.78rem" }}
            >
              <RefreshCw size={13} />
              Check Readiness
            </button>
          </div>
        )}

      {/* Global error */}
      {error && (
        <div role="alert" className="alert alert-danger" style={{ marginBottom: "18px", alignItems: "center" }}>
          <AlertCircle size={18} style={{ flexShrink: 0 }} />
          <span>{error}</span>
        </div>
      )}

      {/* ── STEP 1: Enter code ───────────────────────────────────────────── */}
      {step === STEP_CODE && (
        <div className="surface-card" style={{ padding: "28px" }}>
          <h2 style={{ fontSize: "1.125rem", fontWeight: 700, marginBottom: "6px", color: "var(--text-primary)" }}>
            Enter Assessment Invitation Code
          </h2>
          <p style={{ fontSize: "0.875rem", color: "var(--text-secondary)", marginBottom: "18px" }}>
            Paste the invitation code or full link shared by your institution or recruiter.
          </p>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "10px" }}>
            <input
              type="text"
              aria-label="Assessment invitation code"
              placeholder="e.g. a19dbcf7cbec"
              value={shareableLink}
              onChange={(e) => setShareableLink(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && fetchTestDetails(shareableLink)}
              className="form-input"
              style={{ flex: "1 1 240px" }}
            />
            <button
              type="button"
              onClick={() => fetchTestDetails(shareableLink)}
              disabled={loading || !shareableLink}
              className="btn-primary"
              style={{ minWidth: "110px" }}
            >
              {loading ? "Searching…" : "Lookup"}
            </button>
          </div>
        </div>
      )}

      {/* ── STEP 2: Candidate info ───────────────────────────────────────── */}
      {step === STEP_INFO && testInfo && (
        <form onSubmit={handleInfoNext} style={{ display: "flex", flexDirection: "column", gap: "18px" }}>
          {/* Test card */}
          <div
            className="surface-card"
            style={{
              padding: "22px",
              borderColor: "var(--brand-border)",
              background: "#ffffff",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "12px", marginBottom: "10px" }}>
              <div>
                <span className="badge badge-indigo" style={{ marginBottom: "6px" }}>
                  VERIFIED EXAM
                </span>
                <h2 style={{ fontSize: "1.25rem", fontWeight: 800, color: "var(--text-primary)" }}>
                  {testInfo.title}
                </h2>
                <p style={{ color: "var(--text-secondary)", fontSize: "0.875rem", marginTop: "4px" }}>
                  {testInfo.description || "Answer all multiple-choice questions within the allocated time."}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setStep(STEP_CODE);
                  setTestInfo(null);
                }}
                className="btn-ghost"
                style={{ fontSize: "0.8rem", padding: "4px 8px" }}
              >
                Change
              </button>
            </div>
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: "10px 18px",
                fontSize: "0.83rem",
                color: "var(--text-secondary)",
                borderTop: "1px solid var(--border-subtle)",
                paddingTop: "12px",
              }}
            >
              <span style={{ display: "inline-flex", alignItems: "center", gap: "5px", color: "var(--brand-primary)" }}>
                <Clock size={14} />
                <strong>{testInfo.durationMinutes} min</strong>
              </span>
              <span>•</span>
              <span>
                <strong>{testInfo.questionsCount}</strong> Questions
              </span>
              <span>•</span>
              <span>
                <strong>{testInfo.totalMarks}</strong> Marks
              </span>
            </div>
          </div>

          {/* Candidate Fields */}
          <div className="surface-card" style={{ padding: "24px" }}>
            <h3 style={{ fontSize: "1.05rem", fontWeight: 700, marginBottom: "16px", color: "var(--text-primary)" }}>
              Candidate Information
            </h3>
            <div className="grid-2" style={{ gap: "14px" }}>
              <div className="span-2-mobile-reset" style={{ gridColumn: "span 2" }}>
                <label htmlFor="cand-name" className="form-label">
                  Full Legal Name *
                </label>
                <input
                  id="cand-name"
                  type="text"
                  required
                  placeholder="Jane Doe"
                  value={candidateName}
                  onChange={(e) => setCandidateName(e.target.value)}
                  className="form-input"
                />
              </div>
              <div>
                <label htmlFor="cand-email" className="form-label">
                  Email Address *
                </label>
                <input
                  id="cand-email"
                  type="email"
                  required
                  placeholder="jane@university.edu"
                  value={candidateEmail}
                  onChange={(e) => setCandidateEmail(e.target.value)}
                  className="form-input"
                />
              </div>
              <div>
                <label htmlFor="cand-phone" className="form-label">
                  Phone (Optional)
                </label>
                <input
                  id="cand-phone"
                  type="tel"
                  placeholder="+1 555 000 0000"
                  value={candidatePhone}
                  onChange={(e) => setCandidatePhone(e.target.value)}
                  className="form-input"
                />
              </div>
            </div>
          </div>

          <button type="submit" className="btn-primary" style={{ padding: "13px", fontSize: "0.95rem" }}>
            Continue to Camera Setup <ArrowRight size={17} />
          </button>
        </form>
      )}

      {/* ── STEP 3: Camera + photo capture ──────────────────────────────── */}
      {step === STEP_CAMERA && (
        <div style={{ display: "flex", flexDirection: "column", gap: "18px" }}>
          <div className="surface-card" style={{ padding: "24px" }}>
            <h2 style={{ fontSize: "1.1rem", fontWeight: 700, marginBottom: "6px", color: "var(--text-primary)" }}>
              Identity Photo & Hardware Check
            </h2>
            <p style={{ fontSize: "0.875rem", color: "var(--text-secondary)", marginBottom: "20px" }}>
              IntelliScreen captures a baseline photo to verify your identity during the exam. Sit
              in a well-lit area and look directly at the camera.
            </p>

            <div className="camera-setup-grid">
              {/* Live camera feed (video surface stays dark for legibility) */}
              <div
                style={{
                  position: "relative",
                  width: "100%",
                  aspectRatio: "4/3",
                  background: "#0f172a",
                  borderRadius: "var(--radius-md)",
                  overflow: "hidden",
                  border:
                    captureState === "captured"
                      ? "2px solid var(--success)"
                      : "1px solid var(--border-strong)",
                }}
              >
                <video
                  ref={previewVideoRef}
                  muted
                  playsInline
                  style={{ width: "100%", height: "100%", objectFit: "cover", transform: "scaleX(-1)" }}
                />

                {/* Overlay face guide */}
                {cameraGranted && captureState !== "captured" && (
                  <div
                    style={{
                      position: "absolute",
                      inset: 0,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      pointerEvents: "none",
                    }}
                  >
                    <div
                      style={{
                        width: "42%",
                        aspectRatio: "3/4",
                        border: `2px dashed ${
                          baselineStatus.valid ? "#34d399" : "rgba(251, 191, 36, 0.85)"
                        }`,
                        borderRadius: "50%",
                      }}
                    />
                  </div>
                )}

                {/* Real-time pre-capture validation feedback banner */}
                {cameraGranted && captureState !== "captured" && (
                  <div
                    data-testid="baseline-feedback"
                    style={{
                      position: "absolute",
                      bottom: "10px",
                      left: "10px",
                      right: "10px",
                      background: baselineStatus.valid
                        ? "rgba(5, 150, 105, 0.92)"
                        : "rgba(15, 23, 42, 0.88)",
                      border: `1px solid ${
                        baselineStatus.valid ? "#34d399" : "rgba(251, 191, 36, 0.7)"
                      }`,
                      color: baselineStatus.valid ? "#ffffff" : "#fef3c7",
                      fontSize: "0.76rem",
                      fontWeight: 600,
                      padding: "7px 10px",
                      borderRadius: "var(--radius-sm)",
                      textAlign: "center",
                    }}
                  >
                    {baselineStatus.message}
                  </div>
                )}

                {/* Capturing flash overlay */}
                {captureState === "capturing" && (
                  <div
                    style={{
                      position: "absolute",
                      inset: 0,
                      background: "rgba(255,255,255,0.22)",
                    }}
                  />
                )}

                {!cameraGranted && (
                  <div
                    style={{
                      position: "absolute",
                      inset: 0,
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      justifyContent: "center",
                      background: "#f1f5f9",
                      padding: "20px",
                      textAlign: "center",
                    }}
                  >
                    <Camera size={34} color="var(--text-muted)" style={{ marginBottom: "10px" }} />
                    <span style={{ fontSize: "0.86rem", fontWeight: 600, color: "var(--text-secondary)" }}>
                      Camera preview inactive
                    </span>
                    <span style={{ fontSize: "0.78rem", color: "var(--text-muted)", marginTop: "4px" }}>
                      Click &ldquo;Grant Camera & Mic&rdquo; to start verification
                    </span>
                  </div>
                )}

                {/* Captured badge */}
                {captureState === "captured" && (
                  <div
                    style={{
                      position: "absolute",
                      bottom: "10px",
                      left: "50%",
                      transform: "translateX(-50%)",
                      background: "rgba(5, 150, 105, 0.94)",
                      color: "#ffffff",
                      fontSize: "0.72rem",
                      fontWeight: 700,
                      padding: "4px 12px",
                      borderRadius: "99px",
                      letterSpacing: "0.04em",
                    }}
                  >
                    ✓ PHOTO CAPTURED
                  </div>
                )}
              </div>

              {/* Checklist + Controls */}
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: "12px",
                  background: "var(--bg-primary)",
                  border: "1px solid var(--border-subtle)",
                  borderRadius: "var(--radius-md)",
                  padding: "16px",
                }}
              >
                <div style={{ fontSize: "0.75rem", fontWeight: 700, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.04em" }}>
                  Readiness Checklist
                </div>

                {[
                  { ok: cameraGranted, label: "Webcam Stream" },
                  { ok: micGranted, label: "Microphone" },
                  { ok: captureState === "captured", label: "Reference Photo" },
                ].map((item) => (
                  <div
                    key={item.label}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "10px",
                      fontSize: "0.88rem",
                      fontWeight: 500,
                      color: item.ok ? "var(--text-primary)" : "var(--text-secondary)",
                    }}
                  >
                    <CheckCircle2
                      size={17}
                      color={item.ok ? "var(--success)" : "var(--border-strong)"}
                    />
                    <span>{item.label}</span>
                  </div>
                ))}

                <div style={{ marginTop: "4px" }}>
                  {!cameraGranted ? (
                    <button
                      type="button"
                      onClick={requestMediaPermissions}
                      className="btn-primary"
                      style={{ width: "100%", padding: "10px 14px" }}
                    >
                      <Camera size={15} />
                      Grant Camera & Mic
                    </button>
                  ) : captureState === "captured" ? (
                    <button
                      type="button"
                      onClick={retakePhoto}
                      className="btn-secondary"
                      style={{ width: "100%", padding: "9px 14px", fontSize: "0.84rem" }}
                    >
                      <RefreshCw size={14} />
                      Retake Photo
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={capturePhoto}
                      disabled={captureState === "capturing"}
                      className="btn-secondary"
                      style={{ width: "100%", padding: "9px 14px", fontSize: "0.84rem" }}
                    >
                      {captureState === "capturing" ? "Verifying Photo…" : "Capture Photo"}
                    </button>
                  )}
                </div>

                <p style={{ fontSize: "0.78rem", color: "var(--text-muted)", lineHeight: 1.5 }}>
                  Make sure your full face is visible, evenly lit, and centered in the oval guide.
                </p>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={proceedToConfirm}
            disabled={captureState !== "captured"}
            className="btn-primary"
            style={{ padding: "13px", fontSize: "0.95rem" }}
          >
            Review Identity Photo <ArrowRight size={17} />
          </button>
        </div>
      )}

      {/* ── STEP 4: "Is this you?" confirmation ─────────────────────────── */}
      {step === STEP_CONFIRM && baselinePhoto && (
        <div className="surface-card" style={{ padding: "28px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "10px" }}>
            <UserCheck size={22} color="var(--brand-primary)" />
            <h2 style={{ fontSize: "1.15rem", fontWeight: 700, color: "var(--text-primary)" }}>
              Is this you?
            </h2>
          </div>
          <p style={{ fontSize: "0.88rem", color: "var(--text-secondary)", marginBottom: "22px", lineHeight: 1.55 }}>
            This photo will serve as your identity baseline throughout the exam. Live frames will be
            verified against this reference. If it is blurry or obstructed, please retake it.
          </p>

          {/* Photo preview */}
          <div style={{ display: "flex", justifyContent: "center", marginBottom: "22px" }}>
            <div
              style={{
                position: "relative",
                width: "240px",
                height: "180px",
                borderRadius: "var(--radius-lg)",
                overflow: "hidden",
                border: "2px solid var(--brand-border)",
                boxShadow: "var(--shadow-md)",
                background: "#0f172a",
              }}
            >
              <img
                src={baselinePhoto}
                alt="Captured candidate reference"
                style={{ width: "100%", height: "100%", objectFit: "cover", transform: "scaleX(-1)" }}
              />
              <div
                style={{
                  position: "absolute",
                  bottom: "8px",
                  left: "50%",
                  transform: "translateX(-50%)",
                  background: "rgba(15, 23, 42, 0.82)",
                  color: "#ffffff",
                  fontSize: "0.68rem",
                  fontWeight: 700,
                  padding: "3px 10px",
                  borderRadius: "99px",
                  letterSpacing: "0.05em",
                  whiteSpace: "nowrap",
                }}
              >
                REFERENCE PHOTO
              </div>
            </div>
          </div>

          <div
            style={{
              background: "var(--brand-tint)",
              border: "1px solid var(--brand-border)",
              borderRadius: "var(--radius-md)",
              padding: "10px 14px",
              fontSize: "0.82rem",
              color: "var(--brand-primary)",
              fontWeight: 500,
              marginBottom: "20px",
              textAlign: "center",
            }}
          >
            ✓ Face clearly visible &nbsp;•&nbsp; ✓ Well lit &nbsp;•&nbsp; ✓ No hat or sunglasses
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", gap: "12px" }}>
            <button
              type="button"
              onClick={handleRetakeFromConfirm}
              className="btn-secondary"
              style={{ flex: "1 1 160px", padding: "11px 16px" }}
            >
              <RefreshCw size={15} />
              Retake Photo
            </button>
            <button
              type="button"
              onClick={handleConfirmIdentity}
              className="btn-primary"
              style={{ flex: "1.5 1 220px", padding: "11px 16px" }}
            >
              <UserCheck size={16} />
              Yes, This Is Me — Confirm
            </button>
          </div>
        </div>
      )}

      {/* ── STEP 5: Ready to start ───────────────────────────────────────── */}
      {step === STEP_READY && (
        <form onSubmit={handleStartExam} style={{ display: "flex", flexDirection: "column", gap: "18px" }}>
          <video ref={calibrationVideoRef} muted playsInline style={{ display: "none" }} />

          <div className="surface-card" style={{ padding: "26px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "12px", marginBottom: "18px" }}>
              <div
                style={{
                  width: "40px",
                  height: "40px",
                  borderRadius: "50%",
                  background: "var(--success-bg)",
                  border: "1px solid var(--success-border)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  flexShrink: 0,
                }}
              >
                <CheckCircle2 size={21} color="var(--success)" />
              </div>
              <div>
                <h2 style={{ fontSize: "1.08rem", fontWeight: 700, color: "var(--text-primary)" }}>
                  All checks passed — you&apos;re ready
                </h2>
                <p style={{ fontSize: "0.84rem", color: "var(--text-secondary)" }}>
                  Your identity is verified. The exam will launch in fullscreen mode.
                </p>
              </div>
            </div>

            {/* Screen-viewing gaze calibration status */}
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "12px",
                padding: "12px 14px",
                marginBottom: "16px",
                borderRadius: "var(--radius-md)",
                background:
                  calibrationStatus.state === "ready" ? "var(--success-bg)" : "var(--brand-tint)",
                border: `1px solid ${
                  calibrationStatus.state === "ready"
                    ? "var(--success-border)"
                    : "var(--brand-border)"
                }`,
                fontSize: "0.83rem",
                color:
                  calibrationStatus.state === "ready"
                    ? "var(--success-text)"
                    : "var(--brand-primary)",
              }}
            >
              <span style={{ display: "inline-flex", alignItems: "center", gap: "8px", fontWeight: 500 }}>
                <Eye size={15} />
                {calibrationStatus.message}
              </span>
              <button
                type="button"
                onClick={runScreenGazeCalibration}
                disabled={calibrationStatus.state === "calibrating"}
                className="btn-secondary"
                style={{ padding: "5px 11px", fontSize: "0.76rem", whiteSpace: "nowrap" }}
              >
                <RefreshCw size={12} />
                {calibrationStatus.state === "calibrating" ? "Calibrating…" : "Recalibrate Gaze"}
              </button>
            </div>

            {/* Summary */}
            <div className="grid-2" style={{ gap: "10px" }}>
              {[
                { icon: <User size={15} color="var(--text-muted)" />, label: "Candidate", value: candidateName },
                { icon: <CheckCircle2 size={15} color="var(--success)" />, label: "Camera & Mic", value: "Active" },
                { icon: <UserCheck size={15} color="var(--brand-primary)" />, label: "Identity", value: "Confirmed ✓" },
                { icon: <Clock size={15} color="var(--text-muted)" />, label: "Duration", value: `${testInfo?.durationMinutes} min` },
              ].map(({ icon, label, value }) => (
                <div
                  key={label}
                  className="surface-card-muted"
                  style={{
                    padding: "10px 14px",
                    display: "flex",
                    alignItems: "center",
                    gap: "10px",
                  }}
                >
                  <span>{icon}</span>
                  <div>
                    <div style={{ fontSize: "0.72rem", color: "var(--text-muted)", fontWeight: 600 }}>
                      {label}
                    </div>
                    <div style={{ fontSize: "0.87rem", color: "var(--text-primary)", fontWeight: 600 }}>
                      {value}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <button
            type="submit"
            disabled={
              loading ||
              serviceReadiness.state === "initializing" ||
              serviceReadiness.state === "unavailable"
            }
            className="btn-primary"
            style={{ padding: "14px", fontSize: "1rem" }}
          >
            {loading
              ? "Initializing Proctored Session…"
              : serviceReadiness.state === "initializing"
              ? "Waiting for Proctoring Services…"
              : "Begin Proctored Examination"}
            {!loading && serviceReadiness.state !== "initializing" && <ArrowRight size={18} />}
          </button>

          <p style={{ fontSize: "0.78rem", color: "var(--text-muted)", textAlign: "center", lineHeight: 1.5 }}>
            By starting, you confirm that you are the registered candidate and consent to AI-based
            proctoring monitoring for the duration of this assessment.
          </p>
        </form>
      )}
    </div>
  );
};
