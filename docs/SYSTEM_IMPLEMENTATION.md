# System Implementation

## 1. Frontend Implementation ([frontend/](../frontend/))

### 1.1 Architecture, Routing, and State Management

The frontend is a React 19 + Vite single-page application using native `fetch` (no Axios or `react-router-dom`) and a centralized light-theme CSS design system ([index.css](../frontend/src/index.css)) built on slate/white surfaces (`#F8FAFC` / `#FFFFFF`), `#6D28D9` purple brand accents, `Plus Jakarta Sans` / `JetBrains Mono` typography, responsive layout breakpoints (`960px` and `720px`), and `prefers-reduced-motion` / `:focus-visible` accessibility styles.

- **Brand Identity ([BrandLogo.jsx](../frontend/src/components/BrandLogo.jsx), [favicon.svg](../frontend/public/favicon.svg)):** `BrandMark` and `BrandLogo` provide a consistent geometric scanning-frame + vision-lens SVG mark and wordmark across the loading screen, navigation bar, footer, authentication card, candidate check-in, exam header, and completion screen, paired with a matching simplified SVG favicon.
- **State-Driven View Router ([App.jsx](../frontend/src/App.jsx)):** `MainApp` manages seven views (`"landing"`, `"auth"`, `"dashboard"`, `"analytics"`, `"candidate_entry"`, `"exam_session"`, `"exam_submitted"`). On initialization:
  1. Checks `sessionStorage` (`"intelliscreen_active_exam"`) so page refreshes during an active exam restore `"exam_session"` directly.
  2. Otherwise checks `window.location.pathname.startsWith("/test/")` to extract an invite code and open `"candidate_entry"`.
  3. Otherwise opens `"landing"`.
- **Educator Authentication Context ([AuthContext.jsx](../frontend/src/context/AuthContext.jsx)):** Persists JWT tokens in `localStorage` under `"intelliscreen_token"`. On mount, validates existing tokens via `GET /api/auth/me` and clears invalid sessions automatically.
- **HTTP Client ([client.js](../frontend/src/api/client.js)):** `apiRequest()` attaches `Authorization: Bearer <token>` from `localStorage` for educator endpoints (`authApi`, `testApi`, `dashboardApi`). `candidateApi` attaches `X-Candidate-Token` from `sessionStorage` (`"intelliscreen_candidate_token"`) for attempt-scoped actions (`saveAnswer`, `submitTest`, `getAttemptStatus`).
- **Invite Link Utilities ([testLink.js](../frontend/src/utils/testLink.js)):** Resolves the public origin from `VITE_PUBLIC_APP_URL` (falling back to `window.location.origin`), constructs `${baseUrl}/test/${code}`, and wraps `navigator.clipboard.writeText`. No `localhost` literals appear in `frontend/src/`.

### 1.2 Educator Portal Components

- **Navigation & Landing ([Navbar.jsx](../frontend/src/components/Navbar.jsx), [LandingPage.jsx](../frontend/src/pages/LandingPage.jsx)):** `Navbar` renders `BrandLogo` and hides during `"exam_session"` to prevent accidental navigation away from active exams. `LandingPage` presents the hero entry controls, direct code/URL join box (sanitizing query strings, hashes, and path segments), platform capabilities grid, 3-step workflow overview, and footer.
- **Authentication ([AuthPage.jsx](../frontend/src/pages/AuthPage.jsx)):** Supports Sign In and Register mode toggles with password visibility toggle; public registration submits `role: "educator"`.
- **Educator Control Center ([EducatorDashboard.jsx](../frontend/src/pages/EducatorDashboard.jsx), [CreateTestModal.jsx](../frontend/src/pages/CreateTestModal.jsx)):**
  - Displays summary cards (total assessments, candidate submissions, active engine status), search and status filter (`All` / `Active` / `Inactive`), and assessment cards with separate **Copy Code** (`shareableLink`) and **Copy Link** (`/test/:code`) actions.
  - `CreateTestModal` provides a pinned-header/footer dialog (with `Escape`-to-close) for building MCQ assessments with default `duration = 30` min, `maxAttempts = 1` (`min=1, max=5`), and per-question `marks >= 1` (`4` options per question).
  - Supports toggling `isActive`, regenerating `shareableLink`, and deleting tests.
