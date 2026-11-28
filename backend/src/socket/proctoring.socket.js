import axios from "axios";
import { Server } from "socket.io";
import AnomalyLog from "../models/AnomalyLog.js";
import ProctoringSession from "../models/ProctoringSession.js";
import TestAttempt from "../models/TestAttempt.js";

// Cooldown between successive strikes to allow candidate to see warning and correct posture
const STRIKE_COOLDOWN_MS = process.env.STRIKE_COOLDOWN_MS
  ? parseInt(process.env.STRIKE_COOLDOWN_MS, 10)
  : 15000;

// Helper to record an anomaly and enforce the 3-strike rule
export const handleAnomalyEnforcement = async (
  io,
  socket,
  { attemptId, sessionId, anomalyType, message, severity = "medium", confidence = 0.9, metadata = {} }
) => {
  try {
    const session = await ProctoringSession.findOne({
      $or: [{ _id: sessionId }, { attemptId }],
    });

    if (!session) {
      console.warn(`[Proctoring] Session not found for attempt: ${attemptId}`);
      return;
    }

    if (session.status === "terminated" || session.status === "completed") {
      return;
    }

    // Fairness cooldown check: prevent rapid-fire strikes (e.g. within 15 seconds)
    if (!metadata.bypassCooldown && session.lastStrikeAt) {
      const elapsedMs = Date.now() - new Date(session.lastStrikeAt).getTime();
      if (elapsedMs < STRIKE_COOLDOWN_MS) {
        console.log(
          `[Proctoring] Strike cooldown active (${Math.round((STRIKE_COOLDOWN_MS - elapsedMs) / 1000)}s remaining). Anomaly logged without incrementing strikes.`
        );

        const suppressedLog = await AnomalyLog.create({
          attemptId: session.attemptId,
          sessionId: session._id,
          type: anomalyType,
          severity,
          message: `[Active Warning] ${message}`,
          confidence,
          strikeIssued: false,
          strikeNumber: session.strikes,
          detectedAt: new Date(),
          metadata: { ...metadata, cooldownSuppressed: true, elapsedMs },
        });

        return { session, anomalyLog: suppressedLog, cooldownSuppressed: true };
      }
    }

    // Increment strikes
    const newStrikeCount = session.strikes + 1;
    session.strikes = Math.min(newStrikeCount, 3);
    session.lastStrikeAt = new Date();
    session.lastActivityAt = new Date();

    const isTerminated = session.strikes >= 3;

    if (isTerminated) {
      session.status = "terminated";
      session.terminatedAt = new Date();
      session.terminationReason = `Exceeded maximum strikes (3/3): ${message}`;

      // Update attempt status
      await TestAttempt.findByIdAndUpdate(session.attemptId, {
        status: "terminated",
      });
    } else {
      session.status = "warning";
    }

    await session.save();

    // Log the anomaly in database
    const anomalyLog = await AnomalyLog.create({
      attemptId: session.attemptId,
      sessionId: session._id,
      type: anomalyType,
      severity,
      message,
      confidence,
      strikeIssued: true,
      strikeNumber: session.strikes,
      detectedAt: new Date(),
      metadata,
    });

    const roomName = `attempt_${session.attemptId}`;

    if (isTerminated) {
      console.log(`[Proctoring] Strike 3/3 reached. Force terminating attempt ${session.attemptId}`);
      io.to(roomName).emit("force_terminate", {
        reason: session.terminationReason,
        strikes: session.strikes,
        maxStrikes: 3,
        anomaly: {
          type: anomalyType,
          message,
          detectedAt: anomalyLog.detectedAt,
        },
      });
    } else {
      console.log(`[Proctoring] Strike ${session.strikes}/3 issued for attempt ${session.attemptId}: ${anomalyType}`);
      io.to(roomName).emit("warning_issued", {
        strike: session.strikes,
        maxStrikes: 3,
        message,
        anomalyType,
        detectedAt: anomalyLog.detectedAt,
      });
    }

    return { session, anomalyLog };
  } catch (error) {
    console.error("[Proctoring] Error during anomaly enforcement:", error);
  }
};

