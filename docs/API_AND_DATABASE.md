# API and Database Documentation

## 1. Backend REST API Reference ([backend/src/routes/](../backend/src/routes/))

All Node.js JSON responses (except `/health`) wrap payloads in `ApiResponse`:
```json
{ "statusCode": 200, "data": {}, "message": "...", "success": true }
```
Error responses follow `{ "statusCode": 4xx|5xx, "message": "...", "success": false, "errors": [] }`. Request bodies allow up to `5mb` JSON payloads ([app.js](../backend/src/app.js)).

### 1.1 System and Authentication (`/api/auth`)

| Method | Endpoint | Auth / Rate Limit | Request Fields & Validation | Status Codes & Key Response Fields |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/health` | Public | None | `200`: `{ status: "ok", service, timestamp }` |
| `POST` | `/api/auth/register` | Public; `authLimiter` (30 / 15m) | `{ name, email, password, role? }`. Non-empty strings; `password.length >= 6`; if `role` provided and `!== "educator"`, returns `403`. | `201`: `{ user (no password), token }`; `400` validation; `403` non-educator role; `409` duplicate email |
| `POST` | `/api/auth/login` | Public; `authLimiter` (30 / 15m) | `{ email, password }`. Non-empty strings; `bcrypt.compare` verified. | `200`: `{ user (no password), token }`; `400` missing fields; `401` invalid credentials |
| `GET` | `/api/auth/me` | `verifyJWT` (`Bearer` or `accessToken` cookie) | None | `200`: `User` document (excluding `password`); `401` invalid/missing token |

### 1.2 Assessment Management (`/api/tests`)

All `/api/tests` endpoints require `verifyJWT` and `authorizeRoles("admin", "educator")` and scope queries to `createdBy: req.user._id` ([test.routes.js](../backend/src/routes/test.routes.js), [test.controller.js](../backend/src/controllers/test.controller.js)).

| Method | Endpoint | Request Fields & Validation | Status Codes & Key Response Fields |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/tests` | `{ title, description?, questions, duration, maxAttempts=1, startTime?, endTime? }`. Non-empty `questions`; each requires `questionText`, `options.length >= 2`, numeric `correctAnswer` in `[0, options.length - 1]`. Generates 12-hex-char `shareableLink`. | `201`: Created `Test` document; `400` validation failure |
| `GET` | `/api/tests` | None | `200`: Array of `Test` objects sorted by `createdAt: -1`, enriched with `totalQuestions`, `totalMarks`, `attemptsCount` |
| `GET` | `/api/tests/:testId` | Path `testId` | `200`: `Test` object + `totalMarks`; `404` if not found/owned |
| `PUT` | `/api/tests/:testId` | Partial `{ title, description, questions, duration, isActive, maxAttempts, startTime, endTime }`; validates `questions` if supplied | `200`: Updated `Test`; `400` invalid questions; `404` not found/owned |
| `DELETE` | `/api/tests/:testId` | Path `testId` | `200`: `{ data: null }`; `404` not found/owned |
| `PATCH` | `/api/tests/:testId/toggle-status` | Path `testId` | `200`: `{ testId, isActive }`; `404` not found/owned |
| `POST` | `/api/tests/:testId/regenerate-link` | Path `testId` | `200`: `{ testId, shareableLink }` (new 12-hex code); `404` not found/owned |

### 1.3 Candidate Assessment Flow (`/api/candidate`)

