"""API Request and Response schemas for WebRTC ingestion and Proctoring service."""

from typing import Any
import uuid

from pydantic import BaseModel, Field


class GazeCalibrationParams(BaseModel):
    """Non-biometric numeric gaze & head baseline bounds applied to a proctoring session."""

    baseline_gaze_yaw: float
    baseline_gaze_pitch: float
    baseline_head_yaw: float = 0.0
    baseline_head_pitch: float = 0.0
    yaw_tolerance: float = 22.0
    pitch_up_tolerance: float = 18.0
    pitch_down_tolerance: float = 22.0


class SessionStartRequest(BaseModel):
    """Payload to initialize a candidate proctoring session."""

    session_id: str | None = Field(default=None, description="Optional custom session identifier from backend.")
    candidate_id: str = Field(description="Unique candidate identifier or roll number.")
    test_id: str = Field(default="mcq_test", description="Identifier of the exam/test being administered.")
    baseline_photo: str | None = Field(default=None, max_length=4_000_000, description="Base64-encoded initial reference photo of examinee.")
    require_baseline: bool = Field(default=False, description="Require a valid baseline_photo before initializing session.")
    calibration_frames: list[str] | None = Field(default=None, max_length=8, description="Optional check-in frames for screen-viewing gaze calibration.")
    gaze_calibration: GazeCalibrationParams | None = Field(default=None, description="Pre-computed non-biometric numeric gaze calibration bounds.")
    metadata: dict[str, Any] = Field(default_factory=dict, description="Custom exam metadata.")


class GazeCalibrateRequest(BaseModel):
    """Payload to calibrate candidate's natural screen-viewing baseline gaze."""

    frames: list[str] = Field(min_length=1, max_length=8, description="List of base64 JPEG frames captured while viewing screen.")
    session_id: str | None = Field(default=None, description="Optional active session to apply calibrated bounds to.")


class GazeCalibrateResponse(BaseModel):
    """Result of screen-viewing gaze calibration."""

    calibrated: bool
    samples_used: int
    baseline_gaze_yaw: float
    baseline_gaze_pitch: float
    baseline_head_yaw: float
    baseline_head_pitch: float
    yaw_tolerance: float
    pitch_up_tolerance: float
    pitch_down_tolerance: float
    message: str


class BaselineValidateRequest(BaseModel):
    """Payload to validate a candidate check-in frame or captured baseline photo."""

    image_base64: str = Field(max_length=5_000_000, description="Base64-encoded image frame (JPEG/PNG).")


class BaselineValidateResponse(BaseModel):
    """Structured baseline suitability validation response."""

    valid: bool
    code: str
    message: str
    face_count: int = 0
    checks: dict[str, bool] = Field(default_factory=dict)
    metrics: dict[str, Any] = Field(default_factory=dict)
    latency_ms: float = 0.0


class SessionStartResponse(BaseModel):
    """Returned upon successful proctoring session initialization."""

    session_id: str = Field(description="Unique session token to pass in frame uploads.")
    candidate_id: str
    status: str = "ACTIVE"
    created_at: float


class FrameBase64Request(BaseModel):
    """JSON alternative payload for posting base64 encoded video frames."""

    image_base64: str = Field(max_length=5_000_000, description="Base64-encoded image frame (JPEG/PNG).")
    frame_index: int = Field(default=0, ge=0)
    timestamp_ms: float = Field(default=0.0, ge=0.0, description="Session elapsed milliseconds.")
    include_diagnostics: bool = Field(default=False, description="Return dev-only gaze/pose diagnostics when permitted.")


class AudioBase64Request(BaseModel):
    """JSON payload for posting base64 encoded audio chunks."""

    audio_base64: str = Field(max_length=5_000_000, description="Base64-encoded audio slice (WebM/WAV).")
    timestamp_ms: float = Field(default=0.0, ge=0.0, description="Session elapsed milliseconds.")
    audio_level: float | None = Field(default=None, description="Client-side volume level (0-100).")


class TestIncidentRequest(BaseModel):
    """Client-side exam event (e.g. tab-switch, fullscreen exit)."""

    incident_type: str = Field(description="Type of incident: 'tab_switch', 'fullscreen_exit', 'copy_paste'.")
    timestamp_ms: float = Field(ge=0.0)
    details: dict[str, Any] = Field(default_factory=dict)


class RealtimeFrameResponse(BaseModel):
    """Per-frame real-time AI perception and proctoring response."""

    session_id: str
    frame_index: int
    timestamp_ms: float
    face_detected: bool
    face_count: int
    is_looking_away: bool
    head_pose_deviated: bool = False
    gaze_reliable: bool = True
    gaze_direction: str
    phone_detected: bool
    laptop_detected: bool
    secondary_person_detected: bool
    active_events: list[str]
    instantaneous_suspicion_score: float = Field(ge=0.0, le=100.0)
    severity: str
    is_malpractice_flagged: bool
    anomaly_type: str | None = None
    message: str | None = None
    examinee_verified: bool = True
    diagnostics: dict[str, Any] | None = None
    latency_ms: float


class RealtimeAudioResponse(BaseModel):
    """Per-chunk real-time audio perception and proctoring response."""

    session_id: str
    timestamp_ms: float
    speech_detected: bool
    speech_confidence: float
    whisper_detected: bool
    loud_noise_detected: bool
    rms_dbfs: float
    transcript: str = ""
    keywords_matched: list[str] = Field(default_factory=list)
    has_cheating_keywords: bool = False
    active_events: list[str] = Field(default_factory=list)
    instantaneous_suspicion_score: float = Field(ge=0.0, le=100.0)
    severity: str
    is_malpractice_flagged: bool
    anomaly_type: str | None = None
    message: str | None = None
    latency_ms: float


class SessionSummaryResponse(BaseModel):
    """Final comprehensive exam audit report returned after test submission."""

    session_id: str
    candidate_id: str
    total_frames_processed: int
    final_suspicion_score: float
    final_severity: str
    is_flagged_for_review: bool
    total_events_count: int
    events_breakdown: dict[str, int]
    detailed_events: list[dict[str, Any]]
    audit_explanation: str
