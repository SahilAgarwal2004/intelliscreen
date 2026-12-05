# Project Overview

## 1. Abstract

**IntelliScreen** is an explainable, multimodal AI proctoring and online multiple-choice assessment platform engineered to monitor remote examinations using standard consumer webcams, microphones, and browser telemetry. Unlike naive proctoring heuristics that penalize isolated single-frame anomalies, IntelliScreen reasons across **Behavior, Time, Context, and Multiple Signals** by combining real-time computer vision, acoustic voice-activity and speech-to-text analysis, and client-side browser integrity events within a stateful temporal reasoning architecture.

The platform is implemented as three coordinated services: a **React 19 + Vite** single-page application, a **Node.js + Express 5 + Socket.IO + MongoDB** orchestration backend, and a **Python 3.11+ + FastAPI** AI inference microservice. Prior to exam entry, candidates complete a 5-step check-in pipeline featuring live 9-check baseline photo validation and personalized 4-frame screen-viewing gaze calibration. During active examinations, the client streams webcam frames at 2 FPS and standalone audio slices every 2.5 seconds. The AI service executes YuNet face detection (with Haar Cascade fallback), MediaPipe 478-point facial landmark extraction, Perspective-n-Point (PnP) 3D head-pose estimation, iris-vectorized gaze tracking with exponential moving average (EMA) smoothing and hysteresis, YOLOv8n prohibited-object detection, PyAV 16 kHz audio decoding, Silero Voice Activity Detection (with spectral-entropy fallback), and VAD-gated `faster-whisper` transcription with cheating-keyword matching. Confirmed behavioral streaks feed a 30-second sliding-window scoring engine (`0–100`) and a backend 3-strike policy with 15-second cooldown consolidation, cross-modality fairness arbitration, and automatic session termination.

---

## 2. Introduction and Background

Remote online assessments have become central to higher education, technical hiring, and certification programs. However, unproctored digital exams expose assessments to unauthorized assistance—such as looking at off-screen materials, consulting smartphones, receiving verbal help in the room, switching browser tabs, or candidate impersonation.

Traditional remote proctoring approaches typically fall into two categories:
1. **Live human proctoring**, which requires high human-to-candidate staffing ratios, incurs substantial operational cost, and introduces privacy discomfort from continuous manual observation.
2. **Rule-based or single-frame automated tools**, which often generate high false-positive rates by flagging natural cognitive behaviors—such as blinking, briefly glancing down while thinking, or isolated ambient room sounds (e.g., fan hum or keyboard clicks)—as academic misconduct.

IntelliScreen addresses these challenges at a university demonstration scale by combining lightweight, CPU-executable pretrained vision and audio models with stateful temporal confirmation and explainable audit logging, allowing educators to review exact causes, durations, suppressed duplicates, and enforced strikes rather than opaque black-box verdicts.

---

## 3. Problem Statement

Online multiple-choice assessment platforms lack a unified, locally runnable, explainable proctoring architecture that:
- Validates candidate identity framing and calibrates natural screen-viewing posture *before* an examination begins so normal posture variations do not trigger false alerts;
- Distinguishes sustained cheating behaviors across video, audio, and browser channels from brief, benign human actions (blinks, sub-second glances, transient room noise);
- Enforces real-time examination integrity (warnings and termination) deterministically without race conditions, duplicate-alert spam, or cross-modality starvation; and
- Preserves an auditable, educator-facing record separating raw detections, cooldown-consolidated events, and enforced strikes.

---

## 4. Motivation

