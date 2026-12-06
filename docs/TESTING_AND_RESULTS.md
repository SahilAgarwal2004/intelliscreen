# Testing, Evaluation, and Engineering Results

## 1. Verification Overview and Suite Inventory

IntelliScreen includes four primary automated regression/E2E test suites, a frontend URL/localhost unit test, two multimodal verification/benchmark scripts, and eleven module-level smoke tests across Python, Node.js, and headless Chrome.

To preserve strict traceability, the table below separates **checks re-executed during this documentation session**, **historical baseline test runs recorded on the merged `main` / equivalent source tree**, and **assertions inspected in source code that were not re-executed against live servers in this pass**.

| Suite / Script | Location | Scope & Isolation Mode | Defined Checks | Executed in This Session | Historically Reported (Verified Baseline) |
| :--- | :--- | :--- | :---: | :--- | :--- |
| **Python Unit & API Suite** | [services/tests/unit/](../services/tests/unit/) | 14 `pytest` modules covering config, schemas, vision, audio, temporal engine, scoring, baseline validation, gaze calibration, concurrency, and FastAPI endpoints (`TestClient`) | **112** tests | **Re-executed: `112 passed` (`8.95s`)** | `112 passed` (rerun after merge into `main`) |
| **Audio & Strike Consistency Suite** | [backend/test_audio_strike_regression.js](../backend/test_audio_strike_regression.js) | 16 regression scenarios using `MongoMemoryServer` + controllable in-process HTTP AI stub (`:5099`) and `STRIKE_COOLDOWN_MS=1500` | **16** scenarios | **Re-executed: `16 passed, 0 failed`** | `16 passed` (rerun after merge into `main`) |
| **Backend API, Security & Socket Suite** | [backend/test_all_endpoints.js](../backend/test_all_endpoints.js) | 8 test groups over HTTP + Socket.IO against `MongoMemoryServer` (groups 4–8 require live FastAPI on `:8000`) | **87** assertions | Not run against live `:8000`; when run without AI server, `31` checks ran cleanly up to the expected `503` AI-unavailable guard (remaining assertions inspected in source) | `87 passed` (rerun after merge into `main` with live `:8000`) |
| **Browser End-to-End QA Suite** | [frontend/tests/e2e_browser.mjs](../frontend/tests/e2e_browser.mjs) | 4 Playwright + Google Chrome persistent contexts using fake Y4M video streams (`640×480 @ 10 FPS`) and denied permissions against live `:5173/:5001/:8000` | **32** assertions | **Re-executed after frontend redesign & branding: `32 passed, 0 failed`** | `32 passed` (earlier baseline run on pre-redesign `main`) |
| **Frontend Link & Localhost Check** | [frontend/tests/test_link.test.mjs](../frontend/tests/test_link.test.mjs) | `node --test` validating `testLink.js` URL construction and zero hardcoded `localhost` in `frontend/src/` | **1** test (`4` `assert`s) | **Re-executed after frontend redesign & branding: `1 passed, 0 failed`** | — |
| **Combined Reported Check Total** | — | Sum of the 4 primary development suites (`112 + 87 + 16 + 32`) | **247** checks | `128` backend/AI checks from prior docs session + `32` browser E2E + `test_link` + `npm run lint` + `npm run build` re-verified after frontend redesign | **247 passed** (`112 + 87 + 16` rerun post-merge + `32` earlier browser E2E on baseline `main`) |

---

## 2. Python Unit and Regression Testing (`112` Tests)

Executed via `.venv/bin/pytest` inside [services/](../services/) (`112 passed, 3 warnings in 8.95s`, using [services/tests/conftest.py](../services/tests/conftest.py) and real sample face fixture [sample_face.jpg](../services/tests/fixtures/sample_face.jpg)):