- **Results & Proctoring Audit ([TestAnalytics.jsx](../frontend/src/pages/TestAnalytics.jsx)):**
  - Lists all candidate attempts with score/percentage, status badge, `Strikes: X/3`, `Logged Events`, and conditional `Raw Detections` (when consolidated occurrences exceed unique log count).
  - Selecting an attempt opens two tabs: **Question Breakdown** (candidate choice vs. correct option and marks awarded) and **AI Proctoring Audit** (summary metrics `Strikes Enforced`, `Logged Events`, `Suppressed (Cooldown)`, `Raw Detections` plus a chronological timeline distinguishing enforced strikes from `"Cooldown Suppressed"` entries and `xN detections` badges).

### 1.3 Candidate Check-In, Media Capture, and Examination UI

- **5-Step Gated Check-In ([CandidatePortal.jsx](../frontend/src/pages/CandidatePortal.jsx)):**
  1. `STEP_CODE` (`1`): Looks up test metadata via `GET /api/candidate/test-info/:link` (automatically triggered on `/test/:code` routes).
  2. `STEP_INFO` (`2`): Displays exam rules, duration, question count, and total marks; collects required name/email and optional phone.
  3. `STEP_CAMERA` (`3`): Requests `getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 } }, audio: true })`. Captures unmirrored `640×480` JPEG (`0.88` quality) snapshots and polls `POST /api/candidate/validate-baseline` every `600 ms` (after a `500 ms` initial delay). Automatically captures after **`>= 2` consecutive valid frames**, or lets the candidate click **Capture Photo** / **Retake Photo**, displaying server rejection feedback in `[data-testid="baseline-feedback"]`.
  4. `STEP_CONFIRM` (`4`): Shows `"Is this you?"` photo preview with **Retake Photo** and **Yes, This Is Me — Confirm** controls.
  5. `STEP_READY` (`5`): Automatically triggers `runScreenGazeCalibration()` after `150 ms` (capturing **4 frames**—`250 ms` before frame 0, `300 ms` between frames—and calling `POST /api/candidate/calibrate-gaze`, with a **Recalibrate Gaze** option and safe fallback to the baseline photo if calibration fails). Clicking **Begin Proctored Examination** calls `POST /api/candidate/start-attempt`, requests browser fullscreen, and hands off to `ExamSession`. On unmount, `CandidatePortal` stops all check-in media tracks so `ProctorCamera` can cleanly re-acquire hardware.
- **Examination Workspace ([ExamSession.jsx](../frontend/src/pages/ExamSession.jsx)):**
  - Hydrates attempt state via `GET /api/candidate/attempt/:attemptId` on mount to restore answers, remaining seconds, and strikes across page reloads.
  - Connects Socket.IO to `window.location.origin` with `auth: { token: candidateToken }` and emits `join_proctoring`.
  - Attaches `visibilitychange` (`tab_switch`) and `fullscreenchange` (`fullscreen_exit`) listeners forwarding `client_incident` events.
  - Runs a `1000 ms` countdown timer (turning critical red `< 300 s`), auto-submitting at `0` via `POST /api/candidate/submit` (guarded by `isSubmittingRef`).
  - Persists MCQ selections optimistically while calling `POST /api/candidate/answer`.
  - Supports a development-only `?diag=1` URL opt-in (`import.meta.env.DEV`) to inspect real-time `gaze_diagnostics`; normal examination sessions and production builds hide and exclude all diagnostic controls and telemetry.
- **Proctoring Media Widget ([ProctorCamera.jsx](../frontend/src/components/ProctorCamera.jsx)):**
  - Captures `640×480` JPEG frames (`0.65` quality) every **`500 ms`** (`2.0 FPS`; UI footer displays `"Vision Monitor"`) and emits `media_frame`.
  - Runs an `AudioContext` + `AnalyserNode` (`fftSize = 64`) VU meter (`<=12` green, `13–24` amber, `>24` red) and spawns a fresh `MediaRecorder` every **`2500 ms`** (`audio/webm;codecs=opus` fallback cascade) to emit standalone `audio_chunk` slices with peak `audioLevel`.
  - Listens to `track.onended` to emit `camera_interruption` / `microphone_interruption`. Unmounts immediately on termination or submission so camera/mic hardware LEDs turn off.
