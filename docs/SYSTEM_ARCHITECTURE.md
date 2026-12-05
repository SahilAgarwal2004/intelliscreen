# System Architecture and Design

## 1. Three-Service Microservice Architecture

IntelliScreen separates user interface presentation, exam orchestration/persistence, and real-time machine-learning inference across three independent services:

1. **Frontend SPA ([frontend/](../frontend/))** — **React 19.2.8 + Vite 8.3.0** (`http://localhost:5173`)
   - Implements educator authentication, test authoring, shareable code/link management, and analytics dashboards.
   - Implements the candidate 5-step check-in (code lookup, identity details, camera/microphone permissions, live baseline validation with retake/confirmation, and 4-frame screen-gaze calibration) and timed MCQ examination workspace.
   - Captures `640×480` webcam JPEG frames (`500 ms` / 2.0 FPS) and standalone audio slices (`2500 ms` / 2.5 s) via browser APIs, streaming them over Socket.IO alongside client-side `visibilitychange`, `fullscreenchange`, and media-track disconnect events.
   - Proxies `/api` and `/socket.io` requests to `http://localhost:5001` in Vite development mode ([vite.config.js](../frontend/vite.config.js)).

2. **Backend Orchestration Server ([backend/](../backend/))** — **Node.js + Express 5.2.1 + Socket.IO 4.8.4 + MongoDB** (`http://localhost:5001`)
   - Exposes REST APIs under `/api/auth`, `/api/tests`, `/api/candidate`, and `/api/dashboard`, plus `GET /health`.
   - Manages MongoDB persistence across six Mongoose collections (`User`, `Test`, `Candidate`, `TestAttempt`, `ProctoringSession`, `AnomalyLog`), with an automatic `mongodb-memory-server` fallback in non-production environments ([db/index.js](../backend/src/db/index.js)).
   - Enforces JWT educator authentication, scoped 12-hour `X-Candidate-Token` attempt authorization, in-memory sliding-window rate limiters, and per-attempt mutex serialization (`withAttemptLock`).
   - Acts as the stateful proctoring gateway: relays baseline checks, gaze calibration, video frames, audio chunks, and client incidents to the Python AI service via `axios`, enforces the 3-strike policy with a `15000 ms` default cooldown (`STRIKE_COOLDOWN_MS`), performs cross-modality audio fairness arbitration, and triggers `warning_issued` or `force_terminate` events.

3. **AI Proctoring Microservice ([services/](../services/))** — **Python 3.11+ + FastAPI** (`http://localhost:8000`)
   - Exposes stateless/sessioned inference endpoints under `/api/v1/*` ([routes.py](../services/src/intelliscreen/api/routes.py)).
   - Runs singleton `VisionPipeline` and `AudioPipeline` instances protected by `SessionManager.vision_lock` and `SessionManager.audio_lock` ([session_manager.py](../services/src/intelliscreen/api/session_manager.py)).
   - Maintains isolated per-session `ActiveSession` contexts containing numeric baseline geometry, personalized screen-gaze calibration bounds, EMA smoothing state, a `TemporalEventEngine` (30 s `SlidingWindowBuffer` + 7 condition trackers), and a `ProctoringScorer`.

### Overall System Architecture

