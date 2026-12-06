"""API Routes for Candidate Proctoring, WebRTC Frame Ingestion, and Exam Audit Reports."""

import base64
import hmac
import time
from typing import Any

import numpy as np
from fastapi import APIRouter, Depends, File, Form, Header, HTTPException, UploadFile, status
from fastapi.responses import JSONResponse

from intelliscreen.api.schemas import (
    AudioBase64Request,
    BaselineValidateRequest,
    BaselineValidateResponse,
    FrameBase64Request,
    GazeCalibrateRequest,
    GazeCalibrateResponse,
    RealtimeAudioResponse,
    RealtimeFrameResponse,
    SessionStartRequest,
    SessionStartResponse,
    SessionSummaryResponse,
    TestIncidentRequest,
)
from intelliscreen.api.session_manager import SessionManager
from intelliscreen.config.settings import get_settings
from intelliscreen.core.exceptions import FramePreprocessingError, SessionError
from intelliscreen.core.schemas import GazeDirection, GazeVector, HeadPoseAngles
from intelliscreen.vision.baseline import calibrate_screen_gaze, validate_baseline_base64

VISION_EVENT_TYPES = {
    "FACE_MISSING",
    "POSSIBLE_ABSENCE",
    "MULTIPLE_FACES",
    "PHONE_DETECTED",
    "HEAD_TURN",
    "PROLONGED_OFF_SCREEN_GAZE",
    "LOOKING_LEFT",
    "LOOKING_RIGHT",
    "LOOKING_UP",
    "LOOKING_DOWN",
}

AUDIO_EVENT_TYPES = {
    "SPEAKING_DETECTED",
    "WHISPERING_DETECTED",
    "SECONDARY_VOICE",
    "EXCESSIVE_NOISE",
}

GAZE_EVENT_TYPES = {
    "PROLONGED_OFF_SCREEN_GAZE",
    "LOOKING_LEFT",
    "LOOKING_RIGHT",
    "LOOKING_UP",
    "LOOKING_DOWN",
}

router = APIRouter(prefix="/api/v1", tags=["Proctoring"])
manager = SessionManager.get_instance()

MAX_BASE64_PAYLOAD_CHARS = 5_500_000


def verify_ai_secret(
    x_ai_service_secret: str | None = Header(default=None, alias="X-AI-Service-Secret"),
) -> None:
    """Enforce shared-secret authentication between backend and internal AI service when configured."""
    expected = str(getattr(get_settings(), "ai_shared_secret", "") or "").strip()
    if not expected:
        return
    if not x_ai_service_secret or not hmac.compare_digest(x_ai_service_secret, expected):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Unauthorized AI service request",
        )


def _require_ai_ready() -> None:
    """Ensure AI models are loaded or return 503 during cold start initialization."""
    try:
        manager.ensure_initialized(wait_timeout=15.0)
    except TimeoutError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="AI proctoring models are initializing. Please retry shortly.",
            headers={"Retry-After": "5"},
        ) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"AI proctoring models unavailable: {exc}",
        ) from exc


def _resolve_session_for_ingestion(session_id: str, require_existing: str | None):
    """Retrieve an existing AI session when strict continuity is requested, or auto-provision in standalone mode."""
    strict = (require_existing or "").strip().lower() in ("1", "true", "yes")
    if strict:
        try:
            return manager.get_session(session_id)
        except SessionError as exc:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail={
                    "code": "AI_SESSION_NOT_FOUND",
                    "message": "AI session state was reset; re-initialization required.",
                },
            ) from exc
    try:
        return manager.get_or_create_session(session_id)
    except SessionError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        ) from exc


@router.get("/health", tags=["System"])
def health_check() -> dict[str, str]:
    """Lightweight liveness check confirming FastAPI process responsiveness."""
    return {
        "status": "healthy",
        "service": "IntelliScreen AI Proctoring",
        "version": "0.1.0",
    }


@router.get("/ready", tags=["System"])
def readiness_check() -> JSONResponse:
    """Truthful readiness endpoint reporting vision and audio model initialization state."""
    readiness = manager.get_readiness()
    code = status.HTTP_200_OK if readiness["ready"] else status.HTTP_503_SERVICE_UNAVAILABLE
    return JSONResponse(status_code=code, content=readiness)


