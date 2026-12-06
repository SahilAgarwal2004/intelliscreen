# Security, Privacy, Limitations, and Future Scope

## 1. Implemented Security and Privacy Safeguards

### 1.1 Authentication and Authorization

| Control | Implementation Details | Source Reference |
| :--- | :--- | :--- |
| **Educator Password Hashing** | `bcrypt` hashing with `10` salt rounds; password hashes are stripped from registration, login, and `/me` responses (`select("-password")`). | [auth.controller.js](../backend/src/controllers/auth.controller.js) |
| **Public Registration Role Lock** | `POST /api/auth/register` rejects any non-`"educator"` role (`403 Forbidden`), preventing privilege escalation to `"admin"`. | [auth.controller.js](../backend/src/controllers/auth.controller.js) |
| **Educator JWT Verification** | `verifyJWT` verifies `Authorization: Bearer` or `accessToken` cookie (`7d` default expiry) and checks `authorizeRoles("admin", "educator")`; all `/api/tests` and `/api/dashboard` queries enforce `createdBy === req.user._id`. | [auth.middleware.js](../backend/src/middlewares/auth.middleware.js), [test.controller.js](../backend/src/controllers/test.controller.js), [dashboard.controller.js](../backend/src/controllers/dashboard.controller.js) |
| **Candidate Attempt Token** | `startTestAttempt` issues a 12-hour JWT (`scope: "candidate_attempt"`, bound to `attemptId`, `sessionId`, `candidateId`). `verifyCandidateAttempt` validates `X-Candidate-Token` and blocks cross-attempt access (`403`). | [token.js](../backend/src/utils/token.js), [auth.middleware.js](../backend/src/middlewares/auth.middleware.js) |
| **Test Answer Protection** | `GET /api/candidate/test-info/:link` returns only question counts; `startTestAttempt` strips `correctAnswer` from all questions sent to the browser. | [candidate.controller.js](../backend/src/controllers/candidate.controller.js) |
| **Socket.IO Session Isolation** | `join_proctoring` validates `candidateToken` against `attemptId`/`sessionId`; `media_frame`, `audio_chunk`, and `client_incident` require `socket.attemptId === attemptId`. `simulate_anomaly` is disabled in `production`. | [proctoring.socket.js](../backend/src/socket/proctoring.socket.js) |
| **Per-Attempt Concurrency Mutex** | `withAttemptLock` serializes anomaly enforcement and `/submit` per `attemptId`, backed by optimistic Mongoose update filters (`strikes`, `status`) so post-submission or post-termination tampering is rejected. | [proctoring.socket.js](../backend/src/socket/proctoring.socket.js), [candidate.controller.js](../backend/src/controllers/candidate.controller.js) |

### 1.2 Input Validation, Rate Limiting, CORS, and Credentials

- **Payload Size & Schema Validation:** Express limits JSON bodies to `5mb`; Socket.IO sets `maxHttpBufferSize: 5e6`; backend endpoints validate MongoDB `ObjectId`s, string bounds (`<= 4,000,000` or `5,000,000` chars on base64 media), array lengths (`<= 8` calibration frames), and integer MCQ indices; FastAPI enforces Pydantic field bounds and `5 MB` upload limits (`413` if exceeded).
- **Rate Limiting ([rateLimit.middleware.js](../backend/src/middlewares/rateLimit.middleware.js)):** In-memory sliding-window `Map` limiters return HTTP `429` with `Retry-After` on `/api/auth/register` & `/login` (`30 req / 15 min`), `/api/candidate/start-attempt` (`60 req / 15 min`), and `/api/candidate/validate-baseline` & `/calibrate-gaze` (`240 req / 1 min`).
- **CORS & Production Startup Guards ([cors.js](../backend/src/utils/cors.js), [index.js](../backend/src/index.js)):** `getJwtSecret()` and `validateCorsConfig()` run at server startup and throw if `NODE_ENV === "production"` with missing `JWT_SECRET` or wildcard `CORS_ORIGIN="*"`. `db/index.js` exits in production if `MONGO_URI` is missing or unreachable.
- **Dev-Only Diagnostics Gating:** `RealtimeFrameResponse.diagnostics` and `GET /api/v1/sessions/{id}/gaze-diagnostics` are suppressed (`None` / `404`) when `INTELLISCREEN_ENV=production` ([routes.py](../services/src/intelliscreen/api/routes.py)), Socket.IO only forwards `include_diagnostics` and `gaze_diagnostics` outside `production` ([proctoring.socket.js](../backend/src/socket/proctoring.socket.js)), and the frontend renders the diagnostic overlay/button exclusively during local development when `?diag=1` is explicitly present on the URL (`import.meta.env.DEV`, excluded from production builds and normal examination URLs in [ExamSession.jsx](../frontend/src/pages/ExamSession.jsx)).

