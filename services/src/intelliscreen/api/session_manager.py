"""In-memory session manager maintaining stateful temporal engines per active exam session."""

from dataclasses import dataclass, field
import threading
import time
import uuid

from intelliscreen.audio.pipeline import AudioPipeline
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
    """Thread-safe proctoring session registry."""

    _instance: "SessionManager | None" = None
    _lock = threading.Lock()

    def __init__(self) -> None:
        self._sessions: dict[str, ActiveSession] = {}
        # Shared singleton vision and audio pipelines for inference efficiency
        self.vision_pipeline = VisionPipeline()
        self.audio_pipeline = AudioPipeline()
        # Locks protecting shared non-thread-safe CV/DNN model instances (YuNet, MediaPipe, YOLO)
        self.vision_lock = threading.Lock()
        self.audio_lock = threading.Lock()

    @classmethod
    def get_instance(cls) -> "SessionManager":
        with cls._lock:
            if cls._instance is None:
                cls._instance = cls()
            return cls._instance

    def create_session(
        self, candidate_id: str, test_id: str = "mcq_test", session_id: str | None = None
    ) -> ActiveSession:
        """Initialize and register a new exam session."""
        assigned_id = session_id.strip() if session_id and session_id.strip() else str(uuid.uuid4())
        session = ActiveSession(
            session_id=assigned_id,
            candidate_id=candidate_id,
            test_id=test_id,
        )
        with self._lock:
            self._sessions[assigned_id] = session
        logger.info(f"Initialized exam session {assigned_id} for candidate {candidate_id}")
        return session

    def get_or_create_session(
        self, session_id: str, candidate_id: str = "candidate", test_id: str = "mcq_test"
    ) -> ActiveSession:
        """Retrieve existing active session or provision a new one atomically if not found."""
        assigned_id = session_id.strip() if session_id and session_id.strip() else str(uuid.uuid4())
        with self._lock:
            session = self._sessions.get(assigned_id)
            if session is not None and session.is_active:
                return session
            session = ActiveSession(
                session_id=assigned_id,
                candidate_id=candidate_id,
                test_id=test_id,
            )
            self._sessions[assigned_id] = session
            logger.info(f"Session '{assigned_id}' not found in registry; auto-provisioned.")
            return session

    def get_session(self, session_id: str) -> ActiveSession:
        """Retrieve an existing session or raise SessionError."""
        with self._lock:
            session = self._sessions.get(session_id)
        if session is None or not session.is_active:
            raise SessionError(f"Session '{session_id}' not found or has been completed.")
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