- **Modals & Completion ([StrikeWarningModal.jsx](../frontend/src/components/StrikeWarningModal.jsx), [TerminationModal.jsx](../frontend/src/components/TerminationModal.jsx), [ExamSubmitted.jsx](../frontend/src/pages/ExamSubmitted.jsx)):**
  - `StrikeWarningModal` (`role="alertdialog"`, `aria-modal="true"`) plays a Web Audio sawtooth chime (`440 Hz → 880 Hz` over `0.35 s`) and enforces a `5`-second acknowledgment countdown before allowing the candidate to resume.
  - `TerminationModal` (`role="alertdialog"`, `aria-modal="true"`) locks the interface on Strike `3/3` and clears session tokens on exit.
  - `ExamSubmitted` displays final score (`score / totalMarks`), percentage (`>= 60%` highlighted green), and `BrandLogo` attribution.

---

## 2. Backend Implementation ([backend/](../backend/))

### 2.1 Express Server, Database Connection, and Security Middleware

- **Startup ([index.js](../backend/src/index.js), [app.js](../backend/src/app.js)):** Loads `.env`, runs fail-fast production checks (`getJwtSecret()`, `validateCorsConfig()`), configures `cors(getCorsOptions())`, `express.json({ limit: "5mb" })`, `cookieParser()`, mounts `/health` and the four `/api/*` routers, attaches the centralized `errorHandler`, initializes Socket.IO on the HTTP server, and connects MongoDB before listening on `PORT` (`5001`).
- **Database Fallback ([db/index.js](../backend/src/db/index.js)):** Connects to `MONGO_URI` (non-local) with a `3000 ms` server-selection timeout; in non-production, falls back to local `mongodb://127.0.0.1:27017/intelliscreen` (`1500 ms` timeout) and then dynamically launches an in-memory `MongoMemoryServer`. Production exits (`process.exit(1)`) if primary MongoDB fails.
- **Authentication & Authorization ([auth.middleware.js](../backend/src/middlewares/auth.middleware.js), [token.js](../backend/src/utils/token.js)):**
  - `verifyJWT` extracts `Bearer` or `accessToken` cookie, loads `User` without `password`, and enforces `authorizeRoles("admin", "educator")` on `/api/tests` and `/api/dashboard`.
  - `verifyCandidateAttempt` validates `X-Candidate-Token` (12-hour JWT with `scope: "candidate_attempt"`) and verifies `decoded.attemptId` matches `req.body.attemptId || req.params.attemptId`, preventing cross-candidate tampering.
- **Rate Limiting & CORS ([rateLimit.middleware.js](../backend/src/middlewares/rateLimit.middleware.js), [cors.js](../backend/src/utils/cors.js)):**
  - In-memory sliding-window `Map` limiters return HTTP `429` with `Retry-After`: `authLimiter` (`30 req / 15 min`), `startAttemptLimiter` (`60 req / 15 min`), and `baselinePreviewLimiter` (`240 req / 1 min`).
  - `validateCorsConfig()` blocks wildcard `*` origins when `NODE_ENV === "production"`.

### 2.2 Controllers, Concurrency, and Scoring

- **Auth & Test Controllers ([auth.controller.js](../backend/src/controllers/auth.controller.js), [test.controller.js](../backend/src/controllers/test.controller.js)):** Hash passwords with `bcrypt` (`10` salt rounds), reject non-`educator` public registration (`403`), generate unique 12-character hex `shareableLink` codes (`crypto.randomBytes(6)`), and scope all test CRUD queries by `createdBy: req.user._id`.
- **Candidate Controller ([candidate.controller.js](../backend/src/controllers/candidate.controller.js)):**
  - `startTestAttempt`: Validates test activity and time window, enforces `maxAttempts`, re-validates `baselinePhoto` via Python `/baseline/validate` **before** inserting `TestAttempt` or `ProctoringSession` (returning `422` on invalid face or `503` if AI is unreachable so zero orphaned records are created), and strips `correctAnswer` from all returned questions.
  - `saveAnswer`: Verifies `in_progress` status, non-expiration, non-terminated session, and integer option bounds before upserting into `attempt.answers`.
  - `submitTest`: Executes inside per-attempt `withAttemptLock(attemptId, ...)` to prevent races with concurrent Strike 3 terminations; computes `score` and `marksAwarded` per question, marks `TestAttempt` `"submitted"`, and atomically updates `ProctoringSession` to `"completed"` (only if not `"terminated"`).
