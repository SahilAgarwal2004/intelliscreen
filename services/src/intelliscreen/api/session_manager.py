"""In-memory session manager maintaining stateful temporal engines per active exam session."""

import threading
import time
import uuid
from dataclasses import dataclass, field

from intelliscreen.audio.pipeline import AudioPipeline
from intelliscreen.config.settings import get_settings
from intelliscreen.core.exceptions import SessionError
from intelliscreen.core.logging import get_logger
from intelliscreen.scoring.proctoring_scorer import ProctoringEvaluation, ProctoringScorer
from intelliscreen.temporal.engine import TemporalEventEngine
from intelliscreen.vision.pipeline import VisionPipeline

logger = get_logger("session_manager")


@dataclass
class ActiveSession:
    """Stateful context for an active candidate taking an exam."""

    session_id: str
    candidate_id: str
    test_id: str
    created_at: float = field(default_factory=time.time)
    last_activity_at: float = field(default_factory=time.time)
    temporal_engine: TemporalEventEngine = field(default_factory=TemporalEventEngine)
    scorer: ProctoringScorer = field(default_factory=ProctoringScorer)
    total_frames: int = 0
    total_audio_chunks: int = 0
    test_incidents: list[str] = field(default_factory=list)
    latest_evaluation: ProctoringEvaluation | None = None
    baseline_photo: str | None = None
    baseline_face_aspect_ratio: float | None = None
    baseline_gaze_resting: tuple[float, float] | None = None
    baseline_head_pose: tuple[float, float] | None = None
    calibrated_yaw_tol: float | None = None
    calibrated_pitch_up_tol: float | None = None
    calibrated_pitch_down_tol: float | None = None
    smoothed_gaze: tuple[float, float] | None = None
    smoothed_head_pose: tuple[float, float] | None = None
    gaze_deviation_active: bool = False
    latest_gaze_diagnostics: dict | None = None
    # Stronger biometric baselines from landmark geometry
    baseline_eye_dist_ratio: float | None = None   # inter-eye distance / face width
    baseline_face_area: float | None = None         # baseline bounding box pixel area
    baseline_nose_chin_ratio: float | None = None   # nose-to-chin / face height
    is_active: bool = True
    lock: threading.Lock = field(default_factory=threading.Lock, repr=False)