export const initializeSocket = (httpServer) => {
  const io = new Server(httpServer, {
    cors: {
      origin: process.env.CORS_ORIGIN || "*",
      methods: ["GET", "POST"],
      credentials: true,
    },
    maxHttpBufferSize: 5e6, // 5MB for canvas frame snapshots
  });

  io.on("connection", (socket) => {
    console.log(`[Socket] Candidate client connected: ${socket.id}`);

    // Join room corresponding to candidate's test attempt
    socket.on("join_proctoring", async ({ attemptId, sessionId }) => {
      if (!attemptId) return;

      const roomName = `attempt_${attemptId}`;
      socket.join(roomName);
      socket.attemptId = attemptId;
      socket.sessionId = sessionId;

      try {
        const sessionRecord = await ProctoringSession.findOneAndUpdate(
          { attemptId },
          { socketId: socket.id, lastActivityAt: new Date() },
          { new: true }
        );
        console.log(`[Socket] Socket ${socket.id} joined room ${roomName}`);
        socket.emit("joined_session", {
          attemptId,
          status: "connected",
          message: "Real-time proctoring connection established",
        });

        // Initialize session in Python AI service with candidate baseline photo
        const pythonServiceUrl = process.env.PYTHON_AI_SERVICE_URL;
        if (pythonServiceUrl) {
          axios
            .post(
              `${pythonServiceUrl}/sessions/start`,
              {
                session_id: String(sessionId || attemptId),
                candidate_id: `cand_${attemptId}`,
                test_id: "mcq_test",
                baseline_photo: sessionRecord?.baselinePhoto || null,
              },
              { timeout: 4000 }
            )
            .catch(() => {});
        }
      } catch (err) {
        console.error("[Socket] Error registering socketId in session:", err.message);
      }
    });

    // Ingest periodic webcam frame snapshots (1-2 FPS Base64 string)
    socket.on("media_frame", async (data) => {
      const { attemptId, sessionId, frameBase64, timestamp = Date.now(), frameIndex = 0 } = data || {};

      if (!attemptId || !frameBase64) return;

      const pythonServiceUrl = process.env.PYTHON_AI_SERVICE_URL;

      // If Python AI microservice is configured, forward frame
      if (pythonServiceUrl) {
        try {
          const aiResponse = await axios.post(
            `${pythonServiceUrl}/sessions/${sessionId || attemptId}/frame-base64`,
            {
              image_base64: frameBase64,
              frame_index: frameIndex,
              timestamp_ms: timestamp,
            },
            { timeout: 2500 }
          );

          const {
            face_detected,
            face_count,
            is_looking_away,
            secondary_person_detected,
            phone_detected,
            is_malpractice_flagged,
            examinee_verified = true,
            severity,
          } = aiResponse.data;

          if (is_malpractice_flagged) {
            let anomalyType = "other";
            let message = "Suspicious behavior detected";

            if (phone_detected) {
              anomalyType = "other";
              message = "Mobile phone or unauthorized electronic device detected in frame";
            } else if (examinee_verified === false) {
              anomalyType = "multiple_faces";
              message = "Examinee verification failed: detected candidate face does not match check-in reference photo";
            } else if (!face_detected) {
              anomalyType = "no_face_detected";
              message = "Candidate face is not detected in camera frame";
            } else if (secondary_person_detected || face_count > 1) {
              anomalyType = "multiple_faces";
              message = "Multiple faces / unauthorized person detected in frame";
            } else if (is_looking_away) {
              anomalyType = "gaze_deviation";
              message = "Candidate is looking away from the screen for prolonged periods";
            }

            const normalizedSeverity = (severity || "medium").toLowerCase();
            const finalSeverity = normalizedSeverity === "critical" ? "high" : (["low", "medium", "high"].includes(normalizedSeverity) ? normalizedSeverity : "medium");

            await handleAnomalyEnforcement(io, socket, {
              attemptId,
              sessionId,
              anomalyType,
              message,
              severity: finalSeverity,
            });
          }
        } catch (axiosErr) {
          // If Python AI microservice is still under work or offline, do not crash Node.js
          // Just silently catch or log debug info
        }
      }
    });

    // Ingest periodic audio chunk slices (2.5s slices Base64)
    socket.on("audio_chunk", async (data) => {
      const { attemptId, sessionId, audioBase64, timestamp = Date.now(), audioLevel = null } = data || {};

      if (!attemptId || !audioBase64) return;

      const currentAudioLevel = typeof audioLevel === "number" ? audioLevel : 0;

      // Track sustained vocal volume chunks (level >= 12 is active speaking/reading question)
      if (currentAudioLevel >= 12) {
        socket.consecutiveLoudSlices = (socket.consecutiveLoudSlices || 0) + 1;
      } else {
        socket.consecutiveLoudSlices = 0;
      }

      console.log(
        `[Audio Proctoring] Received chunk from attempt ${attemptId}: level=${currentAudioLevel}, loudStreak=${socket.consecutiveLoudSlices}`
      );

      const pythonServiceUrl = process.env.PYTHON_AI_SERVICE_URL;
      let handledByAi = false;

      if (pythonServiceUrl) {
        try {
          const aiResponse = await axios.post(
            `${pythonServiceUrl}/sessions/${sessionId || attemptId}/audio-chunk`,
            {
              audio_base64: audioBase64,
              timestamp_ms: timestamp,
              audio_level: currentAudioLevel,
            },
            { timeout: 4000 }
          );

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

          // Malpractice if AI flags it, or speech / cheating keywords are detected
          const shouldFlag =
            is_malpractice_flagged || speech_detected || has_cheating_keywords || whisper_detected;

          if (shouldFlag) {
            handledByAi = true;
            let finalAnomalyType =
              anomaly_type ||
              (has_cheating_keywords || speech_detected || whisper_detected
                ? "speaking_detected"
                : "audio_anomaly");
            let finalMessage =
              message ||
              (has_cheating_keywords
                ? "Cheating or examination inquiry keywords detected in spoken audio"
                : speech_detected
                ? "Candidate is speaking or unauthorized human voice was detected in the exam room"
                : "Suspicious vocal audio communication detected");

            const normalizedSeverity = (severity || "medium").toLowerCase();
            const finalSeverity =
              has_cheating_keywords || normalizedSeverity === "critical"
                ? "high"
                : ["low", "medium", "high"].includes(normalizedSeverity)
                ? normalizedSeverity
                : "medium";

            await handleAnomalyEnforcement(io, socket, {
              attemptId,
              sessionId,
              anomalyType: finalAnomalyType,
              message: finalMessage,
              severity: finalSeverity,
              confidence: speech_confidence || 0.88,
              metadata: {
                transcript: transcript || null,
                whisper: whisper_detected || false,
                suspicionScore: instantaneous_suspicion_score,
                hasCheatingKeywords: has_cheating_keywords || false,
                source: "audio_proctoring",
              },
            });
          }
        } catch (axiosErr) {
          console.warn(`[Audio Proctoring] AI analysis request warning: ${axiosErr.message}`);
        }
      }

      // Hybrid Guard: If AI service timed out/offline, but live microphone detected sustained voice
      if (!handledByAi && (socket.consecutiveLoudSlices >= 2 || currentAudioLevel >= 24)) {
        console.log(
          `[Audio Proctoring] Hybrid volume guard triggered for ${attemptId} (level=${currentAudioLevel}, streak=${socket.consecutiveLoudSlices})`
        );
        await handleAnomalyEnforcement(io, socket, {
          attemptId,
          sessionId,
          anomalyType: "speaking_detected",
          message: "Candidate vocalization or background human conversation detected",
          severity: "high",
          confidence: 0.9,
          metadata: {
            audioLevel: currentAudioLevel,
            consecutiveLoudSlices: socket.consecutiveLoudSlices,
            source: "hybrid_volume_guard",
          },
        });
      }
    });

    // Ingest browser events (Tab switch, Fullscreen exit, Blur)
    socket.on("client_incident", async ({ attemptId, sessionId, incidentType, details }) => {
      if (!attemptId) return;

      let anomalyType = "other";
      let message = "Candidate triggered client-side exam irregularity";

      if (incidentType === "tab_switch") {
        anomalyType = "other";
        message = "Candidate switched browser tabs or minimized test window";
      } else if (incidentType === "fullscreen_exit") {
        anomalyType = "other";
        message = "Candidate exited full-screen mode";
      }

      // Forward the client incident to the Python AI service
      const pythonServiceUrl = process.env.PYTHON_AI_SERVICE_URL;
      if (pythonServiceUrl) {
        try {
          await axios.post(`${pythonServiceUrl}/sessions/${sessionId || attemptId}/test-incident`, {
            incident_type: incidentType,
            timestamp_ms: details?.timestamp || Date.now(),
            details: details || {},
          });
        } catch (err) {
          // silently catch
        }
      }

      await handleAnomalyEnforcement(io, socket, {
        attemptId,
        sessionId,
        anomalyType,
        message,
        severity: "medium",
        metadata: { incidentType, ...(details || {}) },
      });
    });

    // Developer / manual testing trigger: simulate an anomaly to test the 3-strike rule
    socket.on("simulate_anomaly", async ({ attemptId, sessionId, anomalyType, message }) => {
      if (!attemptId) return;
      await handleAnomalyEnforcement(io, socket, {
        attemptId,
        sessionId,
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
          if (session && session.status !== "terminated" && session.status !== "completed") {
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