@router.post(
    "/baseline/validate",
    response_model=BaselineValidateResponse,
    tags=["Proctoring"],
    dependencies=[Depends(verify_ai_secret)],
)
def validate_baseline_photo(req: BaselineValidateRequest) -> BaselineValidateResponse:
    """Validate whether a candidate check-in frame or captured photo is usable as a baseline."""
    if len(req.image_base64) > MAX_BASE64_PAYLOAD_CHARS:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail="Baseline image payload exceeds maximum allowed size.",
        )
    _require_ai_ready()
    res = validate_baseline_base64(
        image_base64=req.image_base64,
        vision_pipeline=manager.vision_pipeline,
        vision_lock=manager.vision_lock,
    )
    return BaselineValidateResponse(
        valid=res.valid,
        code=res.code,
        message=res.message,
        face_count=res.face_count,
        checks=res.checks,
        metrics=res.metrics,
        latency_ms=res.latency_ms,
    )


@router.post(
    "/baseline/calibrate-gaze",
    response_model=GazeCalibrateResponse,
    tags=["Proctoring"],
    dependencies=[Depends(verify_ai_secret)],
)
def calibrate_gaze_endpoint(req: GazeCalibrateRequest) -> GazeCalibrateResponse:
    """Calibrate natural screen-viewing gaze baseline and tolerances from check-in frames."""
    if any(len(f) > MAX_BASE64_PAYLOAD_CHARS for f in req.frames):
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail="Calibration frame payload exceeds maximum allowed size.",
        )
    _require_ai_ready()
    cal = calibrate_screen_gaze(
        frames_b64=req.frames,
        vision_pipeline=manager.vision_pipeline,
        vision_lock=manager.vision_lock,
    )
    if cal.calibrated and req.session_id and req.session_id.strip():
        try:
            sess = manager.get_session(req.session_id.strip())
            with sess.lock:
                sess.baseline_gaze_resting = (cal.baseline_gaze_yaw, cal.baseline_gaze_pitch)
                sess.baseline_head_pose = (cal.baseline_head_yaw, cal.baseline_head_pitch)
                sess.calibrated_yaw_tol = cal.yaw_tolerance
                sess.calibrated_pitch_up_tol = cal.pitch_up_tolerance
                sess.calibrated_pitch_down_tol = cal.pitch_down_tolerance
                sess.smoothed_gaze = None
                sess.smoothed_head_pose = None
                sess.gaze_deviation_active = False
        except SessionError:
            pass
    return GazeCalibrateResponse(
        calibrated=cal.calibrated,
        samples_used=cal.samples_used,
        baseline_gaze_yaw=cal.baseline_gaze_yaw,
        baseline_gaze_pitch=cal.baseline_gaze_pitch,
        baseline_head_yaw=cal.baseline_head_yaw,
        baseline_head_pitch=cal.baseline_head_pitch,
        yaw_tolerance=cal.yaw_tolerance,
        pitch_up_tolerance=cal.pitch_up_tolerance,
        pitch_down_tolerance=cal.pitch_down_tolerance,
        message=cal.message,
    )


@router.post(
    "/sessions/start",
    response_model=SessionStartResponse,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(verify_ai_secret)],
)
def start_session(req: SessionStartRequest) -> SessionStartResponse:
    """Initialize a new candidate exam session or resume an existing active session."""
    if req.require_baseline and not (req.baseline_photo and req.baseline_photo.strip()):
        raise HTTPException(
            status_code=422,
            detail="A valid baseline reference photo is required to start the proctoring session.",
        )
    _require_ai_ready()

    baseline_validation = None
    if req.baseline_photo and req.baseline_photo.strip():
        baseline_validation = validate_baseline_base64(
            image_base64=req.baseline_photo,
            vision_pipeline=manager.vision_pipeline,
            vision_lock=manager.vision_lock,
        )
        if not baseline_validation.valid:
            raise HTTPException(
                status_code=422,
                detail=baseline_validation.message,
            )

    try:
        if req.session_id and req.session_id.strip():
            session = manager.get_or_create_session(
                session_id=req.session_id.strip(),
                candidate_id=req.candidate_id,
                test_id=req.test_id,
            )
        else:
            session = manager.create_session(
                candidate_id=req.candidate_id,
                test_id=req.test_id,
                session_id=req.session_id,
            )
    except SessionError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        ) from exc

    # Apply validated baseline geometry ratios (never retain raw biometric photo in RAM)
    if baseline_validation is not None and session.baseline_face_aspect_ratio is None:
        geom = baseline_validation.reference_geometry
        with session.lock:
            if "aspect_ratio" in geom:
                session.baseline_face_aspect_ratio = float(geom["aspect_ratio"])
            if "eye_dist_ratio" in geom:
                session.baseline_eye_dist_ratio = float(geom["eye_dist_ratio"])
            if "face_area" in geom:
                session.baseline_face_area = float(geom["face_area"])
            if "nose_chin_ratio" in geom:
                session.baseline_nose_chin_ratio = float(geom["nose_chin_ratio"])
            if "gaze_resting" in geom:
                session.baseline_gaze_resting = geom["gaze_resting"]
            if "head_pose_resting" in geom:
                session.baseline_head_pose = geom["head_pose_resting"]

    # Optional multi-region screen calibration frames override single-shot gaze resting baseline
    if req.calibration_frames:
        cal = calibrate_screen_gaze(
            frames_b64=req.calibration_frames,
            vision_pipeline=manager.vision_pipeline,
            vision_lock=manager.vision_lock,
        )
        if cal.calibrated:
            with session.lock:
                session.baseline_gaze_resting = (cal.baseline_gaze_yaw, cal.baseline_gaze_pitch)
                session.baseline_head_pose = (cal.baseline_head_yaw, cal.baseline_head_pitch)
                session.calibrated_yaw_tol = cal.yaw_tolerance
                session.calibrated_pitch_up_tol = cal.pitch_up_tolerance
                session.calibrated_pitch_down_tol = cal.pitch_down_tolerance
    elif req.gaze_calibration is not None:
        gc = req.gaze_calibration
        with session.lock:
            session.baseline_gaze_resting = (gc.baseline_gaze_yaw, gc.baseline_gaze_pitch)
            session.baseline_head_pose = (gc.baseline_head_yaw, gc.baseline_head_pitch)
            session.calibrated_yaw_tol = gc.yaw_tolerance
            session.calibrated_pitch_up_tol = gc.pitch_up_tolerance
            session.calibrated_pitch_down_tol = gc.pitch_down_tolerance

    return SessionStartResponse(
        session_id=session.session_id,
        candidate_id=session.candidate_id,
        status="ACTIVE",
        created_at=session.created_at,
    )


