"""Comprehensive regression tests for calibrated gaze tracking, explicit event mapping,
and non-spamming temporal proctoring behavior across 12 physical webcam scenarios.
"""

import base64
import os
from types import SimpleNamespace
from unittest.mock import patch

import cv2
import numpy as np
from fastapi.testclient import TestClient

from intelliscreen.api.app import app
from intelliscreen.api.schemas import GazeCalibrationParams
from intelliscreen.api.session_manager import SessionManager

session_manager = SessionManager.get_instance()
from intelliscreen.core.schemas import (
    BoundingBox,
    FrameObservation,
    GazeDirection,
    GazeVector,
    HeadPoseAngles,
)
from intelliscreen.vision.gaze import GazeEstimator, GazeResult
from intelliscreen.vision.head_pose import HeadPoseResult
from intelliscreen.vision.landmarks import FacialLandmarkResult

client = TestClient(app)

FIXTURES_DIR = os.path.join(os.path.dirname(os.path.dirname(__file__)), "fixtures")
SAMPLE_FACE_PATH = os.path.join(FIXTURES_DIR, "sample_face.jpg")


def _encode_sample_jpeg(width: int = 320, height: int = 240) -> str:
    img = cv2.imread(SAMPLE_FACE_PATH)
    if img is None:
        img = np.full((height, width, 3), 180, dtype=np.uint8)
    ok, buf = cv2.imencode(".jpg", img)
    assert ok
    return "data:image/jpeg;base64," + base64.b64encode(buf.tobytes()).decode("utf-8")


def _encode_lit_jpeg() -> str:
    img = np.full((240, 320, 3), 160, dtype=np.uint8)
    ok, buf = cv2.imencode(".jpg", img)
    assert ok
    return "data:image/jpeg;base64," + base64.b64encode(buf.tobytes()).decode("utf-8")


def _encode_blank_jpeg() -> str:
    img = np.zeros((240, 320, 3), dtype=np.uint8)
    ok, buf = cv2.imencode(".jpg", img)
    assert ok
    return "data:image/jpeg;base64," + base64.b64encode(buf.tobytes()).decode("utf-8")


def _make_fake_pipeline_result(
    timestamp_ms: float,
    gaze_yaw: float = 0.0,
    gaze_pitch: float = 0.0,
    head_yaw: float = 0.0,
    head_pitch: float = 0.0,
    gaze_reliable: bool = True,
    is_blinking: bool = False,
    is_fallback: bool = False,
    avg_ear: float = 0.28,
    pose_confidence: float = 0.88,
    face_detected: bool = True,
    face_count: int = 1,
    phone_detected: bool = False,
    secondary_person: bool = False,
    eye_dist_ratio: float = 0.32,
    box_ratio: float = 0.85,
):
    """Build a synthetic VisionPipelineResult matching _execute_proctoring_pipeline contracts."""
    pts = np.zeros((478, 2), dtype=np.float32)
    face_width = 160.0
    face_height = face_width / box_ratio
    pts[468] = [280.0, 220.0]
    pts[473] = [280.0 + face_width * eye_dist_ratio, 220.0]

    obs = FrameObservation(
        frame_index=int(timestamp_ms / 500),
        timestamp_ms=float(timestamp_ms),
        face_detected=face_detected,
        face_count=face_count if face_detected else 0,
        primary_face_box=BoundingBox(
            xmin=240.0,
            ymin=150.0,
            xmax=240.0 + face_width,
            ymax=150.0 + face_height,
        )
        if face_detected
        else None,
        gaze=GazeVector(
            yaw=gaze_yaw,
            pitch=gaze_pitch,
            direction=GazeDirection.CENTER,
            confidence=0.9 if gaze_reliable else 0.25,
        )
        if face_detected
        else None,
        head_pose=HeadPoseAngles(
            yaw=head_yaw,
            pitch=head_pitch,
            roll=0.0,
            confidence=pose_confidence,
        )
        if face_detected
        else None,
    )

    lm_res = SimpleNamespace(
        landmarks_detected=face_detected,
        is_fallback=is_fallback,
        is_blinking=is_blinking,
        avg_ear=avg_ear,
        landmark_points_2d=pts,
    )
    hp_res = SimpleNamespace(
        pose_detected=face_detected,
        confidence=pose_confidence,
        yaw=head_yaw,
        pitch=head_pitch,
        roll=0.0,
    )
    gaze_res = SimpleNamespace(
        gaze_detected=face_detected,
        yaw=gaze_yaw,
        pitch=gaze_pitch,
        direction=GazeDirection.CENTER,
        confidence=0.9 if gaze_reliable else 0.2,
        is_reliable=gaze_reliable,
        latency_ms=1.0,
    )
    obj_res = SimpleNamespace(
        phone_detected=phone_detected,
        laptop_detected=False,
        secondary_person_detected=secondary_person,
    )
    return SimpleNamespace(
        observation=obs,
        gaze_result=gaze_res,
        landmark_result=lm_res,
        head_pose_result=hp_res,
        object_result=obj_res,
        total_latency_ms=5.0,
    )


