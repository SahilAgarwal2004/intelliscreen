# IntelliScreen — Context-Aware AI Interview & Proctoring Platform

IntelliScreen is an explainable, multimodal AI proctoring and online assessment platform. Unlike legacy proctoring tools that flag every brief glance away as cheating, IntelliScreen reasons across:

$$\mathbf{Behavior} + \mathbf{Time} + \mathbf{Context} + \mathbf{Multiple\ Signals}$$

---

## Architecture Overview

IntelliScreen consists of three coordinated services:

1. **Frontend (`frontend/`)** — React 19 + Vite SPA (`http://localhost:5173`)
   - Educator authentication, test creation, and proctoring analytics dashboard.
   - Candidate 5-step check-in (invitation code, details, camera/mic permissions, identity photo capture & confirmation) and live proctored exam UI.
   - Real-time webcam frame (`2 FPS`) and audio slice (`2.5s`) streaming via Socket.IO, plus tab-switch and fullscreen-exit detection.
2. **Backend (`backend/`)** — Node.js + Express 5 + Socket.IO + MongoDB (`http://localhost:5001`)
   - REST APIs for auth (`/api/auth`), test management (`/api/tests`), candidate exam flow (`/api/candidate`), and educator analytics (`/api/dashboard`).
   - Real-time Socket.IO proctoring engine enforcing a 3-strike policy with fairness cooldowns (`STRIKE_COOLDOWN_MS`, default 15s) and automatic exam termination.
   - Proxies video frames, audio chunks, and client incidents to the Python AI microservice.
3. **AI Proctoring Service (`services/`)** — Python 3.11+ + FastAPI (`http://localhost:8000`)
   - **Vision Pipeline:** Frame preprocessing, YuNet face detection (with Haar fallback), MediaPipe 478-point facial landmarks, PnP 3D head pose, iris-vectorized gaze estimation, and YOLOv8n prohibited object detection (phones, laptops, secondary persons).
   - **Audio Pipeline:** PyAV/WAV 16kHz decoding, Silero VAD (with spectral/formant fallback), whisper/noise detection, and optional `faster-whisper` transcription with cheating-keyword scanning.
   - **Temporal & Scoring Engine:** Sliding-window state machines and explainable suspicion scoring (`0–100`).

---

## Prerequisites

- **Node.js** `>= 20` and **npm**
- **Python** `>= 3.11`
- **MongoDB** (Atlas URI, local `mongodb://127.0.0.1:27017`, or automatic `mongodb-memory-server` fallback in non-production environments)

---

## Repository Structure

```
IntelliScreen/
├── README.md
├── frontend/                 # React + Vite web application (port 5173)
├── backend/                  # Express + Socket.IO + MongoDB API server (port 5001)
│   └── .env.example
└── services/                 # FastAPI AI/ML proctoring microservice (port 8000)
    ├── .env.example
    ├── models/weights/       # YuNet, MediaPipe FaceLandmarker, YOLOv8n weights
    ├── scripts/              # Verification & smoke test scripts
    ├── src/intelliscreen/    # api, audio, config, core, scoring, temporal, vision
    └── tests/unit/           # Pytest unit & API integration tests
```

---

## Installation & Configuration

### 1. AI Service (`services/`)
```bash
cd services
python3 -m venv .venv
source .venv/bin/activate
pip install -e ".[dev]"
# Optional: enable Faster Whisper live STT transcription & NLP extras
pip install -e ".[dev,nlp]"
cp .env.example .env
```
Verify required model weights exist in `services/models/weights/` (all three are automatically downloaded on first startup if missing and internet access is available):
- `face_detection_yunet_2023mar.onnx`
- `face_landmarker.task`
- `yolov8n.pt`

### 2. Backend (`backend/`)
```bash
cd backend
npm install
cp .env.example .env
```
Edit `backend/.env` and set `MONGO_URI`, `JWT_SECRET`, `PORT=5001`, `CORS_ORIGIN=http://localhost:5173`, and `PYTHON_AI_SERVICE_URL=http://localhost:8000/api/v1` (in `NODE_ENV=production`, `JWT_SECRET`, `MONGO_URI`, and a non-wildcard `CORS_ORIGIN` are strictly required).

### 3. Frontend (`frontend/`)
```bash
cd frontend
npm install
```

---

## Running the Application (Startup Order)

Start all three services in separate terminals in this order:

1. **Start AI Service (port 8000):**
   ```bash
   cd services
   .venv/bin/uvicorn intelliscreen.api.app:app --host 127.0.0.1 --port 8000
   ```
2. **Start Backend (port 5001):**
   ```bash
   cd backend
   npm run dev
   ```
3. **Start Frontend (port 5173):**
   ```bash
   cd frontend
   npm run dev
   ```

Open `http://localhost:5173` in your browser.

---

## Running Tests & Quality Checks

### AI Service (`services/`)
```bash
cd services
.venv/bin/pytest
.venv/bin/python scripts/smoke_test_audio.py
```
To run `scripts/verify_real_multimodal_proctoring.py` (which reads gitignored media fixtures), place `sample_face_video.mp4` and `real_speech_sample.wav` (16kHz mono PCM WAV) in `services/tests/fixtures/` first:
```bash
# Example on macOS: generate 16kHz speech fixture with built-in `say`
say -o services/tests/fixtures/real_speech_sample.wav --data-format=LEI16@16000 "What is the answer to question two?"
```

### Backend (`backend/`)
Runs the 77-assertion API, security & Socket.IO test suite (uses an isolated in-memory MongoDB when `MONGO_URI=""`):
```bash
cd backend
MONGO_URI="" node test_all_endpoints.js
```

### Frontend (`frontend/`)
```bash
cd frontend
npm run lint
npm run build
```

---

## Troubleshooting

- **Port mismatch between Frontend and Backend:** `frontend/vite.config.js` proxies `/api` and `/socket.io` to `http://localhost:5001`. Ensure `PORT=5001` in `backend/.env`.
- **MongoDB unavailable locally:** In development (`NODE_ENV !== "production"`), `backend/src/db/index.js` automatically falls back to `mongodb-memory-server` if Atlas and local MongoDB are unreachable.
- **Audio WebM decoding:** `av` (PyAV) is included in `services/pyproject.toml` to decode browser `audio/webm;codecs=opus` chunks without requiring a system `ffmpeg` binary.
- **Camera/Microphone permissions:** Browser `getUserMedia` requires `localhost` or HTTPS.

---

## License & Corresponding Source

- **License:** IntelliScreen's original application source code is licensed under **GNU Affero General Public License v3.0 only (`AGPL-3.0-only`)** — see [LICENSE](./LICENSE).
- **Third-Party Notices:** Pre-trained models, Python/Node libraries (`ultralytics` / YOLOv8n AGPL-3.0, PyTorch BSD-3-Clause, MediaPipe Apache-2.0, YuNet MIT, Silero VAD MIT, Faster-Whisper MIT, PyAV BSD-3-Clause / FFmpeg), and container OS packages remain under their respective licenses — see [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).
- **Corresponding Source & Reproducible Container Builds:** Full source code, Dockerfiles, `.env.example` templates, and Azure/Vercel deployment documentation are maintained at <https://github.com/SahilAgarwal2004/intelliscreen> and documented in [docs/DEPLOYMENT_GUIDE.md](./docs/DEPLOYMENT_GUIDE.md).