@router.post(
    "/sessions/{session_id}/end",
    dependencies=[Depends(verify_ai_secret)],
)
def close_proctoring_session(session_id: str) -> dict[str, str]:
    """Idempotently close and prune an active AI proctoring session from in-memory capacity."""
    try:
        manager.end_session(session_id)
    except SessionError:
        pass
    return {"session_id": session_id, "status": "ENDED"}


@router.post(
    "/sessions/{session_id}/frame",
    response_model=RealtimeFrameResponse,
    dependencies=[Depends(verify_ai_secret)],
)
async def process_frame_multipart(
    session_id: str,
    file: UploadFile = File(..., description="JPEG/PNG encoded video frame from WebRTC canvas"),
    frame_index: int = Form(0),
    timestamp_ms: float = Form(0.0),
    x_require_existing_session: str | None = Header(default=None, alias="X-Require-Existing-Session"),
) -> RealtimeFrameResponse:
    """Primary WebRTC ingestion endpoint receiving raw image frame bytes via multipart/form-data."""
    _require_ai_ready()
    session = _resolve_session_for_ingestion(session_id, x_require_existing_session)

    raw_bytes = await file.read()
    if not raw_bytes:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Empty image byte buffer received."
        )
    if len(raw_bytes) > 5 * 1024 * 1024:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE, detail="Image frame exceeds 5MB limit."
        )

    return _execute_proctoring_pipeline(
        session=session,
        raw_bytes=raw_bytes,
        frame_index=frame_index,
        timestamp_ms=timestamp_ms,
    )


@router.post(
    "/sessions/{session_id}/frame-base64",
    response_model=RealtimeFrameResponse,
    dependencies=[Depends(verify_ai_secret)],
)
def process_frame_base64(
    session_id: str,
    req: FrameBase64Request,
    x_require_existing_session: str | None = Header(default=None, alias="X-Require-Existing-Session"),
) -> RealtimeFrameResponse:
    """Alternative frame ingestion endpoint receiving base64-encoded image payloads."""
    if len(req.image_base64) > MAX_BASE64_PAYLOAD_CHARS:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail="Image frame payload exceeds maximum allowed size.",
        )
    _require_ai_ready()
    session = _resolve_session_for_ingestion(session_id, x_require_existing_session)

    try:
        # Strip data URL prefix if present (e.g. data:image/jpeg;base64,...)
        payload = req.image_base64
        if "," in payload:
            payload = payload.split(",", 1)[1]
        raw_bytes = base64.b64decode(payload)
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=f"Invalid base64 payload: {exc}"
        ) from exc

    return _execute_proctoring_pipeline(
        session=session,
        raw_bytes=raw_bytes,
        frame_index=req.frame_index,
        timestamp_ms=req.timestamp_ms,
        include_diagnostics=req.include_diagnostics,
    )


