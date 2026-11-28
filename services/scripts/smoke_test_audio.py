#!/usr/bin/env python3
"""Smoke test script for Audio Perception, VAD, and Proctoring Pipeline."""

import io
import time
import wave
import numpy as np

from intelliscreen.audio.pipeline import AudioPipeline
from intelliscreen.core.logging import setup_logger

logger = setup_logger("smoke_test_audio", log_level="INFO")


def generate_synthetic_audio(freq: float, duration_sec: float, amplitude: float = 0.5) -> bytes:
    """Generate in-memory PCM WAV audio bytes."""
    sr = 16000
    t = np.linspace(0, duration_sec, int(sr * duration_sec), endpoint=False)
    samples = (amplitude * np.sin(2 * np.pi * freq * t) * 32767).astype(np.int16)

    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(samples.tobytes())
    return buf.getvalue()


def run_smoke_test() -> None:
    logger.info("Initializing Audio Proctoring Smoke Test...")
    pipeline = AudioPipeline()

    # ---------------------------------------------------------
    # Scenario A: Candidate Speaking (Speech Band Signal)
    # ---------------------------------------------------------
    speech_wav = generate_synthetic_audio(freq=650.0, duration_sec=2.5, amplitude=0.35)
    t0 = time.perf_counter()
    res_speech = pipeline.process_bytes(speech_wav, timestamp_ms=1000.0)
    latency_a = (time.perf_counter() - t0) * 1000.0

    logger.info("--- SCENARIO A: Candidate Vocalization ---")
    logger.info(
        f"Speech Detected: {res_speech.speech_detected} | "
        f"Whisper: {res_speech.whisper_detected} | "
        f"Loud Noise: {res_speech.loud_noise_detected} | "
        f"RMS dBFS: {res_speech.rms_dbfs:.1f} dBFS | "
        f"Latency: {latency_a:.2f} ms"
    )

    # ---------------------------------------------------------
    # Scenario B: Room Silence (Candidate Silently Taking Exam)
    # ---------------------------------------------------------
    silence_wav = generate_synthetic_audio(freq=440.0, duration_sec=2.5, amplitude=0.0)
    res_silence = pipeline.process_bytes(silence_wav, timestamp_ms=3500.0)

    logger.info("--- SCENARIO B: Silent Testing Environment ---")
    logger.info(
        f"Speech Detected: {res_silence.speech_detected} | "
        f"Is Silent: {res_silence.is_silent} | "
        f"RMS dBFS: {res_silence.rms_dbfs:.1f} dBFS"
    )

    # ---------------------------------------------------------
    # Scenario C: Cheating Keyword Scan
    # ---------------------------------------------------------
    logger.info("--- SCENARIO C: Cheating Keyword Scanner ---")
    test_queries = [
        "what is the answer to question number 3?",
        "search for this on google quickly",
        "bhai answer batao option b or c?",
        "completely normal thought process",
    ]
    for q in test_queries:
        matched = pipeline.transcriber.scan_keywords(q)
        logger.info(f"Query: \"{q}\" -> Matched Cheating Flags: {matched}")

    logger.info("Audio Proctoring Smoke Test Completed Successfully.")


if __name__ == "__main__":
    run_smoke_test()
