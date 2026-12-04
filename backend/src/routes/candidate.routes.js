import { Router } from "express";
import {
  getTestInfoByLink,
  validateBaselinePhoto,
  calibrateCandidateGaze,
  startTestAttempt,
  saveAnswer,
  submitTest,
  getAttemptStatus,
} from "../controllers/candidate.controller.js";
import { verifyCandidateAttempt } from "../middlewares/auth.middleware.js";
import { createRateLimiter } from "../middlewares/rateLimit.middleware.js";

const router = Router();

const startAttemptLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 60,
  envMaxKey: "CANDIDATE_RATE_LIMIT_MAX",
  message: "Too many attempt start requests. Please try again later.",
});

const baselinePreviewLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 240,
  envMaxKey: "CANDIDATE_PREVIEW_RATE_LIMIT_MAX",
  message: "Too many baseline check frames. Please slow down.",
});

router.get("/test-info/:shareableLink", getTestInfoByLink);
router.post("/validate-baseline", baselinePreviewLimiter, validateBaselinePhoto);
router.post("/calibrate-gaze", baselinePreviewLimiter, calibrateCandidateGaze);
router.post("/start-attempt", startAttemptLimiter, startTestAttempt);
router.post("/answer", verifyCandidateAttempt, saveAnswer);
router.post("/submit", verifyCandidateAttempt, submitTest);
router.get("/attempt/:attemptId", verifyCandidateAttempt, getAttemptStatus);

export default router;