### 1.3 Biometric and Audio Data Handling

- **No Continuous Media Archival:** Webcam frames and audio slices are processed transiently in memory; IntelliScreen does not write continuous `.mp4`, `.webm`, or `.wav` exam recordings to disk or cloud object storage (`AnomalyLog.evidenceUrl` remains `null`).
- **AI-Side Biometric Minimization:** Upon `/sessions/start`, the FastAPI AI service extracts four non-biometric numeric geometric ratios (`aspect_ratio`, `eye_dist_ratio`, `face_area`, `nose_chin_ratio`) and resting gaze/pose angles, explicitly discarding the raw `baseline_photo` rather than holding it in `ActiveSession` RAM ([routes.py](../services/src/intelliscreen/api/routes.py#L162-L177)).
- **Dashboard Photo Exclusion:** `ProctoringSession.baselinePhoto` is stored in MongoDB during check-in for session initialization/rejoin, and is explicitly stripped (`select("-baselinePhoto")` / field projection) from all educator `/api/dashboard/*` responses.

---

## 2. Technical, Algorithmic, and Fairness Limitations

1. **Webcam-Based 2D Gaze Estimation Limits & Configuration Resolution:** Monocular laptop webcams (`640×480` JPEG) lack infrared corneal reflection hardware. Gaze estimation is affected by eyeglasses glare, uneven lighting, multi-monitor setups, camera mounting height, and uncalibrated focal lengths ($f = W$ assumption in `solvePnP`). Earlier post-midsemester tolerance widening (`±22.0°` yaw, `+18.0° / -22.0°` pitch, `2.0 s` sustained look-away) alongside personalized calibration padding and EAR blink clamping (`avg_ry = 0.5`) suppressed stationary-head pupil-only detections even when iris scaling was temporarily increased (`85/70`). Synchronizing back to the validated thresholds (`gaze_yaw_threshold=16.0°`, `gaze_pitch_threshold=14.0°`, `gaze_pitch_up_threshold=14.0°`, `gaze_pitch_down_threshold=14.0°`, `gaze_iris_yaw_scale=45.0`, `gaze_iris_pitch_scale=35.0`, `temporal_suspicious_look_away_min_sec=1.5 s`) while preserving EMA (`0.45`), hysteresis (`0.80`), blink gating, and personalized calibration resolved the regression across 10/10 manually tested webcam scenarios (with ~5–7 s observed detection latency on sustained pupil-only deviations). Nevertheless, 10/10 manual scenario validation does **not** establish 100% gaze accuracy or prove misconduct conclusively: EMA lag, `EAR < 0.16` squinting on extreme downward glances, and screen-geometry variations remain constraints that would require higher-resolution eye-ROI crops or appearance-based neural gaze models to reduce latency further.
2. **Heuristic Identity Verification:** Runtime identity checking relies on three 2D geometric ratios (face bbox aspect ratio, iris inter-eye ratio, bbox area) rather than deep facial embeddings. While this detects gross substitution or drastic geometry shifts, it cannot reliably distinguish two individuals with similar facial proportions and can be stressed by large changes in camera-to-face distance.
3. **Background Speech & Speaker Ambiguity:** The audio pipeline lacks speaker diarization or voiceprint enrollment. Speech from an adjacent room, family member, or television/radio in the human speech band (`300–3400 Hz`) triggers `speaking_detected`, and `language="en"` in `faster-whisper` limits transcription accuracy for non-English speech.
4. **Automatic 3-Strike Termination Risks:** Automatic termination at Strike `3/3` is irreversible within an attempt. Network jitter, unexpected room noise, or repeated accidental tab/focus loss (e.g., OS notification popups triggering `visibilitychange`) can accumulate strikes if a candidate does not have an appeal channel.
5. **Accessibility and Algorithmic Fairness:** Standard EAR (`< 0.20`), head-pose tolerances, and continuous visibility assumptions may disproportionately impact candidates with ptosis, strabismus, involuntary motor tics, assistive screen readers, facial hair/hijab/headwear boundary framing, or low-end cameras under poor lighting.
6. **Need for Human-in-the-Loop Review:** Because automated CV/audio signals remain probabilistic, IntelliScreen's design treats automated flags as **triage evidence**. Educators must inspect the `TestAnalytics` audit timeline—reviewing `Strikes Enforced`, `Suppressed` counts, transcripts, and matched keywords—before imposing academic penalties.

---

## 3. Scalability and Architectural Limitations

- **Volatile In-Memory AI Sessions:** `SessionManager._sessions` holds all `ActiveSession` objects in a single Python process's RAM with **no TTL eviction or cleanup endpoint invoked at exam completion** (`end_session()` exists in [session_manager.py](../services/src/intelliscreen/api/session_manager.py#L114-L122) but is never called by FastAPI routes or Node.js). Long-running servers accumulate `ActiveSession` memory until restarted.
- **Single-Process Model Locks:** `SessionManager.vision_lock` and `audio_lock` serialize inference across shared singleton CV/audio models inside one Python process, limiting horizontal throughput under high concurrent examinee counts. (Additionally, `ProctoringObjectDetector`'s stride cache would be shared across sessions if `vision_object_detection_stride` were raised above `1`.)
- **Single-Node Backend State:** Node's `attemptLocks`, `activeAudioByAttempt`, Socket.IO room state, and sliding-window rate limiters reside in process memory rather than Redis, restricting the current architecture to a single Node.js instance.
- **FastAPI Permissive CORS:** `services/src/intelliscreen/api/app.py` configures `allow_origins=["*"]` (intended for internal backend-to-AI calls on localhost, requiring network-level isolation if deployed).

---

## 4. University Demonstration Readiness vs. Production Readiness

> [!IMPORTANT]
> **Status Boundary:** IntelliScreen at baseline `0476754d6a52910ecccd3340b8bb611ceda563b8` is a **verified university demonstration and academic capstone prototype**. **Frontend UI/UX redesign and production cloud deployment are planned future tasks and have NOT been completed.**

| Dimension | Current Demonstration Baseline | Required for Production Deployment |
| :--- | :--- | :--- |
| **Transport & Auth** | HTTP localhost (`:5173/:5001/:8000`) with JWT, `X-Candidate-Token`, and production config guards | TLS/HTTPS/WSS termination via reverse proxy, strict `CORS_ORIGIN`, `helmet` security headers, refresh-token rotation, and authenticated service-to-service API keys between Node.js and FastAPI |
| **AI & Session Scaling** | Single FastAPI process with `vision_lock`/`audio_lock` and unbounded in-memory `_sessions` | Session TTL/cleanup hooks upon `/submit` and Strike 3, worker pool / GPU batching or model-per-worker scaling, and Redis-backed Socket.IO adapter + rate limiting |
| **Database & Privacy** | MongoDB + `mongodb-memory-server` dev fallback; `baselinePhoto` stored as base64 string | Managed MongoDB Atlas with encrypted storage, explicit biometric retention/deletion policies (auto-purging `baselinePhoto` post-grading), and audit-log export |
| **Frontend & Accessibility** | Functional React SPA pending visual redesign | Planned UI/UX redesign, WCAG accessibility review, and pre-exam hardware bandwidth/accessibility accommodations |
| **Monitoring & Ops** | Console logging and unit/regression suites | Centralized structured logging, Prometheus/OpenTelemetry latency metrics, dead-letter error tracking, and CI/CD pipelines |
