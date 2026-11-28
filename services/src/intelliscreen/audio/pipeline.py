"""Unified Audio Proctoring Pipeline for IntelliScreen.

Orchestrates the complete audio perception stack:
  AudioPreprocessor -> VoiceActivityDetector -> AudioTranscriber
and produces unified, validated AudioObservation domain models.
"""

from dataclasses import dataclass, field
import time
from typing import Any

from intelliscreen.audio.preprocessor import AudioPreprocessor, PreprocessedAudio
from intelliscreen.audio.transcriber import AudioTranscriber, TranscriptionResult
from intelliscreen.audio.vad import VADResult, VoiceActivityDetector
from intelliscreen.config.settings import get_settings
from intelliscreen.core.logging import get_logger
from intelliscreen.core.schemas import AudioObservation

logger = get_logger("audio_pipeline")


@dataclass
class AudioPipelineResult:
    """Consolidated perception output for an ingested audio chunk."""

    audio_observation: AudioObservation
    preprocessed: PreprocessedAudio
    vad_result: VADResult
    transcription_result: TranscriptionResult
    speech_detected: bool
    whisper_detected: bool
    loud_noise_detected: bool
    is_silent: bool
    rms_dbfs: float
    transcript: str
    has_cheating_keywords: bool
    keywords_matched: list[str]
    latency_ms: float = 0.0


class AudioPipeline:
    """Unified pipeline orchestrating acoustic decoding, VAD, and speech transcription."""

    def __init__(self) -> None:
        self.settings = get_settings()
        self.preprocessor = AudioPreprocessor(target_sample_rate=self.settings.audio_sample_rate)
        self.vad = VoiceActivityDetector()
        self.transcriber = AudioTranscriber()
        logger.info("IntelliScreen AudioPipeline initialized successfully.")

    def process_base64(self, b64_audio: str, timestamp_ms: float = 0.0) -> AudioPipelineResult:
        """Process a base64-encoded audio chunk from WebRTC client."""
        start_t = time.perf_counter()

        # 1. Preprocess and acoustic analysis
        preprocessed = self.preprocessor.process_base64(b64_audio, timestamp_ms=timestamp_ms)

        # 2. Voice Activity Detection
        vad_res = self.vad.detect(preprocessed)

        # 3. Speech-to-Text (only executed if human speech is present to save CPU)
        if vad_res.is_speech:
            tx_res = self.transcriber.transcribe(preprocessed)
        else:
            tx_res = TranscriptionResult(transcript="", confidence=0.0, has_cheating_keywords=False)

        latency_ms = (time.perf_counter() - start_t) * 1000.0

        # 4. Construct canonical AudioObservation domain model
        observation = AudioObservation(
            timestamp_ms=timestamp_ms,
            duration_sec=preprocessed.duration_sec,
            speech_detected=vad_res.is_speech,
            speech_confidence=vad_res.confidence,
            loud_noise_detected=vad_res.is_loud_noise,
            whisper_detected=vad_res.is_whisper,
            rms_dbfs=preprocessed.dbfs,
            transcript=tx_res.transcript,
            keywords_matched=tx_res.matched_keywords,
        )

        return AudioPipelineResult(
            audio_observation=observation,
            preprocessed=preprocessed,
            vad_result=vad_res,
            transcription_result=tx_res,
            speech_detected=vad_res.is_speech,
            whisper_detected=vad_res.is_whisper,
            loud_noise_detected=vad_res.is_loud_noise,
            is_silent=preprocessed.is_silent,
            rms_dbfs=preprocessed.dbfs,
            transcript=tx_res.transcript,
            has_cheating_keywords=tx_res.has_cheating_keywords,
            keywords_matched=tx_res.matched_keywords,
            latency_ms=round(latency_ms, 2),
        )

    def process_bytes(self, raw_bytes: bytes, timestamp_ms: float = 0.0) -> AudioPipelineResult:
        """Process raw audio bytes from multipart upload."""
        start_t = time.perf_counter()

        preprocessed = self.preprocessor.process_bytes(raw_bytes, timestamp_ms=timestamp_ms)
        vad_res = self.vad.detect(preprocessed)

        if vad_res.is_speech:
            tx_res = self.transcriber.transcribe(preprocessed)
        else:
            tx_res = TranscriptionResult(transcript="", confidence=0.0, has_cheating_keywords=False)

        latency_ms = (time.perf_counter() - start_t) * 1000.0

        observation = AudioObservation(
            timestamp_ms=timestamp_ms,
            duration_sec=preprocessed.duration_sec,
            speech_detected=vad_res.is_speech,
            speech_confidence=vad_res.confidence,
            loud_noise_detected=vad_res.is_loud_noise,
            whisper_detected=vad_res.is_whisper,
            rms_dbfs=preprocessed.dbfs,
            transcript=tx_res.transcript,
            keywords_matched=tx_res.matched_keywords,
        )

        return AudioPipelineResult(
            audio_observation=observation,
            preprocessed=preprocessed,
            vad_result=vad_res,
            transcription_result=tx_res,
            speech_detected=vad_res.is_speech,
            whisper_detected=vad_res.is_whisper,
            loud_noise_detected=vad_res.is_loud_noise,
            is_silent=preprocessed.is_silent,
            rms_dbfs=preprocessed.dbfs,
            transcript=tx_res.transcript,
            has_cheating_keywords=tx_res.has_cheating_keywords,
            keywords_matched=tx_res.matched_keywords,
            latency_ms=round(latency_ms, 2),
        )
