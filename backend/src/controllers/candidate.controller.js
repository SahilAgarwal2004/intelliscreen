import axios from "axios";
import mongoose from "mongoose";
import Candidate from "../models/Candidate.js";
import ProctoringSession from "../models/ProctoringSession.js";
import Test from "../models/Test.js";
import TestAttempt from "../models/TestAttempt.js";
import { ApiError } from "../utils/ApiError.js";
import { ApiResponse } from "../utils/ApiResponse.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { generateCandidateToken, verifyCandidateToken } from "../utils/token.js";
import { closeAiSession, getAiAuthHeaders } from "../utils/aiClient.js";
import { withAttemptLock } from "../socket/proctoring.socket.js";

let capacityReservationQueue = Promise.resolve();
let inFlightAttemptStarts = 0;

/**
 * Serialize active-attempt counting and reserve an in-flight admission slot across
 * async baseline/calibration AI calls so concurrent starts cannot overshoot MAX_CONCURRENT_EXAMS.
 */
const reserveExamCapacitySlot = async (maxConcurrentExams, now) => {
  if (!maxConcurrentExams || maxConcurrentExams <= 0) {
    return () => {};
  }
  let releaseReservation = () => {};
  const checkAndReserve = async () => {
    const activeCount = await TestAttempt.countDocuments({
      status: "in_progress",
      expiresAt: { $gt: now },
    });
    if (activeCount + inFlightAttemptStarts >= maxConcurrentExams) {
      throw new ApiError(
        503,
        "Maximum concurrent examination capacity reached. Please try again in a few minutes."
      );
    }
    inFlightAttemptStarts += 1;
    let released = false;
    releaseReservation = () => {
      if (!released) {
        released = true;
        inFlightAttemptStarts = Math.max(0, inFlightAttemptStarts - 1);
      }
    };
  };
  const slotPromise = capacityReservationQueue.then(checkAndReserve, checkAndReserve);
  capacityReservationQueue = slotPromise.catch(() => {});
  await slotPromise;
  return releaseReservation;
};

const requestAiBaselineValidation = async (imageBase64) => {
  const pythonServiceUrl = process.env.PYTHON_AI_SERVICE_URL;
  if (!pythonServiceUrl) {
    throw new ApiError(
      503,
      "Identity verification service is not configured. Cannot verify baseline photo."
    );
  }
  try {
    const response = await axios.post(
      `${pythonServiceUrl}/baseline/validate`,
      { image_base64: imageBase64 },
      { headers: getAiAuthHeaders(), timeout: 8000 }
    );
    return response.data;
  } catch (err) {
    if (err.response?.data?.detail) {
      throw new ApiError(err.response.status || 422, err.response.data.detail);
    }
    throw new ApiError(
      503,
      "Identity verification AI service is currently unavailable. Please try again shortly."
    );
  }
};

const requestAiGazeCalibration = async (frames) => {
  const pythonServiceUrl = process.env.PYTHON_AI_SERVICE_URL;
  if (!pythonServiceUrl) {
    throw new ApiError(
      503,
      "Proctoring AI service is not configured. Cannot calibrate screen gaze."
    );
  }
  try {
    const response = await axios.post(
      `${pythonServiceUrl}/baseline/calibrate-gaze`,
      { frames },
      { headers: getAiAuthHeaders(), timeout: 10000 }
    );
    return response.data;
  } catch (err) {
    if (err.response?.data?.detail) {
      throw new ApiError(err.response.status || 422, err.response.data.detail);
    }
    throw new ApiError(
      503,
      "Gaze calibration AI service is currently unavailable. Please try again shortly."
    );
  }
};

const extractNumericGazeCalibration = (cal) => {
  if (!cal || typeof cal !== "object" || !cal.calibrated) return null;
  return {
    calibrated: true,
    samples_used: Number(cal.samples_used || 1),
    baseline_gaze_yaw: Number(cal.baseline_gaze_yaw || 0),
    baseline_gaze_pitch: Number(cal.baseline_gaze_pitch || 0),
    baseline_head_yaw: Number(cal.baseline_head_yaw || 0),
    baseline_head_pitch: Number(cal.baseline_head_pitch || 0),
    yaw_tolerance: Number(cal.yaw_tolerance || 22.0),
    pitch_up_tolerance: Number(cal.pitch_up_tolerance || 18.0),
    pitch_down_tolerance: Number(cal.pitch_down_tolerance || 22.0),
  };
};

