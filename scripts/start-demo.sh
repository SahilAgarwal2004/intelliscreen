#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STATE_DIR="${INTELLISCREEN_DEMO_STATE_DIR:-$HOME/.local/state/intelliscreen-demo}"
DB_DIR="${INTELLISCREEN_DEMO_DB_DIR:-$HOME/.local/mongodb/demo-data}"
MONGOD_BIN="${MONGOD_BIN:-$HOME/.local/mongodb/bin/mongod}"

mkdir -p "$STATE_DIR" "$DB_DIR"

# Clean up only services launched in this script if startup aborts before completion
cleanup_on_error() {
  local rc=$?
  if [ "$rc" -ne 0 ]; then
    echo "[Error] Startup aborted cleanly; stopping partially started demo processes..." >&2
    "$ROOT_DIR/scripts/stop-demo.sh" >/dev/null 2>&1 || true
  fi
}
trap cleanup_on_error EXIT

echo "=== IntelliScreen Native Local Demo Startup ==="

if [ "${NODE_ENV:-}" = "production" ] || [ "${INTELLISCREEN_ENV:-}" = "production" ]; then
  echo "[Error] Refusing to start local demo stack with NODE_ENV=production or INTELLISCREEN_ENV=production." >&2
  exit 1
fi

# 1. Verify required native runtimes and local .env files exist
for req in \
  "$ROOT_DIR/services/.venv/bin/uvicorn" \
  "$ROOT_DIR/services/.env" \
  "$ROOT_DIR/backend/.env" \
  "$ROOT_DIR/backend/node_modules" \
  "$ROOT_DIR/frontend/node_modules" \
  "$MONGOD_BIN"
do
  if [ ! -e "$req" ]; then
    echo "[Error] Required native dependency missing: $req" >&2
    exit 1
  fi
done

# 2. Check ports cleanly before launching anything (never kill unrelated processes)
check_port() {
  local port="$1"
  local label="$2"
  local pids
  pids="$(lsof -tiTCP:"$port" -sTCP:LISTEN 2>/dev/null || true)"
  if [ -n "$pids" ]; then
    echo "[Error] Port $port ($label) is already in use by PID(s): $pids" >&2
    echo "        If an earlier demo session is running, stop it with: ./scripts/stop-demo.sh" >&2
    exit 1
  fi
}

check_port 27017 "MongoDB"
check_port 8000 "Python AI Service"
check_port 5001 "Express Backend"
check_port 5173 "Vite Frontend"

# Launch a process cleanly detached into its own session (macOS lacks `setsid` CLI)
spawn_detached() {
  local workdir="$1"
  local log_file="$2"
  local pid_file="$3"
  shift 3
  python3 - "$workdir" "$log_file" "$pid_file" "$@" <<'PY'
import os, subprocess, sys
workdir, log_file, pid_file, *cmd = sys.argv[1:]
with open(log_file, "ab", buffering=0) as log_fh:
    proc = subprocess.Popen(
        cmd,
        cwd=workdir,
        stdin=subprocess.DEVNULL,
        stdout=log_fh,
        stderr=subprocess.STDOUT,
        start_new_session=True,
    )
with open(pid_file, "w") as pf:
    pf.write(str(proc.pid))
PY
}

# 3. Start isolated persistent local MongoDB on 127.0.0.1:27017
echo "[1/4] Starting local persistent MongoDB (127.0.0.1:27017, dbpath=$DB_DIR)..."
rm -f "$STATE_DIR/mongod.log" "$STATE_DIR/mongod.stdout.log"
spawn_detached "$ROOT_DIR" "$STATE_DIR/mongod.stdout.log" "$STATE_DIR/mongod.pid" \
  "$MONGOD_BIN" --dbpath "$DB_DIR" --bind_ip 127.0.0.1 --port 27017 --logpath "$STATE_DIR/mongod.log"

for _ in $(seq 1 40); do
  if lsof -tiTCP:27017 -sTCP:LISTEN >/dev/null 2>&1; then
    break
  fi
  if ! kill -0 "$(cat "$STATE_DIR/mongod.pid")" 2>/dev/null; then
    echo "[Error] Local MongoDB exited unexpectedly. Check $STATE_DIR/mongod.log" >&2
    exit 1
  fi
  sleep 0.25
done
if ! lsof -tiTCP:27017 -sTCP:LISTEN >/dev/null 2>&1; then
  echo "[Error] Timed out waiting for MongoDB on 127.0.0.1:27017" >&2
  exit 1
fi
echo "      MongoDB ready on 127.0.0.1:27017 (pid=$(cat "$STATE_DIR/mongod.pid"))"

# 4. Start native Python AI service (HF_HUB_OFFLINE=1 ensures cached offline startup)
echo "[2/4] Starting native AI Service (127.0.0.1:8000, HF_HUB_OFFLINE=1)..."
rm -f "$STATE_DIR/ai.log"
HF_HUB_OFFLINE=1 spawn_detached "$ROOT_DIR/services" "$STATE_DIR/ai.log" "$STATE_DIR/ai.pid" \
  "$ROOT_DIR/services/.venv/bin/uvicorn" intelliscreen.api.app:app --host 127.0.0.1 --port 8000 --workers 1