def _start_calibrated_session(
    session_id: str,
    baseline_gaze_yaw: float = -12.0,
    baseline_gaze_pitch: float = -18.5,
    baseline_head_yaw: float = -10.0,
    baseline_head_pitch: float = -18.0,
):
    resp = client.post(
        "/api/v1/sessions/start",
        json={
            "session_id": session_id,
            "candidate_id": f"cand_{session_id}",
            "test_id": "gaze_regression",
            "gaze_calibration": {
                "baseline_gaze_yaw": baseline_gaze_yaw,
                "baseline_gaze_pitch": baseline_gaze_pitch,
                "baseline_head_yaw": baseline_head_yaw,
                "baseline_head_pitch": baseline_head_pitch,
                "yaw_tolerance": 16.0,
                "pitch_up_tolerance": 14.0,
                "pitch_down_tolerance": 14.0,
            },
        },
    )
    assert resp.status_code == 201
    return session_id


def _post_b64_frame(session_id: str, img_b64: str, idx: int, ts_ms: float, diag: bool = False):
    return client.post(
        f"/api/v1/sessions/{session_id}/frame-base64",
        json={
            "image_base64": img_b64,
            "frame_index": idx,
            "timestamp_ms": ts_ms,
            "include_diagnostics": diag,
        },
    )