// @desc    Validate candidate check-in frame / captured photo against AI vision baseline checks
// @route   POST /api/candidate/validate-baseline
// @access  Public (Rate-limited)
export const validateBaselinePhoto = asyncHandler(async (req, res) => {
  const { imageBase64 } = req.body || {};
  if (typeof imageBase64 !== "string" || !imageBase64.trim() || imageBase64.length > 5_000_000) {
    throw new ApiError(400, "Valid imageBase64 payload is required");
  }

  const validation = await requestAiBaselineValidation(imageBase64);
  return res
    .status(200)
    .json(new ApiResponse(200, validation, validation.message || "Baseline validation complete"));
});

// @desc    Calibrate candidate natural screen-viewing baseline gaze from temporary check-in frames
// @route   POST /api/candidate/calibrate-gaze
// @access  Public (Rate-limited)
export const calibrateCandidateGaze = asyncHandler(async (req, res) => {
  const { frames } = req.body || {};
  if (
    !Array.isArray(frames) ||
    frames.length === 0 ||
    frames.length > 8 ||
    frames.some((f) => typeof f !== "string" || !f.trim() || f.length > 4_000_000)
  ) {
    throw new ApiError(400, "frames must contain 1 to 8 valid base64 images under 4MB each");
  }

  const calibration = await requestAiGazeCalibration(frames);
  return res
    .status(200)
    .json(new ApiResponse(200, calibration, calibration.message || "Screen gaze calibration complete"));
});

// @desc    Get public test overview by shareable link
// @route   GET /api/candidate/test-info/:shareableLink
// @access  Public
export const getTestInfoByLink = asyncHandler(async (req, res) => {
  const { shareableLink } = req.params;

  let cleanCode = (shareableLink || "").trim().split("?")[0].split("#")[0];
  if (cleanCode.includes("/")) {
    const parts = cleanCode.split("/").filter(Boolean);
    cleanCode = parts[parts.length - 1];
  }

  const query = {
    $or: [
      { shareableLink: cleanCode },
      ...(cleanCode.match(/^[0-9a-fA-F]{24}$/) ? [{ _id: cleanCode }] : []),
    ],
  };

  const test = await Test.findOne(query);

  if (!test) {
    throw new ApiError(404, "Test not found. Please check your invitation link.");
  }

  if (!test.isActive) {
    throw new ApiError(403, "This test is currently inactive or closed by the administrator.");
  }

  const now = new Date();
  if (test.startTime && now < test.startTime) {
    throw new ApiError(403, `This test will be available starting ${test.startTime.toISOString()}`);
  }
  if (test.endTime && now > test.endTime) {
    throw new ApiError(403, "This test submission window has already ended.");
  }

  const totalMarks = test.questions.reduce((sum, q) => sum + (q.marks || 1), 0);

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        testId: test._id,
        title: test.title,
        description: test.description,
        durationMinutes: test.duration,
        questionsCount: test.questions.length,
        totalMarks,
        maxAttempts: test.maxAttempts,
        startTime: test.startTime,
        endTime: test.endTime,
      },
      "Test details fetched successfully"
    )
  );
});