| Method | Endpoint | Auth / Rate Limit | Request Fields & Validation | Status Codes & Key Response Fields |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/candidate/test-info/:shareableLink` | Public | Path `shareableLink` (sanitizes `?`, `#`, path prefixes; matches `shareableLink` or 24-hex `_id`). Checks `isActive` and `startTime`/`endTime`. | `200`: `{ testId, title, description, durationMinutes, questionsCount, totalMarks, maxAttempts, startTime, endTime }` (no questions/answers); `403` inactive/outside window; `404` not found |
| `POST` | `/api/candidate/validate-baseline` | Public; `baselinePreviewLimiter` (240 / 1m) | `{ imageBase64 }` (non-empty string `<= 5,000,000` chars). Proxies to AI `/baseline/validate` (`6000 ms` timeout). | `200`: `{ valid, code, message, face_count, checks, metrics, latency_ms }`; `400` invalid payload; `422` AI detail; `503` AI unavailable |
| `POST` | `/api/candidate/calibrate-gaze` | Public; `baselinePreviewLimiter` (240 / 1m) | `{ frames }` (1–8 non-empty strings, each `<= 4,000,000` chars). Proxies to AI `/baseline/calibrate-gaze` (`8000 ms` timeout). | `200`: `{ calibrated, samples_used, baseline_gaze_yaw, baseline_gaze_pitch, baseline_head_yaw, baseline_head_pitch, yaw_tolerance, pitch_up_tolerance, pitch_down_tolerance, message }`; `400`/`503` |
| `POST` | `/api/candidate/start-attempt` | Public; `startAttemptLimiter` (60 / 15m) | `{ shareableLink, name, email, phone?, baselinePhoto?, calibrationFrames? }`. Requires valid `baselinePhoto` (`<= 4,000,000` chars) for new attempts; validates via AI **before** DB creation. Enforces `maxAttempts`. | `200`: `{ attemptId, sessionId, candidateToken, candidate, test, questions (correctAnswer stripped), answers, strikes, maxStrikes }`; `400` input; `403` max attempts/terminated/inactive; `422` missing/invalid baseline; `503` AI unavailable |
| `POST` | `/api/candidate/answer` | `verifyCandidateAttempt` (`X-Candidate-Token`) | `{ attemptId, questionId, selectedOption }`. Valid ObjectIds; `in_progress` attempt; non-expired; non-terminated session; integer `selectedOption` in `[0, options.length - 1]`. | `200`: `{ questionId, selectedOption, totalAnswered }`; `400`/`401`/`403`/`404` |
| `POST` | `/api/candidate/submit` | `verifyCandidateAttempt` (`X-Candidate-Token`) | `{ attemptId }`. Runs under `withAttemptLock`. Idempotent if `"submitted"`; rejects `"terminated"`. | `200`: `{ attemptId, score, totalMarks, percentage, status: "submitted", submittedAt }`; `400`/`401`/`403`/`404` |
| `GET` | `/api/candidate/attempt/:attemptId` | `verifyCandidateAttempt` (`X-Candidate-Token`) | Path `attemptId` (valid ObjectId). Lazily expires if `now > expiresAt`. | `200`: `{ attemptId, status, remainingSeconds, startedAt, expiresAt, answeredQuestionsCount, answers, strikes, maxStrikes, sessionStatus }`; `400`/`401`/`403`/`404` |

### 1.4 Educator Dashboard and Analytics (`/api/dashboard`)

All `/api/dashboard` endpoints require `verifyJWT`, `authorizeRoles("admin", "educator")`, and ownership of the target test ([dashboard.routes.js](../backend/src/routes/dashboard.routes.js), [dashboard.controller.js](../backend/src/controllers/dashboard.controller.js)). All responses exclude `baselinePhoto`.