class SessionManager:
    """Thread-safe proctoring session registry with non-blocking model initialization tracking."""

    _instance: "SessionManager | None" = None
    _lock = threading.Lock()

    def __init__(self) -> None:
        self._sessions: dict[str, ActiveSession] = {}
        self._vision_pipeline: VisionPipeline | None = None
        self._audio_pipeline: AudioPipeline | None = None
        # Locks protecting shared non-thread-safe CV/DNN model instances (YuNet, MediaPipe, YOLO)
        self.vision_lock = threading.Lock()
        self.audio_lock = threading.Lock()

        self._init_lock = threading.Lock()
        self._ready_event = threading.Event()
        self._init_started = False
        self._init_state = "initializing"  # initializing | ready | degraded | failed
        self._init_error: str | None = None
        self._init_started_at: float | None = None
        self._init_duration_sec: float | None = None

    @classmethod
    def get_instance(cls) -> "SessionManager":
        with cls._lock:
            if cls._instance is None:
                cls._instance = cls()
            return cls._instance

    def _run_initialization(self) -> None:
        t0 = time.perf_counter()
        try:
            vision = VisionPipeline()
            audio = AudioPipeline()
            with self._init_lock:
                self._vision_pipeline = vision
                self._audio_pipeline = audio
                self._init_duration_sec = round(time.perf_counter() - t0, 2)
                lm_fallback = getattr(vision.landmark_detector, "backend", "") == "fallback"
                self._init_state = "degraded" if lm_fallback else "ready"
                self._init_error = None
            logger.info(
                f"AI pipelines initialized in {self._init_duration_sec}s (state={self._init_state})"
            )
        except Exception as exc:
            with self._init_lock:
                self._init_duration_sec = round(time.perf_counter() - t0, 2)
                self._init_state = "failed"
                self._init_error = str(exc)
            logger.error(f"AI pipeline initialization failed: {exc}")
        finally:
            self._ready_event.set()

    def start_async_initialization(self) -> None:
        """Kick off background model initialization once so Uvicorn binds its port immediately."""
        with self._init_lock:
            if self._init_started:
                return
            self._init_started = True
            self._init_started_at = time.time()
            thread = threading.Thread(
                target=self._run_initialization,
                name="intelliscreen-model-init",
                daemon=True,
            )
            thread.start()

    def ensure_initialized(self, wait_timeout: float = 60.0) -> None:
        """Ensure pipelines are loaded before serving inference (triggers init if needed)."""
        if self._init_state in ("ready", "degraded") and self._vision_pipeline and self._audio_pipeline:
            return
        self.start_async_initialization()
        if wait_timeout > 0:
            self._ready_event.wait(timeout=wait_timeout)
        if self._init_state == "failed":
            raise RuntimeError(self._init_error or "AI model initialization failed")
        if self._vision_pipeline is None or self._audio_pipeline is None:
            raise TimeoutError("AI models are still initializing")

    @property
    def is_ready(self) -> bool:
        return (
            self._init_state in ("ready", "degraded")
            and self._vision_pipeline is not None
            and self._audio_pipeline is not None
        )

    @property
    def vision_pipeline(self) -> VisionPipeline:
        self.ensure_initialized(wait_timeout=60.0)
        assert self._vision_pipeline is not None
        return self._vision_pipeline

    @property
    def audio_pipeline(self) -> AudioPipeline:
        self.ensure_initialized(wait_timeout=60.0)
        assert self._audio_pipeline is not None
        return self._audio_pipeline

    def get_readiness(self) -> dict:
        """Return truthful initialization and component status without blocking or side effects."""
        vision = self._vision_pipeline
        audio = self._audio_pipeline

        vision_models = {
            "ready": vision is not None,
            "face_detector": type(vision.face_detector).__name__ if vision else "unloaded",
            "landmark_backend": getattr(vision.landmark_detector, "backend", "unloaded") if vision else "unloaded",
            "object_detector_loaded": bool(vision and getattr(vision.object_detector, "model", None) is not None),
        }
        audio_models = {
            "ready": audio is not None,
            "silero_vad_loaded": bool(audio and getattr(audio.vad, "_torch_model", None) is not None),
            "stt_model_loaded": bool(audio and getattr(audio.transcriber, "_whisper_model", None) is not None),
        }
        with self._lock:
            active_count = sum(1 for s in self._sessions.values() if s.is_active)

        return {
            "ready": self.is_ready,
            "status": self._init_state,
            "error": self._init_error,
            "init_duration_sec": self._init_duration_sec,
            "active_sessions": active_count,
            "vision": vision_models,
            "audio": audio_models,
        }

    def _prune_expired_locked(self, now: float) -> int:
        settings = get_settings()
        ttl = float(settings.session_ttl_sec)
        stale_ids = [
            sid
            for sid, sess in self._sessions.items()
            if (not sess.is_active) or (now - sess.last_activity_at > ttl)
        ]
        for sid in stale_ids:
            self._sessions.pop(sid, None)
        if stale_ids:
            logger.info(f"Pruned {len(stale_ids)} stale/expired AI session(s) from memory")
        return len(stale_ids)

    def create_session(
        self, candidate_id: str, test_id: str = "mcq_test", session_id: str | None = None
    ) -> ActiveSession:
        """Initialize and register a new exam session."""
        settings = get_settings()
        now = time.time()
        assigned_id = session_id.strip() if session_id and session_id.strip() else str(uuid.uuid4())
        with self._lock:
            self._prune_expired_locked(now)
            existing = self._sessions.get(assigned_id)
            if existing is not None and existing.is_active:
                existing.last_activity_at = now
                return existing
            if len(self._sessions) >= settings.max_active_sessions:
                raise SessionError(
                    f"AI capacity limit reached ({settings.max_active_sessions} active sessions)."
                )
            session = ActiveSession(
                session_id=assigned_id,
                candidate_id=candidate_id,
                test_id=test_id,
                created_at=now,
                last_activity_at=now,
            )
            self._sessions[assigned_id] = session
        logger.info(f"Initialized exam session {assigned_id} for candidate {candidate_id}")
        return session

    def get_or_create_session(
        self, session_id: str, candidate_id: str = "candidate", test_id: str = "mcq_test"
    ) -> ActiveSession:
        """Retrieve existing active session or provision a new one atomically if not found."""
        settings = get_settings()
        now = time.time()
        assigned_id = session_id.strip() if session_id and session_id.strip() else str(uuid.uuid4())
        with self._lock:
            self._prune_expired_locked(now)
            session = self._sessions.get(assigned_id)
            if session is not None and session.is_active:
                session.last_activity_at = now
                return session
            if len(self._sessions) >= settings.max_active_sessions:
                raise SessionError(
                    f"AI capacity limit reached ({settings.max_active_sessions} active sessions)."
                )
            session = ActiveSession(
                session_id=assigned_id,
                candidate_id=candidate_id,
                test_id=test_id,
                created_at=now,
                last_activity_at=now,
            )
            self._sessions[assigned_id] = session
            logger.info(f"Session '{assigned_id}' not found in registry; auto-provisioned.")
            return session

    def get_session(self, session_id: str) -> ActiveSession:
        """Retrieve an existing active session or raise SessionError."""
        now = time.time()
        with self._lock:
            self._prune_expired_locked(now)
            session = self._sessions.get(session_id)
            if session is None or not session.is_active:
                raise SessionError(f"Session '{session_id}' not found or has been completed.")
            session.last_activity_at = now
            return session

    def end_session(self, session_id: str) -> ActiveSession:
        """Mark session complete."""
        with self._lock:
            session = self._sessions.get(session_id)
            if session is None or not session.is_active:
                raise SessionError(f"Session '{session_id}' not found or has been completed.")
            session.is_active = False
        logger.info(f"Closed exam session {session_id}")
        return session