// @desc    Register candidate details & start proctored test attempt
// @route   POST /api/candidate/start-attempt
// @access  Public
export const startTestAttempt = asyncHandler(async (req, res) => {
  const { shareableLink, name, email, phone, baselinePhoto, calibrationFrames } = req.body || {};

  if (
    typeof shareableLink !== "string" ||
    typeof name !== "string" ||
    typeof email !== "string" ||
    !shareableLink.trim() ||
    !name.trim() ||
    !email.trim()
  ) {
    throw new ApiError(400, "Shareable link, candidate name, and email are required");
  }
  if (baselinePhoto !== undefined && baselinePhoto !== null) {
    if (typeof baselinePhoto !== "string" || baselinePhoto.length > 4_000_000) {
      throw new ApiError(400, "baselinePhoto payload must be a valid image under 4MB");
    }
  }
  if (calibrationFrames !== undefined && calibrationFrames !== null) {
    if (
      !Array.isArray(calibrationFrames) ||
      calibrationFrames.length > 8 ||
      calibrationFrames.some((f) => typeof f !== "string" || !f.trim() || f.length > 4_000_000)
    ) {
      throw new ApiError(400, "calibrationFrames must be an array of at most 8 valid images under 4MB each");
    }
  }

  let cleanCode = (shareableLink || "").trim().split("?")[0].split("#")[0];
  if (cleanCode.includes("/")) {
    const parts = cleanCode.split("/").filter(Boolean);
    cleanCode = parts[parts.length - 1];
  }

  const query = {
    $or: [
      { shareableLink: cleanCode },
      ...(cleanCode.match(/^[0-9a-fA-F]{24}$/) ? [{ _id: cleanCode }] : []),
    ],
  };

  const test = await Test.findOne(query);
  if (!test) {
    throw new ApiError(404, "Test not found");
  }

  if (!test.isActive) {
    throw new ApiError(403, "This test is currently inactive");
  }

  const now = new Date();
  if (test.startTime && now < test.startTime) {
    throw new ApiError(403, "This test has not started yet");
  }
  if (test.endTime && now > test.endTime) {
    throw new ApiError(403, "This test has already expired");
  }

  // Find or create Candidate record
  let candidate = await Candidate.findOne({
    email: email.toLowerCase().trim(),
  });

  if (!candidate) {
    candidate = await Candidate.create({
      name: name.trim(),
      email: email.toLowerCase().trim(),
      phone: phone ? phone.trim() : null,
    });
  } else {
    // Update name or phone if provided
    candidate.name = name.trim();
    if (phone) candidate.phone = phone.trim();
    await candidate.save();
  }

  // Check attempt limits
  const completedAttemptsCount = await TestAttempt.countDocuments({
    testId: test._id,
    candidateId: candidate._id,
    status: { $in: ["submitted", "terminated", "expired"] },
  });

  if (completedAttemptsCount >= test.maxAttempts) {
    throw new ApiError(
      403,
      `You have reached the maximum allowed attempts (${test.maxAttempts}) for this test`
    );
  }

  // Check if candidate has an existing active in-progress attempt
  let activeAttempt = await TestAttempt.findOne({
    testId: test._id,
    candidateId: candidate._id,
    status: "in_progress",
  });

  let proctoringSession;

  if (activeAttempt) {
    // Check if active attempt is already expired
    if (now > activeAttempt.expiresAt) {
      activeAttempt.status = "expired";
      await activeAttempt.save();
      const expiredSession = await ProctoringSession.findOneAndUpdate(
        { attemptId: activeAttempt._id, status: { $ne: "terminated" } },
        { status: "completed", baselinePhoto: null, lastActivityAt: now }
      );
      if (expiredSession?._id) {
        await closeAiSession(expiredSession._id);
      }
      throw new ApiError(403, "Your previous attempt has expired");
    }

    proctoringSession = await ProctoringSession.findOne({
      attemptId: activeAttempt._id,
    });

    if (proctoringSession && proctoringSession.status === "terminated") {
      activeAttempt.status = "terminated";
      await activeAttempt.save();
      throw new ApiError(
        403,
        "Your attempt was terminated due to proctoring policy violations"
      );
    }

    // Require existing candidate attempt token before resuming an in-progress attempt
    const existingToken = req.headers["x-candidate-token"];
    let authorizedResume = false;
    if (typeof existingToken === "string" && existingToken.trim()) {
      try {
        const decoded = verifyCandidateToken(existingToken.trim());
        authorizedResume = String(decoded.attemptId) === String(activeAttempt._id);
      } catch {
        authorizedResume = false;
      }
    }
    if (!authorizedResume) {
      throw new ApiError(
        409,
        "An active examination attempt is already in progress for this email. Resume from your original browser session."
      );
    }

    // If a new baseline photo is provided on resume, validate it before accepting
    if (typeof baselinePhoto === "string" && baselinePhoto.trim()) {
      const validation = await requestAiBaselineValidation(baselinePhoto);
      if (!validation?.valid) {
        throw new ApiError(
          422,
          validation?.message || "Invalid baseline reference photo. Please retake a clear face photo."
        );
      }
      if (proctoringSession) {
        proctoringSession.baselinePhoto = baselinePhoto;
        await proctoringSession.save();
      }
    }
  } else {
    const maxConcurrentExams = parseInt(process.env.MAX_CONCURRENT_EXAMS || "0", 10) || 0;
    const releaseCapacitySlot = await reserveExamCapacitySlot(maxConcurrentExams, now);

    let totalMarks;
    let expiresAt;
    try {
      // Require and validate usable baseline identity photo BEFORE creating attempt/session records
      if (typeof baselinePhoto !== "string" || !baselinePhoto.trim()) {
        throw new ApiError(
          422,
          "A valid identity baseline photo is required to begin the proctored examination."
        );
      }

      const validation = await requestAiBaselineValidation(baselinePhoto);
      if (!validation?.valid) {
        throw new ApiError(
          422,
          validation?.message || "Invalid baseline reference photo. Please capture a clear, unobstructed face photo."
        );
      }

      let gazeCalibration = null;
      if (Array.isArray(calibrationFrames) && calibrationFrames.length > 0) {
        try {
          const calRes = await requestAiGazeCalibration(calibrationFrames);
          gazeCalibration = extractNumericGazeCalibration(calRes);
        } catch (calErr) {
          console.warn("[Proctoring] Optional multi-frame gaze calibration skipped:", calErr.message);
        }
      }

      totalMarks = test.questions.reduce(
        (sum, q) => sum + (q.marks || 1),
        0
      );

      expiresAt = new Date(Date.now() + test.duration * 60 * 1000);

      activeAttempt = await TestAttempt.create({
        testId: test._id,
        candidateId: candidate._id,
        answers: [],
        startedAt: now,
        expiresAt,
        score: 0,
        totalMarks,
        status: "in_progress",
      });

      proctoringSession = await ProctoringSession.create({
        attemptId: activeAttempt._id,
        status: "active",
        strikes: 0,
        maxStrikes: 3,
        baselinePhoto,
        gazeCalibration,
        lastActivityAt: now,
      });
    } finally {
      releaseCapacitySlot();
    }
  }

  // Sanitize questions: strip `correctAnswer` before sending to candidate!
  const sanitizedQuestions = test.questions.map((q) => ({
    _id: q._id,
    questionText: q.questionText,
    options: q.options,
    marks: q.marks || 1,
  }));

  const candidateToken = generateCandidateToken({
    attemptId: activeAttempt._id,
    sessionId: proctoringSession._id,
    candidateId: candidate._id,
  });

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        attemptId: activeAttempt._id,
        sessionId: proctoringSession._id,
        candidateToken,
        candidate: {
          _id: candidate._id,
          name: candidate.name,
          email: candidate.email,
        },
        test: {
          testId: test._id,
          title: test.title,
          description: test.description,
          durationMinutes: test.duration,
          totalMarks: activeAttempt.totalMarks,
          startedAt: activeAttempt.startedAt,
          expiresAt: activeAttempt.expiresAt,
        },
        questions: sanitizedQuestions,
        answers: activeAttempt.answers,
        strikes: proctoringSession?.strikes || 0,
        maxStrikes: proctoringSession?.maxStrikes || 3,
      },
      "Test attempt started successfully"
    )
  );
});

