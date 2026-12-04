"""Unit tests for the Audio Perception, VAD, and Proctoring Pipeline."""

import base64
import io
import struct
import wave
import numpy as np
import pytest
from fastapi.testclient import TestClient

from intelliscreen.api.app import app
from intelliscreen.audio.pipeline import AudioPipeline
from intelliscreen.audio.preprocessor import AudioPreprocessor
from intelliscreen.audio.transcriber import AudioTranscriber
from intelliscreen.audio.vad import VoiceActivityDetector
from intelliscreen.core.schemas import EventType

client = TestClient(app)


def generate_synthetic_wav_bytes(
    freq: float = 440.0,
    duration_sec: float = 1.0,
    sample_rate: int = 16000,
    amplitude: float = 0.5,
) -> bytes:
    """Generate in-memory valid PCM WAV audio bytes."""
    t = np.linspace(0, duration_sec, int(sample_rate * duration_sec), endpoint=False)
    # Generate audio waveform
    samples = (amplitude * np.sin(2 * np.pi * freq * t) * 32767).astype(np.int16)

    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(samples.tobytes())
    return buf.getvalue()


def test_audio_preprocessor_wav():
    """Verify acoustic feature extraction from WAV buffer."""
    preprocessor = AudioPreprocessor(target_sample_rate=16000)

    # 1. Test 500Hz sine wave (typical fundamental frequency band for voice)
    wav_bytes = generate_synthetic_wav_bytes(freq=500.0, duration_sec=1.0, amplitude=0.4)
    processed = preprocessor.process_bytes(wav_bytes, timestamp_ms=100.0)

    assert processed.sample_rate == 16000
    assert 0.9 <= processed.duration_sec <= 1.1
    assert processed.rms_energy > 0.1
    assert processed.dbfs > -30.0
    assert processed.is_silent is False
    assert processed.speech_band_ratio > 0.8  # 500Hz is well within 300-3400Hz

    # 2. Test Silence
    silence_samples = (np.zeros(16000, dtype=np.int16)).tobytes()
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(16000)
        wf.writeframes(silence_samples)
    silence_bytes = buf.getvalue()

    silence_proc = preprocessor.process_bytes(silence_bytes, timestamp_ms=200.0)
    assert silence_proc.is_silent is True
    assert silence_proc.dbfs <= -50.0


def generate_synthetic_speech_wav_bytes(
    duration_sec: float = 1.0,
    sample_rate: int = 16000,
    amplitude: float = 0.25,
) -> bytes:
    """Generate a synthetic glottal-pulse + multi-formant modulated speech-like WAV."""
    t = np.linspace(0, duration_sec, int(sample_rate * duration_sec), endpoint=False)
    f0 = 140.0 + 15.0 * np.sin(2 * np.pi * 2.5 * t)
    phase = 2 * np.pi * np.cumsum(f0) / sample_rate
    glottal = sum(np.sin(k * phase) / k for k in range(1, 8))
    formants = (
        0.5 * np.sin(2 * np.pi * 500.0 * t)
        + 0.3 * np.sin(2 * np.pi * 1500.0 * t)
        + 0.15 * np.sin(2 * np.pi * 2500.0 * t)
    )
    env = 0.5 * (1.0 + np.sin(2 * np.pi * 4.0 * t))
    sig = amplitude * env * (0.6 * glottal + 0.4 * formants)
    samples = np.clip(sig * 32767, -32768, 32767).astype(np.int16)

    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(samples.tobytes())
    return buf.getvalue()