The development of IntelliScreen was motivated by four practical requirements observed in academic remote testing:
1. **Accessibility on Commodity Hardware:** Students and institutions cannot be assumed to have dedicated GPUs or external hardware; all AI models must execute reliably on standard CPU environments using built-in laptop webcams and microphones.
2. **False-Positive Mitigation:** Brief cognitive pauses, eye blinks, or resting downward laptop camera angles frequently cause uncalibrated gaze trackers to falsely penalize honest examinees.
3. **Multimodal Coverage:** Visual monitoring alone misses whispered or spoken collaboration out of camera view, while audio monitoring alone misses silent phone usage, secondary individuals, or browser tab switching.
4. **Explainability and Human Oversight:** Automated termination or review flags must be accompanied by human-readable explanations (`audit_explanation`, per-event timestamps, transcripts/keywords where applicable, and occurrence counts) so educators can make fair final judgments.

---

## 5. Project Objectives

1. **End-to-End Assessment Workflow:** Build a complete educator and candidate web portal supporting educator authentication, MCQ test creation, shareable test codes/links, timed exam delivery, answer persistence, auto-submission, and automated grading.
2. **Pre-Exam Biometric & Gaze Readiness:** Enforce a gated candidate check-in workflow that rejects non-face, occluded, poorly lit, blurry, or misaligned camera frames before creating database exam attempts, and calibrates resting gaze/head tolerances per candidate session.
3. **Real-Time Multimodal AI Inference:** Implement modular computer vision (face detection, landmarks, 3D head pose, gaze, prohibited objects, geometric identity verification) and audio intelligence (VAD, whisper/noise detection, speech-to-text, cheating-keyword scanning) pipelines behind a FastAPI microservice.
4. **Temporal Filtering & Explainable Scoring:** Aggregate frame- and chunk-level observations over a sliding temporal window using stateful condition trackers with onset thresholds and debounce hysteresis, feeding an explainable `0–100` suspicion scorer.
5. **Deterministic Strike Enforcement & Auditability:** Implement a serialized Socket.IO enforcement layer applying a 3-strike policy with cooldown deduplication, active-audio fairness arbitration, and comprehensive educator analytics.

---

## 6. Scope

### In Scope
- Web-based educator portal (registration/login, MCQ test CRUD, active/inactive toggle, shareable link regeneration, submission & proctoring audit dashboards).
- Web-based candidate portal (5-step check-in, camera/microphone permission checks, live baseline validation, photo confirmation/retake, 4-frame screen-gaze calibration, timed MCQ interface, warning/termination modals, submission summary).
- Real-time proctoring across three modalities:
  - **Vision:** Face absence, multiple faces, prolonged/directional gaze deviation, 3D head-pose deviation, prohibited objects (`cell phone`, `laptop`, `book`), and multi-metric geometric identity mismatch.
  - **Audio:** Human speech detection, low-volume whispering, excessive ambient noise, and English/Hinglish cheating-keyword detection in transcribed speech.
  - **Client Telemetry:** Browser `visibilitychange` (`tab_switch`), `fullscreenchange` (`fullscreen_exit`), and media track disconnection (`camera_interruption`, `microphone_interruption`).
- Automated regression test suites across Python, Node.js, and headless Chrome.

### Out of Scope (Current Verified Baseline)
- Non-MCQ question types (e.g., essay grading, live coding sandboxes, file uploads).
- Kernel-level OS lockdown, browser extension installation, or multi-monitor/virtual-machine detection.
- Deep neural face-recognition embeddings (e.g., ArcFace/FaceNet) or speaker-diarization voiceprints.
- Cloud deployment infrastructure, horizontal multi-node WebSocket clustering (Redis adapter), and persistent object storage for recorded exam video/audio clips.
- Frontend visual redesign and production deployment (planned for the next development phase).

---

## 7. Proposed Solution: Multimodal Context-Aware Proctoring

What distinguishes IntelliScreen as a **multimodal AI proctoring system** is its coordinated fusion of three independent signal channels—**visual**, **acoustic**, and **browser-event telemetry**—evaluated over **time** and **session context**:

1. **Context Calibration:** Rather than applying static global angle thresholds, [CandidatePortal.jsx](../frontend/src/pages/CandidatePortal.jsx) captures check-in frames while the candidate views the screen normally, establishing per-session resting gaze/head baselines and bounded asymmetric tolerances in [baseline.py](../services/src/intelliscreen/vision/baseline.py).
2. **Temporal Confirmation:** Rather than flagging single frames, [trackers.py](../services/src/intelliscreen/temporal/trackers.py) requires conditions to persist beyond configured onset durations (`0.8s–3.0s`) while tolerating brief frame drops (`debounce_frames = 2` for vision, `1` for audio).
3. **Multimodal Correlation:** [proctoring_scorer.py](../services/src/intelliscreen/scoring/proctoring_scorer.py) combines 30-second sliding-window ratios across modalities and adds explicit correlation penalties when signals co-occur (e.g., downward gaze + mobile phone, off-screen gaze + speech, or multiple faces + speech).
4. **Fairness-Aware Strike Enforcement:** [proctoring.socket.js](../backend/src/socket/proctoring.socket.js) enforces a 3-strike escalation with a 15-second cooldown (`STRIKE_COOLDOWN_MS`), consolidates repeated detections into occurrence counts, falls back to a client-volume Hybrid Guard if the AI service is unreachable during sustained audio, and prevents high-frequency video frames from starving active audio violations at cooldown expiration.

> [!NOTE]
> IntelliScreen's design prioritizes explainability and modular verification for an academic demonstration prototype. No empirical accuracy or superiority claims over commercial proctoring products are made here beyond what is directly verified by the repository's automated tests and code inspection.

---

## 8. Key Features

- **Educator Control Center:** Authenticated dashboard for creating multi-question MCQ tests with configurable duration and `maxAttempts`, copying isolated test codes vs. full invite links, toggling availability, regenerating codes, and inspecting per-candidate answer breakdowns and proctoring logs.
- **Gated 5-Step Candidate Check-In:** Progressive check-in verifying invitation code, candidate metadata, camera/microphone permissions, automated live face-quality validation (2 consecutive valid frames or manual capture with retake), explicit `"Is this you?"` photo confirmation, and 4-frame screen-gaze calibration.
- **Real-Time Multimodal Monitoring:** Concurrent 2 FPS JPEG frame analysis and 2.5-second standalone audio slice analysis alongside browser tab-switch, fullscreen-exit, and hardware-disconnect listeners.
- **Explainable 3-Strike Policy:** Visual and auditory (`440 Hz -> 880 Hz` Web Audio chime) warning modal with a mandatory 5-second acknowledgment countdown on Strikes 1 and 2, followed by immediate session lock, camera teardown, and attempt termination on Strike 3.
- **Zero-Orphan Integrity & Refresh Recovery:** Baseline validation executes *before* database record creation; active exam state persists across `sessionStorage` and re-syncs from MongoDB upon page refresh or socket reconnection.

---

## 9. Functional and Non-Functional Requirements

### Functional Requirements