def test_gaze_scenarios_1_to_9_with_calibrated_baseline():
    """Verify Scenarios 1-9 covering normal viewing, screen corners, laptop offset,
    blinks, brief glances, head movements, sustained deviations, recovery, and poor landmarks.
    """
    blank_b64 = _encode_lit_jpeg()

    # Scenario 1 & 3: Natural screen center + laptop downward resting posture (-18.5° pitch, -12° yaw)
    sid = _start_calibrated_session("gaze-sc1-3")
    for idx in range(10):
        fake = _make_fake_pipeline_result(
            timestamp_ms=idx * 500,
            gaze_yaw=-12.0,
            gaze_pitch=-18.5,
            head_yaw=-10.0,
            head_pitch=-18.0,
        )
        with patch.object(session_manager.vision_pipeline, "process_frame", return_value=fake):
            res = _post_b64_frame(sid, blank_b64, idx, idx * 500, diag=True).json()
        assert res["is_looking_away"] is False
        assert res["is_malpractice_flagged"] is False
        assert res["anomaly_type"] is None
        assert res["diagnostics"]["anomaly_state"] == "NORMAL"

    # Scenario 2: Reading top/bottom/left/right/corners within calibrated tolerance (±16° yaw, +14°/-14° pitch)
    corner_offsets = [
        (10.0, 9.0),     # top-right
        (-11.0, 8.0),    # top-left
        (12.0, -12.0),   # bottom-right
        (-12.0, -13.0),  # bottom-left
        (0.0, 10.0),     # top center
    ]
    for step_idx, (dy, dp) in enumerate(corner_offsets, start=10):
        fake = _make_fake_pipeline_result(
            timestamp_ms=step_idx * 500,
            gaze_yaw=-12.0 + dy,
            gaze_pitch=-18.5 + dp,
            head_yaw=-10.0 + dy * 0.5,
            head_pitch=-18.0 + dp * 0.4,
        )
        with patch.object(session_manager.vision_pipeline, "process_frame", return_value=fake):
            res = _post_b64_frame(sid, blank_b64, step_idx, step_idx * 500).json()
        assert res["is_looking_away"] is False
        assert res["is_malpractice_flagged"] is False

    # Scenario 4: Brief natural eye glance away (< 1.5s -> 2 frames = 1.0s) then return -> NO strike
    for step_idx, dy in [(20, 35.0), (21, 35.0), (22, 0.0), (23, 0.0)]:
        fake = _make_fake_pipeline_result(
            timestamp_ms=step_idx * 500,
            gaze_yaw=-12.0 + dy,
            gaze_pitch=-18.5,
            head_yaw=-10.0,
            head_pitch=-18.0,
        )
        with patch.object(session_manager.vision_pipeline, "process_frame", return_value=fake):
            res = _post_b64_frame(sid, blank_b64, step_idx, step_idx * 500).json()
        assert res["is_looking_away"] is False
        assert res["is_malpractice_flagged"] is False

    # Scenario 5: Blinking for multiple seconds MUST NOT trigger vertical gaze deviation
    for step_idx in range(30, 38):
        fake = _make_fake_pipeline_result(
            timestamp_ms=step_idx * 500,
            gaze_yaw=-12.0,
            gaze_pitch=-48.0,  # bogus pitch during eyelid closure
            gaze_reliable=False,
            is_blinking=True,
            avg_ear=0.11,
        )
        with patch.object(session_manager.vision_pipeline, "process_frame", return_value=fake):
            res = _post_b64_frame(sid, blank_b64, step_idx, step_idx * 500).json()
        assert res["gaze_reliable"] is False
        assert res["is_looking_away"] is False
        assert res["is_malpractice_flagged"] is False

    # Scenario 6: Small natural head movementcompensated smoothly -> NO false positive
    for step_idx in range(40, 46):
        fake = _make_fake_pipeline_result(
            timestamp_ms=step_idx * 500,
            gaze_yaw=-12.0 + 8.0,
            gaze_pitch=-18.5 - 6.0,
            head_yaw=-10.0 + 12.0,
            head_pitch=-18.0 - 8.0,
        )
        with patch.object(session_manager.vision_pipeline, "process_frame", return_value=fake):
            res = _post_b64_frame(sid, blank_b64, step_idx, step_idx * 500).json()
        assert res["is_malpractice_flagged"] is False

    # Scenario 9: Poor landmark reliability / fallback rejected for gaze strikes
    for step_idx in range(50, 58):
        fake = _make_fake_pipeline_result(
            timestamp_ms=step_idx * 500,
            gaze_yaw=42.0,
            gaze_pitch=-38.0,
            gaze_reliable=False,
            is_fallback=True,
            pose_confidence=0.15,
        )
        with patch.object(session_manager.vision_pipeline, "process_frame", return_value=fake):
            res = _post_b64_frame(sid, blank_b64, step_idx, step_idx * 500).json()
        assert res["gaze_reliable"] is False
        assert res["is_malpractice_flagged"] is False

    # Scenario 7 & 12: Sustained off-screen gaze deviation (>= 1.5s) IS caught as gaze_deviation!
    last_res = None
    for idx_offset in range(7):
        step_idx = 60 + idx_offset
        fake = _make_fake_pipeline_result(
            timestamp_ms=step_idx * 500,
            gaze_yaw=-12.0 + 36.0,  # +36° relative yaw off-screen
            gaze_pitch=-18.5,
            head_yaw=-10.0 + 15.0,
            head_pitch=-18.0,
        )
        with patch.object(session_manager.vision_pipeline, "process_frame", return_value=fake):
            last_res = _post_b64_frame(sid, blank_b64, step_idx, step_idx * 500).json()
    assert last_res["is_looking_away"] is True
    assert last_res["is_malpractice_flagged"] is True
    assert last_res["anomaly_type"] == "gaze_deviation"

    # Scenario 8: Candidate returns to normal viewing -> clears active gaze deviation after EMA decay + debounce (no stale strikes)
    recovery_res = None
    for idx_offset in range(4):
        step_idx = 67 + idx_offset
        fake = _make_fake_pipeline_result(
            timestamp_ms=step_idx * 500,
            gaze_yaw=-12.0,
            gaze_pitch=-18.5,
            head_yaw=-10.0,
            head_pitch=-18.0,
        )
        with patch.object(session_manager.vision_pipeline, "process_frame", return_value=fake):
            recovery_res = _post_b64_frame(sid, blank_b64, step_idx, step_idx * 500).json()
    assert recovery_res["is_looking_away"] is False
    assert recovery_res["is_malpractice_flagged"] is False
    assert recovery_res["anomaly_type"] is None