| Method | Endpoint | Purpose & Key Response Fields | Status Codes |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/dashboard/tests/:testId/attempts` | Lists attempts for `testId` with candidate profile, `score`, `totalMarks`, `percentage`, `status`, `strikes`, `sessionStatus`, `anomalyCount`, `rawAnomalyDetections`. | `200`, `404` |
| `GET` | `/api/dashboard/attempts/:attemptId` | Returns `attempt`, `test`, `proctoring` summary (`status`, `strikes`, `maxStrikes`, `terminatedAt`, `terminationReason`), and `questions` breakdown (`selectedOption`, `correctAnswer`, `isCorrect`, `marksAwarded`). | `200`, `404` |
| `GET` | `/api/dashboard/attempts/:attemptId/proctoring` | Returns `attempt`, sanitized `session` (no `baselinePhoto`), `anomalySummary` (`totalViolations`, `confirmedEvents`, `rawDetections`, `suppressedEvents`, `enforcedLogsCount`, `strikesIssued`, `enforcedStrikes`, `byType`), and chronological `logs`. | `200`, `404` |

---

## 2. Python FastAPI AI Microservice Endpoints ([routes.py](../services/src/intelliscreen/api/routes.py))

Base prefix: `/api/v1` (except `/health` which is `/api/v1/health`). All Pydantic schemas are defined in [schemas.py](../services/src/intelliscreen/api/schemas.py).

| Method | Endpoint | Request Schema / Payload | Response Schema & Key Fields | Status Codes |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/health` | None | `{ status: "healthy", service: "IntelliScreen AI Proctoring", version: "0.1.0" }` | `200` |
| `POST` | `/api/v1/baseline/validate` | `BaselineValidateRequest` (`image_base64 <= 5M chars`) | `BaselineValidateResponse` (`valid`, `code`, `message`, `face_count`, `checks`, `metrics`, `latency_ms`) | `200` |
| `POST` | `/api/v1/baseline/calibrate-gaze` | `GazeCalibrateRequest` (`frames`: 1–8 base64 strings, optional `session_id`) | `GazeCalibrateResponse` (`calibrated`, `samples_used`, resting angles, tolerances, `message`) | `200` |
| `POST` | `/api/v1/sessions/start` | `SessionStartRequest` (`session_id?`, `candidate_id`, `test_id`, `baseline_photo?`, `require_baseline`, `calibration_frames?`, `gaze_calibration?`) | `SessionStartResponse` (`session_id`, `candidate_id`, `status: "ACTIVE"`, `created_at`) | `201`, `422` missing/invalid baseline |
| `POST` | `/api/v1/sessions/{session_id}/frame` | `multipart/form-data` (`file`, `frame_index`, `timestamp_ms`; max `5 MB`) | `RealtimeFrameResponse` | `200`, `400` empty, `413` >5MB, `422` decode error |
| `POST` | `/api/v1/sessions/{session_id}/frame-base64` | `FrameBase64Request` (`image_base64`, `frame_index`, `timestamp_ms`, `include_diagnostics`) | `RealtimeFrameResponse` (`face_detected`, `face_count`, `is_looking_away`, `head_pose_deviated`, `gaze_reliable`, `gaze_direction`, `phone_detected`, `laptop_detected`, `secondary_person_detected`, `active_events`, `instantaneous_suspicion_score`, `severity`, `is_malpractice_flagged`, `anomaly_type`, `message`, `examinee_verified`, `diagnostics?`, `latency_ms`) | `200`, `400` bad base64, `422` decode error |
| `POST` | `/api/v1/sessions/{session_id}/audio-chunk` | `AudioBase64Request` (`audio_base64`, `timestamp_ms`, `audio_level?`) | `RealtimeAudioResponse` (`speech_detected`, `speech_confidence`, `whisper_detected`, `loud_noise_detected`, `rms_dbfs`, `transcript`, `keywords_matched`, `has_cheating_keywords`, `active_events`, `instantaneous_suspicion_score`, `severity`, `is_malpractice_flagged`, `anomaly_type`, `message`, `latency_ms`) | `200`, `400` audio error |
| `POST` | `/api/v1/sessions/{session_id}/test-incident` | `TestIncidentRequest` (`incident_type`, `timestamp_ms`, `details`) | `{ status: "recorded", incident: "<type> at <ms>ms" }` | `200` |
| `GET` | `/api/v1/sessions/{session_id}/summary` | Path `session_id` | `SessionSummaryResponse` (`total_frames_processed`, `final_suspicion_score`, `final_severity`, `is_flagged_for_review`, `total_events_count`, `events_breakdown`, `detailed_events`, `audit_explanation`) | `200`, `404` unknown/inactive session |
| `GET` | `/api/v1/sessions/{session_id}/gaze-diagnostics` | Path `session_id` (blocked in `production`) | `{ session_id, diagnostics }` | `200`, `404` in production or missing session |

---

## 3. Socket.IO Event Catalog ([proctoring.socket.js](../backend/src/socket/proctoring.socket.js))