| Test File | Tests | Key Verified Behaviors |
| :--- | :---: | :--- |
| [test_config.py](../services/tests/unit/test_config.py) | 4 | Default `Settings` values, `INTELLISCREEN_*` env overrides, Pydantic range validation errors, `get_settings()` singleton caching |
| [test_schemas.py](../services/tests/unit/test_schemas.py) | 7 | `BoundingBox` geometry/validation, `HeadPoseAngles.is_looking_away`, `GazeVector.is_deviated`, `FrameObservation` JSON roundtrip, `BehaviorEvent` duration reconciliation |
| [test_preprocessor.py](../services/tests/unit/test_preprocessor.py) | 8 | `1080p` BGR/RGB/Gray resizing to `640×480`, JPEG decode, `FramePreprocessingError`, low-light/blur metrics, `map_box_to_original` |
| [test_face_detector.py](../services/tests/unit/test_face_detector.py) | 6 | YuNet single face & 5 keypoints, empty frame absence, multi-face detection, confidence filtering, Haar Cascade fallback |
| [test_landmarks.py](../services/tests/unit/test_landmarks.py) | 12 | MediaPipe 478 landmarks on `sample_face.jpg`, `<15 ms` latency budget, EAR open/closed/zero-division guard, anatomical regions, 6-point PnP & gaze anchors, geometric fallback |
| [test_head_pose.py](../services/tests/unit/test_head_pose.py) | 7 | `solvePnP` Euler angles, automatic landmark cascade, blank absence, `is_looking_away`, direction labels, `<5 ms` PnP latency budget |
| [test_gaze.py](../services/tests/unit/test_gaze.py) | 8 | Iris + head-pose gaze vectorization, deviation thresholds, 9-way `GazeDirection`, baseline calibration/reset, `<3 ms` CPU budget |
| [test_object_detector.py](../services/tests/unit/test_object_detector.py) | 7 | YOLOv8n person detection, blank frame clean flags, high-confidence filtering (`0.99`), temporal stride=3 caching + `force=True`, `<1 ms` cached lookup |
| [test_vision_pipeline.py](../services/tests/unit/test_vision_pipeline.py) | 13 | `VisionPipelineConfig.from_settings()`, full pipeline aggregation, auto-increment counters, gaze calibration forwarding, object stride caching & `force_object_inference` |
| [test_temporal_engine.py](../services/tests/unit/test_temporal_engine.py) | 15 | `SlidingWindowBuffer` pruning/ratios/critical flag, all condition trackers (`FACE_MISSING`, `POSSIBLE_ABSENCE`, `MULTIPLE_FACES`, `PHONE_DETECTED`, `HEAD_TURN`, gaze), monotonic timestamp guard, `flush()`, `reset()`, independent audio clock |
| [test_audio_pipeline.py](../services/tests/unit/test_audio_pipeline.py) | 5 | WAV preprocessing, Silero VAD + spectral fallback on silence/formant speech, cheating-keyword scanner, end-to-end `AudioPipeline`, FastAPI `/audio-chunk` endpoint |
| [test_baseline_validation.py](../services/tests/unit/test_baseline_validation.py) | 10 | Valid face acceptance; rejection of corrupted, blank, dark/overexposed, blurry, occluded (upper/lower), multi-face, and too-small/clipped frames; `/sessions/start` orphan prevention; post-noise silence clearing |
| [test_gaze_calibration_and_mapping.py](../services/tests/unit/test_gaze_calibration_and_mapping.py) | 5 | 9 gaze/blink/posture scenarios (laptop posture, corners, `<1.5 s` glance, multi-second blinks, fallback landmarks, sustained `>=1.5 s` deviation, recovery), blink vertical-iris clamping, `/baseline/calibrate-gaze` (`16°/14°/14°`), explicit anomaly mapping (zero `"other"` spam), dev-vs-prod diagnostics gate |
| [test_api.py](../services/tests/unit/test_api.py) | 5 | `/health`, full session lifecycle, `/summary` `404` vs auto-recovery, empty frame `400`, `ThreadPoolExecutor` concurrent multi-session isolation & reconnect preservation |

---

## 3. Backend API, Security, and Socket.IO Suites

### 3.1 Full-Stack API & Security Suite ([backend/test_all_endpoints.js](../backend/test_all_endpoints.js) — `87` Assertions)

