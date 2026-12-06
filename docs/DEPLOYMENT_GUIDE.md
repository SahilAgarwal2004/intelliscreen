# IntelliScreen Deployment Guide (Phase 3.1)

This guide documents the containerized deployment architecture, environment configuration, security guardrails, cost-protection strategy, and verification/rollback procedures for deploying **IntelliScreen** as a portfolio project using **Vercel Hobby**, **Azure Container Apps (Consumption plan)**, **GitHub Container Registry (GHCR)**, and **MongoDB Atlas M0**.

---

## 1. Deployment Architecture

```mermaid
flowchart LR
  User["Candidate / Educator Browser"] -->|HTTPS + WSS| Vercel["Vercel Hobby\nReact 19 + Vite SPA"]
  Vercel -->|HTTPS REST + WSS Socket.IO| Backend["Azure Container App: backend\nNode.js 22 + Express 5 + Socket.IO\nExternal Ingress (0.25 vCPU / 0.5 GiB)"]
  Backend -->|Internal HTTP + X-AI-Service-Secret| AI["Azure Container App: ai-service\nPython 3.12 + FastAPI + Uvicorn (1 worker)\nInternal Ingress Only (2.0 vCPU / 4.0 GiB)"]
  Backend -->|TLS / SRV| Atlas["MongoDB Atlas M0\nFree Shared Cluster (512 MB)"]
```

### Why Two Separate Container Apps in One ACA Environment?
- **Resource Right-Sizing:** The Express backend container (`intelliscreen-backend:local`, `~68.9 MiB` compressed `linux/amd64` image) measured `181.9 MiB` RAM idle when capped at `0.25 vCPU / 512 MiB` against containerized MongoDB, fitting cleanly inside Azure Consumption's smallest tier (`0.25 vCPU / 0.5 GiB`). The Python AI container (`intelliscreen-ai:local`, `~765.7 MiB` image) loads YuNet, MediaPipe FaceLandmarker (`libEGL.so.1` / `libGLESv2.so.2` via `libegl1` + `libgles2`), YOLOv8n, Silero VAD, and Faster-Whisper `base.en`. Under local `linux/amd64` emulation on Apple Silicon M2 (`2 vCPU`), it measured `974.1 MiB` idle RAM, `1.288 GiB` peak RSS, `143.9 ms` mean vision inference, and `3.59 s` mean Whisper transcription with CPU bursts up to `202%`; constraining to `1 vCPU / 2 GiB` avoided OOM (`851.4 MiB` peak) but saturated CPU (`98%–106%`) and pushed Whisper latency to `11.49 s` (`3.2×` slower). Azure Container Apps should therefore allocate **`2.0 vCPU / 4.0 GiB`** for `ai-service` (`1.0 vCPU / 2.0 GiB` is viable only as a tightly constrained single-session fallback without sustained speech). *(Local Apple Silicon AMD64-emulated timings reflect emulation overhead; native Azure x86_64 AVX2 nodes will differ and should be sanity-checked post-deploy.)*
- **Ingress Isolation:** Keeping `ai-service` on **Internal Ingress Only** prevents direct internet access to CPU-heavy ML endpoints, while `backend` exposes External HTTPS ingress (handling CORS, rate limiting, JWT auth, and Socket.IO WebSockets).
- **Single-Worker / `maxReplicas: 1` Constraint:** Both apps must run with `minReplicas: 0`, `maxReplicas: 1`, and `--workers 1` on Uvicorn so `SessionManager` in-memory temporal engines and `activeAudioByAttempt` / `attemptLocks` remain consistent without Redis or sticky-session multi-replica routing.