Configured with `maxHttpBufferSize: 5e6` (`5 MB`) and `getCorsOptions()`. Connections bind to room `attempt_${attemptId}` after `join_proctoring` validates `candidateToken`.

| Event Name | Direction | Auth / Guard | Payload Shape & Behavior |
| :--- | :--- | :--- | :--- |
| `join_proctoring` | Client → Server | Verifies `candidateToken` (`socket.handshake.auth.token` or payload) matches `attemptId` & `sessionId` | `{ attemptId, sessionId, candidateToken? }`. Joins room, updates `ProctoringSession.socketId`, triggers AI `/sessions/start` (fire-and-forget). Emits `joined_session`, `force_terminate` (if already terminated), or `proctoring_error`. |
| `media_frame` | Client → Server | Requires bound `socket.attemptId === attemptId` & `frameBase64.length <= 4,000,000` | `{ attemptId, frameBase64, timestamp?, frameIndex?, includeDiagnostics? }`. Calls AI `/frame-base64` (`2500 ms` timeout); invokes strike enforcement if `is_malpractice_flagged`. |
| `audio_chunk` | Client → Server | Requires bound `socket.attemptId === attemptId` & `audioBase64.length <= 4,000,000` | `{ attemptId, audioBase64, timestamp?, audioLevel? }`. Tracks `consecutiveLoudSlices` (`audioLevel >= 12`); calls AI `/audio-chunk` (`6000 ms` timeout); handles AI result, clears `activeAudioByAttempt` on clean HTTP 200, or runs Hybrid Volume Guard on AI failure (`loudStreak >= 2`). |
| `client_incident` | Client → Server | Requires bound `socket.attemptId === attemptId` | `{ attemptId, incidentType, details? }`. Maps to `tab_switch`, `fullscreen_exit`, `camera_interruption`, `microphone_interruption`, or `other`; relays to AI `/test-incident`; invokes strike enforcement (`severity: "medium"`). |
| `simulate_anomaly` | Client → Server | Disabled in `production`; requires bound `socket.attemptId` | `{ attemptId, anomalyType?, message?, severity? }`. Dev/test helper invoking enforcement with `bypassCooldown: true`. |
| `disconnect` | Client → Server | Compares `session.socketId === socket.id` | Marks `ProctoringSession.status = "disconnected"` only if not `"terminated"`/`"completed"` and socket is still current. |
| `joined_session` | Server → Client | Sent to joining socket | `{ attemptId, status: "connected", sessionStatus, strikes, maxStrikes, message }` |
| `proctoring_error` | Server → Client | Sent to joining socket | `{ message }` |
| `gaze_diagnostics` | Server → Client | Non-production only | Raw `diagnostics` object from AI `RealtimeFrameResponse` |
| `warning_issued` | Server → Room | Emitted on Strikes 1 and 2 | `{ strike, maxStrikes: 3, message, anomalyType, detectedAt }` |
| `force_terminate` | Server → Room / Client | Emitted on Strike 3 or rejoin of terminated attempt | `{ reason, strikes, maxStrikes: 3, anomaly?: { type, message, detectedAt } }` |

---

## 4. Database Entity-Relationship Diagram and Data Dictionary

### Entity-Relationship Diagram