@router.post(
    "/sessions/{session_id}/audio-chunk",
    response_model=RealtimeAudioResponse,
    dependencies=[Depends(verify_ai_secret)],
)
def process_audio_chunk(
    session_id: str,
    req: AudioBase64Request,
    x_require_existing_session: str | None = Header(default=None, alias="X-Require-Existing-Session"),
) -> RealtimeAudioResponse:
    """Ingest base64-encoded audio chunk, run VAD and acoustic analysis, and evaluate suspicion."""
    if len(req.audio_base64) > MAX_BASE64_PAYLOAD_CHARS:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail="Audio chunk payload exceeds maximum allowed size.",
        )
    _require_ai_ready()
    session = _resolve_session_for_ingestion(session_id, x_require_existing_session)

    try:
        with manager.audio_lock:
            pipeline_res = manager.audio_pipeline.process_base64(
                req.audio_base64, timestamp_ms=req.timestamp_ms
            )
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=f"Audio processing error: {exc}"
        ) from exc

    # Ingest AudioObservation into Temporal Engine under per-session lock
    audio_obs = pipeline_res.audio_observation
    with session.lock:
        session.total_audio_chunks += 1
        new_audio_events = session.temporal_engine.process_audio_observation(audio_obs)
        active_events = session.temporal_engine.get_active_events()
        window_summary = session.temporal_engine.get_window_summary(req.timestamp_ms / 1000.0)

        # Evaluate suspicion score fused across vision and audio
        evaluation = session.scorer.evaluate(
            window_summary=window_summary,
            active_events=active_events,
            test_incidents=session.test_incidents,
            timestamp=req.timestamp_ms / 1000.0,
        )
        session.latest_evaluation = evaluation

    # Distinguish genuine sustained/transcribed speech or confirmed excessive noise from brief transient sounds.
    sustained_noise_active = any(
        e.event_type.value == "EXCESSIVE_NOISE"
        for e in (new_audio_events or active_events)
    ) and pipeline_res.loud_noise_detected

    sustained_or_transcribed_speech = bool(
        pipeline_res.has_cheating_keywords
        or (pipeline_res.speech_detected and (pipeline_res.vad_result.speech_ratio >= 0.12 or bool(pipeline_res.transcript)))
        or any(e.event_type.value == "SPEAKING_DETECTED" for e in (new_audio_events or active_events)) and (pipeline_res.speech_detected or pipeline_res.whisper_detected)
    )

    is_malpractice = bool(
        sustained_or_transcribed_speech
        or (pipeline_res.whisper_detected and pipeline_res.vad_result.speech_ratio >= 0.12)
        or sustained_noise_active
    )

    anomaly_type = None
    message = None
    if is_malpractice:
        if pipeline_res.has_cheating_keywords:
            anomaly_type = "suspicious_keywords"
            message = f"Spoken cheating inquiry keywords detected: {', '.join(pipeline_res.keywords_matched)}"
        elif pipeline_res.whisper_detected:
            anomaly_type = "whisper_detected"
            message = "Whispering or subdued vocal communication detected"
        elif pipeline_res.speech_detected:
            anomaly_type = "speaking_detected"
            message = "Human speech detected in silent exam environment (requires proctor review)"
        elif pipeline_res.loud_noise_detected:
            anomaly_type = "excessive_noise"
            message = "Persistent excessive environmental noise detected"

    severity_val = evaluation.severity.value
    if is_malpractice and severity_val == "LOW":
        severity_val = "HIGH" if pipeline_res.has_cheating_keywords else "MEDIUM"

    audio_active_events = [
        e.event_type.value for e in active_events if e.event_type.value in AUDIO_EVENT_TYPES
    ]

    return RealtimeAudioResponse(
        session_id=session.session_id,
        timestamp_ms=req.timestamp_ms,
        speech_detected=pipeline_res.speech_detected,
        speech_confidence=pipeline_res.vad_result.confidence,
        whisper_detected=pipeline_res.whisper_detected,
        loud_noise_detected=pipeline_res.loud_noise_detected,
        rms_dbfs=pipeline_res.rms_dbfs,
        transcript=pipeline_res.transcript,
        keywords_matched=pipeline_res.keywords_matched,
        has_cheating_keywords=pipeline_res.has_cheating_keywords,
        active_events=audio_active_events,
        instantaneous_suspicion_score=max(evaluation.score, 65.0 if is_malpractice else 0.0),
        severity=severity_val,
        is_malpractice_flagged=is_malpractice,
        anomaly_type=anomaly_type,
        message=message,
        latency_ms=pipeline_res.latency_ms,
    )


@router.post("/sessions/{session_id}/test-incident", dependencies=[Depends(verify_ai_secret)])
def record_test_incident(
    session_id: str,
    req: TestIncidentRequest,
) -> dict[str, Any]:
    """Log client-side exam incidents (e.g. candidate switched browser tab, exited fullscreen)."""
    session = manager.get_or_create_session(session_id)

    incident_str = f"{req.incident_type} at {req.timestamp_ms:.0f}ms"
    with session.lock:
        session.test_incidents.append(incident_str)
    return {"status": "recorded", "incident": incident_str}