// @desc    Record/Update answer for a specific question
// @route   POST /api/candidate/answer
// @access  Public
export const saveAnswer = asyncHandler(async (req, res) => {
  const { attemptId, questionId, selectedOption } = req.body;

  if (!attemptId || !questionId || selectedOption === undefined) {
    throw new ApiError(400, "attemptId, questionId, and selectedOption are required");
  }
  if (!mongoose.Types.ObjectId.isValid(attemptId) || !mongoose.Types.ObjectId.isValid(questionId)) {
    throw new ApiError(400, "Invalid attemptId or questionId");
  }

  const attempt = await TestAttempt.findById(attemptId);
  if (!attempt) {
    throw new ApiError(404, "Test attempt not found");
  }

  if (attempt.status !== "in_progress") {
    throw new ApiError(
      403,
      `Cannot answer questions. Attempt is currently '${attempt.status}'`
    );
  }

  // Check expiration
  if (new Date() > attempt.expiresAt) {
    attempt.status = "expired";
    await attempt.save();
    throw new ApiError(403, "Time limit has expired for this test attempt");
  }

  // Check proctoring session status
  const session = await ProctoringSession.findOne({ attemptId });
  if (session && session.status === "terminated") {
    attempt.status = "terminated";
    await attempt.save();
    throw new ApiError(
      403,
      "Test attempt is terminated due to proctoring strikes limit"
    );
  }

  const test = await Test.findById(attempt.testId);
  if (!test) {
    throw new ApiError(404, "Test reference not found");
  }

  const question = test.questions.id(questionId);
  if (!question) {
    throw new ApiError(404, "Question not found in test");
  }

  if (!Number.isInteger(selectedOption) || selectedOption < 0 || selectedOption >= question.options.length) {
    throw new ApiError(400, "selectedOption must be a valid integer option index");
  }

  const isCorrect = selectedOption === question.correctAnswer;
  const marksAwarded = isCorrect ? (question.marks || 1) : 0;

  // Check if question already answered
  const existingAnswerIndex = attempt.answers.findIndex(
    (a) => a.questionId.toString() === questionId.toString()
  );

  const answerPayload = {
    questionId,
    selectedOption,
    isCorrect,
    marksAwarded,
    answeredAt: new Date(),
  };

  if (existingAnswerIndex > -1) {
    attempt.answers[existingAnswerIndex] = answerPayload;
  } else {
    attempt.answers.push(answerPayload);
  }

  await attempt.save();

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        questionId,
        selectedOption,
        totalAnswered: attempt.answers.length,
      },
      "Answer saved successfully"
    )
  );
});

