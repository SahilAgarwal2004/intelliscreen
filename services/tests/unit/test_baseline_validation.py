"""Unit and API tests for baseline image validation and silent audio reset."""

import base64
import os

import cv2
from fastapi.testclient import TestClient
import numpy as np
import pytest

from intelliscreen.api.app import app
from intelliscreen.api.routes import manager

client = TestClient(app)

FIXTURE_PATH = os.path.join(
    os.path.dirname(os.path.dirname(__file__)),
    "fixtures",
    "sample_face.jpg",
)


def _encode_jpg_b64(bgr_img: np.ndarray, with_prefix: bool = False) -> str:
    ok, buf = cv2.imencode(".jpg", bgr_img)
    assert ok
    b64 = base64.b64encode(buf.tobytes()).decode("utf-8")
    return f"data:image/jpeg;base64,{b64}" if with_prefix else b64


def _load_sample_face() -> np.ndarray:
    img = cv2.imread(FIXTURE_PATH)
    assert img is not None
    return img


def test_baseline_valid_clear_face():
    img = _load_sample_face()
    resp = client.post(
        "/api/v1/baseline/validate",
        json={"image_base64": _encode_jpg_b64(img, with_prefix=True)},
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["valid"] is True
    assert data["code"] == "VALID"
    assert data["face_count"] == 1
    assert data["checks"]["single_face"] is True
    assert data["checks"]["landmarks_ok"] is True
    assert data["checks"]["unoccluded_ok"] is True
    assert data["checks"]["orientation_ok"] is True
    assert data["checks"]["reference_initialized"] is True


def test_baseline_rejects_corrupted_and_empty_images():
    for bad_payload in ["", "not-base64!!!", base64.b64encode(b"corruptbytes").decode()]:
        resp = client.post("/api/v1/baseline/validate", json={"image_base64": bad_payload})
        assert resp.status_code == 200
        assert resp.json()["valid"] is False
        assert resp.json()["code"] == "INVALID_IMAGE"


def test_baseline_rejects_blank_and_no_face_frame():
    blank = np.full((480, 640, 3), 128, dtype=np.uint8)
    resp = client.post("/api/v1/baseline/validate", json={"image_base64": _encode_jpg_b64(blank)})
    assert resp.status_code == 200
    data = resp.json()
    assert data["valid"] is False
    assert data["code"] in ("POOR_LIGHTING", "NO_FACE")


def test_baseline_rejects_poor_lighting_and_overexposure():
    img = _load_sample_face()
    dark = (img * 0.12).astype(np.uint8)
    resp_dark = client.post("/api/v1/baseline/validate", json={"image_base64": _encode_jpg_b64(dark)})
    assert resp_dark.status_code == 200
    assert resp_dark.json()["valid"] is False
    assert resp_dark.json()["code"] == "POOR_LIGHTING"

    overexposed = np.clip(img.astype(np.int32) + 215, 0, 255).astype(np.uint8)
    resp_bright = client.post("/api/v1/baseline/validate", json={"image_base64": _encode_jpg_b64(overexposed)})
    assert resp_bright.status_code == 200
    assert resp_bright.json()["valid"] is False


def test_baseline_rejects_extreme_blur():
    img = _load_sample_face()
    blurry = cv2.GaussianBlur(img, (45, 45), 18)
    resp = client.post("/api/v1/baseline/validate", json={"image_base64": _encode_jpg_b64(blurry)})
    assert resp.status_code == 200
    data = resp.json()
    assert data["valid"] is False
    assert data["code"] in ("BLURRY_IMAGE", "NO_FACE", "OCCLUDED")


def test_baseline_rejects_lower_and_upper_face_occlusion():
    img = _load_sample_face()
    h, w = img.shape[:2]

    # Lower face hand-colored occlusion (nose + mouth)
    occ_lower = img.copy()
    cv2.rectangle(occ_lower, (int(w * 0.35), int(h * 0.48)), (int(w * 0.78), int(h * 0.80)), (165, 185, 215), -1)
    resp_lower = client.post("/api/v1/baseline/validate", json={"image_base64": _encode_jpg_b64(occ_lower)})
    assert resp_lower.status_code == 200
    assert resp_lower.json()["valid"] is False
    assert resp_lower.json()["code"] in ("NO_FACE", "OCCLUDED")

    # Upper face occlusion (eyes)
    occ_eyes = img.copy()
    cv2.rectangle(occ_eyes, (int(w * 0.35), int(h * 0.30)), (int(w * 0.78), int(h * 0.56)), (165, 185, 215), -1)
    resp_eyes = client.post("/api/v1/baseline/validate", json={"image_base64": _encode_jpg_b64(occ_eyes)})
    assert resp_eyes.status_code == 200
    assert resp_eyes.json()["valid"] is False
    assert resp_eyes.json()["code"] in ("NO_FACE", "OCCLUDED")


def test_baseline_rejects_multiple_faces():
    img = _load_sample_face()
    resized = cv2.resize(img, (320, 480))
    duo = np.hstack([resized, resized])
    resp = client.post("/api/v1/baseline/validate", json={"image_base64": _encode_jpg_b64(duo)})
    assert resp.status_code == 200
    data = resp.json()
    assert data["valid"] is False
    assert data["code"] == "MULTIPLE_FACES"
    assert data["face_count"] >= 2


def test_baseline_rejects_too_small_and_out_of_frame():
    img = _load_sample_face()

    # Too small face centered on patterned well-lit room background
    rng = np.random.default_rng(123)
    canvas_small = rng.integers(90, 180, (480, 640, 3), dtype=np.uint8)
    tiny = cv2.resize(img, (80, 80))
    canvas_small[200:280, 280:360] = tiny
    resp_small = client.post("/api/v1/baseline/validate", json={"image_base64": _encode_jpg_b64(canvas_small)})
    assert resp_small.status_code == 200
    assert resp_small.json()["valid"] is False
    assert resp_small.json()["code"] in ("FACE_TOO_SMALL", "NO_FACE", "OCCLUDED")

    # Clipped / out of frame edge face
    canvas_edge = np.full((480, 640, 3), 160, dtype=np.uint8)
    big = cv2.resize(img, (300, 300))
    canvas_edge[90:390, 0:210] = big[:, 90:300]
    resp_edge = client.post("/api/v1/baseline/validate", json={"image_base64": _encode_jpg_b64(canvas_edge)})
    assert resp_edge.status_code == 200
    assert resp_edge.json()["valid"] is False


def test_start_session_rejects_invalid_baseline_and_prevents_orphan():
    img = _load_sample_face()
    blank = np.full((480, 640, 3), 120, dtype=np.uint8)

    sid_bad = "test_orphan_bad_baseline"
    resp_bad = client.post(
        "/api/v1/sessions/start",
        json={
            "session_id": sid_bad,
            "candidate_id": "cand_bad",
            "baseline_photo": _encode_jpg_b64(blank),
            "require_baseline": True,
        },
    )
    assert resp_bad.status_code == 422
    assert manager._sessions.get(sid_bad) is None

    sid_missing = "test_orphan_missing_baseline"
    resp_missing = client.post(
        "/api/v1/sessions/start",
        json={
            "session_id": sid_missing,
            "candidate_id": "cand_missing",
            "require_baseline": True,
        },
    )
    assert resp_missing.status_code == 422
    assert manager._sessions.get(sid_missing) is None

    # Valid->invalid retake validation check
    sid_ok = "test_valid_baseline_ok"
    resp_ok = client.post(
        "/api/v1/sessions/start",
        json={
            "session_id": sid_ok,
            "candidate_id": "cand_ok",
            "baseline_photo": _encode_jpg_b64(img),
            "require_baseline": True,
        },
    )
    assert resp_ok.status_code == 201
    assert manager._sessions.get(sid_ok) is not None
    assert manager._sessions[sid_ok].baseline_face_aspect_ratio is not None

    # Subsequent invalid retake photo fails validation
    resp_retake_bad = client.post("/api/v1/baseline/validate", json={"image_base64": _encode_jpg_b64(blank)})
    assert resp_retake_bad.json()["valid"] is False


def test_audio_silence_after_noise_does_not_stay_flagged():
    """Verify silent chunks after earlier loud spikes do not emit ghost audio violations."""
    import io
    import wave

    def make_wav_b64(freq: float, amp: float, duration: float = 2.0) -> str:
        sr = 16000
        t = np.linspace(0, duration, int(sr * duration), endpoint=False)
        sig = (amp * np.sin(2 * np.pi * freq * t) * 32767).astype(np.int16)
        buf = io.BytesIO()
        with wave.open(buf, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(sr)
            wf.writeframes(sig.tobytes())
        return base64.b64encode(buf.getvalue()).decode()

    s_resp = client.post(
        "/api/v1/sessions/start",
        json={"candidate_id": "cand_audio_silence_reset"},
    )
    sid = s_resp.json()["session_id"]

    # Two loud high-amplitude non-speech chunks
    loud_b64 = make_wav_b64(freq=200.0, amp=0.95)
    for ts in (1000.0, 3500.0):
        r = client.post(
            f"/api/v1/sessions/{sid}/audio-chunk",
            json={"audio_base64": loud_b64, "timestamp_ms": ts, "audio_level": 80},
        )
        assert r.status_code == 200

    # Followed by complete silence chunk
    silent_b64 = make_wav_b64(freq=0.0, amp=0.0)
    r_silent = client.post(
        f"/api/v1/sessions/{sid}/audio-chunk",
        json={"audio_base64": silent_b64, "timestamp_ms": 6000.0, "audio_level": 0},
    )
    assert r_silent.status_code == 200
    data = r_silent.json()
    assert data["speech_detected"] is False
    assert data["loud_noise_detected"] is False
    assert data["is_malpractice_flagged"] is False