def test_voice_activity_detector():
    """Verify VAD correctly distinguishes voice band from silence and verifies spectral fallback."""
    vad = VoiceActivityDetector()
    preprocessor = AudioPreprocessor()

    # 1. Silence -> Not speech
    silence_bytes = generate_synthetic_wav_bytes(freq=440.0, duration_sec=0.5, amplitude=0.0)
    silence_audio = preprocessor.process_bytes(silence_bytes)
    res_silence = vad.detect(silence_audio)
    assert res_silence.is_speech is False

    # 2. Formant-rich modulated vocal waveform -> detected by neural Silero or spectral VAD
    speech_bytes = generate_synthetic_speech_wav_bytes(duration_sec=1.0, amplitude=0.25)
    speech_audio = preprocessor.process_bytes(speech_bytes)
    res_vocal = vad.detect(speech_audio)
    assert res_vocal.confidence > 0.4
    assert res_vocal.is_speech is True

    # 3. Verify spectral fallback explicitly when Silero model is unavailable
    saved_model = vad._torch_model
    vad._torch_model = None
    try:
        tone_bytes = generate_synthetic_wav_bytes(freq=800.0, duration_sec=1.0, amplitude=0.35)
        tone_audio = preprocessor.process_bytes(tone_bytes)
        res_spectral = vad.detect(tone_audio)
        assert res_spectral.vad_backend == "spectral_heuristic"
        assert res_spectral.confidence > 0.4
    finally:
        vad._torch_model = saved_model


def test_transcriber_cheating_keyword_detection():
    """Verify regex scanning of academic and cheating query prompts and graceful fallback."""
    transcriber = AudioTranscriber()

    # Suspicious phrases
    assert len(transcriber.scan_keywords("Excuse me, what is the answer to question 2?")) >= 1
    assert len(transcriber.scan_keywords("Can you help me search for this on google?")) >= 1
    assert len(transcriber.scan_keywords("Bhai answer batao jaldi")) >= 1

    # Innocent text
    assert len(transcriber.scan_keywords("I am focusing on my exam screen right now.")) == 0

    # Graceful degradation when Whisper model is unavailable
    saved_model = transcriber._whisper_model
    transcriber._whisper_model = None
    try:
        preprocessor = AudioPreprocessor()
        proc = preprocessor.process_bytes(generate_synthetic_speech_wav_bytes(duration_sec=0.5))
        res = transcriber.transcribe(proc)
        assert res.transcript == ""
        assert res.has_cheating_keywords is False
    finally:
        transcriber._whisper_model = saved_model


def test_audio_pipeline_end_to_end():
    """Verify unified AudioPipeline execution."""
    pipeline = AudioPipeline()
    wav_bytes = generate_synthetic_wav_bytes(freq=600.0, duration_sec=1.0, amplitude=0.3)
    b64_audio = base64.b64encode(wav_bytes).decode("utf-8")

    result = pipeline.process_base64(f"data:audio/wav;base64,{b64_audio}", timestamp_ms=500.0)
    assert result.audio_observation is not None
    assert result.rms_dbfs > -40.0
    assert result.latency_ms >= 0.0


def test_fastapi_audio_chunk_endpoint():
    """Verify /api/v1/sessions/{id}/audio-chunk endpoint integration."""
    # 1. Start Session
    start_resp = client.post(
        "/api/v1/sessions/start",
        json={"candidate_id": "cand_audio_test_101", "test_id": "audio_mcq"},
    )
    assert start_resp.status_code == 201
    session_id = start_resp.json()["session_id"]

    # 2. Ingest Audio Chunk
    wav_bytes = generate_synthetic_wav_bytes(freq=650.0, duration_sec=2.5, amplitude=0.4)
    b64_audio = base64.b64encode(wav_bytes).decode("utf-8")

    audio_resp = client.post(
        f"/api/v1/sessions/{session_id}/audio-chunk",
        json={
            "audio_base64": b64_audio,
            "timestamp_ms": 1000.0,
            "audio_level": 45.0,
        },
    )
    assert audio_resp.status_code == 200
    data = audio_resp.json()
    assert data["session_id"] == session_id
    assert "rms_dbfs" in data
    assert "instantaneous_suspicion_score" in data
    assert data["severity"] in ["LOW", "MEDIUM", "HIGH", "CRITICAL"]