```mermaid
flowchart LR
    subgraph Browser["Candidate & Educator Browser (React 19 + Vite :5173)"]
        UI["SPA Views & Modals: CandidatePortal, ExamSession, EducatorDashboard, TestAnalytics"]
        Media["ProctorCamera: 2 FPS JPEG Canvas + 2.5s Audio MediaRecorder + AudioContext"]
        Listeners["Browser Integrity Listeners: visibilitychange, fullscreenchange, track.onended"]
    end

    subgraph NodeBackend["Backend Server (Node.js + Express 5 + Socket.IO :5001)"]
        REST["REST Controllers: auth, test, candidate, dashboard"]
        AuthRL["Security & Concurrency: JWT, X-Candidate-Token, Rate Limiters, withAttemptLock"]
        SocketGW["Socket.IO Proctoring Gateway: join_proctoring, media_frame, audio_chunk, client_incident"]
        StrikeEngine["3-Strike & Fairness Engine: 15s Cooldown, Audio Promotion, Hybrid Volume Guard"]
    end

    subgraph DB["Persistence Layer"]
        Mongo[("MongoDB / Mongoose: User, Test, Candidate, TestAttempt, ProctoringSession, AnomalyLog")]
    end

    subgraph PythonAI["Python AI Service (FastAPI + Uvicorn :8000)"]
        FastAPI["/api/v1 REST Endpoints: baseline, calibrate-gaze, sessions, frame-base64, audio-chunk, summary"]
        Vision["VisionPipeline (vision_lock): Preprocessor, YuNet/Haar, MediaPipe 478, PnP, Gaze, YOLOv8n"]
        Audio["AudioPipeline (audio_lock): PyAV 16kHz, Silero/Spectral VAD, Faster-Whisper, Keywords"]
        Temporal["ActiveSession (session.lock): Geometric ID Verify, EMA + Hysteresis, TemporalEngine, Scorer"]
    end

    UI <-->|"REST JSON (/api/*)"| REST
    Media -->|"Socket.IO (media_frame, audio_chunk)"| SocketGW
    Listeners -->|"Socket.IO (client_incident)"| SocketGW
    StrikeEngine -->|"warning_issued / force_terminate"| UI
    REST --- AuthRL
    REST <--> Mongo
    SocketGW --> StrikeEngine
    StrikeEngine <--> Mongo
    REST -->|"HTTP axios (validate / calibrate)"| FastAPI
    SocketGW -->|"HTTP axios (start / frame / audio / incident)"| FastAPI
    FastAPI --> Vision
    FastAPI --> Audio
    Vision --> Temporal
    Audio --> Temporal
```

---

## 2. Inter-Service Communication and Media Data Flow

### Service-to-Service Protocols

| Path | Protocol & Endpoint | Purpose | Timeout / Limits |
| :--- | :--- | :--- | :--- |
| Browser ↔ Node.js | HTTP JSON (`/api/*`) | Educator auth, test CRUD, check-in validation, gaze calibration, attempt start, answer save, submission, analytics | Express JSON limit: `5mb` |
| Browser ↔ Node.js | Socket.IO WebSocket/Polling (`/socket.io`) | `join_proctoring`, real-time `media_frame` & `audio_chunk` upload, `client_incident` upload, `warning_issued` & `force_terminate` push | `maxHttpBufferSize: 5e6` (5 MB) |
| Node.js → Python AI | HTTP JSON (`POST /api/v1/baseline/validate`) | Live check-in & pre-attempt baseline validation | `axios` timeout: `6000 ms` |
| Node.js → Python AI | HTTP JSON (`POST /api/v1/baseline/calibrate-gaze`) | 4-frame screen-viewing resting gaze calibration | `axios` timeout: `8000 ms` |
| Node.js → Python AI | HTTP JSON (`POST /api/v1/sessions/start`) | Initialize/resume AI session with baseline geometry & calibration | `axios` timeout: `8000 ms` |
| Node.js → Python AI | HTTP JSON (`POST /api/v1/sessions/{id}/frame-base64`) | Per-frame vision + temporal + scoring inference | `axios` timeout: `2500 ms` |
| Node.js → Python AI | HTTP JSON (`POST /api/v1/sessions/{id}/audio-chunk`) | Per-slice audio + VAD + Whisper + scoring inference | `axios` timeout: `6000 ms` |
| Node.js → Python AI | HTTP JSON (`POST /api/v1/sessions/{id}/test-incident`) | Record client-side incident into AI `session.test_incidents` | No explicit timeout (`axios` default) |

### Use-Case Diagram

```mermaid
flowchart LR
    Educator(["Educator"])
    Candidate(["Candidate"])

    subgraph Platform["IntelliScreen Platform"]
        UC1["Register / Login (JWT)"]
        UC2["Create, Toggle & Manage MCQ Tests"]
        UC3["Share Test Code / Invite URL"]
        UC4["Inspect Submissions & Proctoring Audit"]
        UC5["Lookup Test & Enter Candidate Details"]
        UC6["Complete Live Baseline Photo Check & Retake"]
        UC7["Perform 4-Frame Screen Gaze Calibration"]
        UC8["Take Timed MCQ Exam Under Multimodal Proctoring"]
        UC9["Acknowledge Strike Warnings / Handle Termination"]
        UC10["Submit Exam & View Score Summary"]
    end

    Educator --> UC1
    Educator --> UC2
    Educator --> UC3
    Educator --> UC4

    Candidate --> UC5
    Candidate --> UC6
    Candidate --> UC7
    Candidate --> UC8
    Candidate --> UC9
    Candidate --> UC10
```