| ID | Requirement | Implementing Components |
| :--- | :--- | :--- |
| **FR-1** | Educators must be able to register, authenticate, and manage only their own assessments. | [auth.controller.js](../backend/src/controllers/auth.controller.js), [test.controller.js](../backend/src/controllers/test.controller.js) |
| **FR-2** | Candidates must be able to join an active assessment via shareable code or URL without exposing question answers prior to or during the exam. | [candidate.controller.js](../backend/src/controllers/candidate.controller.js) |
| **FR-3** | The system must validate candidate baseline photos for lighting, framing, sharpness, unobstructed landmarks, and frontal orientation before starting an attempt. | [baseline.py](../services/src/intelliscreen/vision/baseline.py), [CandidatePortal.jsx](../frontend/src/pages/CandidatePortal.jsx) |
| **FR-4** | The system must calibrate per-session resting screen-viewing gaze and head-pose baselines prior to exam start. | [baseline.py](../services/src/intelliscreen/vision/baseline.py), [routes.py](../services/src/intelliscreen/api/routes.py) |
| **FR-5** | The system must continuously detect face absence, multiple faces, gaze/head deviations, prohibited objects, geometric identity mismatches, speech, whispers, noise, cheating keywords, and browser incidents. | [pipeline.py](../services/src/intelliscreen/vision/pipeline.py), [audio/pipeline.py](../services/src/intelliscreen/audio/pipeline.py), [ExamSession.jsx](../frontend/src/pages/ExamSession.jsx) |
| **FR-6** | The system must temporally confirm behavioral streaks, compute explainable suspicion scores (`0–100`), enforce a 3-strike policy with cooldown consolidation, and terminate attempts at Strike 3. | [engine.py](../services/src/intelliscreen/temporal/engine.py), [proctoring_scorer.py](../services/src/intelliscreen/scoring/proctoring_scorer.py), [proctoring.socket.js](../backend/src/socket/proctoring.socket.js) |
| **FR-7** | Candidates must be able to save MCQ answers incrementally, view a live countdown timer, and submit manually or automatically upon expiration. | [ExamSession.jsx](../frontend/src/pages/ExamSession.jsx), [candidate.controller.js](../backend/src/controllers/candidate.controller.js) |
| **FR-8** | Educators must be able to inspect graded question breakdowns and proctoring audit timelines distinguishing raw detections, cooldown-suppressed events, and enforced strikes. | [dashboard.controller.js](../backend/src/controllers/dashboard.controller.js), [TestAnalytics.jsx](../frontend/src/pages/TestAnalytics.jsx) |

### Non-Functional Requirements

| Category | Requirement | Implemented Support |
| :--- | :--- | :--- |
| **Performance** | Real-time frame and audio processing on CPU-only developer hardware without blocking concurrent sessions. | Lightweight models (`227 KB` YuNet, `3.6 MB` FaceLandmarker, `6.2 MB` YOLOv8n, `int8` `base.en` Whisper gated by Silero VAD); 2 FPS video cadence; AnyIO threadpool + `vision_lock`/`audio_lock`. |
| **Reliability** | Graceful degradation when optional dependencies, local MongoDB, or the AI service are unavailable. | Haar fallback for YuNet; geometric landmark fallback; spectral VAD fallback; `mongodb-memory-server` dev fallback; Hybrid Volume Guard when AI audio endpoint fails; 503 safe fail on `/start-attempt`. |
| **Security & Isolation** | Prevent unauthorized exam access, answer leakage, cross-candidate tampering, and duplicate strike races. | `bcrypt` (10 rounds), role-locked public registration, scoped `12h` `X-Candidate-Token`, Socket.IO attempt binding, per-attempt `withAttemptLock` mutex, sliding-window rate limiters, production env guards. |
| **Privacy** | Minimize retention of raw biometric and audio media. | AI service `ActiveSession` extracts numeric geometric ratios and discards raw baseline photo bytes; educator dashboard APIs strip `baselinePhoto`; no continuous video/audio recordings are stored on disk. |
| **Maintainability** | Modular separation between UI, business/persistence orchestration, and ML inference. | Three decoupled services communicating over documented JSON REST and Socket.IO contracts with centralized Pydantic settings (`INTELLISCREEN_*`). |

---

## 10. Technology Stack