### Scale-to-Zero & Session Continuity Behavior
- **During an Active Exam:** Socket.IO maintains an open WebSocket connection to `backend`, and `2.0 FPS` frames + `2.5 s` audio slices flow continuously to `ai-service`, keeping both replicas warm for the exam duration.
- **Cold Starts & Replica Restarts:**
  - `ai-service` starts FastAPI/Uvicorn immediately and initializes ML models asynchronously in a background thread (`GET /api/v1/health` returns `200` for TCP/HTTP liveness while `GET /api/v1/ready` returns `503` until models finish loading).
  - `backend` exposes `GET /ready` and `GET /api/ready` checking MongoDB connectivity and `ai-service` `/api/v1/ready`.
  - `CandidatePortal.jsx` checks `/api/ready` before hardware setup and exam start, displaying an honest initialization notice if services are cold-starting without fake progress percentages or artificial keep-alive traffic.
  - Express attaches `X-Require-Existing-Session: true` on live `media_frame` and `audio_chunk` requests. If `ai-service` restarted and lost in-memory `SessionManager` state, it returns HTTP `409` (`AI_SESSION_NOT_FOUND`), and `proctoring.socket.js` automatically rehydrates the AI session from MongoDB (`baselinePhoto` + `gazeCalibration`) while emitting `proctoring_status` to `ExamSession.jsx`—never issuing false cheating strikes for infrastructure restarts.

---

## 2. Model Licensing & Container Caching Strategy

| Model | Purpose | Upstream Source | License | Packaging Strategy |
| :--- | :--- | :--- | :--- | :--- |
| **YuNet (`face_detection_yunet_2023mar.onnx`)** | Face detection (`233 KB`) | `opencv/opencv_zoo` (GitHub) | MIT | Downloaded at startup to `INTELLISCREEN_MODEL_DIR` |
| **MediaPipe FaceLandmarker (`face_landmarker.task`)** | 478 3D landmarks (`3.76 MB`) | Google MediaPipe CDN | Apache 2.0 | Downloaded at startup to `INTELLISCREEN_MODEL_DIR` |
| **YOLOv8n (`yolov8n.pt`)** | Object/person detection (`6.55 MB`) | `ultralytics/assets` (GitHub) | **AGPL-3.0** | Downloaded at startup to `INTELLISCREEN_MODEL_DIR` (not baked into public GHCR images) |
| **Silero VAD (`snakers4/silero-vad`)** | Voice activity detection (`~30 MB`) | PyTorch Hub / GitHub | MIT | Cached at startup in `TORCH_HOME` |
| **Faster-Whisper (`base.en`, `int8` CPU)** | Speech-to-text | `Systran/faster-whisper-base.en` (HF) | MIT | Cached at startup in `HF_HOME` |

- `services/.dockerignore` excludes `models/weights/*`, `.venv`, `tests/`, `scripts/`, and `.env` so public GHCR images contain no weight binaries, credentials, or biometric samples.
- `services/Dockerfile` installs headless Linux runtime shared libraries (`libgl1`, `libegl1`, `libgles2`, `libglib2.0-0`, `libgomp1`, `curl` — `libegl1` and `libgles2` are required for MediaPipe FaceLandmarker hardware/GL initialization without falling back), CPU-only PyTorch (`2.15.0+cpu`), and `faster-whisper` (`1.2.1`), running as non-root `appuser` (`uid 10001`) with writable cache directories under `/app/.cache`. Empty-cache startup downloaded `~184 MB` total (`142 MB` Hugging Face, `31 MB` Torch Hub, `11 MB` vision weights) in `32.6 s` (`53.8 s` total container-to-`/ready` time; warm restarts init in `~1.8–2.1 s`).
- **License & AGPL-3.0 Compliance Notice:** IntelliScreen's original application source code is licensed under **`AGPL-3.0-only`** (see [../LICENSE](../LICENSE)), with third-party attributions documented in [../THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md). Both **`ultralytics` (`8.4.227`)** and `yolov8n.pt` weights are licensed under **AGPL-3.0** (<https://www.ultralytics.com/license>). Externalizing `yolov8n.pt` from the container image avoids baking weights into GHCR layers, and releasing IntelliScreen itself under `AGPL-3.0-only` with a public repository + footer `Source Code` link provides complete corresponding source for network users. Pre-trained models and runtime libraries (`mediapipe==1.3.0` Apache-2.0, `faster-whisper==1.2.1` MIT, `ctranslate2==4.9.2` MIT, `onnxruntime==1.32.0` MIT, `torch==2.15.0+cpu` BSD/permissive, `av==19.0.2` BSD-3-Clause with bundled FFmpeg codecs, `YuNet` MIT, `Silero VAD` MIT) keep their upstream licenses.