```mermaid
erDiagram
    User ||--o{ Test : "creates (createdBy)"
    Test ||--o{ TestAttempt : "has attempts (testId)"
    Candidate ||--o{ TestAttempt : "takes (candidateId)"
    TestAttempt ||--|| ProctoringSession : "monitored by (attemptId, unique)"
    TestAttempt ||--o{ AnomalyLog : "records (attemptId)"
    ProctoringSession ||--o{ AnomalyLog : "captures (sessionId)"

    User {
        ObjectId _id PK
        string name
        string email UK
        string password
        string role
        date createdAt
        date updatedAt
    }

    Test {
        ObjectId _id PK
        string title
        string description
        ObjectId createdBy FK
        array questions "embedded questionSchema[]"
        number duration
        string shareableLink UK
        boolean isActive
        date startTime
        date endTime
        number maxAttempts
    }

    Candidate {
        ObjectId _id PK
        string name
        string email
        string phone
    }

    TestAttempt {
        ObjectId _id PK
        ObjectId testId FK
        ObjectId candidateId FK
        array answers "embedded answerSchema[]"
        date startedAt
        date submittedAt
        date expiresAt
        number score
        number totalMarks
        string status
    }

    ProctoringSession {
        ObjectId _id PK
        ObjectId attemptId UK
        string socketId
        string baselinePhoto
        mixed gazeCalibration
        string status
        number strikes
        number maxStrikes
        date lastActivityAt
        date lastStrikeAt
        string lastStrikeModality
        date terminatedAt
        string terminationReason
    }

    AnomalyLog {
        ObjectId _id PK
        ObjectId attemptId FK
        ObjectId sessionId FK
        string type
        string severity
        string message
        number confidence
        boolean strikeIssued
        number strikeNumber
        string evidenceUrl
        date detectedAt
        mixed metadata
    }
```

### Data Dictionary ([backend/src/models/](../backend/src/models/))

All six top-level Mongoose collections enable `{ timestamps: true }` (`createdAt`, `updatedAt`).

#### 1. `users` ([User.js](../backend/src/models/User.js))
| Field | Type | Constraints / Default | Notes |
| :--- | :--- | :--- | :--- |
| `name` | `String` | `required`, `trim` | User display name |
| `email` | `String` | `required`, `unique`, `lowercase`, `trim` | Unique index |
| `password` | `String` | `required` | `bcrypt` hash (10 salt rounds) |
| `role` | `String` | `enum: ["admin", "educator"]`, default `"admin"` | Public `/register` enforces `"educator"` |

#### 2. `tests` ([Test.js](../backend/src/models/Test.js))
| Field | Type | Constraints / Default | Notes |
| :--- | :--- | :--- | :--- |
| `title` | `String` | `required`, `trim` | Assessment title |
| `description` | `String` | default `""` | Optional instructions |
| `createdBy` | `ObjectId` | `ref: "User"`, `required` | Owning educator/admin |
| `questions` | `[questionSchema]` | `validate: length > 0` | Embedded subdocuments (each with `_id`, `questionText`, `options` `length >= 2`, `correctAnswer` `min: 0`, `marks` default `1`) |
| `duration` | `Number` | `required`, `min: 1` | Duration in minutes |
| `shareableLink` | `String` | `unique`, `required` | 12-hex-char code (`crypto.randomBytes(6)`) |
| `isActive` | `Boolean` | default `true` | Availability toggle |
| `startTime`, `endTime` | `Date` | optional | Optional scheduling window |
| `maxAttempts` | `Number` | default `1`, `min: 1` | Max non-`in_progress` attempts per candidate |

#### 3. `candidates` ([Candidate.js](../backend/src/models/Candidate.js))
| Field | Type | Constraints / Default | Notes |
| :--- | :--- | :--- | :--- |
| `name` | `String` | `required`, `trim` | Updated on repeat check-in |
| `email` | `String` | `lowercase`, `trim`, default `null` | Lookup key in `startTestAttempt` (not schema-unique) |
| `phone` | `String` | default `null` | Optional contact field |

#### 4. `testattempts` ([TestAttempt.js](../backend/src/models/TestAttempt.js))
| Field | Type | Constraints / Default | Notes |
| :--- | :--- | :--- | :--- |
| `testId` | `ObjectId` | `ref: "Test"`, `required`, `index: true` | Target assessment |
| `candidateId` | `ObjectId` | `ref: "Candidate"`, `required`, `index: true` | Examinee |
| `answers` | `[answerSchema]` | `{ _id: false }` | Elements: `questionId`, `selectedOption`, `isCorrect`, `marksAwarded`, `answeredAt` |
| `startedAt` | `Date` | default `Date.now` | Attempt start time |
| `submittedAt` | `Date` | optional | Set on submission |
| `expiresAt` | `Date` | `required` | `startedAt + duration * 60000` |
| `score`, `totalMarks` | `Number` | `min: 0`, `score` default `0` | Computed marks & max marks |
| `status` | `String` | `enum: ["in_progress", "submitted", "terminated", "expired"]`, default `"in_progress"`, `index: true` | Attempt lifecycle status |

