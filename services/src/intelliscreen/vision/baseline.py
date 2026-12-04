"""Baseline Identity Image Validation for Candidate Check-In.

Verifies that a candidate's check-in photo contains exactly one unobstructed,
well-lit, front-facing, in-focus face with dense facial landmarks suitable
for initializing the session identity baseline.
"""

import base64
from dataclasses import dataclass, field
import math
import time
from typing import Any

import cv2
import numpy as np

from intelliscreen.core.exceptions import FramePreprocessingError
from intelliscreen.vision.landmarks import (
    LEFT_EYE_INDICES,
    MOUTH_INDICES,
    NOSE_BRIDGE_INDICES,
    RIGHT_EYE_INDICES,
)
from intelliscreen.vision.pipeline import VisionPipeline, VisionPipelineResult
from intelliscreen.vision.preprocessor import PreprocessedFrame


@dataclass
class BaselineValidationResult:
    """Structured result of baseline photo suitability validation."""

    valid: bool
    code: str
    message: str
    face_count: int = 0
    checks: dict[str, bool] = field(default_factory=dict)
    metrics: dict[str, Any] = field(default_factory=dict)
    reference_geometry: dict[str, Any] = field(default_factory=dict)
    latency_ms: float = 0.0


def _roi_texture_metrics(gray: np.ndarray, pts: np.ndarray, pad: int = 10) -> tuple[float, float]:
    """Return (std_dev, laplacian_variance) inside the bounding patch around landmark points."""
    h, w = gray.shape[:2]
    xs = pts[:, 0]
    ys = pts[:, 1]
    x1 = max(0, int(np.floor(xs.min())) - pad)
    x2 = min(w, int(np.ceil(xs.max())) + pad)
    y1 = max(0, int(np.floor(ys.min())) - pad)
    y2 = min(h, int(np.ceil(ys.max())) + pad)
    if x2 - x1 < 4 or y2 - y1 < 4:
        return 0.0, 0.0
    patch = gray[y1:y2, x1:x2]
    lap_var = float(cv2.Laplacian(patch, cv2.CV_64F).var())
    return float(patch.std()), lap_var


def _decode_base64_image(image_base64: str) -> bytes:
    """Decode raw base64 or data-URI image payload."""
    payload = (image_base64 or "").strip()
    if not payload:
        raise FramePreprocessingError("Empty image payload received.")
    if "," in payload:
        payload = payload.split(",", 1)[1]
    try:
        raw_bytes = base64.b64decode(payload, validate=True)
    except Exception:
        raw_bytes = base64.b64decode(payload)
    if not raw_bytes:
        raise FramePreprocessingError("Decoded image byte buffer is empty.")
    return raw_bytes


def extract_reference_geometry(
    pipeline_res: VisionPipelineResult,
) -> dict[str, Any]:
    """Compute non-biometric geometric baseline ratios from a validated frame."""
    face_res = pipeline_res.face_result
    lm_res = pipeline_res.landmark_result
    gaze_res = pipeline_res.gaze_result
    if not face_res.face_detected or face_res.primary_face is None:
        return {}

    box = face_res.primary_face.box
    geom: dict[str, Any] = {
        "aspect_ratio": float(box.width / (box.height + 1e-6)),
        "face_area": float(box.width * box.height),
    }
    if lm_res.landmarks_detected and not lm_res.is_fallback and len(lm_res.landmark_points_2d) >= 474:
        pts = lm_res.landmark_points_2d
        left_iris = pts[473]
        right_iris = pts[468]
        eye_dist = float(np.linalg.norm(left_iris - right_iris))
        nose_tip = pts[1]
        chin = pts[152]
        nose_chin_dist = float(abs(chin[1] - nose_tip[1]))
        geom["eye_dist_ratio"] = eye_dist / float(box.width + 1e-6)
        geom["nose_chin_ratio"] = nose_chin_dist / float(box.height + 1e-6)
    if gaze_res.gaze_detected and getattr(gaze_res, "is_reliable", True):
        geom["gaze_resting"] = (float(gaze_res.yaw), float(gaze_res.pitch))
    if pipeline_res.head_pose_result.pose_detected and pipeline_res.head_pose_result.confidence >= 0.35:
        geom["head_pose_resting"] = (
            float(pipeline_res.head_pose_result.yaw),
            float(pipeline_res.head_pose_result.pitch),
        )
    return geom


