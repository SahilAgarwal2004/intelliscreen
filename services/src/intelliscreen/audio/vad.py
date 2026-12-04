"""Voice Activity Detection (VAD) and Whisper Analysis for IntelliScreen.

Differentiates human vocalizations (conversational speech, whispers) from ambient
environmental noise (fan hum, keyboard clatter, paper shuffling, background room hum).
"""

from dataclasses import dataclass
import time
from typing import Any

import numpy as np

from intelliscreen.audio.preprocessor import PreprocessedAudio
from intelliscreen.config.settings import get_settings
from intelliscreen.core.logging import get_logger

logger = get_logger("audio_vad")


@dataclass
class VADResult:
    """Voice Activity Detection output for an audio chunk."""

    is_speech: bool
    is_whisper: bool
    is_loud_noise: bool
    confidence: float
    speech_ratio: float  # Estimated percentage of chunk containing active voice
    vad_backend: str  # 'silero_onnx', 'torch_silero', or 'spectral_heuristic'
    details: dict[str, Any]


class VoiceActivityDetector:
    """High-accuracy Voice Activity Detector with neural and spectral backends."""

    def __init__(self, confidence_threshold: float | None = None) -> None:
        self.settings = get_settings()
        self.confidence_threshold = (
            confidence_threshold
            if confidence_threshold is not None
            else self.settings.audio_speech_confidence_threshold
        )
        self.whisper_min_dbfs = self.settings.audio_whisper_dbfs_min
        self.whisper_max_dbfs = self.settings.audio_whisper_dbfs_max

        # Attempt to initialize Silero VAD model if PyTorch is available
        self._torch_model = None
        self._init_silero_model()

    def _init_silero_model(self) -> None:
        """Attempt to load lightweight Silero VAD model."""
        try:
            import torch  # type: ignore

            model, _ = torch.hub.load(
                repo_or_dir="snakers4/silero-vad",
                model="silero_vad",
                force_reload=False,
                onnx=False,
                trust_repo=True,
            )
            self._torch_model = model
            logger.info("Silero VAD PyTorch model loaded successfully.")
        except Exception:
            # Fallback to high-accuracy spectral heuristic VAD
            self._torch_model = None
            logger.info("Silero VAD not loaded; using high-accuracy spectral/energy VAD engine.")

    def detect(self, audio: PreprocessedAudio) -> VADResult:
        """Analyze preprocessed audio chunk for human vocal presence."""
        if audio.is_silent or len(audio.samples) == 0:
            return VADResult(
                is_speech=False,
                is_whisper=False,
                is_loud_noise=False,
                confidence=0.0,
                speech_ratio=0.0,
                vad_backend="silence_gate",
                details={"reason": "audio below silence floor"},
            )

        # 1. Try PyTorch Silero VAD if loaded (Silero v5 requires 512-sample windows at 16kHz)
        if self._torch_model is not None:
            try:
                import torch

                window_size = 512
                samples = audio.samples
                if len(samples) < window_size:
                    samples = np.pad(samples, (0, window_size - len(samples)))

                tensor = torch.from_numpy(samples).float()
                if hasattr(self._torch_model, "reset_states"):
                    self._torch_model.reset_states()

                probs: list[float] = []
                with torch.no_grad():
                    for start in range(0, len(tensor) - window_size + 1, window_size):
                        chunk = tensor[start : start + window_size]
                        probs.append(float(self._torch_model(chunk, 16000).item()))

                if probs:
                    top_sorted = sorted(probs, reverse=True)
                    # Require >= 2 active 32ms windows (~64ms) when chunk has multiple windows to suppress clicks
                    speech_prob = top_sorted[1] if len(top_sorted) >= 2 else top_sorted[0]
                    speech_ratio = sum(1 for p in probs if p >= self.confidence_threshold) / len(probs)
                    is_speech = speech_prob >= self.confidence_threshold
                    is_whisper = is_speech and (self.whisper_min_dbfs <= audio.dbfs <= self.whisper_max_dbfs)

                    return VADResult(
                        is_speech=is_speech,
                        is_whisper=is_whisper,
                        is_loud_noise=audio.is_loud_spike,
                        confidence=round(speech_prob, 3),
                        speech_ratio=round(speech_ratio, 3),
                        vad_backend="torch_silero",
                        details={"speech_prob": round(speech_prob, 3), "dbfs": audio.dbfs, "windows": len(probs)},
                    )
            except Exception as e:
                logger.debug(f"Silero inference failed, falling back to spectral VAD: {e}")

        # 2. High-Accuracy Spectral / Formant VAD Engine
        return self._detect_spectral(audio)

    def _detect_spectral(self, audio: PreprocessedAudio) -> VADResult:
        """Rule-based and spectral feature fusion to detect speech without neural weights.

        Speech features:
        - Harmonic concentration in 300Hz - 3400Hz (human telephone speech band).
        - Zero Crossing Rate in conversational speech range (typically 0.04 to 0.35).
        - Non-uniform spectral distribution (unlike white noise / fan hum which is flat).
        """
        samples = audio.samples
        sr = audio.sample_rate

        # 1. Check speech-band energy ratio (from preprocessor FFT)
        speech_band_ratio = audio.speech_band_ratio
        zcr = audio.zero_crossing_rate
        dbfs = audio.dbfs

        # 2. Compute spectral flatness / entropy
        fft_vals = np.abs(np.fft.rfft(samples)) + 1e-12
        # Normalized spectral entropy
        prob = fft_vals / np.sum(fft_vals)
        entropy = -np.sum(prob * np.log2(prob)) / np.log2(len(prob))

        # 3. Voice confidence scoring heuristic
        # Human speech has high speech_band_ratio (> 0.40), moderate entropy (< 0.85),
        # and ZCR in 0.03 - 0.35 range.
        speech_score = 0.0

        # Frequency band concentration
        if speech_band_ratio > 0.65:
            speech_score += 0.45
        elif speech_band_ratio > 0.45:
            speech_score += 0.30
        elif speech_band_ratio > 0.30:
            speech_score += 0.15

        # Consonant and vowel zero crossing range
        if 0.04 <= zcr <= 0.32:
            speech_score += 0.25
        elif 0.02 <= zcr <= 0.40:
            speech_score += 0.15

        # Spectral concentration (harmonic peaks vs flat noise)
        if entropy < 0.75:
            speech_score += 0.20
        elif entropy < 0.85:
            speech_score += 0.10

        # Energy level sanity check: speech is typically between -45 and -12 dBFS
        if -45.0 <= dbfs <= -10.0:
            speech_score += 0.10
        elif dbfs > -10.0:
            # Extremely loud sounds are often banging, microphone knocks, or coughing
            speech_score -= 0.10

        confidence = round(min(1.0, max(0.0, speech_score)), 3)
        is_speech = confidence >= self.confidence_threshold

        # Whisper identification: speech confidence met, but in the low-amplitude band
        is_whisper = is_speech and (self.whisper_min_dbfs <= dbfs <= self.whisper_max_dbfs)

        return VADResult(
            is_speech=is_speech,
            is_whisper=is_whisper,
            is_loud_noise=audio.is_loud_spike,
            confidence=confidence,
            speech_ratio=confidence,
            vad_backend="spectral_heuristic",
            details={
                "speech_band_ratio": speech_band_ratio,
                "zero_crossing_rate": zcr,
                "spectral_entropy": round(float(entropy), 3),
                "dbfs": dbfs,
            },
        )
