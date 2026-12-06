import axios from "axios";
import mongoose from "mongoose";
import ProctoringSession from "../models/ProctoringSession.js";
import TestAttempt from "../models/TestAttempt.js";

export const getAiServiceUrl = () => (process.env.PYTHON_AI_SERVICE_URL || "").trim().replace(/\/+$/, "");

export const getAiAuthHeaders = () => {
  const secret = (process.env.AI_SERVICE_SHARED_SECRET || "").trim();
  return secret ? { "X-AI-Service-Secret": secret } : {};
};

/**
 * Best-effort idempotent closure of an in-memory Python AI session so tight
 * INTELLISCREEN_MAX_ACTIVE_SESSIONS limits free immediately on exam completion/termination.
 */
export const closeAiSession = async (sessionId, timeoutMs = 1500) => {
  const aiUrl = getAiServiceUrl();
  const id = String(sessionId || "").trim();
  if (!aiUrl || !id) return false;
  try {
    await axios.post(
      `${aiUrl}/sessions/${encodeURIComponent(id)}/end`,
      {},
      { headers: getAiAuthHeaders(), timeout: timeoutMs }
    );
    return true;
  } catch {
    return false;
  }
};

export const fetchAiReadiness = async (timeoutMs = 3000) => {
  const aiUrl = getAiServiceUrl();
  if (!aiUrl) {
    return {
      configured: false,
      reachable: false,
      ready: false,
      status: "unconfigured",
      vision: { ready: false },
      audio: { ready: false },
    };
  }

  try {
    const res = await axios.get(`${aiUrl}/ready`, { timeout: timeoutMs });
    return {
      configured: true,
      reachable: true,
      ready: Boolean(res.data?.ready),
      status: res.data?.status || "ready",
      vision: res.data?.vision || { ready: true },
      audio: res.data?.audio || { ready: true },
      initDurationSec: res.data?.init_duration_sec ?? null,
    };
  } catch (err) {
    if (err.response?.status === 503 && err.response?.data) {
      return {
        configured: true,
        reachable: true,
        ready: false,
        status: err.response.data.status || "initializing",
        vision: err.response.data.vision || { ready: false },
        audio: err.response.data.audio || { ready: false },
        error: err.response.data.error || null,
      };
    }
    return {
      configured: true,
      reachable: false,
      ready: false,
      status: "unreachable",
      vision: { ready: false },
      audio: { ready: false },
      error: err.message,
    };
  }
};

/**
 * Mark expired in-progress attempts as expired and scrub retained baseline biometric photos
 * from finished/terminated/expired sessions to enforce data minimization.
 */
export const cleanupAbandonedSessions = async () => {
  if (mongoose.connection.readyState !== 1) return { expiredCount: 0, scrubbedCount: 0 };
  const now = new Date();

  const expiredAttempts = await TestAttempt.find({
    status: "in_progress",
    expiresAt: { $lt: now },
  }).select("_id");

  let expiredCount = 0;
  if (expiredAttempts.length > 0) {
    const ids = expiredAttempts.map((a) => a._id);
    const sessionsToClose = await ProctoringSession.find({
      attemptId: { $in: ids },
    }).select("_id");

    const attRes = await TestAttempt.updateMany(
      { _id: { $in: ids }, status: "in_progress" },
      { $set: { status: "expired" } }
    );
    expiredCount = attRes.modifiedCount || 0;

    await ProctoringSession.updateMany(
      { attemptId: { $in: ids }, status: { $ne: "terminated" } },
      { $set: { status: "completed", baselinePhoto: null, lastActivityAt: now } }
    );

    if (sessionsToClose.length > 0) {
      await Promise.allSettled(sessionsToClose.map((s) => closeAiSession(s._id)));
    }
  }

  const scrubRes = await ProctoringSession.updateMany(
    {
      status: { $in: ["completed", "terminated"] },
      baselinePhoto: { $ne: null },
    },
    { $set: { baselinePhoto: null } }
  );

  return {
    expiredCount,
    scrubbedCount: scrubRes.modifiedCount || 0,
  };
};