### Detailed Data Flow Diagram (DFD)

```mermaid
flowchart TD
    C["Candidate Browser"] -->|"1. Baseline JPEG (base64, q=0.88)"| BE_API["Backend Candidate Controller"]
    BE_API -->|"2. POST /baseline/validate"| AI_VAL["AI Baseline Validator (9 Checks)"]
    AI_VAL -->|"3. valid / code / message"| BE_API
    BE_API -->|"4. Validation Feedback"| C

    C -->|"5. 4 Calibration JPEGs"| BE_API
    BE_API -->|"6. POST /baseline/calibrate-gaze"| AI_CAL["AI Gaze Calibrator"]
    AI_CAL -->|"7. Numeric Gaze/Pose Tolerances"| BE_API

    C -->|"8. Start Attempt + Baseline + Calib"| BE_API
    BE_API -->|"9. Re-validate Baseline & Persist Attempt/Session"| DB[("MongoDB")]
    BE_API -->|"10. candidateToken + Stripped Questions"| C

    C -->|"11. media_frame (640x480 JPEG @ 2 FPS)"| SOCK["Socket.IO Gateway"]
    C -->|"12. audio_chunk (2.5s Slice + Peak Level)"| SOCK
    C -->|"13. client_incident (tab_switch / fullscreen / hardware)"| SOCK

    SOCK -->|"14. /frame-base64 & /audio-chunk & /test-incident"| AI_INF["AI Multimodal Inference + TemporalEngine + Scorer"]
    AI_INF -->|"15. is_malpractice_flagged, anomaly_type, severity, score"| SOCK
    SOCK -->|"16. Enforce 3-Strike, Cooldown & Fairness"| DB
    SOCK -->|"17. warning_issued / force_terminate"| C

    E["Educator Browser"] -->|"18. GET /api/dashboard/*"| DASH["Backend Dashboard Controller"]
    DASH <-->|"19. Query Attempts, Sessions, Logs (no baselinePhoto)"| DB
    DASH -->|"20. Question Breakdown & Audit Summary"| E
```

---

## 3. Core Workflows

### Candidate Examination Workflow

```mermaid
flowchart TD
    Start(["Open / or /test/:code"]) --> Step1["Step 1: Test Code Lookup (GET /api/candidate/test-info/:link)"]
    Step1 --> Step2["Step 2: Enter Name, Email, Optional Phone"]
    Step2 --> Step3["Step 3: Grant Camera & Mic (getUserMedia 640x480, audio)"]
    Step3 --> Poll["Live Preview Polling every 600ms (POST /validate-baseline)"]
    Poll -->|"2 consecutive valid frames or manual capture"| Step4["Step 4: Photo Confirmation ('Is this you?')"]
    Step4 -->|"Retake Photo"| Step3
    Step4 -->|"Yes, This Is Me"| Step5["Step 5: Screen Gaze Calibration (4 frames -> POST /calibrate-gaze)"]
    Step5 -->|"Begin Proctored Examination"| StartReq["POST /api/candidate/start-attempt (Re-validates baseline)"]
    StartReq -->|"422 Invalid Baseline"| Step3
    StartReq -->|"200 OK (Token + Session)"| Exam["Active ExamSession (Fullscreen, 2 FPS Video, 2.5s Audio, Timer)"]
    Exam -->|"Strike 1 or 2"| Warn["StrikeWarningModal (5s countdown + Web Audio chime)"]
    Warn -->|"Acknowledge"| Exam
    Exam -->|"Strike 3"| Term["TerminationModal (Stop ProctorCamera -> Exit)"]
    Exam -->|"Manual Submit or Timer == 0"| Submit["POST /api/candidate/submit (Stop ProctorCamera -> ExamSubmitted)"]
```

### Educator Workflow