def test_gaze_estimator_blink_clamping_unit():
    """Verify GazeEstimator clamps vertical iris ratio when blinking / low EAR and sets is_reliable=False."""
    estimator = GazeEstimator(yaw_threshold=22.0, pitch_threshold=22.0)
    pts = np.zeros((478, 2), dtype=np.float32)
    # Build minimal valid eye landmarks (horizontal span 30px, vertical span ~1.5px -> slit/blink)
    pts[33] = [100, 100]
    pts[133] = [130, 100]
    pts[159] = [115, 99.2]
    pts[145] = [115, 100.7]
    pts[362] = [200, 100]
    pts[263] = [230, 100]
    pts[386] = [215, 99.2]
    pts[374] = [215, 100.7]
    pts[468] = [115, 102]
    pts[473] = [215, 102]

    lm = SimpleNamespace(
        landmarks_detected=True,
        is_missing=False,
        landmark_points_2d=pts,
        is_blinking=True,
        avg_ear=0.12,
        is_fallback=False,
    )
    hp = SimpleNamespace(pose_detected=True, yaw=0.0, pitch=-18.0, roll=0.0, confidence=0.85)
    res = estimator.estimate(None, lm, hp)
    assert res.is_reliable is False
    # Vertical iris clamping keeps gaze pitch near head pitch instead of injecting huge iris pitch error
    assert abs(res.pitch - (-18.0)) < 1.0


def test_gaze_calibration_scenarios_10_and_11_real_pipeline():
    """Scenario 10 (invalid calibration rejected gracefully) & Scenario 11 (multi-frame calibration)."""
    blank_b64 = _encode_blank_jpeg()
    bad_resp = client.post("/api/v1/baseline/calibrate-gaze", json={"frames": [blank_b64]})
    assert bad_resp.status_code == 200
    assert bad_resp.json()["calibrated"] is False

    sample_b64 = _encode_sample_jpeg()
    good_resp = client.post(
        "/api/v1/baseline/calibrate-gaze",
        json={"frames": [sample_b64, sample_b64, sample_b64]},
    )
    assert good_resp.status_code == 200
    cal = good_resp.json()
    assert cal["calibrated"] is True
    assert cal["samples_used"] >= 1
    assert cal["yaw_tolerance"] == 16.0
    assert cal["pitch_up_tolerance"] == 14.0
    assert cal["pitch_down_tolerance"] == 14.0