#### 5. `proctoringsessions` ([ProctoringSession.js](../backend/src/models/ProctoringSession.js))
| Field | Type | Constraints / Default | Notes |
| :--- | :--- | :--- | :--- |
| `attemptId` | `ObjectId` | `ref: "TestAttempt"`, `required`, `unique`, `index: true` | 1:1 with `TestAttempt` |
| `socketId` | `String` | default `null` | Active Socket.IO client ID |
| `baselinePhoto` | `String` | default `null` | Base64 data URL (omitted from dashboard queries) |
| `gazeCalibration` | `Mixed` | default `null` | Numeric resting gaze/pose & tolerances |
| `status` | `String` | `enum: ["active", "warning", "terminated", "completed", "disconnected"]`, default `"active"`, `index: true` | Proctoring session status |
| `strikes` | `Number` | default `0`, `min: 0`, `max: 3` | Enforced strikes |
| `maxStrikes` | `Number` | default `3` | Strike cap |
| `lastActivityAt` | `Date` | default `Date.now` | Last frame/audio/socket event |
| `lastStrikeAt` | `Date` | default `null` | Timestamp used for `STRIKE_COOLDOWN_MS` |
| `lastStrikeModality` | `String` | `enum: ["vision", "audio", "client", null]`, default `null` | Used for cross-modality fairness arbitration |
| `terminatedAt` | `Date` | default `null` | Set on Strike 3 |
| `terminationReason` | `String` | default `null` | Reason message on Strike 3 |

#### 6. `anomalylogs` ([AnomalyLog.js](../backend/src/models/AnomalyLog.js))
| Field | Type | Constraints / Default | Notes |
| :--- | :--- | :--- | :--- |
| `attemptId` | `ObjectId` | `ref: "TestAttempt"`, `required`, `index: true` | Attempt ref |
| `sessionId` | `ObjectId` | `ref: "ProctoringSession"`, `required`, `index: true` | Session ref |
| `type` | `String` | `required`, 17-value enum | `"no_face_detected"`, `"multiple_faces"`, `"gaze_deviation"`, `"head_pose_deviation"`, `"identity_mismatch"`, `"prohibited_object"`, `"secondary_voice"`, `"speaking_detected"`, `"whisper_detected"`, `"suspicious_keywords"`, `"excessive_noise"`, `"audio_anomaly"`, `"tab_switch"`, `"fullscreen_exit"`, `"camera_interruption"`, `"microphone_interruption"`, `"other"` |
| `severity` | `String` | `enum: ["low", "medium", "high"]`, default `"medium"` | AI `"CRITICAL"` maps to `"high"` |
| `message` | `String` | `required` | Prefixed `[Active Warning xN]` when consolidated |
| `confidence` | `Number` | `min: 0`, `max: 1`, default `null` | Optional detector confidence |
| `strikeIssued` | `Boolean` | default `false` | `true` if strike incremented; `false` if cooldown-suppressed |
| `strikeNumber` | `Number` | `min: 1`, `max: 3`, default `null` | Strike number `1..3` if issued |
| `evidenceUrl` | `String` | default `null` | Optional evidence reference (unused/null currently) |
| `detectedAt` | `Date` | default `Date.now`, `index: true` | Detection timestamp |
| `metadata` | `Mixed` | default `{}` | Stores `occurrences`, `eventStatus`, `yieldedToActiveAudio`, `source`, `transcript`, `keywordsMatched`, etc. |

> [!NOTE]
> The Python AI service does not use a database. It maintains volatile per-session state in memory (`ActiveSession` inside `SessionManager._sessions` in [session_manager.py](../services/src/intelliscreen/api/session_manager.py)), holding numeric baseline geometry ratios, calibrated gaze bounds, EMA state, `TemporalEventEngine`, and `ProctoringScorer`.