```mermaid
flowchart TD
    EduStart(["Open AuthPage"]) --> AuthMode{"Sign In or Register?"}
    AuthMode -->|"Register (educator role locked)"| Reg["POST /api/auth/register"]
    AuthMode -->|"Sign In"| Login["POST /api/auth/login"]
    Reg --> Dash["EducatorDashboard (GET /api/tests)"]
    Login --> Dash
    Dash --> Create["CreateTestModal (POST /api/tests -> 12-hex shareableLink)"]
    Dash --> Share["Copy Code (shareableLink) or Copy Link (/test/:code)"]
    Dash --> Manage["Toggle Active (PATCH), Regenerate Link (POST), Delete (DELETE)"]
    Dash -->|"Analytics & Audit"| Analytics["TestAnalytics (GET /api/dashboard/tests/:testId/attempts)"]
    Analytics -->|"Select Attempt"| Tabs{"Inspector Tab"}
    Tabs -->|"Questions"| QView["GET /api/dashboard/attempts/:id (Per-Question Marks)"]
    Tabs -->|"AI Proctoring Audit"| AView["GET /api/dashboard/attempts/:id/proctoring (Strikes vs Suppressed)"]
```

---

## 4. Multimodal AI Processing Pipeline and Lifecycle Sequence

### Multimodal AI Processing Pipeline

```mermaid
flowchart LR
    subgraph VisionPath["Vision Stream (2 FPS JPEG)"]
        VP1["VideoPreprocessor: Decode, BGR/RGB/Gray, 640x480, Quality"]
        VP2["FaceDetector: YuNet ONNX (conf=0.45, NMS=0.3) / Haar Fallback"]
        VP3["FaceLandmarkDetector: MediaPipe 478 Landmarks + EAR / Fallback"]
        VP4["HeadPoseEstimator: 6-Point Iterative solvePnP (Yaw, Pitch, Roll)"]
        VP5["GazeEstimator: Normalized Iris + Head Pose (45 deg H / 35 deg V)"]
        VP6["ProctoringObjectDetector: YOLOv8n CPU (conf=0.32; person, phone, laptop, book)"]
        VP7["Per-Session Calibration & Smoothing: 3-Metric ID Check, EMA (0.45), Hysteresis (0.80)"]
    end

    subgraph AudioPath["Audio Stream (2.5s Slices)"]
        AP1["AudioPreprocessor: PyAV/WAV/SF/PCM -> 16kHz Mono, RMS, dBFS, ZCR, 300-3400Hz"]
        AP2["VoiceActivityDetector: Silence Gate (-45 dBFS) -> Silero VAD / Spectral Entropy"]
        AP3["AudioTranscriber (if speech): Faster-Whisper base.en int8 CPU -> 22 Regex Keywords"]
    end

    subgraph Fusion["Temporal & Scoring Layer"]
        TE["TemporalEventEngine: 7 Condition Trackers + 30s SlidingWindowBuffer"]
        PS["ProctoringScorer: Additive Penalties + 3 Compound Bonuses -> 0-100 Score"]
    end

    VP1 --> VP2
    VP2 -->|"face_detected"| VP3 --> VP4 --> VP5 --> VP7
    VP2 -->|"no face (skip landmarks/pose/gaze)"| VP6
    VP1 --> VP6
    VP6 --> TE
    VP7 --> TE

    AP1 --> AP2 -->|"speech"| AP3 --> TE
    AP2 -->|"non-speech / noise"| TE

    TE --> PS
```

### Examination Lifecycle and Strike Enforcement Sequence

