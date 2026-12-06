"""Centralized settings and configuration management for IntelliScreen."""

from functools import lru_cache
from typing import Literal

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Application-wide configuration parameters with environment override support."""

    model_config = SettingsConfigDict(
        env_prefix="INTELLISCREEN_",
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # Environment & Logging
    env: Literal["development", "testing", "production"] = "development"
    log_level: Literal["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"] = "INFO"
    debug: bool = False

    # Deployment Security, Caching & Session Lifecycle
    ai_shared_secret: str = Field(
        default="",
        description="Optional shared secret required via X-AI-Service-Secret header when set.",
    )
    cors_origins: str = Field(
        default="*",
        description="Comma-separated allowed CORS origins (empty disables browser CORS in internal ingress).",
    )
    model_dir: str = Field(
        default="",
        description="Optional writable directory for vision model weights.",
    )
    session_ttl_sec: int = Field(
        default=7200,
        ge=60,
        le=86400,
        description="Idle TTL in seconds before stale AI session state is pruned from memory.",
    )
    max_active_sessions: int = Field(
        default=20,
        ge=1,
        le=500,
        description="Maximum active in-memory proctoring sessions per AI worker.",
    )

    # Vision Ingestion & Processing
    vision_target_fps: float = Field(
        default=10.0,
        ge=1.0,
        le=60.0,
        description="Target sampling FPS for vision pipeline inference.",
    )
    vision_frame_width: int = Field(
        default=640,
        gt=0,
        description="Standardized frame width for computer vision input.",
    )
    vision_frame_height: int = Field(
        default=480,
        gt=0,
        description="Standardized frame height for computer vision input.",
    )
    vision_object_detection_stride: int = Field(
        default=1,
        ge=1,
        description="Execute object detection every N processed frames to conserve CPU.",
    )
    face_confidence_threshold: float = Field(
        default=0.45,
        ge=0.0,
        le=1.0,
        description="Minimum confidence to accept a face detection.",
    )
    object_confidence_threshold: float = Field(
        default=0.32,
        ge=0.0,
        le=1.0,
        description="Minimum confidence to accept an object detection (phone, book, person).",
    )

    # Angular Deviation Thresholds (Degrees, Baseline-Relative Screen Viewing Envelope)
    gaze_yaw_threshold: float = Field(
        default=16.0,
        gt=0.0,
        le=90.0,
        description="Horizontal yaw tolerance (degrees) around calibrated screen center.",
    )
    gaze_pitch_threshold: float = Field(
        default=14.0,
        gt=0.0,
        le=90.0,
        description="Default symmetric vertical pitch threshold (degrees).",
    )
    gaze_pitch_up_threshold: float = Field(
        default=14.0,
        gt=0.0,
        le=90.0,
        description="Upward vertical pitch tolerance (degrees) above calibrated center.",
    )
    gaze_pitch_down_threshold: float = Field(
        default=14.0,
        gt=0.0,
        le=90.0,
        description="Downward vertical pitch tolerance (degrees) below calibrated center (laptop view).",
    )

    # Iris-to-Degree Scaling — controls how much iris deflection contributes vs. head pose.
    # Lower values = rely more on stable head pose, less on noisy iris position estimates.
    # Human ocular range is approx ±30° H / ±25° V but iris pixel noise warrants dampening.
    gaze_iris_yaw_scale: float = Field(
        default=45.0,
        gt=0.0,
        le=120.0,
        description="Angular multiplier mapping horizontal iris displacement to degrees.",
    )
    gaze_iris_pitch_scale: float = Field(
        default=35.0,
        gt=0.0,
        le=120.0,
        description="Angular multiplier mapping vertical iris displacement to degrees.",
    )
    head_yaw_threshold: float = Field(
        default=26.0,
        gt=0.0,
        le=90.0,
        description="Baseline-relative yaw threshold (degrees) for detecting head turn.",
    )
    head_pitch_threshold: float = Field(
        default=22.0,
        gt=0.0,
        le=90.0,
        description="Baseline-relative pitch threshold (degrees) for detecting head tilt (up/down).",
    )

    # Temporal Duration Thresholds (Seconds)
    temporal_normal_look_away_max_sec: float = Field(
        default=1.2,
        ge=0.5,
        le=10.0,
        description="Max gaze deviation duration considered natural thinking time.",
    )
    temporal_suspicious_look_away_min_sec: float = Field(
        default=1.5,
        ge=0.5,
        le=30.0,
        description="Minimum continuous gaze deviation to trigger a suspicious event.",
    )
    gaze_diagnostics: bool = Field(
        default=False,
        description="Enable development-only gaze diagnostic payloads (forced False in production).",
    )
    temporal_face_absence_alert_sec: float = Field(
        default=1.2,
        ge=0.5,
        le=30.0,
        description="Duration of missing face before triggering absence alert.",
    )
    temporal_multiple_faces_alert_sec: float = Field(
        default=0.8,
        ge=0.5,
        le=10.0,
        description="Duration of multiple face presence before triggering alert.",
    )
    temporal_phone_presence_alert_sec: float = Field(
        default=0.8,
        ge=0.5,
        le=10.0,
        description="Duration of phone visibility before triggering unauthorized device alert.",
    )
    temporal_sliding_window_sec: float = Field(
        default=30.0,
        ge=5.0,
        le=300.0,
        description="Time window for aggregating recent behavioral frequencies.",
    )

    # Suspicion Scoring Thresholds (0.0 to 100.0)
    scoring_low_threshold: float = Field(
        default=30.0,
        ge=0.0,
        le=100.0,
        description="Scores above this boundary are classified as MEDIUM severity.",
    )
    scoring_medium_threshold: float = Field(
        default=60.0,
        ge=0.0,
        le=100.0,
        description="Scores above this boundary are classified as HIGH severity.",
    )
    scoring_high_threshold: float = Field(
        default=80.0,
        ge=0.0,
        le=100.0,
        description="Scores above this boundary are classified as CRITICAL severity.",
    )

    # Audio & Acoustic Analysis Thresholds
    audio_sample_rate: int = Field(
        default=16000,
        description="Standardized audio sampling rate (Hz) for acoustic analysis.",
    )
    audio_silence_threshold_dbfs: float = Field(
        default=-45.0,
        description="Threshold (dBFS) below which audio is classified as silence.",
    )
    audio_loud_noise_threshold_dbfs: float = Field(
        default=-18.0,
        description="Threshold (dBFS) above which audio is classified as loud anomaly/banging.",
    )
    audio_speech_confidence_threshold: float = Field(
        default=0.50,
        ge=0.0,
        le=1.0,
        description="Minimum confidence to accept VAD speech detection.",
    )
    audio_whisper_dbfs_min: float = Field(
        default=-45.0,
        description="Lower dBFS bound for whispered speech detection.",
    )
    audio_whisper_dbfs_max: float = Field(
        default=-26.0,
        description="Upper dBFS bound for whispered speech detection.",
    )
    temporal_speech_alert_sec: float = Field(
        default=2.0,
        ge=0.5,
        le=10.0,
        description="Duration of continuous speech before triggering a proctoring alert.",
    )
    temporal_noise_alert_sec: float = Field(
        default=3.0,
        ge=0.5,
        le=15.0,
        description="Duration of continuous loud noise before triggering a proctoring alert.",
    )

    # NLP & Speech-to-Text
    nlp_embedding_model: str = "all-MiniLM-L6-v2"
    stt_model_size: str = "base.en"
    stt_device: Literal["cpu", "cuda", "mps"] = "cpu"


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Return cached singleton instance of application settings."""
    return Settings()