| Group | Assertions | Covered Verification |
| :--- | :---: | :--- |
| 1. Health & System | 2 | `GET /health` returns `200` and `status: "ok"` |
| 2. Auth & Authorization | 13 | Rejects public `admin` role (`403`); registers educators (`201`, strips password); rejects duplicate email (`409`); rejects invalid password (`401`); validates `/api/auth/me` (`401` vs `200`) |
| 3. Test Management | 10 | `POST /api/tests` (`201`, unique `shareableLink`), `GET`, `GET /:testId` (`totalMarks === 5`), `PUT` update, `PATCH /toggle-status` |
| 4. Candidate Flow & MCQ | 26 | `test-info` leaks zero questions/answers; `validate-baseline` accepts `sample_face.jpg` & rejects blank image; `start-attempt` returns `422` on missing/bad baseline and `503` when AI unreachable with **0 orphaned DB records**; valid start strips `correctAnswer` and issues `candidateToken`; `/answer` rejects missing token (`401`); `/submit` calculates `4/5` (`80%`) |
| 5. Dashboard & Audit | 11 | `attempts` list, question correctness breakdown, proctoring audit verifies `baselinePhoto` is excluded |
| 6. Socket.IO & 3-Strike | 14 | Cross-candidate HTTP token rejected (`403`); `join_proctoring`; Strike 1 (`tab_switch`), Strike 2 (`gaze_deviation`), Strike 3 (`multiple_faces` → `force_terminate`); DB status `"terminated"`; post-termination `/answer` returns `403` |
| 7. Security & Isolation | 7 | Unauthenticated Socket.IO rejected; cross-session `client_incident` injection against submitted & active victim attempts rejected; 2 concurrent incidents yield 1 warning; production `validateCorsConfig` rejects `"*"`; `createRateLimiter` returns `429` |
| 8. Gaze Calibration & Event Types | 4 | `calibrate-gaze` empty array (`400`) vs valid (`200`); persistence & audit retrieval of all 9 explicit/legacy `AnomalyLog` types |

### 3.2 Audio & Strike Consistency Regression Suite ([backend/test_audio_strike_regression.js](../backend/test_audio_strike_regression.js) — `16/16` Passed)

Directly verified in this environment (`MONGO_URI="" node test_audio_strike_regression.js` → `16 passed, 0 failed`):

| Scenario(s) | Verified Behavior & Observed Assertion |
| :--- | :--- |
| **1–2** | Complete silence & steady low fan noise (`audioLevel=1, 6`) → `0` logs, `0` strikes, `0` warnings. |
| **7** | Single transient loud click (`audioLevel=70`) while AI stub returns `500` → `0` strikes (Hybrid Guard does not misfire). |
| **8** | Two consecutive loud slices (`>=12`) while AI offline → Hybrid Guard triggers Strike 1 + `warning_issued`. |
| **3–4 & 12** | First flagged speech (`speaking_detected`) → Strike 1 + `warning_issued`. |
| **6, 10, 11** | 5 rapid audio chunks + simultaneous vision violation (`FACE_MISSING`) inside `1.5 s` cooldown → consolidated into 1 suppressed audio log (`occurrences=5`) + 1 vision log; strikes stay `1`. |
| **13** | Socket disconnect/reconnect syncs `strikes: 1` in both `joined_session` and `GET /api/candidate/attempt/:id`. |
| **5 & 9** | Post-cooldown cheating keywords (`suspicious_keywords`) → Strike `2/3`. |
| **15** | Post-cooldown 3rd audio violation → `force_terminate`, `ProctoringSession.strikes === 3`, `TestAttempt.status === "terminated"`. |
| **16a & 16b** | Post-termination and post-submission `audio_chunk`s create `0` new `AnomalyLog`s. |
| **14** | Dashboard audit accurately aggregates `strikesIssued=3`, `suppressedEvents=2`, `confirmedEvents=5`, `rawDetections=9`. |
| **17** | Cross-modality fairness: speech begins during vision cooldown; when cooldown expires and a vision frame arrives first, active audio (`suspicious_keywords`) is promoted to Strike 2. |
| **18** | Ended speech (`speech_detected: false` HTTP 200, even with `audioLevel=80`) clears `activeAudioByAttempt` and never causes a delayed strike or Hybrid Guard misfire. |
| **19** | Simultaneous `whisper_detected` + `prohibited_object` logs both explicit types and never `"other"`. |
| **20a & 20b** | Standalone `tab_switch` issues Strike 1 immediately, consolidates rapid duplicates in cooldown, reaches Strike 2 & 3 post-cooldown; sequential gaze Strike 1 → cooldown `tab_switch` (`strikeIssued=false`) → post-cooldown `tab_switch` (`strikeIssued=true, strikeNumber=2`) verified. |

