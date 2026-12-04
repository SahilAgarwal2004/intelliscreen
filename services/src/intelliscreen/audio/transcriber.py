"""Speech-to-Text Transcription and Cheating Keyword Detection for IntelliScreen.

Detects unauthorized oral communication, answers lookup requests, or cheating queries
in transcribed speech segments using faster-whisper or keyword heuristics.
"""

from dataclasses import dataclass, field
import os
import re
from typing import Any

from intelliscreen.audio.preprocessor import PreprocessedAudio
from intelliscreen.config.settings import get_settings
from intelliscreen.core.logging import get_logger

logger = get_logger("audio_transcriber")

# Academic & Cheating Suspicion Keywords
SUSPICIOUS_PHRASES: list[str] = [
    # English question / exam inquiry patterns
    r"\bwhat is\b",
    r"\bwhat's the answer\b",
    r"\bwhich option\b",
    r"\boption [a-d]\b",
    r"\bquestion (number )?\d+\b",
    r"\btell me\b",
    r"\bsearch for\b",
    r"\bgoogle\b",
    r"\bcan you help\b",
    r"\bhelp me\b",
    r"\bnext question\b",
    r"\btrue or false\b",
    r"\bwrite down\b",
    r"\bcopy paste\b",
    # Common conversational query markers
    r"\bhow to solve\b",
    r"\bcorrect answer\b",
    r"\bexplain this\b",
    # Hindi / Hinglish colloquial cheating markers
    r"\banswer batao\b",
    r"\bkya answer hai\b",
    r"\bkaun sa option\b",
    r"\bjaldi batao\b",
    r"\bmadad karo\b",
]

COMPILED_PATTERNS = [re.compile(p, re.IGNORECASE) for p in SUSPICIOUS_PHRASES]


@dataclass
class TranscriptionResult:
    """Output from Speech-to-Text and Keyword Scanning."""

    transcript: str
    confidence: float
    has_cheating_keywords: bool
    matched_keywords: list[str] = field(default_factory=list)
    latency_ms: float = 0.0


class AudioTranscriber:
    """Lightweight adaptive speech transcriber and cheating keyword scanner."""

    def __init__(self, model_size: str | None = None) -> None:
        self.settings = get_settings()
        self.model_size = model_size or self.settings.stt_model_size
        self._whisper_model = None
        self._init_stt_model()

    def _init_stt_model(self) -> None:
        """Attempt to load faster-whisper if installed."""
        try:
            from faster_whisper import WhisperModel  # type: ignore

            device = self.settings.stt_device
            compute_type = "int8" if device == "cpu" else "float16"
            self._whisper_model = WhisperModel(
                self.model_size,
                device=device,
                compute_type=compute_type,
                cpu_threads=4 if device == "cpu" else 0,
            )
            logger.info(f"faster-whisper model '{self.model_size}' initialized.")
        except Exception:
            self._whisper_model = None
            logger.info("faster-whisper not available; operating in acoustic VAD mode.")

    def transcribe(self, audio: PreprocessedAudio) -> TranscriptionResult:
        """Transcribe speech audio and check for cheating keyword prompts."""
        if audio.is_silent or len(audio.samples) == 0:
            return TranscriptionResult(transcript="", confidence=0.0, has_cheating_keywords=False)

        transcript = ""
        confidence = 0.0

        common_hallucinations = {
            "you",
            "you.",
            "thank you",
            "thank you.",
            "thanks for watching",
            "thanks for watching.",
            "bye",
            "bye.",
            "okay.",
        }

        if self._whisper_model is not None:
            try:
                # Faster, deterministic, non-looping inference on short exam audio slices
                segments, info = self._whisper_model.transcribe(
                    audio.samples,
                    beam_size=1,
                    language="en",
                    vad_filter=False,
                    condition_on_previous_text=False,
                    no_speech_threshold=0.6,
                    compression_ratio_threshold=2.2,
                    log_prob_threshold=-1.0,
                    max_new_tokens=64,
                    temperature=0.0,
                )
                valid_segs = []
                for segment in segments:
                    no_sp = getattr(segment, "no_speech_prob", 0.0)
                    avg_lp = getattr(segment, "avg_logprob", 0.0)
                    text_s = segment.text.strip()
                    if not text_s or no_sp > 0.65 or avg_lp < -1.2:
                        continue
                    valid_segs.append((text_s, avg_lp))

                candidate_text = " ".join(t for t, _ in valid_segs).strip()
                if valid_segs and (
                    len(valid_segs) > 1
                    or (candidate_text.lower() not in common_hallucinations and valid_segs[0][1] > -0.85)
                ):
                    transcript = candidate_text
                    confidence = float(info.language_probability) if hasattr(info, "language_probability") else 0.8
            except Exception as e:
                logger.debug(f"faster-whisper transcription error: {e}")

        matched = self.scan_keywords(transcript)
        return TranscriptionResult(
            transcript=transcript,
            confidence=confidence,
            has_cheating_keywords=len(matched) > 0,
            matched_keywords=matched,
        )

    @staticmethod
    def scan_keywords(text: str) -> list[str]:
        """Scan text against suspicious cheating keyword patterns."""
        if not text:
            return []
        matched = []
        for pat in COMPILED_PATTERNS:
            found = pat.findall(text)
            if found:
                matched.append(pat.pattern.replace(r"\b", "").replace(r"\b", "").strip())
        return list(set(matched))
