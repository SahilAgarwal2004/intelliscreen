"""Audio Preprocessor and Acoustic Energy Analyzer for IntelliScreen.

Extracts normalized 16kHz float32 audio arrays from raw audio byte buffers
(WebM, WAV, OGG, or raw PCM), and calculates acoustic properties:
RMS energy, dBFS, Zero-Crossing Rate (ZCR), and Speech-Band Energy Ratio.
"""

import base64
from dataclasses import dataclass
import io
import math
import struct
import wave
from typing import Any

import numpy as np

from intelliscreen.config.settings import get_settings
from intelliscreen.core.logging import get_logger

logger = get_logger("audio_preprocessor")


@dataclass
class PreprocessedAudio:
    """Standardized acoustic representation of an ingested audio chunk."""

    samples: np.ndarray  # 1D float32 normalized [-1.0, 1.0]
    sample_rate: int
    duration_sec: float
    rms_energy: float
    dbfs: float
    zero_crossing_rate: float
    speech_band_ratio: float  # Energy in 300Hz - 3400Hz relative to total spectrum
    is_silent: bool
    is_loud_spike: bool
    timestamp_ms: float = 0.0


class AudioPreprocessor:
    """Robust audio decoder and acoustic signal processor."""

    def __init__(self, target_sample_rate: int = 16000) -> None:
        self.settings = get_settings()
        self.target_sample_rate = target_sample_rate or self.settings.audio_sample_rate
        self.silence_threshold_dbfs = self.settings.audio_silence_threshold_dbfs
        self.loud_threshold_dbfs = self.settings.audio_loud_noise_threshold_dbfs

    def process_base64(self, b64_audio: str, timestamp_ms: float = 0.0) -> PreprocessedAudio:
        """Decode base64 string and process acoustic features."""
        payload = b64_audio.strip()
        if "," in payload:
            payload = payload.split(",", 1)[1]
        raw_bytes = base64.b64decode(payload)
        return self.process_bytes(raw_bytes, timestamp_ms=timestamp_ms)

    def process_bytes(self, raw_bytes: bytes, timestamp_ms: float = 0.0) -> PreprocessedAudio:
        """Decode audio bytes (WebM/WAV/PCM) into standardized PreprocessedAudio."""
        samples, sr = self._decode_audio(raw_bytes)

        # Standardize sample rate to 16kHz
        if sr != self.target_sample_rate and len(samples) > 0:
            samples = self._resample(samples, orig_sr=sr, target_sr=self.target_sample_rate)
            sr = self.target_sample_rate

        # Calculate duration
        duration_sec = len(samples) / float(sr) if sr > 0 else 0.0

        # Acoustic calculations
        rms = self._compute_rms(samples)
        dbfs = self._compute_dbfs(rms)
        zcr = self._compute_zcr(samples)
        speech_band_ratio = self._compute_speech_band_ratio(samples, sr)

        is_silent = dbfs < self.silence_threshold_dbfs
        is_loud_spike = dbfs > self.loud_threshold_dbfs

        return PreprocessedAudio(
            samples=samples,
            sample_rate=sr,
            duration_sec=round(duration_sec, 3),
            rms_energy=round(float(rms), 6),
            dbfs=round(float(dbfs), 2),
            zero_crossing_rate=round(float(zcr), 4),
            speech_band_ratio=round(float(speech_band_ratio), 4),
            is_silent=is_silent,
            is_loud_spike=is_loud_spike,
            timestamp_ms=timestamp_ms,
        )

    def _decode_audio(self, raw_bytes: bytes) -> tuple[np.ndarray, int]:
        """Try decoding via PyAV, SoundFile, Wave, or fallback parser."""
        if not raw_bytes or len(raw_bytes) < 16:
            return np.zeros(self.target_sample_rate, dtype=np.float32), self.target_sample_rate

        # 1. Try PyAV (handles WebM Opus, OGG, AAC, MP3)
        try:
            import av  # type: ignore

            container = av.open(io.BytesIO(raw_bytes))
            audio_stream = next((s for s in container.streams if s.type == "audio"), None)
            if audio_stream:
                resampler = av.AudioResampler(
                    format="flt",
                    layout="mono",
                    rate=self.target_sample_rate,
                )
                frames = []
                for frame in container.decode(audio_stream):
                    for r_frame in resampler.resample(frame):
                        frames.append(r_frame.to_ndarray())
                if frames:
                    concatenated = np.concatenate(frames, axis=1).squeeze()
                    return concatenated.astype(np.float32), self.target_sample_rate
        except Exception:
            pass

        # 2. Try standard library wave module (for uncompressed WAV)
        try:
            with wave.open(io.BytesIO(raw_bytes), "rb") as wf:
                n_channels = wf.getnchannels()
                sampwidth = wf.getsampwidth()
                framerate = wf.getframerate()
                n_frames = wf.getnframes()
                raw_frames = wf.readframes(n_frames)

                if sampwidth == 2:
                    audio_data = np.frombuffer(raw_frames, dtype=np.int16).astype(np.float32) / 32768.0
                elif sampwidth == 4:
                    audio_data = np.frombuffer(raw_frames, dtype=np.int32).astype(np.float32) / 2147483648.0
                else:
                    audio_data = np.frombuffer(raw_frames, dtype=np.uint8).astype(np.float32) / 128.0 - 1.0

                if n_channels > 1:
                    audio_data = audio_data.reshape(-1, n_channels).mean(axis=1)

                return audio_data, framerate
        except Exception:
            pass

        # 3. Try soundfile
        try:
            import soundfile as sf  # type: ignore

            data, sr = sf.read(io.BytesIO(raw_bytes), dtype="float32")
            if data.ndim > 1:
                data = data.mean(axis=1)
            return data, sr
        except Exception:
            pass

        # 4. Fallback: Parse raw PCM or heuristic audio energy from byte buffer
        # When browser sends raw audio data without headers or cluster chunks
        try:
            num_samples = len(raw_bytes) // 2
            if num_samples > 0:
                pcm_data = struct.unpack(f"<{num_samples}h", raw_bytes[: num_samples * 2])
                audio_data = np.array(pcm_data, dtype=np.float32) / 32768.0
                # Filter out pure DC bias or header noise
                audio_data = audio_data - np.mean(audio_data)
                return audio_data, self.target_sample_rate
        except Exception:
            pass

        # Safe fallback: 1 second of silence
        return np.zeros(self.target_sample_rate, dtype=np.float32), self.target_sample_rate

    @staticmethod
    def _resample(samples: np.ndarray, orig_sr: int, target_sr: int) -> np.ndarray:
        """Linear interpolation resampling without external heavy dependencies."""
        if orig_sr == target_sr or len(samples) == 0:
            return samples
        target_len = int(round(len(samples) * float(target_sr) / orig_sr))
        if target_len <= 0:
            return np.zeros(0, dtype=np.float32)
        old_indices = np.linspace(0, len(samples) - 1, target_len)
        return np.interp(old_indices, np.arange(len(samples)), samples).astype(np.float32)

    @staticmethod
    def _compute_rms(samples: np.ndarray) -> float:
        """Calculate Root Mean Square (RMS) energy."""
        if len(samples) == 0:
            return 0.0
        return float(np.sqrt(np.mean(np.square(samples))))

    @staticmethod
    def _compute_dbfs(rms: float) -> float:
        """Convert RMS energy to decibels relative to full scale (dBFS)."""
        if rms <= 1e-9:
            return -90.0
        return float(20.0 * math.log10(rms))

    @staticmethod
    def _compute_zcr(samples: np.ndarray) -> float:
        """Compute Zero-Crossing Rate to identify high-frequency acoustic content."""
        if len(samples) < 2:
            return 0.0
        signs = np.sign(samples)
        # Handle zero values
        signs[signs == 0] = 1
        return float(np.mean(np.abs(np.diff(signs)) > 0))

    @staticmethod
    def _compute_speech_band_ratio(samples: np.ndarray, sample_rate: int) -> float:
        """Calculate fraction of spectral energy concentrated in human speech band (300Hz - 3400Hz)."""
        if len(samples) < 128 or sample_rate <= 0:
            return 0.0

        fft_vals = np.abs(np.fft.rfft(samples))
        freqs = np.fft.rfftfreq(len(samples), d=1.0 / sample_rate)

        total_energy = np.sum(fft_vals**2) + 1e-9
        speech_band_mask = (freqs >= 300) & (freqs <= 3400)
        speech_energy = np.sum(fft_vals[speech_band_mask] ** 2)

        return float(speech_energy / total_energy)
