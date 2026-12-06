import axios from "axios";
import mongoose from "mongoose";
import { Server } from "socket.io";
import AnomalyLog from "../models/AnomalyLog.js";
import ProctoringSession from "../models/ProctoringSession.js";
import TestAttempt from "../models/TestAttempt.js";
import { getCorsOptions } from "../utils/cors.js";
import { verifyCandidateToken } from "../utils/token.js";
import { closeAiSession, getAiAuthHeaders } from "../utils/aiClient.js";

// Cooldown between successive strikes to allow candidate to see warning and correct posture
const STRIKE_COOLDOWN_MS = process.env.STRIKE_COOLDOWN_MS
  ? parseInt(process.env.STRIKE_COOLDOWN_MS, 10)
  : 15000;

const MAX_BASE64_MEDIA_CHARS = 4_000_000;
const ACTIVE_AUDIO_FRESHNESS_MS = 4000;
const CRITICAL_VISION_ANOMALIES = new Set(["prohibited_object", "identity_mismatch", "multiple_faces"]);

// Ephemeral in-memory map tracking currently active audio anomaly per attemptId.
// Cleared immediately on any subsequent clean/silent audio chunk so ended audio NEVER causes delayed strikes.
const activeAudioByAttempt = new Map();

export const inferAnomalyModality = (anomalyType) => {
  if (
    [
      "speaking_detected",
      "whisper_detected",
      "suspicious_keywords",
      "secondary_voice",
      "excessive_noise",
      "audio_anomaly",
      "microphone_interruption",
    ].includes(anomalyType)
  ) {
    return "audio";
  }
  if (["tab_switch", "fullscreen_exit"].includes(anomalyType)) {
    return "client";
  }
  return "vision";
};

const consolidateSuppressedLog = async ({
  session,
  anomalyType,
  severity,
  message,
  confidence,
  metadata,
  lastStrikeTime,
  elapsedMs,
  now,
}) => {
  const queryWindowStart = lastStrikeTime || new Date(now.getTime() - STRIKE_COOLDOWN_MS);
  const existingSuppressed = await AnomalyLog.findOne({
    attemptId: session.attemptId,
    sessionId: session._id,
    type: anomalyType,
    strikeIssued: false,
    detectedAt: { $gte: queryWindowStart },
  }).sort({ detectedAt: -1 });

  if (existingSuppressed) {
    const nextOccurrences = (existingSuppressed.metadata?.occurrences || 1) + 1;
    const updatedMeta = {
      ...(existingSuppressed.metadata || {}),
      ...metadata,
      cooldownSuppressed: true,
      eventStatus: "cooldown_suppressed",
      elapsedMs,
      occurrences: nextOccurrences,
      firstObservedAt: existingSuppressed.metadata?.firstObservedAt || existingSuppressed.detectedAt,
      lastObservedAt: now,
    };
    const consolidatedLog = await AnomalyLog.findByIdAndUpdate(
      existingSuppressed._id,
      {
        $set: {
          detectedAt: now,
          message: `[Active Warning x${nextOccurrences}] ${message}`,
          metadata: updatedMeta,
        },
      },
      { returnDocument: "after" }
    );
    return { session, anomalyLog: consolidatedLog, cooldownSuppressed: true, consolidated: true };
  }

  const suppressedLog = await AnomalyLog.create({
    attemptId: session.attemptId,
    sessionId: session._id,
    type: anomalyType,
    severity,
    message: `[Active Warning] ${message}`,
    confidence,
    strikeIssued: false,
    strikeNumber: session.strikes >= 1 ? session.strikes : null,
    detectedAt: now,
    metadata: {
      ...metadata,
      cooldownSuppressed: true,
      eventStatus: "cooldown_suppressed",
      elapsedMs,
      occurrences: 1,
      firstObservedAt: now,
      lastObservedAt: now,
    },
  });

  return { session, anomalyLog: suppressedLog, cooldownSuppressed: true, consolidated: false };
};