---

## 4. Browser End-to-End, Physical Hardware, and Multimodal Benchmarks

### 4.1 Browser E2E QA Suite ([frontend/tests/e2e_browser.mjs](../frontend/tests/e2e_browser.mjs) — `32` Checks)

Drives headless Google Chrome across four isolated browser profiles using synthetic OpenCV `YUV4MPEG2` (`640×480`, `10 FPS`) camera streams derived from `sample_face.jpg` and black frames:
- **Context 1 (Default fake bouncing-dot stream — 11 checks):** Educator registration, logout, bad/good login, test creation, isolated `Copy Code` vs `Copy Link` clipboard behavior, invalid code lookup error, and rejection of non-face fake camera frames during both auto-capture and manual capture.
- **Context 2 (Looping valid face Y4M — 10 checks):** `/test/:code` entry, auto-capture after stability check, `Retake Photo` re-validation, `"Is this you?"` confirmation, gaze calibration UI, active `ExamSession` timer, WebSocket `media_frame` + `audio_chunk` transmission, page refresh recovery, manual submission (`100%` score), and immediate `<video>` unmount.
- **Context 3 (6s valid face → 60s black frames Y4M — 7 checks):** Real AI Strike `1/3`, Strike `2/3` after cooldown, Strike `3/3` `TerminationModal` (`"Assessment Session Locked"`) + `<video>` unmount, and Educator `TestAnalytics` displaying `"Logged Events:"` (never `"Violations:"`) and `"Cooldown Suppressed"` entries.
- **Context 4 & Global Observers (4 checks):** Denied camera/mic permissions display graceful error message; zero `pageerror`, zero unexpected `console.error`, and zero failed network requests.

### 4.2 Real-Media Verification & Sustained Concurrent Benchmark Scripts

- **Real-Media Multimodal Verification ([verify_real_multimodal_proctoring.py](../services/scripts/verify_real_multimodal_proctoring.py)):** Exercises `TestClient(app)` with real video (`sample_face_video.mp4`), real 16 kHz speech (`real_speech_sample.wav`, sliced into 2.5 s WAVs), and `sample_face.jpg` across four scenarios (clean exam focus, real human speech flagging, compound off-screen + speech `>= 65.0`, and audit summary).
- **Sustained Concurrent Reliability Benchmark ([benchmark_sustained_reliability.py](../services/scripts/benchmark_sustained_reliability.py)):** Stress-tests a live AI server with **2 concurrent sessions** (`sustained_A`, `sustained_B`) over a configurable duration (default `90.0 s`) using 4 worker threads: 2 video threads (`2 FPS` / `0.5 s` interval) and 2 audio threads (`2.5 s` interval; session 1 alternates spoken WAV `"What is the answer to question two?"` and silence, session 2 sends silence). Collects vision AI `min/avg/p95/max` latency, Speech+Whisper AI latency, Silence/VAD HTTP latency, processed frame counts, HTTP error counts, and optional `psutil` server RSS (MB) and CPU (%) every 10 s, verifying session isolation (`s1_flagged` vs `s2_flagged`).
- **Physical Hardware Verification:** Physical webcam and microphone validation was conducted manually against live hardware using the synchronized gaze configuration (`yaw=16.0°`, `pitch_up/down=14.0°`, `iris_scale=45.0/35.0`, `prolonged_look_away=1.5 s`, preserving `0.32` object threshold, `0.45` EMA, `0.80` hysteresis, personalized calibration, blink gating, and `15 s` cooldown):
  - **10/10 manual physical gaze scenarios passed:** normal centered gaze, reading all four screen corners, natural blinking, brief glance away, extreme left/right/up/down stationary-head pupil movements, sustained head turn, and return to normal gaze.
  - **Observed detection latency & scope caveat:** Sustained stationary-head pupil-only deviation triggered detection after approximately **5–7 s** of continuous deviation under EMA smoothing and temporal buffering. These 10 manual tests demonstrate expected functional behavior under typical lighting and seated webcam framing rather than exhaustive 100% gaze accuracy, and gaze flags remain triage indicators requiring educator review rather than conclusive proof of cheating.

