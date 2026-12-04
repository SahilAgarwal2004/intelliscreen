#!/usr/bin/env python3
"""Bounded sustained concurrent multimodal reliability benchmark for IntelliScreen.

Runs two concurrent proctoring sessions streaming video frames (2 FPS per session)
and audio chunks (every 2.5s per session, including real speech for Faster Whisper
transcription when available) against the live AI service HTTP API.
"""

import argparse
import base64
import io
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
import wave
from pathlib import Path

import numpy as np
import psutil

DEFAULT_AI_URL = "http://127.0.0.1:8000/api/v1"
SAMPLE_FACE = Path(__file__).resolve().parents[1] / "tests" / "fixtures" / "sample_face.jpg"


def http_post(url: str, payload: dict, timeout: float = 10.0) -> tuple[int, dict, float]:
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url, data=data, headers={"Content-Type": "application/json"}, method="POST"
    )
    t0 = time.perf_counter()
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        body = json.loads(resp.read().decode("utf-8"))
        return resp.status, body, (time.perf_counter() - t0) * 1000.0


def http_get(url: str, timeout: float = 10.0) -> tuple[int, dict]:
    with urllib.request.urlopen(url, timeout=timeout) as resp:
        return resp.status, json.loads(resp.read().decode("utf-8"))


def make_silence_b64(duration_sec: float = 2.0, sr: int = 16000) -> str:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(np.zeros(int(sr * duration_sec), dtype=np.int16).tobytes())
    return base64.b64encode(buf.getvalue()).decode("utf-8")


def make_speech_b64_if_available() -> str:
    """Generate a spoken WAV via macOS `say` when available, else formant speech wave."""
    if sys.platform == "darwin":
        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tf:
            tmp_path = tf.name
        try:
            subprocess.run(
                [
                    "say",
                    "-o",
                    tmp_path,
                    "--data-format=LEI16@16000",
                    "What is the answer to question two?",
                ],
                check=True,
                capture_output=True,
            )
            with open(tmp_path, "rb") as f:
                return base64.b64encode(f.read()).decode("utf-8")
        finally:
            if os.path.exists(tmp_path):
                os.remove(tmp_path)

    sr = 16000
    t = np.linspace(0, 1.5, int(sr * 1.5), endpoint=False)
    sig = 0.25 * np.sin(2 * np.pi * 500 * t)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes((sig * 32767).astype(np.int16).tobytes())
    return base64.b64encode(buf.getvalue()).decode("utf-8")