### Measured Local Linux AMD64 Container Comparison (Apple Silicon M2 Emulation)

| Metric | `ai-service` (`2 vCPU`, Option A) | `ai-service` (`1 vCPU / 2 GiB`, Option B) | `backend` (`0.25 vCPU / 512 MiB`) |
| :--- | :---: | :---: | :---: |
| **Image Size (`linux/amd64`)** | `802.9 MB` (`~765.7 MiB`) | `802.9 MB` (`~765.7 MiB`) | `72.2 MB` (`~68.9 MiB`) |
| **Idle Memory** | `974.1 MiB` | `763.6 MiB` | `181.9 MiB` |
| **Peak Workload Memory** | `1.288 GiB` | `851.4 MiB` (`OOMKilled=false`) | `181.9 MiB` (idle/steady) |
| **Vision Frame Latency** | `143.9 ms` mean (`151.7 ms` p95) | `162.4 ms` mean (`201.7 ms` p95) | — |
| **Whisper STT Latency (`~2.3s` WAV)** | `3.59 s` mean (`3.62 s` p95) | `11.49 s` mean (`12.57 s` max) | — |
| **CPU Utilization Under Load** | `182%–202%` (bursts) | `98%–106%` (saturated) | `<1%` idle |

---

## 3. Docker Build & Local Verification

Ensure Docker Desktop (with Buildx for `linux/amd64`) is installed locally.

### Build Linux AMD64 Images
```bash
# Build Express backend image (Linux AMD64)
docker buildx build --platform linux/amd64 -t intelliscreen-backend:local ./backend --load

# Build Python AI service image (Linux AMD64, CPU-only PyTorch)
docker buildx build --platform linux/amd64 -t intelliscreen-ai:local ./services --load
```

### Run Backend + AI Locally with Docker Compose
```bash
export MONGO_URI="mongodb+srv://<user>:<password>@<cluster>.mongodb.net/?appName=intelliscreen"
export JWT_SECRET="replace_with_32plus_char_random_secret"
export AI_SERVICE_SHARED_SECRET="replace_with_shared_secret"
export CORS_ORIGIN="http://localhost:5173"

docker compose up --build
```
*(In local dev without Docker, `MONGO_URI=""` continues to use `MongoMemoryServer` automatically.)*

---

## 4. Required Environment Variables (Placeholders Only)

### A. Vercel Frontend (`frontend/`)
Configure in **Vercel Project Settings → Environment Variables** (see [frontend/.env.example](../frontend/.env.example)):

| Variable | Description | Example Placeholder |
| :--- | :--- | :--- |
| `VITE_API_URL` | Public HTTPS URL of the Azure Backend Container App (no trailing slash) | `https://<backend-app>.<region>.azurecontainerapps.io` |
| `VITE_SOCKET_URL` | Optional Socket.IO origin (defaults to `VITE_API_URL`) | `https://<backend-app>.<region>.azurecontainerapps.io` |
| `VITE_PUBLIC_APP_URL` | Public Vercel URL used when educators copy invite links | `https://<project>.vercel.app` |
| `VITE_REQUIRE_INVITE_CODE` | Show educator registration invite-code input (`true` / `false`) | `true` |

### B. Azure Backend Container App (`backend/`)
See [backend/.env.example](../backend/.env.example):