@router.get(
    "/sessions/{session_id}/summary",
    response_model=SessionSummaryResponse,
    dependencies=[Depends(verify_ai_secret)],
)
def get_session_summary(session_id: str) -> SessionSummaryResponse:
    """Generate final exam proctoring audit report with breakdown of all violations."""
    try:
        session = manager.get_session(session_id)
    except SessionError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc

    with session.lock:
        # Finalize any ongoing temporal events
        session.temporal_engine.flush()
        all_events = session.temporal_engine.get_all_events()

        window_summary = session.temporal_engine.get_window_summary()
        final_eval = session.scorer.evaluate(
            window_summary=window_summary,
            active_events=[],
            test_incidents=list(session.test_incidents),
        )
        total_frames = session.total_frames

    # Event breakdown count
    breakdown: dict[str, int] = {}
    for ev in all_events:
        breakdown[ev.event_type.value] = breakdown.get(ev.event_type.value, 0) + 1

    detailed = [ev.model_dump() for ev in all_events]

    return SessionSummaryResponse(
        session_id=session.session_id,
        candidate_id=session.candidate_id,
        total_frames_processed=total_frames,
        final_suspicion_score=final_eval.score,
        final_severity=final_eval.severity.value,
        is_flagged_for_review=final_eval.is_malpractice_flagged,
        total_events_count=len(all_events),
        events_breakdown=breakdown,
        detailed_events=detailed,
        audit_explanation=final_eval.explanation,
    )


@router.get(
    "/sessions/{session_id}/gaze-diagnostics",
    dependencies=[Depends(verify_ai_secret)],
)
def get_gaze_diagnostics(session_id: str) -> dict[str, Any]:
    """Development-only endpoint exposing latest non-biometric gaze calibration & smoothing diagnostics."""
    settings = get_settings()
    if settings.env == "production":
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not available in production")
    try:
        session = manager.get_session(session_id)
    except SessionError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    with session.lock:
        return {
            "session_id": session.session_id,
            "diagnostics": session.latest_gaze_diagnostics,
        }


def _classify_calibrated_direction(
    yaw: float,
    pitch: float,
    yaw_thresh: float,
    up_thresh: float,
    down_thresh: float,
    is_deviated: bool,
) -> GazeDirection:
    """Classify baseline-relative smoothed gaze angles using independent H/V tolerances."""
    if not is_deviated:
        return GazeDirection.CENTER
    yaw_dev = abs(yaw) > yaw_thresh
    up_dev = pitch > up_thresh
    down_dev = pitch < -down_thresh
    if yaw_dev and up_dev:
        return GazeDirection.UP_LEFT if yaw < 0 else GazeDirection.UP_RIGHT
    if yaw_dev and down_dev:
        return GazeDirection.DOWN_LEFT if yaw < 0 else GazeDirection.DOWN_RIGHT
    if yaw_dev:
        return GazeDirection.LEFT if yaw < 0 else GazeDirection.RIGHT
    if up_dev:
        return GazeDirection.UP
    if down_dev:
        return GazeDirection.DOWN
    return GazeDirection.CENTER