- **Socket.IO Proctoring & Strike Enforcement ([proctoring.socket.js](../backend/src/socket/proctoring.socket.js)):**
  - Authenticates `join_proctoring` using `candidateToken`, binds `socket.attemptId` and `socket.sessionId` to room `attempt_${attemptId}`, and initiates `POST /api/v1/sessions/start` with baseline geometry and gaze calibration.
  - Relays `media_frame` (`2500 ms` timeout), `audio_chunk` (`6000 ms` timeout), and `client_incident` to FastAPI.
  - Executes `handleAnomalyEnforcement` inside `withAttemptLock`: skips terminal sessions, consolidates in-cooldown duplicates (`STRIKE_COOLDOWN_MS = 15000 ms`), promotes fresh `activeAudioByAttempt` violations (`<= 4000 ms`) over non-critical vision events when cooldown just expired, activates the **Hybrid Volume Guard** (`>= 2` consecutive `audioLevel >= 12` slices when the AI audio endpoint fails), and uses optimistic MongoDB updates (`strikes: session.strikes`) to issue `warning_issued` (`1–2`) or `force_terminate` (`3`).
  - Guards `disconnect` so stale socket disconnects (`session.socketId !== socket.id`) never overwrite a reconnected socket.
- **Dashboard Analytics ([dashboard.controller.js](../backend/src/controllers/dashboard.controller.js)):** Verifies test ownership, omits `baselinePhoto` from all audit responses, computes per-question correctness, and aggregates `AnomalyLog` documents into `rawDetections`, `confirmedEvents`, `suppressedEvents`, and `strikesIssued`.

---

## 3. End-to-End Lifecycle Integration

1. **Pre-Exam Setup:** Educator registers/logs in and creates an MCQ test, receiving a 12-hex-char `shareableLink`.
2. **Check-In & Calibration:** Candidate opens `/test/:code`, enters profile info, grants camera/mic, passes live 600 ms baseline polling (`>=2` consecutive valid frames), confirms `"Is this you?"`, and completes 4-frame screen-gaze calibration.
3. **Attempt Initialization:** Node.js re-validates the baseline photo with FastAPI, persists `TestAttempt` and `ProctoringSession`, and returns `candidateToken` plus stripped questions.
4. **Live Proctoring Loop:** Browser enters fullscreen, connects Socket.IO (`join_proctoring` → Node calls FastAPI `/sessions/start`), and concurrently streams `media_frame` (2 FPS), `audio_chunk` (every 2.5 s), and DOM/track `client_incident`s. FastAPI maintains per-session temporal streaks and returns explicit `anomaly_type` flags; Node enforces strikes, cooldown consolidation, and audio fairness arbitration, pushing `warning_issued` or `force_terminate`.
5. **Completion:** On manual submission, timer expiry, or Strike 3 termination, `ProctorCamera` unmounts immediately, `ExamSession` clears active exam `sessionStorage`, and the educator inspects graded answers and the full audit trail in `TestAnalytics`.

---

## 4. Installation, Environment, and Startup Reference

Complete setup, dependency installation, and startup commands are documented in the root [README.md](../README.md). Key runtime details:
- **Startup Order:** Start Python FastAPI AI service (`:8000`) → Node.js Backend (`:5001`) → Vite Frontend (`:5173`).
- **Required Model Weights ([services/models/weights/](../services/models/weights/)):** `face_detection_yunet_2023mar.onnx`, `face_landmarker.task`, and `yolov8n.pt` (auto-downloaded on first startup if missing and internet is available).
- **Environment Templates:** [backend/.env.example](../backend/.env.example), [services/.env.example](../services/.env.example), and [frontend/.env.example](../frontend/.env.example). Optional Faster-Whisper STT requires installing `pip install -e ".[dev,nlp]"` in `services/`.