@dataclass
class GazeCalibrationResult:
    """Result of multi-frame screen-viewing gaze calibration."""

    calibrated: bool
    samples_used: int
    baseline_gaze_yaw: float = 0.0
    baseline_gaze_pitch: float = 0.0
    baseline_head_yaw: float = 0.0
    baseline_head_pitch: float = 0.0
    yaw_tolerance: float = 22.0
    pitch_up_tolerance: float = 18.0
    pitch_down_tolerance: float = 22.0
    message: str = ""


def calibrate_screen_gaze(
    frames_b64: list[str],
    vision_pipeline: VisionPipeline,
    vision_lock: Any | None = None,
) -> GazeCalibrationResult:
    """Compute personalized screen-viewing baseline and tolerances from calibration frames."""
    from intelliscreen.config.settings import get_settings

    settings = get_settings()
    gaze_yaws: list[float] = []
    gaze_pitches: list[float] = []
    head_yaws: list[float] = []
    head_pitches: list[float] = []

    for idx, b64 in enumerate(frames_b64[:8]):
        try:
            raw_bytes = _decode_base64_image(b64)
            prep = vision_pipeline.preprocessor.process_bytes(
                raw_bytes=raw_bytes, frame_index=idx, timestamp_ms=float(idx * 250)
            )
            if vision_lock is not None:
                with vision_lock:
                    res = vision_pipeline.process_frame(
                        prep.bgr_image, frame_index=idx, timestamp_ms=float(idx * 250), is_rgb=False
                    )
            else:
                res = vision_pipeline.process_frame(
                    prep.bgr_image, frame_index=idx, timestamp_ms=float(idx * 250), is_rgb=False
                )
        except Exception:
            continue

        if (
            res.face_result.face_count == 1
            and not res.landmark_result.is_fallback
            and not res.landmark_result.is_blinking
            and res.head_pose_result.pose_detected
            and res.head_pose_result.confidence >= 0.35
            and res.gaze_result.gaze_detected
            and getattr(res.gaze_result, "is_reliable", True)
        ):
            gaze_yaws.append(float(res.gaze_result.yaw))
            gaze_pitches.append(float(res.gaze_result.pitch))
            head_yaws.append(float(res.head_pose_result.yaw))
            head_pitches.append(float(res.head_pose_result.pitch))

    if not gaze_yaws:
        return GazeCalibrationResult(
            calibrated=False,
            samples_used=0,
            yaw_tolerance=settings.gaze_yaw_threshold,
            pitch_up_tolerance=settings.gaze_pitch_up_threshold,
            pitch_down_tolerance=settings.gaze_pitch_down_threshold,
            message="No reliable eye/pose landmarks extracted from calibration frames.",
        )

    med_gaze_yaw = float(np.median(gaze_yaws))
    med_gaze_pitch = float(np.median(gaze_pitches))
    med_head_yaw = float(np.median(head_yaws))
    med_head_pitch = float(np.median(head_pitches))

    rel_yaws = [abs(y - med_gaze_yaw) for y in gaze_yaws]
    rel_ups = [max(0.0, p - med_gaze_pitch) for p in gaze_pitches]
    rel_downs = [max(0.0, med_gaze_pitch - p) for p in gaze_pitches]

    yaw_tol = max(settings.gaze_yaw_threshold, min(28.0, max(rel_yaws) + 6.0))
    pitch_up_tol = max(settings.gaze_pitch_up_threshold, min(22.0, max(rel_ups) + 5.0))
    pitch_down_tol = max(settings.gaze_pitch_down_threshold, min(26.0, max(rel_downs) + 6.0))

    return GazeCalibrationResult(
        calibrated=True,
        samples_used=len(gaze_yaws),
        baseline_gaze_yaw=round(med_gaze_yaw, 2),
        baseline_gaze_pitch=round(med_gaze_pitch, 2),
        baseline_head_yaw=round(med_head_yaw, 2),
        baseline_head_pitch=round(med_head_pitch, 2),
        yaw_tolerance=round(yaw_tol, 2),
        pitch_up_tolerance=round(pitch_up_tol, 2),
        pitch_down_tolerance=round(pitch_down_tol, 2),
        message="Screen-viewing gaze baseline calibrated.",
    )