def _execute_proctoring_pipeline(
    session: Any,
    raw_bytes: bytes,
    frame_index: int,
    timestamp_ms: float,
    include_diagnostics: bool = False,
) -> RealtimeFrameResponse:
    """Core executor: decodes frame, calibrates & smooths gaze/pose, updates temporal engine, and scores."""
    t0 = time.perf_counter()
    settings = get_settings()

    try:
        preprocessed = manager.vision_pipeline.preprocessor.process_bytes(
            raw_bytes=raw_bytes,
            frame_index=frame_index,
            timestamp_ms=timestamp_ms,
        )
    except FramePreprocessingError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=f"Frame decode error: {exc}"
        ) from exc

    with manager.vision_lock:
        pipeline_result = manager.vision_pipeline.process_frame(
            frame=preprocessed.bgr_image,
            frame_index=frame_index,
            timestamp_ms=timestamp_ms,
            is_rgb=False,
        )

    obs = pipeline_result.observation
    gaze_res = pipeline_result.gaze_result
    lm_res = pipeline_result.landmark_result
    hp_res = pipeline_result.head_pose_result

    gaze_reliable = bool(
        obs.face_detected
        and obs.face_count == 1
        and gaze_res.gaze_detected
        and getattr(gaze_res, "is_reliable", True)
        and not lm_res.is_fallback
        and not lm_res.is_blinking
        and not preprocessed.quality.is_low_light
        and hp_res.pose_detected
        and hp_res.confidence >= 0.35
    )

    phone_detected = pipeline_result.object_result.phone_detected
    laptop_detected = pipeline_result.object_result.laptop_detected
    secondary_person = pipeline_result.object_result.secondary_person_detected or obs.face_count > 1

    # --- Multi-metric examinee identity verification ---
    examinee_verified = True
    has_any_baseline = (
        session.baseline_face_aspect_ratio is not None
        or session.baseline_eye_dist_ratio is not None
        or session.baseline_face_area is not None
    )
    if has_any_baseline and obs.face_detected and obs.face_count == 1 and obs.primary_face_box:
        deviation_count = 0
        curr_ratio = obs.primary_face_box.width / (obs.primary_face_box.height + 1e-6)
        if session.baseline_face_aspect_ratio is not None:
            ratio_diff = abs(curr_ratio - session.baseline_face_aspect_ratio) / (session.baseline_face_aspect_ratio + 1e-6)
            if ratio_diff > 0.22:
                deviation_count += 1
        if (
            session.baseline_eye_dist_ratio is not None
            and lm_res.landmarks_detected
            and not lm_res.is_fallback
            and len(lm_res.landmark_points_2d) >= 474
        ):
            pts = lm_res.landmark_points_2d
            eye_dist = float(np.linalg.norm(pts[473] - pts[468]))
            curr_eye_ratio = eye_dist / (obs.primary_face_box.width + 1e-6)
            eye_ratio_diff = abs(curr_eye_ratio - session.baseline_eye_dist_ratio) / (session.baseline_eye_dist_ratio + 1e-6)
            if eye_ratio_diff > 0.24:
                deviation_count += 1
        if session.baseline_face_area is not None:
            curr_area = float(obs.primary_face_box.width * obs.primary_face_box.height)
            area_ratio = curr_area / (session.baseline_face_area + 1e-6)
            if area_ratio < 0.35 or area_ratio > 2.8:
                deviation_count += 1
        if deviation_count >= 2:
            examinee_verified = False

    # --- Per-session Gaze & Head Pose Calibration, EMA Smoothing, and Hysteresis ---
    ema_alpha = 0.45
    hysteresis_exit_ratio = 0.80

    with session.lock:
        yaw_tol = float(session.calibrated_yaw_tol or settings.gaze_yaw_threshold)
        up_tol = float(session.calibrated_pitch_up_tol or settings.gaze_pitch_up_threshold)
        down_tol = float(session.calibrated_pitch_down_tol or settings.gaze_pitch_down_threshold)
        head_yaw_tol = float(settings.head_yaw_threshold)
        head_pitch_tol = float(settings.head_pitch_threshold)

        # Auto-initialize resting baseline on first reliable frame if session started without baseline_photo
        if gaze_reliable:
            if session.baseline_gaze_resting is None:
                session.baseline_gaze_resting = (float(gaze_res.yaw), float(gaze_res.pitch))
            if session.baseline_head_pose is None:
                session.baseline_head_pose = (float(hp_res.yaw), float(hp_res.pitch))

        b_gaze_yaw, b_gaze_pitch = session.baseline_gaze_resting or (0.0, 0.0)
        b_head_yaw, b_head_pitch = session.baseline_head_pose or (0.0, 0.0)

        rel_gaze_yaw = float(gaze_res.yaw - b_gaze_yaw) if gaze_res.gaze_detected else 0.0
        rel_gaze_pitch = float(gaze_res.pitch - b_gaze_pitch) if gaze_res.gaze_detected else 0.0
        rel_head_yaw = float(hp_res.yaw - b_head_yaw) if hp_res.pose_detected else 0.0
        rel_head_pitch = float(hp_res.pitch - b_head_pitch) if hp_res.pose_detected else 0.0

        if gaze_reliable:
            if session.smoothed_gaze is None:
                s_gaze_yaw, s_gaze_pitch = rel_gaze_yaw, rel_gaze_pitch
            else:
                prev_gy, prev_gp = session.smoothed_gaze
                s_gaze_yaw = ema_alpha * rel_gaze_yaw + (1.0 - ema_alpha) * prev_gy
                s_gaze_pitch = ema_alpha * rel_gaze_pitch + (1.0 - ema_alpha) * prev_gp
            session.smoothed_gaze = (s_gaze_yaw, s_gaze_pitch)

            if session.smoothed_head_pose is None:
                s_head_yaw, s_head_pitch = rel_head_yaw, rel_head_pitch
            else:
                prev_hy, prev_hp = session.smoothed_head_pose
                s_head_yaw = ema_alpha * rel_head_yaw + (1.0 - ema_alpha) * prev_hy
                s_head_pitch = ema_alpha * rel_head_pitch + (1.0 - ema_alpha) * prev_hp
            session.smoothed_head_pose = (s_head_yaw, s_head_pitch)

            # Hysteresis: stricter boundary to recover once actively deviated
            scale = hysteresis_exit_ratio if session.gaze_deviation_active else 1.0
            eff_yaw_tol = yaw_tol * scale
            eff_up_tol = up_tol * scale
            eff_down_tol = down_tol * scale

            gaze_out_of_bounds = bool(
                abs(s_gaze_yaw) > eff_yaw_tol
                or s_gaze_pitch > eff_up_tol
                or s_gaze_pitch < -eff_down_tol
            )
            session.gaze_deviation_active = gaze_out_of_bounds
            head_out_of_bounds = bool(
                abs(s_head_yaw) > head_yaw_tol
                or s_head_pitch > head_pitch_tol
                or s_head_pitch < -(head_pitch_tol + 4.0)
            )
        else:
            # Unreliable (blink, occluded eye, poor landmark confidence): do not trigger/advance gaze deviation
            s_gaze_yaw, s_gaze_pitch = session.smoothed_gaze or (0.0, 0.0)
            s_head_yaw, s_head_pitch = session.smoothed_head_pose or (0.0, 0.0)
            gaze_out_of_bounds = False
            head_out_of_bounds = False

        gaze_dir_enum = _classify_calibrated_direction(
            s_gaze_yaw, s_gaze_pitch, yaw_tol, up_tol, down_tol, gaze_out_of_bounds
        )
        # Keep GazeVector magnitudes inside default GazeVector.is_deviated (25/20) if not deviated so TemporalEngine matches
        cal_gaze_vec = (
            GazeVector(
                yaw=round(max(-24.0, min(24.0, s_gaze_yaw)) if not gaze_out_of_bounds else s_gaze_yaw, 2),
                pitch=round(max(-19.0, min(19.0, s_gaze_pitch)) if not gaze_out_of_bounds else s_gaze_pitch, 2),
                direction=gaze_dir_enum,
                confidence=round(float(gaze_res.confidence if gaze_reliable else 0.25), 3),
            )
            if obs.face_detected
            else None
        )
        cal_head_pose = (
            HeadPoseAngles(
                yaw=round(max(-29.0, min(29.0, s_head_yaw)) if not head_out_of_bounds else s_head_yaw, 2),
                pitch=round(max(-24.0, min(24.0, s_head_pitch)) if not head_out_of_bounds else s_head_pitch, 2),
                roll=hp_res.roll if hp_res.pose_detected else 0.0,
                confidence=round(float(hp_res.confidence), 3),
            )
            if obs.face_detected and hp_res.pose_detected
            else None
        )

        # Ensure monotonic timestamp before feeding calibrated observation into TemporalEventEngine
        last_ms = session.temporal_engine._last_processed_time_sec * 1000.0
        target_ts_ms = obs.timestamp_ms
        if session.temporal_engine._last_processed_time_sec >= 0.0 and target_ts_ms < last_ms:
            target_ts_ms = last_ms

        calibrated_obs = obs.model_copy(
            update={
                "timestamp_ms": target_ts_ms,
                "gaze": cal_gaze_vec,
                "head_pose": cal_head_pose,
            }
        )

        session.temporal_engine.process_observation(calibrated_obs)
        all_active = session.temporal_engine.get_active_events()
        active_vision_events = [
            e for e in all_active if e.event_type.value in VISION_EVENT_TYPES
        ]
        window_summary = session.temporal_engine.get_window_summary()
        session.total_frames += 1

        evaluation = session.scorer.evaluate(
            window_summary=window_summary,
            active_events=all_active,
            test_incidents=session.test_incidents,
            timestamp=calibrated_obs.timestamp_ms / 1000.0,
        )
        session.latest_evaluation = evaluation

        gaze_event_dur = max(
            (e.duration for e in active_vision_events if e.event_type.value in GAZE_EVENT_TYPES),
            default=0.0,
        )

    total_latency_ms = (time.perf_counter() - t0) * 1000

    # Sustained temporal confirmation required for gaze & head orientation anomalies
    gaze_event_active = any(e.event_type.value in GAZE_EVENT_TYPES for e in active_vision_events)
    head_event_active = any(e.event_type.value == "HEAD_TURN" for e in active_vision_events)
    absence_event_active = any(
        e.event_type.value in ("FACE_MISSING", "POSSIBLE_ABSENCE") for e in active_vision_events
    )

    # Explicit attributable anomaly classification (NEVER fall back to sticky 30s score -> OTHER spam)
    anomaly_type: str | None = None
    message: str | None = None
    is_malpractice = False
    severity_val = "LOW"

    if phone_detected:
        is_malpractice = True
        anomaly_type = "prohibited_object"
        message = "Mobile phone or unauthorized electronic device detected in frame"
        severity_val = "CRITICAL"
    elif not examinee_verified:
        is_malpractice = True
        anomaly_type = "identity_mismatch"
        message = "Examinee verification failed: detected candidate face does not match baseline photo"
        severity_val = "CRITICAL"
    elif secondary_person:
        is_malpractice = True
        anomaly_type = "multiple_faces"
        message = "Multiple faces or unauthorized individual detected in camera frame"
        severity_val = "HIGH"
    elif absence_event_active or not obs.face_detected:
        # Enforce missing face cleanly (temporal confirmation for active streams; immediate when absent)
        if absence_event_active or session.temporal_engine.absence_tracker.is_in_streak:
            if absence_event_active:
                is_malpractice = True
                anomaly_type = "no_face_detected"
                message = "Candidate face is not visible in camera frame"
                severity_val = "HIGH"
    elif gaze_event_active:
        is_malpractice = True
        anomaly_type = "gaze_deviation"
        message = "Candidate gaze remained off-screen beyond allowed tolerance"
        severity_val = "HIGH"
    elif head_event_active:
        is_malpractice = True
        anomaly_type = "head_pose_deviation"
        message = "Candidate head orientation turned away from the assessment screen"
        severity_val = "MEDIUM"

    diag_payload: dict[str, Any] | None = None
    if settings.env != "production":
        diag_payload = {
            "baseline_gaze": {"yaw": round(b_gaze_yaw, 2), "pitch": round(b_gaze_pitch, 2)},
            "baseline_head_pose": {"yaw": round(b_head_yaw, 2), "pitch": round(b_head_pitch, 2)},
            "raw_iris": {"yaw": round(float(getattr(gaze_res, "iris_yaw", 0.0)), 2), "pitch": round(float(getattr(gaze_res, "iris_pitch", 0.0)), 2)},
            "eye_ratios": {
                "left": getattr(gaze_res, "left_eye_ratio", (0.5, 0.5)),
                "right": getattr(gaze_res, "right_eye_ratio", (0.5, 0.5)),
            },
            "raw_gaze": {"yaw": gaze_res.yaw, "pitch": gaze_res.pitch},
            "relative_gaze": {"yaw": round(rel_gaze_yaw, 2), "pitch": round(rel_gaze_pitch, 2)},
            "smoothed_gaze": {"yaw": round(s_gaze_yaw, 2), "pitch": round(s_gaze_pitch, 2)},
            "raw_head_pose": {"yaw": hp_res.yaw, "pitch": hp_res.pitch, "roll": hp_res.roll},
            "relative_head_pose": {"yaw": round(s_head_yaw, 2), "pitch": round(s_head_pitch, 2)},
            "gaze_direction": gaze_dir_enum.value,
            "thresholds": {"yaw": yaw_tol, "pitch_up": up_tol, "pitch_down": down_tol},
            "landmark_confidence": round(float(hp_res.confidence), 3),
            "avg_ear": lm_res.avg_ear,
            "is_blinking": lm_res.is_blinking,
            "gaze_reliable": gaze_reliable,
            "gaze_out_of_bounds_instant": gaze_out_of_bounds,
            "temporal_gaze_duration_sec": round(gaze_event_dur, 2),
            "anomaly_state": anomaly_type or "NORMAL",
            "strike_eligible": is_malpractice,
            "strike_reason": message or "Within calibrated screen-viewing bounds",
        }
        with session.lock:
            session.latest_gaze_diagnostics = diag_payload

    expose_diagnostics = settings.env != "production" and (settings.gaze_diagnostics or include_diagnostics)

    return RealtimeFrameResponse(
        session_id=session.session_id,
        frame_index=frame_index,
        timestamp_ms=timestamp_ms,
        face_detected=obs.face_detected,
        face_count=obs.face_count,
        is_looking_away=bool(gaze_event_active),
        head_pose_deviated=bool(head_event_active),
        gaze_reliable=gaze_reliable,
        gaze_direction=gaze_dir_enum.value,
        phone_detected=phone_detected,
        laptop_detected=laptop_detected,
        secondary_person_detected=secondary_person,
        active_events=[e.event_type.value for e in active_vision_events],
        instantaneous_suspicion_score=evaluation.score,
        severity=severity_val,
        is_malpractice_flagged=is_malpractice,
        anomaly_type=anomaly_type,
        message=message,
        examinee_verified=examinee_verified,
        diagnostics=diag_payload if expose_diagnostics else None,
        latency_ms=round(total_latency_ms, 2),
    )