def test_explicit_event_mapping_and_no_sticky_other_spam():
    """Verify phone maps to prohibited_object (not OTHER) and clean subsequent frames do NOT emit
    48 phantom OTHER: Suspicious behavior detected flags from sticky 30s window scoring.
    """
    blank_b64 = _encode_blank_jpeg()
    sid = _start_calibrated_session("mapping-no-spam", 0.0, 0.0, 0.0, 0.0)

    # Frame 0-1: Phone detected -> explicit anomaly_type="prohibited_object"
    for idx in range(2):
        fake = _make_fake_pipeline_result(timestamp_ms=idx * 500, phone_detected=True)
        with patch.object(session_manager.vision_pipeline, "process_frame", return_value=fake):
            res = _post_b64_frame(sid, blank_b64, idx, idx * 500).json()
        assert res["is_malpractice_flagged"] is True
        assert res["anomaly_type"] == "prohibited_object"
        assert res["severity"] == "CRITICAL"

    # Next 25 clean frames within sticky 30s window: suspicion score stays > 0,
    # YET is_malpractice_flagged MUST be False (zero phantom OTHER spam!)
    for idx in range(2, 27):
        fake = _make_fake_pipeline_result(timestamp_ms=idx * 500, phone_detected=False)
        with patch.object(session_manager.vision_pipeline, "process_frame", return_value=fake):
            res = _post_b64_frame(sid, blank_b64, idx, idx * 500).json()
        assert res["is_malpractice_flagged"] is False
        assert res["anomaly_type"] is None

    # Identity mismatch -> identity_mismatch
    sess = session_manager.get_session(sid)
    sess.baseline_face_aspect_ratio = 0.85
    sess.baseline_eye_dist_ratio = 0.32
    sess.baseline_face_area = 160.0 * (160.0 / 0.85)
    mismatch_fake = _make_fake_pipeline_result(
        timestamp_ms=14000,
        eye_dist_ratio=0.55,  # >24% shift
        box_ratio=0.50,       # >22% shift
    )
    with patch.object(session_manager.vision_pipeline, "process_frame", return_value=mismatch_fake):
        m_res = _post_b64_frame(sid, blank_b64, 28, 14000).json()
    assert m_res["is_malpractice_flagged"] is True
    assert m_res["anomaly_type"] == "identity_mismatch"


def test_diagnostics_disabled_in_production_enabled_in_dev():
    """Verify dev gaze diagnostics work in development and are completely disabled/404 in production."""
    blank_b64 = _encode_blank_jpeg()
    sid = _start_calibrated_session("diag-env-gate", 0.0, 0.0, 0.0, 0.0)
    fake = _make_fake_pipeline_result(timestamp_ms=500)

    with patch.object(session_manager.vision_pipeline, "process_frame", return_value=fake):
        dev_res = _post_b64_frame(sid, blank_b64, 1, 500, diag=True).json()
    assert dev_res["diagnostics"] is not None
    dev_diag_ep = client.get(f"/api/v1/sessions/{sid}/gaze-diagnostics")
    assert dev_diag_ep.status_code == 200

    # Production mode: must strip diagnostics from frame response, skip internal storage, and return 404
    session_manager.get_session(sid).latest_gaze_diagnostics = None
    prod_settings = SimpleNamespace(
        env="production",
        ai_shared_secret="",
        gaze_yaw_threshold=16.0,
        gaze_pitch_up_threshold=14.0,
        gaze_pitch_down_threshold=14.0,
        head_yaw_threshold=26.0,
        head_pitch_threshold=22.0,
        gaze_diagnostics=True,
    )
    with patch("intelliscreen.api.routes.get_settings", return_value=prod_settings):
        with patch.object(session_manager.vision_pipeline, "process_frame", return_value=fake):
            prod_res = _post_b64_frame(sid, blank_b64, 2, 1000, diag=True).json()
        assert prod_res["diagnostics"] is None
        assert session_manager.get_session(sid).latest_gaze_diagnostics is None
        prod_diag_ep = client.get(f"/api/v1/sessions/{sid}/gaze-diagnostics")
        assert prod_diag_ep.status_code == 404