def run_benchmark(ai_url: str, duration_sec: float, server_pid: int | None) -> int:
    with open(SAMPLE_FACE, "rb") as f:
        face_b64 = base64.b64encode(f.read()).decode("utf-8")

    silence_b64 = make_silence_b64()
    speech_b64 = make_speech_b64_if_available()

    _, s1_start, _ = http_post(
        f"{ai_url}/sessions/start",
        {"candidate_id": "sustained_A", "baseline_photo": face_b64},
    )
    _, s2_start, _ = http_post(
        f"{ai_url}/sessions/start",
        {"candidate_id": "sustained_B", "baseline_photo": face_b64},
    )
    s1, s2 = s1_start["session_id"], s2_start["session_id"]

    metrics = {
        s1: {"frame_http": [], "frame_ai": [], "audio_speech_http": [], "audio_speech_ai": [], "audio_sil_http": [], "transcripts": [], "errors": []},
        s2: {"frame_http": [], "frame_ai": [], "audio_speech_http": [], "audio_speech_ai": [], "audio_sil_http": [], "transcripts": [], "errors": []},
    }
    stop_event = threading.Event()
    start_t = time.perf_counter()

    def video_worker(sid: str):
        idx = 0
        while not stop_event.is_set() and (time.perf_counter() - start_t) < duration_sec:
            tick = time.perf_counter()
            ts_ms = (tick - start_t) * 1000.0
            try:
                st, body, http_ms = http_post(
                    f"{ai_url}/sessions/{sid}/frame-base64",
                    {"image_base64": face_b64, "frame_index": idx, "timestamp_ms": ts_ms},
                )
                if st != 200:
                    metrics[sid]["errors"].append(("frame", st))
                else:
                    metrics[sid]["frame_http"].append(http_ms)
                    metrics[sid]["frame_ai"].append(body["latency_ms"])
            except Exception as exc:
                metrics[sid]["errors"].append(("frame_exc", str(exc)))
            idx += 1
            elapsed = time.perf_counter() - tick
            if elapsed < 0.5:
                time.sleep(0.5 - elapsed)

    def audio_worker(sid: str, send_speech: bool):
        chunk_idx = 0
        while not stop_event.is_set() and (time.perf_counter() - start_t) < duration_sec:
            tick = time.perf_counter()
            ts_ms = (tick - start_t) * 1000.0
            use_speech = send_speech and (chunk_idx % 2 == 0)
            payload_b64 = speech_b64 if use_speech else silence_b64
            try:
                st, body, http_ms = http_post(
                    f"{ai_url}/sessions/{sid}/audio-chunk",
                    {"audio_base64": payload_b64, "timestamp_ms": ts_ms},
                    timeout=15.0,
                )
                if st != 200:
                    metrics[sid]["errors"].append(("audio", st))
                else:
                    if use_speech:
                        metrics[sid]["audio_speech_http"].append(http_ms)
                        metrics[sid]["audio_speech_ai"].append(body["latency_ms"])
                        if body.get("transcript"):
                            metrics[sid]["transcripts"].append(body["transcript"])
                    else:
                        metrics[sid]["audio_sil_http"].append(http_ms)
            except Exception as exc:
                metrics[sid]["errors"].append(("audio_exc", str(exc)))
            chunk_idx += 1
            elapsed = time.perf_counter() - tick
            if elapsed < 2.5:
                time.sleep(2.5 - elapsed)

    rss_samples = []
    cpu_samples = []
    target_proc = psutil.Process(server_pid) if server_pid else None
    if target_proc:
        target_proc.cpu_percent(interval=None)

    threads = [
        threading.Thread(target=video_worker, args=(s1,), daemon=True),
        threading.Thread(target=video_worker, args=(s2,), daemon=True),
        threading.Thread(target=audio_worker, args=(s1, True), daemon=True),
        threading.Thread(target=audio_worker, args=(s2, False), daemon=True),
    ]
    for th in threads:
        th.start()

    while (time.perf_counter() - start_t) < duration_sec:
        if target_proc and target_proc.is_running():
            rss_samples.append(round(target_proc.memory_info().rss / (1024 * 1024), 1))
            cpu_samples.append(round(target_proc.cpu_percent(interval=None), 1))
        time.sleep(10.0)

    stop_event.set()
    for th in threads:
        th.join(timeout=10.0)

    _, sum1 = http_get(f"{ai_url}/sessions/{s1}/summary")
    _, sum2 = http_get(f"{ai_url}/sessions/{s2}/summary")

    all_frames = metrics[s1]["frame_ai"] + metrics[s2]["frame_ai"]
    all_speech = metrics[s1]["audio_speech_ai"]
    all_sil = metrics[s1]["audio_sil_http"] + metrics[s2]["audio_sil_http"]
    total_errs = len(metrics[s1]["errors"]) + len(metrics[s2]["errors"])

    print(f"=== Sustained Concurrent Benchmark ({duration_sec:.0f}s, 2 sessions) ===")
    print(f"Total frames processed: s1={sum1['total_frames_processed']} s2={sum2['total_frames_processed']} (errors={total_errs})")
    if all_frames:
        s_frames = sorted(all_frames)
        print(f"Vision AI latency: min={s_frames[0]:.1f}ms avg={sum(s_frames)/len(s_frames):.1f}ms p95={s_frames[int(0.95*len(s_frames))]:.1f}ms max={s_frames[-1]:.1f}ms")
    if all_speech:
        print(f"Speech+Whisper AI latency ({len(all_speech)} chunks): min={min(all_speech):.1f}ms avg={sum(all_speech)/len(all_speech):.1f}ms max={max(all_speech):.1f}ms")
        print(f"Sample transcript: {metrics[s1]['transcripts'][0] if metrics[s1]['transcripts'] else '(none)'!r}")
    if all_sil:
        print(f"Silence/VAD HTTP latency ({len(all_sil)} chunks): min={min(all_sil):.1f}ms avg={sum(all_sil)/len(all_sil):.1f}ms max={max(all_sil):.1f}ms")
    if rss_samples:
        print(f"AI Server RSS (MB): {rss_samples}")
        print(f"AI Server CPU (%): {cpu_samples}")
    print(f"Session isolation: s1_flagged={sum1['is_flagged_for_review']} (speech) vs s2_flagged={sum2['is_flagged_for_review']} (silence+face)")

    return 1 if total_errs > 0 else 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", default=DEFAULT_AI_URL)
    parser.add_argument("--duration", type=float, default=90.0)
    parser.add_argument("--pid", type=int, default=None)
    args = parser.parse_args()
    raise SystemExit(run_benchmark(args.url, args.duration, args.pid))