AI_READY_JSON=""
for _ in $(seq 1 90); do
  if ! kill -0 "$(cat "$STATE_DIR/ai.pid")" 2>/dev/null; then
    echo "[Error] AI Service exited unexpectedly. Check $STATE_DIR/ai.log" >&2
    tail -n 20 "$STATE_DIR/ai.log" >&2 || true
    exit 1
  fi
  if AI_READY_JSON="$(curl -sf http://127.0.0.1:8000/api/v1/ready 2>/dev/null)"; then
    break
  fi
  sleep 0.5
done

if [ -z "$AI_READY_JSON" ]; then
  echo "[Error] Timed out waiting for AI Service readiness (/api/v1/ready). Check $STATE_DIR/ai.log" >&2
  exit 1
fi

python3 - "$AI_READY_JSON" <<'PY'
import json, sys
d = json.loads(sys.argv[1])
v = d.get("vision", {})
a = d.get("audio", {})
print(f"      AI ready in {d.get('init_duration_sec')}s | status={d.get('status')}")
print(
    f"      Models -> face_detector={v.get('face_detector')} | "
    f"landmark_backend={v.get('landmark_backend')} | "
    f"yolo_loaded={v.get('object_detector_loaded')} | "
    f"silero_vad_loaded={a.get('silero_vad_loaded')} | "
    f"stt_loaded={a.get('stt_model_loaded')}"
)
if not (
    d.get("ready")
    and v.get("landmark_backend") == "mediapipe"
    and v.get("object_detector_loaded")
    and a.get("silero_vad_loaded")
    and a.get("stt_model_loaded")
):
    print("[Warning] One or more real AI models did not report full initialization!", file=sys.stderr)
    sys.exit(2)
PY

# 5. Start Express Backend on port 5001 (reads backend/.env, connects to 127.0.0.1:27017)
echo "[3/4] Starting Express Backend (port 5001)..."
rm -f "$STATE_DIR/backend.log"
spawn_detached "$ROOT_DIR/backend" "$STATE_DIR/backend.log" "$STATE_DIR/backend.pid" \
  node src/index.js

BE_READY_JSON=""
for _ in $(seq 1 40); do
  if ! kill -0 "$(cat "$STATE_DIR/backend.pid")" 2>/dev/null; then
    echo "[Error] Express Backend exited unexpectedly. Check $STATE_DIR/backend.log" >&2
    tail -n 20 "$STATE_DIR/backend.log" >&2 || true
    exit 1
  fi
  if BE_READY_JSON="$(curl -sf http://127.0.0.1:5001/ready 2>/dev/null)"; then
    break
  fi
  sleep 0.5
done

if [ -z "$BE_READY_JSON" ]; then
  echo "[Error] Timed out waiting for Backend readiness (/ready). Check $STATE_DIR/backend.log" >&2
  exit 1
fi
echo "      Backend ready on http://127.0.0.1:5001 (pid=$(cat "$STATE_DIR/backend.pid"))"

# Seed repeatable demonstration educator & assessment idempotently into persistent local DB
node "$ROOT_DIR/scripts/seed-demo.mjs"

# 6. Start Vite Frontend directly on localhost:5173 (avoids wrapper PID mismatch)
echo "[4/4] Starting Vite Frontend (http://localhost:5173)..."
rm -f "$STATE_DIR/frontend.log"
spawn_detached "$ROOT_DIR/frontend" "$STATE_DIR/frontend.log" "$STATE_DIR/frontend.pid" \
  "$ROOT_DIR/frontend/node_modules/.bin/vite" --host localhost --port 5173 --strictPort

for _ in $(seq 1 40); do
  if ! kill -0 "$(cat "$STATE_DIR/frontend.pid")" 2>/dev/null; then
    echo "[Error] Vite Frontend exited unexpectedly. Check $STATE_DIR/frontend.log" >&2
    tail -n 20 "$STATE_DIR/frontend.log" >&2 || true
    exit 1
  fi
  if curl -sf http://localhost:5173 >/dev/null 2>&1; then
    break
  fi
  sleep 0.5
done

if ! curl -sf http://localhost:5173 >/dev/null 2>&1; then
  echo "[Error] Timed out waiting for Vite Frontend on http://localhost:5173" >&2
  exit 1
fi

trap - EXIT

echo ""
echo "=================================================================="
echo "  IntelliScreen Offline Demo Stack is READY"
echo "=================================================================="
echo "  Web App UI     : http://localhost:5173"
echo "  Backend Ready  : http://127.0.0.1:5001/ready"
echo "  AI Ready       : http://127.0.0.1:8000/api/v1/ready"
echo "  Local DB Path  : $DB_DIR"
echo "  Demo Educator  : demo.educator@intelliscreen.local / DemoPass2026!"
echo "  Demo Test Code : cs301demo2026"
echo "  Direct Link    : http://localhost:5173/test/cs301demo2026"
echo "  Logs Dir       : $STATE_DIR"
echo "  Stop Command   : ./scripts/stop-demo.sh"
echo "=================================================================="