### 4.3 Historically Reported Sustained Benchmark Results

The previous final hardware-correction audit recorded a live run of [benchmark_sustained_reliability.py](../services/scripts/benchmark_sustained_reliability.py) on physical Apple Silicon hardware. **These figures are historical reported measurements from that audit and were not independently reproduced during this documentation session** (per execution constraints, expensive benchmarks were not rerun, and raw stdout log files are not stored in the repository).

| Benchmark Metric | Historically Reported Measurement | Source / Context |
| :--- | :--- | :--- |
| **Target Hardware** | MacBook Air M2, Apple Silicon | Final hardware-correction audit report |
| **Benchmark Duration** | `90` seconds | `benchmark_sustained_reliability.py` default duration |
| **Concurrent Examination Sessions** | `2` concurrent sessions | `sustained_A` (speech + silence) & `sustained_B` (silence) |
| **Processed Video Frames** | `179` per session (`358` total) | `2 FPS` (`0.5 s`) cadence per worker thread |
| **Average Vision Latency** | `129.1 ms` | Vision AI per-frame latency across both sessions |
| **Vision p95 Latency** | `209.7 ms` | 95th-percentile vision AI per-frame latency |
| **Faster-Whisper Speech-Processing Latency** | `429.0–805.2 ms` (min–max range) | Spoken `16 kHz` WAV slices via `base.en` `int8` CPU |
| **Average Speech-Processing Latency** | `470.6 ms` | Mean Faster-Whisper + audio pipeline latency |
| **Reported Benchmark Errors** | `0` | Zero HTTP/inference errors across the 90 s run |
| **Resource Utilization (CPU / RSS) & Silence VAD Latency** | Not reported in available audit summary | Script supports `--pid` sampling (`psutil`), but values were not recorded in available audit notes |

### 4.4 Scope of Available vs. Unrecorded Metrics

To maintain strict scientific accuracy for academic reporting:

> [!IMPORTANT]
> **Boundaries of Repository Evidence:**
> - **No Saved Raw Log Artifacts:** Raw stdout logs from `benchmark_sustained_reliability.py`, `verify_real_multimodal_proctoring.py`, and `e2e_browser.mjs` are **not stored** in version control. Only the test/benchmark script implementations, unit-test latency budgets (`<15 ms` landmarks, `<5 ms` PnP head pose, `<3 ms` gaze, `<1 ms` cached object lookup, `<0.5 ms/frame` temporal engine), and the historical audit figures summarized in Section 4.3 are available.
> - **Unavailable Evaluation Metrics:** No labeled video/audio dataset benchmarks were run to compute precision, recall, F1-score, accuracy percentages, confusion matrices, Word Error Rate (WER), ROC curves, user-study SUS scores, or multi-node production load metrics. These must **not** be fabricated in the academic report.

---

## 5. Major Engineering Challenges and Implemented Solutions