const rehydrateAiSession = async (pythonServiceUrl, sessionId, attemptId, existingSessionDoc = null) => {
  if (!pythonServiceUrl) return false;
  const sessionDoc =
    existingSessionDoc ||
    (await ProctoringSession.findById(sessionId).select("baselinePhoto gazeCalibration status"));
  if (!sessionDoc || sessionDoc.status === "terminated" || sessionDoc.status === "completed") {
    return false;
  }
  try {
    await axios.post(
      `${pythonServiceUrl}/sessions/start`,
      {
        session_id: String(sessionDoc._id),
        candidate_id: `cand_${attemptId}`,
        test_id: "mcq_test",
        baseline_photo: sessionDoc.baselinePhoto || null,
        require_baseline: Boolean(sessionDoc.baselinePhoto),
        gaze_calibration: sessionDoc.gazeCalibration || null,
      },
      { headers: getAiAuthHeaders(), timeout: 8000 }
    );
    return true;
  } catch {
    return false;
  }
};

// Serialize anomaly enforcement and submission per attemptId to prevent race conditions
const attemptLocks = new Map();
export const withAttemptLock = async (attemptId, fn) => {
  const key = String(attemptId);
  const prev = attemptLocks.get(key) || Promise.resolve();
  let release;
  const next = new Promise((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => next);
  attemptLocks.set(key, chained);
  try {
    await prev;
    return await fn();
  } finally {
    release();
    if (attemptLocks.get(key) === chained) {
      attemptLocks.delete(key);
    }
  }
};

// Helper to record an anomaly and enforce the 3-strike rule
export const handleAnomalyEnforcement = async (
  io,
  socket,
  { attemptId, sessionId, anomalyType, message, severity = "medium", confidence = 0.9, metadata = {}, modality = null }
) => {
  return withAttemptLock(attemptId, async () => {
    try {
      const orConditions = [{ attemptId }];
      if (sessionId && mongoose.Types.ObjectId.isValid(sessionId)) {
        orConditions.unshift({ _id: sessionId });
      }
      const session = await ProctoringSession.findOne({
        $or: orConditions,
      });

      if (!session) {
        console.warn(`[Proctoring] Session not found for attempt: ${attemptId}`);
        return;
      }

      if (session.status === "terminated" || session.status === "completed") {
        activeAudioByAttempt.delete(String(session.attemptId));
        return;
      }

      const resolvedModality = modality || inferAnomalyModality(anomalyType);
      const now = new Date();
      const lastStrikeTime = session.lastStrikeAt ? new Date(session.lastStrikeAt) : null;
      const elapsedMs = lastStrikeTime ? now.getTime() - lastStrikeTime.getTime() : STRIKE_COOLDOWN_MS;

      // Fairness cooldown check: prevent rapid-fire strikes within STRIKE_COOLDOWN_MS
      if (!metadata.bypassCooldown && lastStrikeTime && elapsedMs < STRIKE_COOLDOWN_MS) {
        console.log(
          `[Proctoring] Strike cooldown active (${Math.round((STRIKE_COOLDOWN_MS - elapsedMs) / 1000)}s remaining). Anomaly consolidated without incrementing strikes.`
        );
        return await consolidateSuppressedLog({
          session,
          anomalyType,
          severity,
          message,
          confidence,
          metadata,
          lastStrikeTime,
          elapsedMs,
          now,
        });
      }

      // Cross-modality fairness arbitration:
      // Prevent high-frequency 500ms non-critical vision frames from starving an actively ongoing
      // audio anomaly right as cooldown expires when the previous strike already came from vision.
      const arbitrationWindowMs = Math.min(3500, STRIKE_COOLDOWN_MS);
      if (
        !metadata.bypassCooldown &&
        resolvedModality === "vision" &&
        !CRITICAL_VISION_ANOMALIES.has(anomalyType) &&
        session.lastStrikeModality === "vision" &&
        elapsedMs < STRIKE_COOLDOWN_MS + arbitrationWindowMs
      ) {
        const activeAudio = activeAudioByAttempt.get(String(session.attemptId));
        if (activeAudio && now.getTime() - activeAudio.detectedAt <= ACTIVE_AUDIO_FRESHNESS_MS) {
          console.log(
            `[Proctoring] Non-critical vision '${anomalyType}' yielded cooldown slot to active audio anomaly '${activeAudio.anomalyType}'.`
          );
          await consolidateSuppressedLog({
            session,
            anomalyType,
            severity,
            message,
            confidence,
            metadata: { ...metadata, yieldedToActiveAudio: true },
            lastStrikeTime,
            elapsedMs,
            now,
          });
          // Immediately promote the active ongoing audio anomaly to receive this fair strike slot
          anomalyType = activeAudio.anomalyType;
          message = activeAudio.message;
          severity = activeAudio.severity;
          confidence = activeAudio.confidence;
          metadata = { ...activeAudio.metadata, promotedAfterVisionYield: true };
        }
      }

      const finalModality = inferAnomalyModality(anomalyType);
      if (finalModality === "audio") {
        activeAudioByAttempt.delete(String(session.attemptId));
      }

      // Atomically increment strikes only if session is still active/warning/disconnected
      const newStrikeCount = Math.min(session.strikes + 1, 3);
      const isTerminated = newStrikeCount >= 3;
      const terminationReason = isTerminated
        ? `Exceeded maximum strikes (3/3): ${message}`
        : session.terminationReason;

      const updatedSession = await ProctoringSession.findOneAndUpdate(
        {
          _id: session._id,
          status: { $nin: ["terminated", "completed"] },
          strikes: session.strikes,
        },
        {
          $set: {
            strikes: newStrikeCount,
            lastStrikeAt: now,
            lastStrikeModality: finalModality,
            lastActivityAt: now,
            status: isTerminated ? "terminated" : "warning",
            ...(isTerminated
              ? { terminatedAt: now, terminationReason, baselinePhoto: null }
              : {}),
          },
        },
        { returnDocument: "after" }
      );

      if (!updatedSession) {
        return;
      }

      if (isTerminated) {
        await TestAttempt.findOneAndUpdate(
          { _id: updatedSession.attemptId, status: "in_progress" },
          { status: "terminated" }
        );
        await closeAiSession(updatedSession._id);
      }

      // Log the anomaly in database
      const anomalyLog = await AnomalyLog.create({
        attemptId: updatedSession.attemptId,
        sessionId: updatedSession._id,
        type: anomalyType,
        severity,
        message,
        confidence,
        strikeIssued: true,
        strikeNumber: updatedSession.strikes,
        detectedAt: now,
        metadata: {
          ...metadata,
          eventStatus: "strike_enforced",
          occurrences: 1,
        },
      });

      const roomName = `attempt_${updatedSession.attemptId}`;

      if (isTerminated) {
        console.log(`[Proctoring] Strike 3/3 reached. Force terminating attempt ${updatedSession.attemptId}`);
        io.to(roomName).emit("force_terminate", {
          reason: updatedSession.terminationReason,
          strikes: updatedSession.strikes,
          maxStrikes: 3,
          anomaly: {
            type: anomalyType,
            message,
            detectedAt: anomalyLog.detectedAt,
          },
        });
      } else {
        console.log(`[Proctoring] Strike ${updatedSession.strikes}/3 issued for attempt ${updatedSession.attemptId}: ${anomalyType}`);
        io.to(roomName).emit("warning_issued", {
          strike: updatedSession.strikes,
          maxStrikes: 3,
          message,
          anomalyType,
          detectedAt: anomalyLog.detectedAt,
        });
      }

      if (socket && updatedSession.lastStrikeAt) {
        socket.lastStrikeAtMs = new Date(updatedSession.lastStrikeAt).getTime();
      }

      return { session: updatedSession, anomalyLog, cooldownSuppressed: false };
    } catch (error) {
      console.error("[Proctoring] Error during anomaly enforcement:", error);
    }
  });
};

export const initializeSocket = (httpServer) => {
  const io = new Server(httpServer, {
    cors: getCorsOptions(),
    maxHttpBufferSize: 5e6, // 5MB for canvas frame snapshots
  });

  io.on("connection", (socket) => {
    console.log(`[Socket] Candidate client connected: ${socket.id}`);

    // Join room corresponding to candidate's test attempt
    socket.on("join_proctoring", async ({ attemptId, sessionId, candidateToken } = {}) => {
      if (
        !attemptId ||
        !mongoose.Types.ObjectId.isValid(attemptId) ||
        !sessionId ||
        !mongoose.Types.ObjectId.isValid(sessionId)
      ) {
        socket.emit("proctoring_error", { message: "Invalid attemptId or sessionId" });
        return;
      }

      const rawToken = socket.handshake?.auth?.token || candidateToken;
      if (!rawToken) {
        socket.emit("proctoring_error", { message: "Unauthorized: Missing candidate session token" });
        return;
      }

      try {
        const decoded = verifyCandidateToken(rawToken);
        if (
          String(decoded.attemptId) !== String(attemptId) ||
          String(decoded.sessionId) !== String(sessionId)
        ) {
          socket.emit("proctoring_error", { message: "Unauthorized: Token does not match session" });
          return;
        }
      } catch {
        socket.emit("proctoring_error", { message: "Unauthorized: Invalid candidate session token" });
        return;
      }

      try {
        const [sessionCheck, attemptCheck] = await Promise.all([
          ProctoringSession.findOne({ attemptId }),
          TestAttempt.findById(attemptId).select("status expiresAt"),
        ]);
        if (!sessionCheck || !attemptCheck) {
          socket.emit("proctoring_error", { message: "Proctoring session not found" });
          return;
        }
        if (String(sessionCheck._id) !== String(sessionId)) {
          socket.emit("proctoring_error", { message: "Session ID mismatch" });
          return;
        }
        if (sessionCheck.status === "terminated" || attemptCheck.status === "terminated") {
          socket.emit("force_terminate", {
            reason: sessionCheck.terminationReason || "Session already terminated",
            strikes: sessionCheck.strikes,
            maxStrikes: 3,
          });
          return;
        }
        if (attemptCheck.status !== "in_progress") {
          socket.emit("proctoring_error", { message: "Test attempt is no longer active" });
          return;
        }

        const sessionRecord = await ProctoringSession.findOneAndUpdate(
          { _id: sessionCheck._id, status: { $nin: ["terminated", "completed"] } },
          { socketId: socket.id, lastActivityAt: new Date() },
          { returnDocument: "after" }
        );
        if (!sessionRecord) return;

        const roomName = `attempt_${attemptId}`;
        socket.join(roomName);
        socket.attemptId = String(attemptId);
        socket.sessionId = String(sessionRecord._id);

        console.log(`[Socket] Socket ${socket.id} joined room ${roomName}`);
        socket.emit("joined_session", {
          attemptId,
          status: "connected",
          sessionStatus: sessionRecord.status,
          strikes: sessionRecord.strikes,
          maxStrikes: sessionRecord.maxStrikes,
          message: "Real-time proctoring connection established",
        });

        // Initialize session in Python AI service with candidate baseline photo
        const pythonServiceUrl = process.env.PYTHON_AI_SERVICE_URL;
        if (pythonServiceUrl) {
          rehydrateAiSession(pythonServiceUrl, sessionRecord._id, attemptId, sessionRecord).then(
            (ok) => {
              if (!ok && !socket.disconnected) {
                socket.aiDegraded = true;
                socket.emit("proctoring_status", {
                  status: "degraded",
                  message: "Proctoring AI monitor is initializing; your exam continues safely.",
                });
              }
            }
          );
        }
      } catch (err) {
        console.error("[Socket] Error registering socketId in session:", err.message);
      }
    });

    // Ingest periodic webcam frame snapshots (1-2 FPS Base64 string)
    socket.on("media_frame", async (data) => {
      const { attemptId, frameBase64, timestamp = Date.now(), frameIndex = 0, includeDiagnostics = false } = data || {};

      if (!socket.attemptId || !attemptId || String(attemptId) !== socket.attemptId) return;
      if (typeof frameBase64 !== "string" || frameBase64.length === 0 || frameBase64.length > MAX_BASE64_MEDIA_CHARS) {
        return;
      }

      const boundSessionId = socket.sessionId;
      const pythonServiceUrl = process.env.PYTHON_AI_SERVICE_URL;

      // If Python AI microservice is configured, forward frame
      if (pythonServiceUrl) {
        try {
          const aiResponse = await axios.post(
            `${pythonServiceUrl}/sessions/${boundSessionId}/frame-base64`,
            {
              image_base64: frameBase64,
              frame_index: frameIndex,
              timestamp_ms: timestamp,
              include_diagnostics: process.env.NODE_ENV !== "production" && Boolean(includeDiagnostics),
            },
            {
              headers: {
                ...getAiAuthHeaders(),
                "X-Require-Existing-Session": "true",
              },
              timeout: 2500,
            }
          );

          if (socket.disconnected) return;
          if (socket.aiDegraded) {
            socket.aiDegraded = false;
            socket.emit("proctoring_status", { status: "connected" });
          }

          const {
            face_detected,
            face_count,
            is_looking_away,
            head_pose_deviated,
            secondary_person_detected,
            phone_detected,
            is_malpractice_flagged,
            anomaly_type,
            message: aiMessage,
            examinee_verified = true,
            severity,
            diagnostics,
          } = aiResponse.data;

          let enforcementResult = null;
          if (is_malpractice_flagged) {
            let anomalyType = anomaly_type || null;
            let message = aiMessage || null;

            if (!anomalyType) {
              if (phone_detected) {
                anomalyType = "prohibited_object";
                message = "Mobile phone or unauthorized electronic device detected in frame";
              } else if (examinee_verified === false) {
                anomalyType = "identity_mismatch";
                message = "Examinee verification failed: detected candidate face does not match baseline photo";
              } else if (secondary_person_detected || face_count > 1) {
                anomalyType = "multiple_faces";
                message = "Multiple faces / unauthorized person detected in frame";
              } else if (!face_detected) {
                anomalyType = "no_face_detected";
                message = "Candidate face is not detected in camera frame";
              } else if (is_looking_away) {
                anomalyType = "gaze_deviation";
                message = "Candidate gaze remained off-screen beyond allowed tolerance";
              } else if (head_pose_deviated) {
                anomalyType = "head_pose_deviation";
                message = "Candidate head orientation turned away from screen";
              }
            }

            // Do not enforce generic unattributable flags without a real anomaly
            if (anomalyType) {
              const normalizedSeverity = (severity || "medium").toLowerCase();
              const finalSeverity =
                normalizedSeverity === "critical"
                  ? "high"
                  : ["low", "medium", "high"].includes(normalizedSeverity)
                  ? normalizedSeverity
                  : "medium";

              enforcementResult = await handleAnomalyEnforcement(io, socket, {
                attemptId: socket.attemptId,
                sessionId: boundSessionId,
                anomalyType,
                message: message || `Proctoring anomaly detected: ${anomalyType}`,
                severity: finalSeverity,
                modality: "vision",
              });
            }
          }

          if (process.env.NODE_ENV !== "production" && diagnostics) {
            const elapsedSinceStrike = socket.lastStrikeAtMs ? Date.now() - socket.lastStrikeAtMs : STRIKE_COOLDOWN_MS;
            const remainingCooldownSec =
              socket.lastStrikeAtMs && elapsedSinceStrike < STRIKE_COOLDOWN_MS
                ? Number(((STRIKE_COOLDOWN_MS - elapsedSinceStrike) / 1000).toFixed(1))
                : 0;
            socket.emit("gaze_diagnostics", {
              ...diagnostics,
              cooldown_suppressed: Boolean(enforcementResult?.cooldownSuppressed),
              cooldown_remaining_sec: remainingCooldownSec,
            });
          }
        } catch (axiosErr) {
          if (axiosErr.response?.status === 409 && !socket.aiRehydrating) {
            socket.aiRehydrating = true;
            socket.aiDegraded = true;
            socket.emit("proctoring_status", {
              status: "reconnecting",
              message: "Proctoring AI monitor restarted; restoring calibrated session...",
            });
            rehydrateAiSession(pythonServiceUrl, boundSessionId, socket.attemptId)
              .then((restored) => {
                if (socket.disconnected) return;
                if (restored) {
                  socket.aiDegraded = false;
                  socket.emit("proctoring_status", { status: "connected" });
                } else {
                  socket.emit("proctoring_status", {
                    status: "unavailable",
                    message: "Proctoring AI calibration could not be restored automatically.",
                  });
                }
              })
              .finally(() => {
                socket.aiRehydrating = false;
              });
          } else if (!socket.aiDegraded && !socket.disconnected) {
            socket.aiDegraded = true;
            socket.emit("proctoring_status", {
              status: "degraded",
              message: "Proctoring AI service is temporarily unavailable; reconnecting automatically.",
            });
          }
        }
      }
    });

    // Ingest periodic audio chunk slices (2.5s slices Base64)
    socket.on("audio_chunk", async (data) => {
      const { attemptId, audioBase64, timestamp = Date.now(), audioLevel = null } = data || {};

      if (!socket.attemptId || !attemptId || String(attemptId) !== socket.attemptId) return;
      if (typeof audioBase64 !== "string" || audioBase64.length === 0 || audioBase64.length > MAX_BASE64_MEDIA_CHARS) {
        return;
      }

      const boundSessionId = socket.sessionId;
      const currentAudioLevel = typeof audioLevel === "number" ? audioLevel : 0;

      // Track sustained vocal volume chunks (only used as offline fallback when AI service is unreachable)
      if (currentAudioLevel >= 12) {
        socket.consecutiveLoudSlices = (socket.consecutiveLoudSlices || 0) + 1;
      } else {
        socket.consecutiveLoudSlices = 0;
      }
      const loudStreakAtArrival = socket.consecutiveLoudSlices;

      console.log(
        `[Audio Proctoring] Received chunk from attempt ${attemptId}: level=${currentAudioLevel}, loudStreak=${loudStreakAtArrival}`
      );

      const pythonServiceUrl = process.env.PYTHON_AI_SERVICE_URL;
      let aiResponded = false;

      if (pythonServiceUrl) {
        try {
          const aiResponse = await axios.post(
            `${pythonServiceUrl}/sessions/${boundSessionId}/audio-chunk`,
            {
              audio_base64: audioBase64,
              timestamp_ms: timestamp,
              audio_level: currentAudioLevel,
            },
            {
              headers: {
                ...getAiAuthHeaders(),
                "X-Require-Existing-Session": "true",
              },
              timeout: 6000,
            }
          );
          if (socket.disconnected) return;
          aiResponded = true;

          const {
            speech_detected,
            whisper_detected,
            loud_noise_detected,
            transcript,
            has_cheating_keywords,
            is_malpractice_flagged,
            anomaly_type,
            message,
            severity,
            instantaneous_suspicion_score,
            speech_confidence,
          } = aiResponse.data;

          console.log(`[Audio Proctoring] AI result:`, {
            speech_detected,
            whisper_detected,
            has_cheating_keywords,
            is_malpractice_flagged,
            transcript: transcript || "(none)",
          });

          const shouldFlag = Boolean(is_malpractice_flagged);

          if (shouldFlag) {
            const finalAnomalyType =
              anomaly_type ||
              (has_cheating_keywords
                ? "suspicious_keywords"
                : whisper_detected
                ? "whisper_detected"
                : speech_detected
                ? "speaking_detected"
                : "excessive_noise");
            const finalMessage =
              message ||
              (has_cheating_keywords
                ? "Spoken cheating inquiry keywords detected in audio"
                : whisper_detected
                ? "Whispering or subdued vocal communication detected"
                : speech_detected
                ? "Human speech detected in silent exam environment (requires proctor review)"
                : "Persistent excessive environmental noise detected");

            const normalizedSeverity = (severity || "medium").toLowerCase();
            const finalSeverity =
              has_cheating_keywords || normalizedSeverity === "critical"
                ? "high"
                : ["low", "medium", "high"].includes(normalizedSeverity)
                ? normalizedSeverity
                : "medium";

            const audioMeta = {
              transcript: transcript || null,
              whisper: whisper_detected || false,
              speechDetected: Boolean(speech_detected),
              loudNoiseDetected: Boolean(loud_noise_detected),
              suspicionScore: instantaneous_suspicion_score,
              hasCheatingKeywords: has_cheating_keywords || false,
              source: "audio_proctoring",
            };

            // Mark currently active ongoing audio violation so vision cooldown cannot starve it
            activeAudioByAttempt.set(String(socket.attemptId), {
              anomalyType: finalAnomalyType,
              message: finalMessage,
              severity: finalSeverity,
              confidence: speech_confidence || 0.88,
              metadata: audioMeta,
              detectedAt: Date.now(),
            });

            await handleAnomalyEnforcement(io, socket, {
              attemptId: socket.attemptId,
              sessionId: boundSessionId,
              anomalyType: finalAnomalyType,
              message: finalMessage,
              severity: finalSeverity,
              confidence: speech_confidence || 0.88,
              metadata: audioMeta,
              modality: "audio",
            });
          } else {
            // Audio chunk is clean/silent -> immediately clear active audio state so ended speech never delays into a later strike
            activeAudioByAttempt.delete(String(socket.attemptId));
          }
        } catch (axiosErr) {
          console.warn(`[Audio Proctoring] AI analysis request warning: ${axiosErr.message}`);
          if (axiosErr.response?.status === 409 && !socket.aiRehydrating) {
            socket.aiRehydrating = true;
            rehydrateAiSession(pythonServiceUrl, boundSessionId, socket.attemptId).finally(() => {
              socket.aiRehydrating = false;
            });
          }
        }
      }

      if (socket.disconnected) return;

      // Hybrid Guard: ONLY when AI service did NOT respond (offline/timeout/5xx) AND sustained loud vocal slices detected (>= 2 consecutive chunks)
      if (!aiResponded && loudStreakAtArrival >= 2) {
        console.log(
          `[Audio Proctoring] Hybrid volume guard triggered for ${attemptId} (level=${currentAudioLevel}, streak=${loudStreakAtArrival})`
        );
        const hybridMeta = {
          audioLevel: currentAudioLevel,
          consecutiveLoudSlices: loudStreakAtArrival,
          source: "hybrid_volume_guard",
        };
        activeAudioByAttempt.set(String(socket.attemptId), {
          anomalyType: "speaking_detected",
          message: "Sustained vocal volume detected while AI speech analyzer was unavailable",
          severity: "high",
          confidence: 0.9,
          metadata: hybridMeta,
          detectedAt: Date.now(),
        });
        await handleAnomalyEnforcement(io, socket, {
          attemptId: socket.attemptId,
          sessionId: boundSessionId,
          anomalyType: "speaking_detected",
          message: "Sustained vocal volume detected while AI speech analyzer was unavailable",
          severity: "high",
          confidence: 0.9,
          metadata: hybridMeta,
          modality: "audio",
        });
      }
    });

    // Ingest browser events (Tab switch, Fullscreen exit, Hardware interruptions)
    socket.on("client_incident", async ({ attemptId, incidentType, details } = {}) => {
      if (!socket.attemptId || !attemptId || String(attemptId) !== socket.attemptId) return;
      const boundSessionId = socket.sessionId;

      let anomalyType = "other";
      let message = "Candidate triggered client-side exam irregularity";

      if (incidentType === "tab_switch") {
        anomalyType = "tab_switch";
        message = "Candidate switched browser tabs or minimized test window";
      } else if (incidentType === "fullscreen_exit") {
        anomalyType = "fullscreen_exit";
        message = "Candidate exited full-screen mode";
      } else if (incidentType === "camera_interruption") {
        anomalyType = "camera_interruption";
        message = "Webcam video stream was interrupted or revoked during the assessment";
      } else if (incidentType === "microphone_interruption") {
        anomalyType = "microphone_interruption";
        message = "Microphone audio stream was interrupted or revoked during the assessment";
      }

      // Forward the client incident to the Python AI service
      const pythonServiceUrl = process.env.PYTHON_AI_SERVICE_URL;
      if (pythonServiceUrl) {
        try {
          await axios.post(
            `${pythonServiceUrl}/sessions/${boundSessionId}/test-incident`,
            {
              incident_type: incidentType,
              timestamp_ms: details?.timestamp || Date.now(),
              details: details || {},
            },
            { headers: getAiAuthHeaders(), timeout: 3000 }
          );
        } catch {
          // silently catch
        }
      }

      await handleAnomalyEnforcement(io, socket, {
        attemptId: socket.attemptId,
        sessionId: boundSessionId,
        anomalyType,
        message,
        severity: "medium",
        metadata: { incidentType, ...(details || {}) },
      });
    });

    // Developer / manual testing trigger: simulate an anomaly to test the 3-strike rule
    socket.on("simulate_anomaly", async ({ attemptId, anomalyType, message } = {}) => {
      if (process.env.NODE_ENV === "production") return;
      if (!socket.attemptId || !attemptId || String(attemptId) !== socket.attemptId) return;
      await handleAnomalyEnforcement(io, socket, {
        attemptId: socket.attemptId,
        sessionId: socket.sessionId,
        anomalyType: anomalyType || "no_face_detected",
        message: message || "Simulated test violation",
        metadata: { bypassCooldown: true },
      });
    });

    // Handle client disconnect
    socket.on("disconnect", async () => {
      console.log(`[Socket] Client disconnected: ${socket.id}`);
      if (socket.attemptId) {
        try {
          const session = await ProctoringSession.findOne({
            attemptId: socket.attemptId,
          });
          if (
            session &&
            session.socketId === socket.id &&
            session.status !== "terminated" &&
            session.status !== "completed"
          ) {
            session.status = "disconnected";
            session.lastActivityAt = new Date();
            await session.save();
          }
        } catch (err) {
          console.error("[Socket] Disconnect state update error:", err.message);
        }
      }
    });
  });

  return io;
};