```mermaid
sequenceDiagram
    autonumber
    participant Cand as Candidate Browser
    participant Node as Node.js Backend & Socket.IO
    participant DB as MongoDB
    participant AI as Python FastAPI AI

    Cand->>Node: POST /api/candidate/start-attempt (baselinePhoto, calibrationFrames)
    Node->>AI: POST /api/v1/baseline/validate
    AI-->>Node: { valid: true }
    Node->>AI: POST /api/v1/baseline/calibrate-gaze
    AI-->>Node: { calibrated: true, tolerances }
    Node->>DB: Create TestAttempt + ProctoringSession
    Node-->>Cand: 200 OK { attemptId, sessionId, candidateToken, questions }

    Cand->>Node: WS join_proctoring { attemptId, sessionId, candidateToken }
    Node->>AI: POST /api/v1/sessions/start (baseline_photo, gaze_calibration)
    Node-->>Cand: WS joined_session { strikes: 0, maxStrikes: 3 }

    Note over Cand,AI: Violation 1: Outside 15s Cooldown
    Cand->>Node: WS media_frame (looking away > 2.0s)
    Node->>AI: POST /api/v1/sessions/{id}/frame-base64
    AI-->>Node: { is_malpractice_flagged: true, anomaly_type: "gaze_deviation" }
    Node->>DB: Update ProctoringSession (strikes=1, lastStrikeModality="vision") + AnomalyLog(strikeIssued=true)
    Node-->>Cand: WS warning_issued { strike: 1, maxStrikes: 3 }

    Note over Cand,AI: Repeated Vision + New Speech Inside 15s Cooldown
    Cand->>Node: WS media_frame (still looking away)
    Node->>AI: POST /api/v1/sessions/{id}/frame-base64
    AI-->>Node: { is_malpractice_flagged: true, anomaly_type: "gaze_deviation" }
    Node->>DB: Consolidate AnomalyLog (strikeIssued=false, occurrences++)

    Cand->>Node: WS audio_chunk (speech with keyword)
    Node->>AI: POST /api/v1/sessions/{id}/audio-chunk
    AI-->>Node: { is_malpractice_flagged: true, anomaly_type: "suspicious_keywords" }
    Node->>Node: Set activeAudioByAttempt[attemptId]
    Node->>DB: Create suppressed AnomalyLog (strikeIssued=false)

    Note over Cand,AI: Cooldown Expired — Fairness Arbitration Promotes Active Audio
    Cand->>Node: WS media_frame (non-critical vision arrives first)
    Node->>AI: POST /api/v1/sessions/{id}/frame-base64
    AI-->>Node: { is_malpractice_flagged: true, anomaly_type: "gaze_deviation" }
    Node->>Node: Vision yields to fresh activeAudioByAttempt (< 4000ms)
    Node->>DB: Log suppressed vision + Update ProctoringSession (strikes=2, lastStrikeModality="audio")
    Node-->>Cand: WS warning_issued { strike: 2, anomalyType: "suspicious_keywords" }

    Note over Cand,AI: Violation 3: Post-Cooldown Strike 3
    Cand->>Node: WS client_incident { incidentType: "tab_switch" }
    Node->>AI: POST /api/v1/sessions/{id}/test-incident
    Node->>DB: Update ProctoringSession (strikes=3, status="terminated") + TestAttempt (status="terminated")
    Node-->>Cand: WS force_terminate { strikes: 3, reason }
```

---

## 5. Session Management, Strike Enforcement, and Educator Analytics

1. **Dual Session State:**
   - **Persistent State (MongoDB):** `TestAttempt` and `ProctoringSession` store durable attempt status (`in_progress`, `submitted`, `terminated`, `expired`), strike counters (`0–3`), `lastStrikeAt`, `lastStrikeModality`, saved answers, and expiration timestamps. On page refresh, `ExamSession` queries `GET /api/candidate/attempt/:attemptId` and reconnects Socket.IO (`joined_session`) to re-synchronize timer, answers, and strikes.
   - **In-Memory AI State (`ActiveSession`):** Stores non-biometric baseline geometry, calibrated gaze tolerances, EMA smoothing memory, `TemporalEventEngine`, and `ProctoringScorer`. If the Python process restarts or `join_proctoring` reconnects, `get_or_create_session` re-provisions the session cleanly using `baseline_photo` and `gaze_calibration` sent by Node.js.
2. **Serialized Strike Enforcement (`withAttemptLock`):**
   - Concurrent `media_frame`, `audio_chunk`, `client_incident`, and `/submit` handlers for the same `attemptId` are chained through an in-memory promise queue (`attemptLocks` in [proctoring.socket.js](../backend/src/socket/proctoring.socket.js) and [candidate.controller.js](../backend/src/controllers/candidate.controller.js)), combined with atomic MongoDB conditional filters (`strikes: session.strikes`, `status: { $nin: ["terminated", "completed"] }`).
3. **Educator Analytics Aggregation:**
   - [dashboard.controller.js](../backend/src/controllers/dashboard.controller.js) aggregates `AnomalyLog` documents per attempt into four distinct audit metrics so suppressed detections are never conflated with formal strikes:
     - `rawDetections`: sum of `metadata.occurrences` across all logs (default `1` per log);
     - `confirmedEvents` / `totalViolations`: total `AnomalyLog` documents written;
     - `suppressedEvents`: count of logs with `strikeIssued: false`;
     - `strikesIssued` / `enforcedStrikes`: count of logs with `strikeIssued: true` (matching `ProctoringSession.strikes`).

---