| Challenge | Root Cause Identified | Implemented Solution & Evidence |
| :--- | :--- | :--- |
| **1. Concurrent Inference Crashes & Calibration Contamination** | Shared `YuNet`/`MediaPipe`/`YOLO` instances are not thread-safe across AnyIO threads, and early gaze calibration mutated the global `GazeEstimator` singleton (`d701ecb`). | Added `SessionManager.vision_lock` and `audio_lock`, isolated `ActiveSession.lock` per candidate, and moved resting gaze baselines/tolerances onto per-session `ActiveSession` fields ([session_manager.py](../services/src/intelliscreen/api/session_manager.py), [routes.py](../services/src/intelliscreen/api/routes.py)). |
| **2. Baseline Photo Orientation & Mirroring** | Mirrored `<video>` previews could confuse left/right spatial orientation if captured directly from CSS-transformed views. | `CandidatePortal.jsx` applies `scaleX(-1)` only via CSS display while `captureFromVideo()` draws raw unmirrored `<video>` pixels onto an offscreen canvas (`baed1c4`). |
| **3. Invalid Face / Fake Camera Acceptance** | Default fake browser streams (bouncing dots) or occluded/blurry photos could pass weak single-check validators and leave orphaned DB attempts (`baed1c4`). | Implemented 9-step `validate_baseline_bytes` (lighting, framing, face-crop Laplacian sharpness, landmark bounds, ROI texture occlusion, head orientation, ratio init), live `600 ms` polling requiring `>=2` consecutive valid frames, and pre-DB validation (`422` / `503`) in `/start-attempt`. |
| **4. Gaze False Positives on Laptop Webcams** | Uncalibrated static thresholds and noisy iris deflections (`70°/60°`) flagged natural downward laptop screen viewing and blinks (`d701ecb`, `baed1c4`). | Dampened iris scaling (`45°/35°`), added 4-frame personalized screen-gaze calibration with bounded asymmetric tolerances, gated out blinks/low-light/fallback landmarks, and applied per-session EMA (`0.45`) + hysteresis (`0.80`). |
| **5. Audio Strike Starvation** | `2 FPS` vision frames (`500 ms`) arrived far more often than `2.5 s` audio slices, grabbing the strike slot right after 15 s cooldown expiry (`76b5738`). | Added `activeAudioByAttempt` (`4000 ms` freshness) in `proctoring.socket.js` so non-critical vision yields at cooldown expiry when ongoing audio is active, while clearing immediately on clean audio responses. |
| **6. Whisper Inference Latency & Hallucinations** | Unbounded Faster-Whisper decoding on silent/short slices risked CPU spikes, timeouts, and `"Thank you."` hallucinations (`76b5738`). | Gated STT behind Silero/spectral VAD, pinned `base.en` `int8` CPU with `beam_size=1`, `max_new_tokens=64`, logprob/no-speech/hallucination filters, `6000 ms` HTTP timeout, and Hybrid Volume Guard fallback. |
| **7. Repeated Generic `"other"` Anomaly Spam** | Falling back to the sticky 30 s suspicion score mapped decaying historical violations to `"other"` across dozens of subsequent clean frames (`76b5738`, `baed1c4`). | Derived `anomaly_type` strictly from instantaneous detections and active temporal events (`routes.py`), added explicit enum values (`prohibited_object`, `identity_mismatch`, `whisper_detected`, etc.), and consolidated in-cooldown duplicates (`occurrences`). |
| **8. Camera Lifecycle & Retake Stream Loss** | Switching from check-in to exam or clicking `Retake Photo` left dead streams or active camera LEDs after termination (`2ec27e3`, `b90eb79`). | Stopped `CandidatePortal` tracks on unmount, kept stream active on retake, unmounted `ProctorCamera` immediately upon submit/termination, and added `track.onended` hardware disconnect incidents. |
| **9. Candidate Authentication & Cross-Session Isolation** | Candidate endpoints and Socket.IO rooms lacked attempt-scoped verification and race protection (`564195d`). | Introduced `12h` scoped `X-Candidate-Token`, Socket.IO `join_proctoring` binding, stale-socket `disconnect` guard, and `withAttemptLock` mutex + optimistic MongoDB strike updates. |
| **10. Tab-Switching & Cooldown Consistency** | Rapid duplicate `visibilitychange`/`fullscreenchange` events could double-strike, while post-cooldown switches needed deterministic escalation (`76b5738`). | Consolidated rapid in-cooldown switches into `occurrences` (`strikeIssued: false`) while ensuring standalone first switches and post-cooldown switches enforce Strikes 1→3 immediately (verified in Scenarios 20a & 20b). |
