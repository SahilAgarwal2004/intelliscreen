#!/usr/bin/env bash
set -euo pipefail

STATE_DIR="${INTELLISCREEN_DEMO_STATE_DIR:-$HOME/.local/state/intelliscreen-demo}"
DB_DIR="${INTELLISCREEN_DEMO_DB_DIR:-$HOME/.local/mongodb/demo-data}"

echo "=== Stopping IntelliScreen Local Demo Services ==="

stop_pid_file() {
  local name="$1"
  local expected_pattern="$2"
  local pid_file="$STATE_DIR/${name}.pid"

  if [ ! -f "$pid_file" ]; then
    echo "  $name: not running (no PID file)"
    return 0
  fi

  local pid
  pid="$(cat "$pid_file" 2>/dev/null || true)"
  if [ -z "$pid" ]; then
    rm -f "$pid_file"
    return 0
  fi

  if ! kill -0 "$pid" 2>/dev/null; then
    echo "  $name: already exited (stale PID $pid cleared)"
    rm -f "$pid_file"
    return 0
  fi

  local cmd
  cmd="$(ps -p "$pid" -o command= 2>/dev/null || true)"
  if [[ "$cmd" != *"$expected_pattern"* ]]; then
    echo "  $name: SKIPPED PID $pid (command '$cmd' does not match '$expected_pattern')" >&2
    rm -f "$pid_file"
    return 0
  fi

  # Also gracefully stop child vite/npm processes inside the process group if any
  pkill -TERM -P "$pid" 2>/dev/null || true
  kill -TERM "$pid" 2>/dev/null || true

  for _ in $(seq 1 20); do
    if ! kill -0 "$pid" 2>/dev/null; then
      echo "  $name: stopped cleanly (PID $pid)"
      rm -f "$pid_file"
      return 0
    fi
    sleep 0.25
  done

  pkill -KILL -P "$pid" 2>/dev/null || true
  kill -KILL "$pid" 2>/dev/null || true
  rm -f "$pid_file"
  echo "  $name: force-stopped (PID $pid)"
}

stop_pid_file "frontend" "vite"
stop_pid_file "backend" "src/index.js"
stop_pid_file "ai" "uvicorn"
stop_pid_file "mongod" "mongod"

echo "Done. Persistent demo database preserved at $DB_DIR."