| Variable | Required in Prod | Description / Recommended Portfolio Value |
| :--- | :---: | :--- |
| `NODE_ENV` | Yes | `production` |
| `PORT` | Yes | `5001` |
| `MONGO_URI` | Yes | `mongodb+srv://<db_user>:<db_pass>@<cluster>.mongodb.net/?appName=intelliscreen` |
| `DB_NAME` | Yes | `intelliscreen` |
| `JWT_SECRET` | Yes | `32+` byte cryptographically random hex/base64 secret |
| `JWT_EXPIRES_IN` | No | `7d` |
| `CORS_ORIGIN` | Yes | `https://<project>.vercel.app` (never `*` in production) |
| `PYTHON_AI_SERVICE_URL` | Yes | `http://<ai-app-name>/api/v1` (internal ACA DNS over HTTP) |
| `AI_SERVICE_SHARED_SECRET` | Yes | Random shared secret matching `INTELLISCREEN_AI_SHARED_SECRET` |
| `ALLOW_PUBLIC_REGISTRATION` | No | `true` (with `EDUCATOR_INVITE_CODE` set) or `false` |
| `EDUCATOR_INVITE_CODE` | Recommended | Invite code required on `POST /api/auth/register` |
| `MAX_CONCURRENT_EXAMS` | Recommended | `1` (initial single-exam portfolio limit protecting 2-vCPU AI & M0 tier) |
| `MAX_TEST_DURATION_MINUTES` | Recommended | `60` |
| `MAX_QUESTIONS_PER_TEST` | No | `50` |
| `STRIKE_COOLDOWN_MS` | No | `15000` |
| `SESSION_CLEANUP_INTERVAL_MS` | No | `60000` |

### C. Azure AI Container App (`services/`)
See [services/.env.example](../services/.env.example):

| Variable | Required in Prod | Description / Recommended Value |
| :--- | :---: | :--- |
| `PORT` | Yes | `8000` |
| `INTELLISCREEN_ENV` | Yes | `production` |
| `INTELLISCREEN_STT_DEVICE` | Yes | `cpu` |
| `INTELLISCREEN_AI_SHARED_SECRET` | Yes | Must match backend `AI_SERVICE_SHARED_SECRET` |
| `INTELLISCREEN_CORS_ORIGINS` | Yes | `""` (empty disables browser CORS on internal-only ingress) |
| `INTELLISCREEN_MODEL_DIR` | Yes | `/app/.cache/models` |
| `INTELLISCREEN_SESSION_TTL_SEC` | No | `7200` |
| `INTELLISCREEN_MAX_ACTIVE_SESSIONS` | Recommended | `1` (matches `MAX_CONCURRENT_EXAMS=1`; slots release immediately on submit/termination/expiry via `/sessions/{id}/end`) |
| `INTELLISCREEN_GAZE_YAW_THRESHOLD` / `GAZE_PITCH_*` | No (defaults aligned) | Validated defaults: `16.0` yaw / `14.0` pitch (`_UP`/`_DOWN`), `45.0`/`35.0` iris scales, `1.5` s `TEMPORAL_SUSPICIOUS_LOOK_AWAY_MIN_SEC`, `0.32` object threshold |
| `INTELLISCREEN_GAZE_DIAGNOSTICS` | No | Keep `false` (`routes.py` forces diagnostics off whenever `INTELLISCREEN_ENV=production`) |

---

## 5. Platform Setup Checklist

### GitHub Container Registry (GHCR) — Published Immutable Images
Images are built for `linux/amd64` and published cleanly via [.github/workflows/publish-images.yml](../.github/workflows/publish-images.yml) (workflow run `47668524439`, `GITHUB_TOKEN` with `packages: write`), corresponding to tested source revision **`86e732ecba7c504d8e9f9fb0d500c8553f811181`** (`main`; subsequent doc updates only change `docs/`, which Dockerfiles exclude and `workflow_dispatch` does not rebuild):