def validate_baseline_bytes(
    raw_bytes: bytes,
    vision_pipeline: VisionPipeline,
    vision_lock: Any | None = None,
) -> BaselineValidationResult:
    """Validate raw JPEG/PNG image bytes as a baseline check-in reference photo."""
    t0 = time.perf_counter()
    checks: dict[str, bool] = {
        "image_decoded": False,
        "lighting_ok": False,
        "sharpness_ok": False,
        "single_face": False,
        "framing_ok": False,
        "landmarks_ok": False,
        "unoccluded_ok": False,
        "orientation_ok": False,
        "reference_initialized": False,
    }

    try:
        prep: PreprocessedFrame = vision_pipeline.preprocessor.process_bytes(
            raw_bytes=raw_bytes,
            frame_index=0,
            timestamp_ms=0.0,
        )
    except FramePreprocessingError:
        return BaselineValidationResult(
            valid=False,
            code="INVALID_IMAGE",
            message="Unable to read camera frame. Please retry.",
            checks=checks,
            latency_ms=round((time.perf_counter() - t0) * 1000, 2),
        )

    checks["image_decoded"] = True
    q = prep.quality
    proc_h, proc_w = prep.processed_shape[:2]

    metrics: dict[str, Any] = {
        "brightness": q.brightness,
        "contrast": q.contrast,
        "blur_score": q.blur_score,
    }

    # 1. Lighting & Exposure Check
    if q.is_low_light or q.brightness > 242.0 or q.contrast < 12.0:
        return BaselineValidationResult(
            valid=False,
            code="POOR_LIGHTING",
            message="Lighting is too poor. Please move to a brighter, evenly lit area.",
            checks=checks,
            metrics=metrics,
            latency_ms=round((time.perf_counter() - t0) * 1000, 2),
        )
    checks["lighting_ok"] = True

    # 2. Run Perception Pipeline (thread-safe if shared across FastAPI workers)
    if vision_lock is not None:
        with vision_lock:
            res = vision_pipeline.process_frame(
                prep.bgr_image,
                frame_index=0,
                timestamp_ms=0.0,
                is_rgb=False,
                force_object_inference=False,
            )
    else:
        res = vision_pipeline.process_frame(
            prep.bgr_image,
            frame_index=0,
            timestamp_ms=0.0,
            is_rgb=False,
            force_object_inference=False,
        )

    face_res = res.face_result
    metrics["face_count"] = face_res.face_count

    # 3. Single Face Presence Check
    if face_res.face_count == 0 or face_res.primary_face is None:
        return BaselineValidationResult(
            valid=False,
            code="NO_FACE",
            message="No face detected. Position your face clearly within the frame.",
            face_count=0,
            checks=checks,
            metrics=metrics,
            latency_ms=round((time.perf_counter() - t0) * 1000, 2),
        )

    if face_res.face_count > 1:
        return BaselineValidationResult(
            valid=False,
            code="MULTIPLE_FACES",
            message="Multiple faces detected. Ensure only you are visible in the frame.",
            face_count=face_res.face_count,
            checks=checks,
            metrics=metrics,
            latency_ms=round((time.perf_counter() - t0) * 1000, 2),
        )

    primary = face_res.primary_face
    box = primary.box
    metrics["face_confidence"] = round(float(primary.confidence), 3)
    checks["single_face"] = True

    # 4. Framing, Bounding Box Size & Centering Check
    width_ratio = box.width / float(proc_w)
    height_ratio = box.height / float(proc_h)
    area_ratio = (box.width * box.height) / float(proc_w * proc_h)
    cx, cy = box.center
    center_dx = abs(cx / float(proc_w) - 0.5)
    center_dy = abs(cy / float(proc_h) - 0.5)

    metrics["face_area_ratio"] = round(area_ratio, 4)
    metrics["face_width_ratio"] = round(width_ratio, 3)

    if width_ratio < 0.14 or area_ratio < 0.035:
        return BaselineValidationResult(
            valid=False,
            code="FACE_TOO_SMALL",
            message="Position your face closer and within the frame.",
            face_count=1,
            checks=checks,
            metrics=metrics,
            latency_ms=round((time.perf_counter() - t0) * 1000, 2),
        )

    if width_ratio > 0.85 or height_ratio > 0.90:
        return BaselineValidationResult(
            valid=False,
            code="FACE_TOO_CLOSE",
            message="Move slightly back so your full face fits within the frame.",
            face_count=1,
            checks=checks,
            metrics=metrics,
            latency_ms=round((time.perf_counter() - t0) * 1000, 2),
        )

    margin = 6.0
    if (
        box.xmin < margin
        or box.ymin < margin
        or box.xmax > proc_w - margin
        or box.ymax > proc_h - margin
        or center_dx > 0.32
        or center_dy > 0.32
    ):
        return BaselineValidationResult(
            valid=False,
            code="OUT_OF_FRAME",
            message="Position your face within the frame.",
            face_count=1,
            checks=checks,
            metrics=metrics,
            latency_ms=round((time.perf_counter() - t0) * 1000, 2),
        )
    checks["framing_ok"] = True

    # 5. Face ROI Sharpness Check
    fx1 = max(0, int(box.xmin))
    fy1 = max(0, int(box.ymin))
    fx2 = min(proc_w, int(box.xmax))
    fy2 = min(proc_h, int(box.ymax))
    face_gray = prep.gray_image[fy1:fy2, fx1:fx2]
    face_std = float(face_gray.std()) if face_gray.size > 0 else 0.0
    face_lap = float(cv2.Laplacian(face_gray, cv2.CV_64F).var()) if face_gray.size > 0 else 0.0
    metrics["face_laplacian"] = round(face_lap, 2)
    metrics["face_std"] = round(face_std, 2)

    if face_lap < 20.0 or (q.blur_score < 12.0 and face_lap < 35.0):
        return BaselineValidationResult(
            valid=False,
            code="BLURRY_IMAGE",
            message="Image is too blurry. Hold still and ensure your camera is in focus.",
            face_count=1,
            checks=checks,
            metrics=metrics,
            latency_ms=round((time.perf_counter() - t0) * 1000, 2),
        )
    checks["sharpness_ok"] = True

    # 6. Dense Landmark Extraction (MediaPipe 478 mesh required; synthetic fallback rejected)
    lm_res = res.landmark_result
    if (
        not lm_res.landmarks_detected
        or lm_res.is_fallback
        or lm_res.is_missing
        or len(lm_res.landmark_points_2d) < 474
    ):
        return BaselineValidationResult(
            valid=False,
            code="OCCLUDED",
            message="Face not clearly visible. Please remove any obstructions covering your face.",
            face_count=1,
            checks=checks,
            metrics=metrics,
            latency_ms=round((time.perf_counter() - t0) * 1000, 2),
        )

    pts = lm_res.landmark_points_2d
    key_indices = [1, 152, 33, 133, 263, 362, 61, 291, 468, 473]
    for idx in key_indices:
        kx, ky = float(pts[idx][0]), float(pts[idx][1])
        if not (math.isfinite(kx) and math.isfinite(ky)):
            return BaselineValidationResult(
                valid=False,
                code="OCCLUDED",
                message="Face not clearly visible. Please remove any obstructions covering your face.",
                face_count=1,
                checks=checks,
                metrics=metrics,
                latency_ms=round((time.perf_counter() - t0) * 1000, 2),
            )
        if kx < 2.0 or ky < 2.0 or kx > proc_w - 2.0 or ky > proc_h - 2.0:
            return BaselineValidationResult(
                valid=False,
                code="OUT_OF_FRAME",
                message="Position your face within the frame.",
                face_count=1,
                checks=checks,
                metrics=metrics,
                latency_ms=round((time.perf_counter() - t0) * 1000, 2),
            )
    checks["landmarks_ok"] = True

    # 7. Occlusion & Visibility Checks (detector confidence + anatomical ROI detail + EAR)
    left_eye_std, left_eye_lap = _roi_texture_metrics(prep.gray_image, pts[LEFT_EYE_INDICES], pad=10)
    right_eye_std, right_eye_lap = _roi_texture_metrics(prep.gray_image, pts[RIGHT_EYE_INDICES], pad=10)
    mouth_std, mouth_lap = _roi_texture_metrics(prep.gray_image, pts[MOUTH_INDICES], pad=10)
    nose_std, nose_lap = _roi_texture_metrics(prep.gray_image, pts[NOSE_BRIDGE_INDICES], pad=8)

    metrics["left_ear"] = lm_res.left_ear
    metrics["right_ear"] = lm_res.right_ear
    metrics["mouth_laplacian"] = round(mouth_lap, 2)
    metrics["nose_laplacian"] = round(nose_lap, 2)

    low_detector_confidence = primary.confidence < 0.72
    eyes_covered_or_closed = (
        lm_res.left_ear < 0.14
        or lm_res.right_ear < 0.14
        or left_eye_std < 10.0
        or right_eye_std < 10.0
        or left_eye_lap < 15.0
        or right_eye_lap < 15.0
    )
    lower_face_occluded = (
        mouth_std < 7.0
        or mouth_lap < 10.0
        or nose_std < 7.0
        or nose_lap < 10.0
        or face_std < 14.0
    )

    if low_detector_confidence or eyes_covered_or_closed or lower_face_occluded:
        return BaselineValidationResult(
            valid=False,
            code="OCCLUDED",
            message="Please remove any obstructions covering your face.",
            face_count=1,
            checks=checks,
            metrics=metrics,
            latency_ms=round((time.perf_counter() - t0) * 1000, 2),
        )
    checks["unoccluded_ok"] = True

    # 8. Head Orientation Check (front-facing baseline alignment)
    hp = res.head_pose_result
    metrics["yaw"] = hp.yaw
    metrics["pitch"] = hp.pitch
    metrics["roll"] = hp.roll

    if (
        not hp.pose_detected
        or abs(hp.yaw) > 28.0
        or abs(hp.pitch) > 25.0
        or abs(hp.roll) > 20.0
        or hp.confidence < 0.30
    ):
        return BaselineValidationResult(
            valid=False,
            code="BAD_ORIENTATION",
            message="Look directly at the camera with your face level.",
            face_count=1,
            checks=checks,
            metrics=metrics,
            latency_ms=round((time.perf_counter() - t0) * 1000, 2),
        )
    checks["orientation_ok"] = True

    # 9. Identity Reference Representation Initialization Check
    geom = extract_reference_geometry(res)
    eye_dist_ratio = geom.get("eye_dist_ratio", 0.0)
    nose_chin_ratio = geom.get("nose_chin_ratio", 0.0)
    face_area = geom.get("face_area", 0.0)

    if (
        not geom
        or eye_dist_ratio < 0.08
        or nose_chin_ratio < 0.08
        or face_area <= 0.0
        or not all(math.isfinite(v) for k, v in geom.items() if isinstance(v, (int, float)))
    ):
        return BaselineValidationResult(
            valid=False,
            code="REFERENCE_INIT_FAILED",
            message="Unable to initialize facial reference geometry. Center your face and try again.",
            face_count=1,
            checks=checks,
            metrics=metrics,
            latency_ms=round((time.perf_counter() - t0) * 1000, 2),
        )
    checks["reference_initialized"] = True

    return BaselineValidationResult(
        valid=True,
        code="VALID",
        message="Face detected clearly. Hold steady for capture.",
        face_count=1,
        checks=checks,
        metrics=metrics,
        reference_geometry=geom,
        latency_ms=round((time.perf_counter() - t0) * 1000, 2),
    )


def validate_baseline_base64(
    image_base64: str,
    vision_pipeline: VisionPipeline,
    vision_lock: Any | None = None,
) -> BaselineValidationResult:
    """Decode base64 image string and validate baseline check-in suitability."""
    t0 = time.perf_counter()
    try:
        raw_bytes = _decode_base64_image(image_base64)
    except Exception:
        return BaselineValidationResult(
            valid=False,
            code="INVALID_IMAGE",
            message="Unable to decode image frame. Please try again.",
            latency_ms=round((time.perf_counter() - t0) * 1000, 2),
        )

    return validate_baseline_bytes(
        raw_bytes=raw_bytes,
        vision_pipeline=vision_pipeline,
        vision_lock=vision_lock,
    )