## 6. Repository Structure and Module Responsibilities

For the MongoDB Entity-Relationship diagram and complete endpoint/schema tables, see [API_AND_DATABASE.md](./API_AND_DATABASE.md).

| Path | Responsibility |
| :--- | :--- |
| [frontend/src/App.jsx](../frontend/src/App.jsx) | Client view router, `sessionStorage` active exam persistence, URL `/test/:code` entry. |
| [frontend/src/context/AuthContext.jsx](../frontend/src/context/AuthContext.jsx) | Educator JWT `localStorage` persistence and session hydration (`/api/auth/me`). |
| [frontend/src/api/client.js](../frontend/src/api/client.js) | Native `fetch` HTTP client attaching educator `Bearer` and candidate `X-Candidate-Token` headers. |
| [frontend/src/components/ProctorCamera.jsx](../frontend/src/components/ProctorCamera.jsx) | Webcam/mic capture, 2 FPS JPEG emitter, 2.5s `MediaRecorder` audio slicer, VU meter, track-loss detector. |
| [frontend/src/pages/CandidatePortal.jsx](../frontend/src/pages/CandidatePortal.jsx) | 5-step gated candidate check-in, 600 ms baseline polling, photo retake/confirmation, 4-frame gaze calibration. |
| [frontend/src/pages/ExamSession.jsx](../frontend/src/pages/ExamSession.jsx) | Timed MCQ workspace, Socket.IO strike listeners, visibility/fullscreen monitors, auto-submit. |
| [frontend/src/pages/EducatorDashboard.jsx](../frontend/src/pages/EducatorDashboard.jsx), [TestAnalytics.jsx](../frontend/src/pages/TestAnalytics.jsx) | Educator assessment management, isolated code/link copying, submission grading & proctoring audit UI. |
| [backend/src/app.js](../backend/src/app.js), [index.js](../backend/src/index.js) | Express 5 configuration, CORS/JWT fail-fast startup guards, HTTP + Socket.IO server binding. |
| [backend/src/db/index.js](../backend/src/db/index.js) | MongoDB connection with local & `mongodb-memory-server` non-production fallback. |
| [backend/src/models/](../backend/src/models/) | Mongoose schemas (`User`, `Test`, `Candidate`, `TestAttempt`, `ProctoringSession`, `AnomalyLog`). |
| [backend/src/controllers/](../backend/src/controllers/) | REST business logic (`auth`, `test`, `candidate`, `dashboard`). |
| [backend/src/middlewares/](../backend/src/middlewares/) | JWT & candidate-attempt authorization, sliding-window rate limiters, centralized error handler. |
| [backend/src/socket/proctoring.socket.js](../backend/src/socket/proctoring.socket.js) | Real-time Socket.IO room management, AI service proxying, 3-strike enforcement, cooldowns, fairness arbitration, Hybrid Volume Guard. |
| [services/src/intelliscreen/config/settings.py](../services/src/intelliscreen/config/settings.py) | Pydantic `Settings` (`INTELLISCREEN_*`) for vision, audio, temporal, and scoring thresholds. |
| [services/src/intelliscreen/core/](../services/src/intelliscreen/core/) | Canonical Pydantic domain models, exception hierarchy, and structured logging. |
| [services/src/intelliscreen/vision/](../services/src/intelliscreen/vision/) | Frame preprocessing, YuNet/Haar face detection, MediaPipe 478 landmarks, PnP head pose, iris gaze, YOLOv8n objects, baseline validation & calibration. |
| [services/src/intelliscreen/audio/](../services/src/intelliscreen/audio/) | PyAV/WAV/PCM audio decoding, acoustic metrics, Silero/spectral VAD, Faster-Whisper STT & keyword scanning. |
| [services/src/intelliscreen/temporal/](../services/src/intelliscreen/temporal/) | `SlidingWindowBuffer`, stateful `ConditionStreak` trackers, `TemporalEventEngine`. |
| [services/src/intelliscreen/scoring/proctoring_scorer.py](../services/src/intelliscreen/scoring/proctoring_scorer.py) | Additive + compound multimodal suspicion scorer (`0–100`) with human-readable explanations. |
| [services/src/intelliscreen/api/](../services/src/intelliscreen/api/) | FastAPI routes, Pydantic API schemas, thread-safe `SessionManager`, per-session EMA & hysteresis pipeline. |