// @desc    Final test submission & score calculation
// @route   POST /api/candidate/submit
// @access  Public
export const submitTest = asyncHandler(async (req, res) => {
  const { attemptId } = req.body;

  if (!attemptId) {
    throw new ApiError(400, "attemptId is required");
  }

  const result = await withAttemptLock(attemptId, async () => {
    const attempt = await TestAttempt.findById(attemptId);
    if (!attempt) {
      throw new ApiError(404, "Test attempt not found");
    }

    if (attempt.status === "submitted") {
      return {
        alreadySubmitted: true,
        payload: {
          attemptId: attempt._id,
          score: attempt.score,
          totalMarks: attempt.totalMarks,
          percentage:
            attempt.totalMarks > 0
              ? Math.round((attempt.score / attempt.totalMarks) * 100)
              : 0,
          status: attempt.status,
          submittedAt: attempt.submittedAt,
        },
      };
    }

    const session = await ProctoringSession.findOne({ attemptId: attempt._id });
    if (attempt.status === "terminated" || session?.status === "terminated") {
      throw new ApiError(403, "This attempt was terminated due to proctoring strikes");
    }

    const test = await Test.findById(attempt.testId);
    if (!test) {
      throw new ApiError(404, "Test not found");
    }

    // Calculate final score
    let finalScore = 0;
    for (const ans of attempt.answers) {
      const question = test.questions.id(ans.questionId);
      if (question && ans.selectedOption === question.correctAnswer) {
        finalScore += question.marks || 1;
      }
    }

    const now = new Date();
    attempt.score = finalScore;
    attempt.status = "submitted";
    attempt.submittedAt = now;
    await attempt.save();

    // Mark proctoring session as completed and scrub retained biometric photo atomically while holding attempt lock
    await ProctoringSession.findOneAndUpdate(
      { attemptId: attempt._id, status: { $ne: "terminated" } },
      { status: "completed", baselinePhoto: null, lastActivityAt: now }
    );

    return {
      alreadySubmitted: false,
      sessionId: session?._id ? String(session._id) : null,
      payload: {
        attemptId: attempt._id,
        score: attempt.score,
        totalMarks: attempt.totalMarks,
        percentage:
          attempt.totalMarks > 0
            ? Math.round((attempt.score / attempt.totalMarks) * 100)
            : 0,
        status: attempt.status,
        submittedAt: attempt.submittedAt,
      },
    };
  });

  if (result.sessionId) {
    await closeAiSession(result.sessionId);
  }

  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        result.payload,
        result.alreadySubmitted ? "Test was already submitted" : "Test submitted successfully"
      )
    );
});

// @desc    Get candidate's current attempt status and time remaining
// @route   GET /api/candidate/attempt/:attemptId
// @access  Public
export const getAttemptStatus = asyncHandler(async (req, res) => {
  const { attemptId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(attemptId)) {
    throw new ApiError(400, "Invalid attemptId");
  }

  const attempt = await TestAttempt.findById(attemptId).populate(
    "candidateId",
    "name email"
  );

  if (!attempt) {
    throw new ApiError(404, "Test attempt not found");
  }

  const session = await ProctoringSession.findOne({ attemptId: attempt._id });
  const now = new Date();

  // If time has run out and not marked yet
  if (attempt.status === "in_progress" && now > attempt.expiresAt) {
    attempt.status = "expired";
    await attempt.save();
    if (session && session.status !== "terminated") {
      session.status = "completed";
      session.baselinePhoto = null;
      await session.save();
    }
    if (session?._id) {
      await closeAiSession(session._id);
    }
  }

  const remainingSeconds = Math.max(
    0,
    Math.floor((attempt.expiresAt - now) / 1000)
  );

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        attemptId: attempt._id,
        status: attempt.status,
        remainingSeconds,
        startedAt: attempt.startedAt,
        expiresAt: attempt.expiresAt,
        answeredQuestionsCount: attempt.answers.length,
        answers: attempt.answers.map((a) => ({
          questionId: a.questionId,
          selectedOption: a.selectedOption,
        })),
        strikes: session?.strikes || 0,
        maxStrikes: session?.maxStrikes || 3,
        sessionStatus: session?.status || "disconnected",
      },
      "Attempt status retrieved"
    )
  );
});