| Layer | Technology / Library | Version / Spec (from manifests) | Role in IntelliScreen |
| :--- | :--- | :--- | :--- |
| **Frontend** | React & React DOM | `^19.2.8` | Component-based SPA UI (`frontend/package.json`) |
| | Vite & `@vitejs/plugin-react` | `^8.3.0` / `^6.1.1` | Dev server (`5173`), `/api` & `/socket.io` proxy, bundler |
| | `socket.io-client` | `^4.8.4` | Real-time media streaming & strike event reception |
| | `lucide-react` | `^1.52.0` | Vector UI icons |
| | Browser Web APIs | Native (`getUserMedia`, `MediaRecorder`, `AudioContext`, `Canvas`, `fetch`, Web Audio) | Media capture, VU metering, JPEG/audio slicing, chime alert |
| **Backend** | Node.js | `>= 20` (ESM `"type": "module"`) | Runtime environment (`README.md`, `backend/package.json`) |
| | Express | `^5.2.1` | REST API routing and middleware |
| | Socket.IO | `^4.8.4` | Real-time proctoring rooms & 3-strike enforcement |
| | Mongoose & MongoDB | `^9.10.4` (`mongodb-memory-server` `^11.4.0` dev fallback) | ODM, schema validation, persistence |
| | `bcrypt` & `jsonwebtoken` | `^6.0.0` / `^9.0.3` | Password hashing & educator/candidate JWT auth |
| | `axios`, `cors`, `cookie-parser`, `dotenv` | `^1.20.0`, `^2.8.6`, `^1.4.7`, `^17.3.1` | AI microservice HTTP client, CORS, cookies, config |
| **AI Service** | Python | `>= 3.11` (Ruff target `py312`) | AI/ML microservice runtime (`services/pyproject.toml`) |
| | FastAPI & Uvicorn | `>= 0.110.0` / `>= 0.28.0` | Asynchronous/threadpooled REST inference API (port `8000`) |
| | Pydantic & `pydantic-settings` | `>= 2.7.0` / `>= 2.2.0` | Schema validation & `INTELLISCREEN_*` configuration |
| | OpenCV (`opencv-python`) & NumPy | `>= 4.8.0` / `>= 1.24.0` | Image decoding, YuNet, Haar Cascade, `solvePnP`, Laplacian/FFT |
| | MediaPipe | `>= 0.10.11` | 478-point `FaceLandmarker` (mesh + iris) |
| | Ultralytics (`ultralytics`) | `>= 8.1.0` | YOLOv8n (`yolov8n.pt`) object/person detection |
| | PyTorch (`torch`) | `>= 2.0.0` | Silero VAD execution (`snakers4/silero-vad`) |
| | PyAV (`av`) | `>= 11.0.0` | In-memory WebM/Opus decoding & 16 kHz mono resampling |
| | `faster-whisper` (optional `[nlp]`) | `>= 1.0.0` | CPU `int8` `base.en` speech transcription (CTranslate2) |

---

## 11. Technical Feasibility

Inspecting the repository demonstrates why IntelliScreen is technically feasible on standard developer laptops without GPU acceleration:
- **Compact Model Footprint:** The three bundled vision weights in [services/models/weights/](../services/models/weights/) total **10.03 MB** on disk (`face_detection_yunet_2023mar.onnx` = `227 KB`, `face_landmarker.task` = `3.6 MB`, `yolov8n.pt` = `6.2 MB`).
- **Bandwidth & Compute Throttling:** Instead of streaming raw 30 FPS HD video, [ProctorCamera.jsx](../frontend/src/components/ProctorCamera.jsx) samples `640×480` JPEG frames at **2 FPS** (`500 ms` interval, quality `0.65`) and audio slices every **2.5 seconds** (`2500 ms`).
- **Conditional Pipeline Execution:** In [VisionPipeline](../services/src/intelliscreen/vision/pipeline.py), landmarks, head pose, and gaze estimation are skipped whenever no face is detected; in [AudioPipeline](../services/src/intelliscreen/audio/pipeline.py), `faster-whisper` transcription is skipped whenever `VoiceActivityDetector` determines an audio slice is silent or contains no speech.
- **Zero-FFmpeg Audio Decoding:** Bundling `av` (PyAV) decodes browser `audio/webm;codecs=opus` buffers directly in Python memory without requiring system-level `ffmpeg` installation.
- **Zero-Database Local Setup:** [backend/src/db/index.js](../backend/src/db/index.js) falls back automatically to `mongodb-memory-server` in non-production environments when MongoDB Atlas or local `mongod` is unreachable.

---

## 12. Team Contributions

Based on the verified Git commit history (`git shortlog` and commit diffs up to `0476754d6a52910ecccd3340b8bb611ceda563b8`), the project was built collaboratively by three contributors:

| Contributor | Git Identity | Verified Contributions from Repository History |
| :--- | :--- | :--- |
| **Sahil Agarwal** | `SahilAgarwal2004` / `Sahil Agarwal` | Designed and implemented the core Python AI/ML vision, temporal reasoning, suspicion scoring, and FastAPI service (`51b365d` through `2a55ef8`), including preprocessing, YuNet/Haar face detection, MediaPipe 478 landmarks, PnP head pose, iris gaze tracking, YOLOv8n object detection, `TemporalEventEngine`, `SlidingWindowBuffer`, and `ProctoringScorer`. Led contributor integration (`4ec1ab3`, `d8ac101`), tightened gaze/identity verification & rebuilt the 5-step check-in UX (`d701ecb`, `2ec27e3`), hardened backend security & session handling (`564195d`), implemented 9-check baseline validation & personalized gaze calibration (`baed1c4`), fixed audio strike fairness & consolidation (`76b5738`), refined exam workflow & analytics (`b90eb79`), and authored the regression suites, sustained benchmark script, and project documentation (`0476754`). |
| **Harsh Kumar** | `Harsh Kumar` (`harsh6512`) | Built the Node.js/Express/MongoDB backend (`a7e9b9d`), including Mongoose models, auth/test/candidate/dashboard controllers and routes, initial Socket.IO proctoring server, and initial `test_all_endpoints.js` suite. Built the React/Vite frontend (`b9c3a7c`), including `AuthContext`, API client, `LandingPage`, `AuthPage`, `EducatorDashboard`, `CreateTestModal`, `TestAnalytics`, `CandidatePortal`, `ExamSession`, `ExamSubmitted`, `ProctorCamera`, and modal components. Implemented initial AI session handshake, strike cooldown, and candidate test-link sanitization (`6841943`, `2d6c153`). |
| **Omkar Jha** | `Omkarjha31` | Designed and implemented the Python audio intelligence stack (`9752c38`), including `AudioPreprocessor` (PyAV/WAV/PCM decoding, RMS, dBFS, ZCR, speech-band ratio), `VoiceActivityDetector` (Silero VAD + spectral entropy fallback), `AudioTranscriber` (Faster-Whisper + English/Hinglish cheating-keyword scanner), `AudioPipeline`, `smoke_test_audio.py`, `verify_real_multimodal_proctoring.py`, and `test_audio_pipeline.py`. Integrated audio streaming, scoring, and temporal tracking across `ProctorCamera.jsx`, `proctoring.socket.js`, `routes.py`, `TemporalEventEngine`, and `ProctoringScorer` (`49bcd27`). |

---

## 13. Conclusion and Future Scope

At verified commit `0476754d6a52910ecccd3340b8bb611ceda563b8`, IntelliScreen delivers a working, end-to-end, three-service multimodal AI proctoring prototype verified across automated unit, API, security, audio-fairness, and headless browser E2E suites. It demonstrates how lightweight vision and audio inference can be combined with temporal state machines, personalized screen-gaze calibration, and cooldown-aware strike arbitration to reduce transient false positives while preserving explainable educator audit trails.

**Planned Future Work** (not yet implemented in the current baseline):
1. **Frontend UI/UX Redesign:** Planned for the next development phase to modernize visual styling and educator/candidate ergonomics while keeping the verified API and Socket.IO contracts intact.
2. **Production Deployment & Persistence:** Hosting behind HTTPS/WSS with managed MongoDB Atlas, persistent AI session storage or TTL eviction, and Redis-backed Socket.IO horizontal scaling.
3. **Biometric & Acoustic Enhancements:** Replacing heuristic 3-ratio facial geometry with lightweight face-recognition embeddings for stronger impersonation resistance, and adding speaker verification or multi-speaker separation for shared-room environments.
4. **Expanded Question Formats:** Supporting subjective text answers, code editors, and multi-attempt review workflows.