| Service | Immutable Digest Reference (Use in Azure Container Apps) | Convenience Tag | Platform | Visibility |
| :--- | :--- | :--- | :---: | :---: |
| **Backend (`backend/`)** | `ghcr.io/sahilagarwal2004/intelliscreen-backend@sha256:8e3cb2cfb4ae06cf5c7d56e6a070d5e789671a1a06700b31af2e770b6f1ed8dd` | `:86e732ecba7c504d8e9f9fb0d500c8553f811181`, `:latest` | `linux/amd64` | Public |
| **AI Service (`services/`)** | `ghcr.io/sahilagarwal2004/intelliscreen-ai@sha256:525d9241b4ebfcb2fdc2915332fa3742e18ecd248000c294bf93312beba7eae8` | `:86e732ecba7c504d8e9f9fb0d500c8553f811181`, `:latest` | `linux/amd64` | Public |

Both packages allow anonymous public pulls (no Azure Container Apps registry credentials required) and include `org.opencontainers.image.source`, `org.opencontainers.image.revision`, and `org.opencontainers.image.licenses=AGPL-3.0-only` OCI metadata.

### MongoDB Atlas M0 (Free Shared Tier)
1. Create an **M0 Free** cluster in the same cloud/region as Azure Container Apps (e.g., `Azure` provider in your chosen region) to minimize latency.
2. Create a dedicated database user with `readWrite` role on the `intelliscreen` database only.
3. Configure Network Access allowlist (`0.0.0.0/0` is commonly required for ACA Consumption dynamic outbound IPs unless NAT Gateway is provisioned—never do NAT Gateway on a free student budget; rely on strong DB credentials + TLS).

### Azure Container Apps (Consumption Plan)
1. Create a single **Consumption-only** Container Apps Environment in a single region matching your Atlas cluster (e.g., **Central India (`centralindia`)** for lowest user/DB latency in India).
2. Deploy `ai-service` first:
   - Ingress: **Internal**, HTTP, target port `8000`.
   - Resources: **`2.0 vCPU`, `4.0 GiB` memory** (recommended; `1.0 vCPU / 2.0 GiB` only for minimal low-speech tests), `minReplicas: 0`, `maxReplicas: 1`, single active revision.
   - Probes: Startup/Liveness `GET /api/v1/health` (port `8000`, initial delay `10s`, period `10s`, failure threshold `6`), Readiness `GET /api/v1/ready` (initial delay `10s`, period `10s`, failure threshold `12` — provides `130s` total headroom above the `53.8 s` empty-cache cold start).
3. Deploy `backend` second:
   - Ingress: **External**, HTTPS (accepts HTTP internally), target port `5001`, WebSockets enabled.
   - Resources: `0.25 vCPU`, `0.5 GiB` memory, `minReplicas: 0`, `maxReplicas: 1`, single active revision.
   - Probes: Liveness `GET /health` (port `5001`), Readiness `GET /ready` (or `/health` if you prefer backend readiness independent of AI cold start while `CandidatePortal` polls `/api/ready`).

### Vercel Hobby (Frontend)
1. Import repository with **Root Directory** set to `frontend`.
2. Framework preset: **Vite** (`npm run build`, output `dist`).
3. [frontend/vercel.json](../frontend/vercel.json) routes `/test/:code` deep links to `/index.html`.
4. Set `VITE_API_URL`, `VITE_SOCKET_URL`, `VITE_PUBLIC_APP_URL`, and `VITE_REQUIRE_INVITE_CODE`.

---

## 6. Security Guardrails Implemented
- **Server-to-Server AI Authentication:** `X-AI-Service-Secret` (`hmac.compare_digest`) blocks unauthenticated callers on `/api/v1/*` when `INTELLISCREEN_AI_SHARED_SECRET` is configured.
- **Educator Registration Protection:** `EDUCATOR_INVITE_CODE` / `ALLOW_PUBLIC_REGISTRATION=false` prevents arbitrary public educator account spam.
- **Candidate Re-Entry Protection:** `POST /api/candidate/start-attempt` requires a valid matching `X-Candidate-Token` to resume an existing `in_progress` attempt (`409` otherwise), preventing answer leakage or session hijacking using only an email address.
- **Resource & Duration Caps:** `MAX_CONCURRENT_EXAMS`, `MAX_TEST_DURATION_MINUTES`, `MAX_QUESTIONS_PER_TEST`, `INTELLISCREEN_MAX_ACTIVE_SESSIONS`, and `5 MB` JSON/base64 payload limits protect CPU/RAM.
- **Biometric Data Minimization:** `ProctoringSession.baselinePhoto` is scrubbed (`null`) immediately upon exam submission, termination, expiration, and periodic `cleanupAbandonedSessions()` sweeps.

---

## 7. Cost Protection (Azure for Students — $100 Credit)
- **Use Consumption Workload Profile Only:** Avoid Dedicated profiles, GPUs, Azure Container Registry (use GHCR), NAT Gateways, custom paid domains, and Pay-As-You-Go upgrades.
- **Idle Cost:** With `minReplicas: 0`, both containers scale to zero after inactivity (~5 minutes), consuming `0` vCPU-seconds / GiB-seconds when nobody is testing.
- **Logging:** Azure Container Apps automatically provisions or links a Log Analytics workspace; configure the **lowest retention (30 days)** and avoid verbose `DEBUG` logging (`INTELLISCREEN_LOG_LEVEL=INFO`) or extra Application Insights telemetry.
- **Budget Alerts:** Configure an **Azure Cost Management Budget** at `$10` / `$25` / `$50` monthly alert thresholds on your Azure for Students subscription.
- **Disclaimer:** Azure Consumption includes monthly free compute grants (subject to Azure's current free-grant terms), but total expenditure depends on actual traffic, cold-start frequency, and log ingestion—do **not** assume permanent zero cost without checking live Azure Cost Management billing.

---

## 8. Post-Deploy Verification & Rollback

### Verification Sequence
1. `curl -i https://<backend-app>.azurecontainerapps.io/health` → expect `200 { "status": "ok" }`.
2. `curl -i https://<backend-app>.azurecontainerapps.io/ready` → expect `200 { "ready": true, "database": { "ready": true }, "aiService": { "ready": true } }` (may return `503 initializing` briefly on cold start).
3. Open `https://<project>.vercel.app`, register/sign in as an educator (using `EDUCATOR_INVITE_CODE` if enabled), create a short test, copy the invite link, and complete a full candidate check-in, gaze calibration, question answer, and submission/strike check in a browser.

### Rollback Procedure
- **Frontend (Vercel):** Promote the previous healthy deployment in Vercel Dashboard → **Deployments** → **Promote to Production**.
- **Backend / AI (Azure Container Apps):** List revisions via Azure Portal or `az containerapp revision list`, and route `100%` traffic back to the previous known-good revision (or redeploy the prior immutable GHCR SHA tag).

---

## 9. Native Local Demonstration Setup (macOS Offline Mode)

For live offline academic demonstrations on macOS without Docker or internet access:

- **Start full native stack:** `./scripts/start-demo.sh`
  - Verifies local `.env` files, `services/.venv`, `node_modules`, and `$HOME/.local/mongodb/bin/mongod`, then starts persistent local MongoDB (`127.0.0.1:27017`, `--dbpath $HOME/.local/mongodb/demo-data`), FastAPI AI service (`127.0.0.1:8000`, `HF_HUB_OFFLINE=1`), Express backend (`127.0.0.1:5001`), and Vite dev frontend (`http://localhost:5173`).
  - Runs [seed-demo.mjs](../scripts/seed-demo.mjs) idempotently to ensure the local-development-only demo educator (`demo.educator@intelliscreen.local`) and demo exam (`cs301demo2026`) exist. Both scripts refuse execution if `NODE_ENV=production`, `INTELLISCREEN_ENV=production`, or any non-local MongoDB URI is supplied, and `seed-demo.mjs` is never imported by the production server.
- **Stop stack cleanly (preserving local DB):** `./scripts/stop-demo.sh`
- **Diagnostics isolation:** Normal exam URLs (`http://localhost:5173/test/cs301demo2026`) hide all diagnostic controls/overlays. Developers can inspect live telemetry locally in dev mode only via explicit `?diag=1` opt-in (`http://localhost:5173/test/cs301demo2026?diag=1`).
