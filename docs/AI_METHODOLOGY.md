# AI and Machine Learning Methodology

## 1. Model Provenance and Algorithmic Classification

All neural models in IntelliScreen are **off-the-shelf pretrained models**. No neural network weights were trained, fine-tuned, or re-parameterized by the project team. The system's behavior is governed by combining these pretrained inference engines with established geometric/signal-processing formulations and custom-developed validation, calibration, temporal confirmation, scoring, and strike-arbitration logic.

| Component | Category | Model / Method Used | Where Implemented |
| :--- | :--- | :--- | :--- |
| Face Detection | Pretrained ONNX + Classical Fallback | OpenCV YuNet (`face_detection_yunet_2023mar.onnx`, `227 KB`) + Haar Cascade (`haarcascade_frontalface_default.xml`) | [face_detector.py](../services/src/intelliscreen/vision/face_detector.py) |
| Facial Landmarks & Iris | Pretrained TFLite Task + Custom Fallback | MediaPipe `FaceLandmarker` (`face_landmarker.task`, 478 landmarks) + custom 5-keypoint/bbox geometric fallback | [landmarks.py](../services/src/intelliscreen/vision/landmarks.py) |
| Eye Blink Detection | Established Equation | Eye Aspect Ratio (EAR) (Soukupová & Čech, 2016) | [landmarks.py](../services/src/intelliscreen/vision/landmarks.py) |
| 3D Head Pose | Established Geometric Solver | 6-point Iterative Perspective-n-Point (`cv2.solvePnP`) + Rodrigues + RQ decomposition | [head_pose.py](../services/src/intelliscreen/vision/head_pose.py) |
| Object & Person Detection | Pretrained PyTorch CNN | Ultralytics YOLOv8n (`yolov8n.pt`, `6.2 MB`, COCO classes 0, 63, 67, 73) | [object_detector.py](../services/src/intelliscreen/vision/object_detector.py) |
| Baseline Check & Calibration | Custom Heuristic + Calibration Logic | 9-step sequential validation & 4-frame median screen-gaze calibration | [baseline.py](../services/src/intelliscreen/vision/baseline.py) |
| Identity Verification | Custom Heuristic Geometry | 3-metric ratio check (aspect ratio, iris inter-eye ratio, bbox area); **no neural face embeddings** | [routes.py](../services/src/intelliscreen/api/routes.py#L515-L547) |
| Gaze Smoothing & Hysteresis | Custom Signal Processing | Head+iris linear fusion + per-session EMA ($\alpha = 0.45$) + hysteresis exit factor ($0.80$) | [gaze.py](../services/src/intelliscreen/vision/gaze.py), [routes.py](../services/src/intelliscreen/api/routes.py#L549-L615) |
| Voice Activity Detection | Pretrained Neural + Custom Heuristic Fallback | Silero VAD (`snakers4/silero-vad` PyTorch) + custom spectral-entropy/ZCR/speech-band heuristic | [vad.py](../services/src/intelliscreen/audio/vad.py) |
| Speech Recognition & Keywords | Pretrained Transformer (Optional) + Custom Regex | `faster-whisper` (`base.en`, CTranslate2 `int8` CPU) + 22 English/Hinglish regex patterns | [transcriber.py](../services/src/intelliscreen/audio/transcriber.py) |
| Temporal Reasoning & Scoring | Custom State Machines & Rule Scorer | 30 s `SlidingWindowBuffer`, 7 `BaseConditionTracker` state machines, additive + compound `ProctoringScorer` | [temporal/](../services/src/intelliscreen/temporal/), [proctoring_scorer.py](../services/src/intelliscreen/scoring/proctoring_scorer.py) |
| Strike & Fairness Enforcement | Custom Backend Arbitration | 3-strike policy, 15 s cooldown consolidation, active-audio fairness promotion, Hybrid Volume Guard | [proctoring.socket.js](../backend/src/socket/proctoring.socket.js) |

---

## 2. Computer Vision Pipeline

An illustrative annotated output of the unified computer vision pipeline on a standard test image is stored in the repository at [annotated_pipeline_demo.jpg](../services/tests/fixtures/annotated_pipeline_demo.jpg).

### 2.1 Video Frame Acquisition and Preprocessing

- **Purpose:** Acquire standardized webcam frames from the candidate browser, decode compressed payloads, convert color spaces, normalize spatial dimensions, and compute frame-level photometric quality metrics.
- **Browser Acquisition ([ProctorCamera.jsx](../frontend/src/components/ProctorCamera.jsx#L41-L211)):** Requests `getUserMedia` with `{ width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { max: 15 } }`. During an active exam, a `500 ms` interval (**2.0 FPS**) draws the `<video>` element onto a `640×480` `<canvas>` and encodes JPEG frames at quality `0.65` (`image/jpeg`), emitting base64 payloads over Socket.IO (`media_frame`). During check-in ([CandidatePortal.jsx](../frontend/src/pages/CandidatePortal.jsx#L175-L186)), unmirrored `640×480` snapshots are encoded at JPEG quality `0.88`.
- **Server Decoding & Resizing ([preprocessor.py](../services/src/intelliscreen/vision/preprocessor.py#L86-L191)):**
  - `VideoPreprocessor.process_bytes` decodes raw bytes using `cv2.imdecode(..., cv2.IMREAD_COLOR)`. Minimum valid dimensions are `10×10` pixels (`FramePreprocessingError` otherwise).
  - Produces three `uint8` views (`bgr_image`, `rgb_image`, `gray_image`) and resizes via `cv2.INTER_LINEAR` to `640×480` (`settings.vision_frame_width × settings.vision_frame_height`). Note that pixel intensities remain `[0, 255]` `uint8` (no `[0, 1]` floating-point normalization is applied at preprocessing).
  - Tracks scale factors `scale_x = 640 / orig_w` and `scale_y = 480 / orig_h` so `PreprocessedFrame.map_box_to_original` can map detections back to source resolution.
- **Image Quality Equations ([preprocessor.py](../services/src/intelliscreen/vision/preprocessor.py#L193-L211)):** Computed on the resized grayscale frame $I_{\text{gray}}$:
  $$\text{brightness} = \mu(I_{\text{gray}}) = \frac{1}{WH}\sum_{x,y} I_{\text{gray}}(x,y), \qquad \text{contrast} = \sigma(I_{\text{gray}}) = \sqrt{\frac{1}{WH}\sum_{x,y}\big(I_{\text{gray}}(x,y)-\mu\big)^2}$$
  $$\text{blur\_score} = \operatorname{Var}\!\big(\nabla^2 I_{\text{gray}}\big), \quad \text{computed via } \texttt{cv2.Laplacian(gray\_frame, cv2.CV\_64F).var()}$$
  - Implemented thresholds: `is_low_light = brightness < 40.0` (`low_light_threshold`), `is_blurry = blur_score < 40.0` (`blur_threshold`).
- **Limitations:** Laplacian variance depends on scene texture (a smooth wall behind a small face lowers variance) and is evaluated over the entire frame in `VideoPreprocessor`; `baseline.py` therefore adds a dedicated face-crop Laplacian check.

### 2.2 Face Detection (YuNet and Haar Cascade Fallback)

- **Purpose:** Locate all visible faces, extract 5-point facial keypoints, determine face count (`0`, `1`, or `> 1`), and select the primary examinee face.
- **Primary Detector — YuNet ([face_detector.py](../services/src/intelliscreen/vision/face_detector.py#L69-L205)):**
  - Why used: YuNet (Wu et al., 2023) is a millisecond-level anchor-free CNN packaged as a `227 KB` ONNX file (`face_detection_yunet_2023mar.onnx`), running efficiently on CPU via `cv2.FaceDetectorYN.create`.
  - Configuration: `score_threshold = 0.45` (`settings.face_confidence_threshold`), `nms_threshold = 0.3`, `top_k = 5000`. Input size is updated dynamically to match `(w, h)`.
  - Output per detection: Bounding box `(x, y, bw, bh)` clamped to frame bounds, confidence `item[14]`, and 5 keypoints: `right_eye`, `left_eye`, `nose_tip`, `right_mouth`, `left_mouth`.
  - **Primary Face Selection Formula ([face_detector.py](../services/src/intelliscreen/vision/face_detector.py#L187-L205)):** To avoid selecting a small background passerby over the seated candidate, each face is scored by area weighted by center proximity:
    $$d_{\text{norm}} = \frac{\sqrt{(c_x - W/2)^2 + (c_y - H/2)^2}}{\sqrt{(W/2)^2 + (H/2)^2}}, \qquad \text{score} = \text{area} \times (1.0 - 0.4 \cdot d_{\text{norm}})$$
    where $(c_x, c_y)$ is the bounding-box center and $(W, H)$ is the frame size.
- **Fallback Detector — Haar Cascade ([face_detector.py](../services/src/intelliscreen/vision/face_detector.py#L208-L288)):**
  - Triggered if `YuNetFaceDetector` fails to initialize (e.g., missing/corrupted ONNX weights).
  - Uses `haarcascade_frontalface_default.xml` via `cv2.CascadeClassifier.detectMultiScale(gray, scaleFactor=1.1, minNeighbors=5, minSize=(30, 30))`. Assigns fixed `confidence = 0.85`, produces no keypoints, and selects the largest bounding box by area.
- **Limitations:** Haar Cascade is sensitive to out-of-plane head rotations and illumination, and YuNet at `0.45` confidence can miss heavily occluded or extreme profile faces.

### 2.3 Dense Facial Landmarks, Eye Aspect Ratio, and Blink Handling

- **Purpose:** Extract dense 3D/2D facial geometry and iris centers for blink gating, gaze vectorization, 3D head pose estimation, and baseline occlusion/identity checks.
- **MediaPipe FaceLandmarker ([landmarks.py](../services/src/intelliscreen/vision/landmarks.py#L229-L441)):**
  - Why used: Provides 478 normalized landmarks (`468` canonical face mesh points + `10` iris landmarks, Kartynnik et al., 2019; Grishchenko et al., 2020) in real time on CPU via `face_landmarker.task` (`3.6 MB`, float16).
  - Configuration: `RunningMode.IMAGE`, `num_faces = 1`, `min_face_detection_confidence = 0.5`, `min_face_presence_confidence = 0.5`, `min_tracking_confidence = 0.5`, blendshapes and transformation matrices disabled.
  - Coordinate scaling (`[0, 1]` → pixel space): $x_{\text{px}} = x_{\text{norm}} \cdot W,\; y_{\text{px}} = y_{\text{norm}} \cdot H,\; z_{\text{px}} = z_{\text{norm}} \cdot W$.
  - **Key Landmark Indices Used:**
    - `LEFT_EYE_EAR_INDICES`: `(362, 385, 387, 263, 373, 380)`
    - `RIGHT_EYE_EAR_INDICES`: `(33, 160, 158, 133, 153, 144)`
    - `LEFT_IRIS_INDICES`: `[473, 474, 475, 476, 477]` (`473` = iris center)
    - `RIGHT_IRIS_INDICES`: `[468, 469, 470, 471, 472]` (`468` = iris center)
    - `PNP_6POINT_INDICES`: `[1, 152, 263, 33, 291, 61]` (nose tip, chin, left eye outer, right eye outer, left mouth corner, right mouth corner)
- **Eye Aspect Ratio (EAR) and Blink Detection ([landmarks.py](../services/src/intelliscreen/vision/landmarks.py#L100-L128, L401-L406)):**
  - Theoretical formulation (Soukupová & Čech, 2016), implemented identically in code for 6 ordered eye landmarks $(p_1, p_2, p_3, p_4, p_5, p_6)$:
    $$\text{EAR} = \frac{\|p_2 - p_6\|_2 + \|p_3 - p_5\|_2}{2.0 \cdot \|p_1 - p_4\|_2}$$
    with a zero-division guard returning `0.0` if $\|p_1 - p_4\|_2 < 10^{-6}$.
  - Averaged across both eyes: $\text{avg\_ear} = (\text{EAR}_L + \text{EAR}_R) / 2.0$.
  - Blink flag: `is_blinking = (avg_ear < 0.20)` (`blink_ear_threshold = 0.20`).
  - Role in gaze gating: When `is_blinking` is `True` (or `min(EAR_L, EAR_R) < 0.16` in `GazeEstimator`), vertical eyelid closure distorts iris-to-eyelid ratios; IntelliScreen marks gaze as unreliable and suppresses gaze-deviation updates during blinks.
- **Geometric Fallback ([landmarks.py](../services/src/intelliscreen/vision/landmarks.py#L443-L573)):** If MediaPipe fails or finds no landmarks while a bounding box exists, synthesizes a 478-point placeholder from YuNet's 5 keypoints (or bounding-box proportions if Haar was used), sets `avg_ear = 0.28`, `is_blinking = False`, and flags `is_fallback = True`. Fallback landmarks are explicitly rejected during baseline validation and gaze deviation tracking.

### 2.4 Baseline Photo Validation, Reference Initialization, and Identity Verification

#### 9-Step Baseline Validation ([baseline.py](../services/src/intelliscreen/vision/baseline.py#L208-L531))
Before any candidate can complete check-in or create a `TestAttempt`, `validate_baseline_bytes` executes `VideoPreprocessor` + `VisionPipeline` (with object inference disabled) and enforces nine sequential gates, returning structured error codes (`INVALID_IMAGE`, `POOR_LIGHTING`, `NO_FACE`, `MULTIPLE_FACES`, `FACE_TOO_SMALL`, `FACE_TOO_CLOSE`, `OUT_OF_FRAME`, `BLURRY_IMAGE`, `OCCLUDED`, `BAD_ORIENTATION`, `REFERENCE_INIT_FAILED`, or `VALID`):

1. **`image_decoded`:** Image decodes cleanly (`>= 10×10`).
2. **`lighting_ok`:** Rejects if `brightness < 40.0` (`is_low_light`), `brightness > 242.0` (overexposed), or `contrast < 12.0` (flat/synthetic frame).
3. **`single_face`:** Requires `face_count == 1`.
4. **`framing_ok`:** Given `width_ratio = box.width / proc_w`, `height_ratio = box.height / proc_h`, `area_ratio = box.area / (proc_w * proc_h)`:
   - Rejects too small: `width_ratio < 0.14` or `area_ratio < 0.035`.
   - Rejects too close: `width_ratio > 0.85` or `height_ratio > 0.90`.
   - Rejects clipped/off-center: margin `< 6.0 px` from any edge, or center offset `|cx/proc_w - 0.5| > 0.32` or `|cy/proc_h - 0.5| > 0.32`.
5. **`sharpness_ok`:** Computes Laplacian variance on the face bounding-box crop (`face_lap`). Rejects if `face_lap < 20.0` or `(frame_blur_score < 12.0 and face_lap < 35.0)`.
6. **`landmarks_ok`:** Rejects fallback landmarks (`is_fallback`), missing landmarks, `< 474` points, non-finite coordinates, or any of the 10 key landmarks (`[1, 152, 33, 133, 263, 362, 61, 291, 468, 473]`) within `2.0 px` of image borders.
7. **`unoccluded_ok`:** Guards against covered cameras, hands over eyes/mouth, or sunglasses by checking face detection confidence (`>= 0.72`), eye openness (`left_ear >= 0.14`, `right_ear >= 0.14`), and texture variance (`std`, `Laplacian.var()`) across anatomical ROIs:
   - Left/right eye ROIs (`pad=10`): `std >= 10.0`, `lap_var >= 15.0`
   - Mouth ROI (`pad=10`): `std >= 7.0`, `lap_var >= 10.0`
   - Nose bridge ROI (`pad=8`): `std >= 7.0`, `lap_var >= 10.0`
   - Full face crop: `std >= 14.0`
8. **`orientation_ok`:** Requires valid head pose (`confidence >= 0.30`) within frontal bounds: `|yaw| <= 28.0°`, `|pitch| <= 25.0°`, `|roll| <= 20.0°`.
9. **`reference_initialized` (`extract_reference_geometry`, [baseline.py](../services/src/intelliscreen/vision/baseline.py#L74-L106)):** Extracts non-biometric geometric ratios (requiring `eye_dist_ratio >= 0.08`, `nose_chin_ratio >= 0.08`, `face_area > 0`):
   $$\text{aspect\_ratio} = \frac{w_{\text{box}}}{h_{\text{box}} + 10^{-6}}, \qquad \text{face\_area} = w_{\text{box}} \cdot h_{\text{box}}$$
   $$\text{eye\_dist\_ratio} = \frac{\|p_{473} - p_{468}\|_2}{w_{\text{box}} + 10^{-6}}, \qquad \text{nose\_chin\_ratio} = \frac{|y_{152} - y_1|}{h_{\text{box}} + 10^{-6}}$$

```text
ALGORITHM: ValidateBaselineImage(image_bytes)
1. frame <- VideoPreprocessor.process_bytes(image_bytes)         // fail -> INVALID_IMAGE
2. IF frame.brightness < 40 OR > 242 OR contrast < 12: RETURN POOR_LIGHTING
3. res <- VisionPipeline.process_frame(frame, objects=False)
4. IF res.face_count != 1: RETURN NO_FACE or MULTIPLE_FACES
5. IF box ratios or center margins violate framing bounds: RETURN FACE_TOO_SMALL / FACE_TOO_CLOSE / OUT_OF_FRAME
6. IF Var(Laplacian(face_crop)) < 20.0: RETURN BLURRY_IMAGE
7. IF is_fallback OR len(landmarks) < 474 OR key_landmarks near border: RETURN OCCLUDED / OUT_OF_FRAME
8. IF primary_conf < 0.72 OR EAR < 0.14 OR ROI(eyes, mouth, nose, face) lacks texture: RETURN OCCLUDED
9. IF !pose_detected OR |yaw|>28 OR |pitch|>25 OR |roll|>20 OR pose_conf<0.30: RETURN BAD_ORIENTATION
10. geom <- extract_reference_geometry(res); validate ratios >= 0.08 -> RETURN VALID(geom)
```

#### Runtime Identity Verification ([routes.py](../services/src/intelliscreen/api/routes.py#L515-L547))
- **Actual Implementation:** IntelliScreen does **not** compute deep facial recognition embeddings or cosine similarity. Instead, `/sessions/start` stores `aspect_ratio`, `eye_dist_ratio`, `face_area`, and `nose_chin_ratio` on `ActiveSession` (never retaining raw image bytes in AI RAM). On every single-face frame during the exam, `_execute_proctoring_pipeline` counts how many of three geometric metrics deviate beyond tolerance:
  1. $|\text{curr\_aspect} - \text{base\_aspect}| / (\text{base\_aspect} + 10^{-6}) > 0.22$
  2. $|\text{curr\_eye\_dist\_ratio} - \text{base\_eye\_dist\_ratio}| / (\text{base\_eye\_dist\_ratio} + 10^{-6}) > 0.24$ (when non-fallback landmarks `>= 474` are available)
  3. $\text{curr\_face\_area} / (\text{base\_face\_area} + 10^{-6}) \notin [0.35,\; 2.8]$
- If **`deviation_count >= 2`**, `examinee_verified` becomes `False`, emitting a `CRITICAL` `"identity_mismatch"` anomaly.
- **Limitations:** Because only coarse 2D geometric ratios are compared, this check detects gross structural shifts (e.g., someone with substantially different facial proportions or distance) but cannot reliably distinguish two individuals with similar facial aspect ratios and inter-ocular proportions.

### 2.5 3D Head Pose Estimation (Perspective-n-Point)

- **Purpose:** Estimate 3D yaw, pitch, and roll angles of the candidate's head to detect head turns and provide the base head-orientation component for gaze estimation.
- **Theoretical Background & Implementation ([head_pose.py](../services/src/intelliscreen/vision/head_pose.py)):**
  - Uses a canonical 6-point 3D anthropometric face model (`CANONICAL_FACE_MODEL_3D` in [landmarks.py](../services/src/intelliscreen/vision/landmarks.py#L83-L93), millimeter units, nose-tip origin):
    - Nose tip (`1`): $(0.0, 0.0, 0.0)$
    - Chin (`152`): $(0.0, 330.0, 65.0)$
    - Left eye outer corner (`263`): $(225.0, -170.0, 135.0)$
    - Right eye outer corner (`33`): $(-225.0, -170.0, 135.0)$
    - Left mouth corner (`291`): $(150.0, 150.0, 125.0)$
    - Right mouth corner (`61`): $(-150.0, 150.0, 125.0)$
  - **Pinhole Camera Intrinsic Approximation ([head_pose.py](../services/src/intelliscreen/vision/head_pose.py#L122-L131)):** Assumes zero lens distortion (`dist_coeffs = 0`) and focal length $f = W$:
    $$K = \begin{bmatrix} W & 0 & W/2 \\ 0 & W & H/2 \\ 0 & 0 & 1 \end{bmatrix}$$
  - **PnP Solving & Euler Extraction ([head_pose.py](../services/src/intelliscreen/vision/head_pose.py#L137-L175)):**
    1. Solves $s \cdot \mathbf{u}_i = K (R \mathbf{X}_i + \mathbf{t})$ via `cv2.solvePnP(..., flags=cv2.SOLVEPNP_ITERATIVE)` to obtain rotation vector $\mathbf{r}$ (`rvec`) and translation $\mathbf{t}$ (`tvec`).
    2. Converts $\mathbf{r}$ to $3\times 3$ rotation matrix $R$ via `cv2.Rodrigues(rvec)`.
    3. Extracts Euler angles $(\alpha_x, \alpha_y, \alpha_z)$ via `cv2.RQDecomp3x3(R)` and applies IntelliScreen's axis sign convention:
       $$\text{pitch} = -\alpha_x, \qquad \text{yaw} = \alpha_y, \qquad \text{roll} = \alpha_z$$
    4. Computes reprojection confidence by projecting `CANONICAL_FACE_MODEL_3D` back into 2D (`cv2.projectPoints`):
       $$\bar{e} = \frac{1}{6}\sum_{i=1}^{6}\|\mathbf{u}_i - \hat{\mathbf{u}}_i\|_2, \qquad \text{confidence} = \operatorname{clip}\!\left(1.0 - \frac{\bar{e}}{35.0},\; 0.0,\; 1.0\right)$$
  - **Thresholds:** Default `head_yaw_threshold = 26.0°`, `head_pitch_threshold = 22.0°` (`routes.py` uses asymmetric downward head pitch allowance `-(head_pitch_tol + 4.0) = -26.0°` to tolerate natural downward reading).
- **Limitations:** Assumes an uncalibrated generic camera ($f = W$) and a rigid canonical 3D face proportions vector, which can introduce slight systematic bias across varying focal lengths or individual skull proportions (mitigated by per-session baseline subtraction).

### 2.6 Gaze Estimation, Personalized Calibration, EMA, and Hysteresis

- **Purpose:** Estimate where the candidate is looking relative to their personal resting screen posture while suppressing eye blinks, micro-saccades, and boundary flicker.
- **Iris Ratio & Head+Iris Fusion ([gaze.py](../services/src/intelliscreen/vision/gaze.py#L173-L245, L301-L329)):**
  - **Reliability Gate (`is_reliable`):** Gaze is trusted only when `not is_fallback`, `not is_blinking`, `min(EAR_L, EAR_R) >= 0.16`, both vertical eyelid openings $|y_{\text{lower}} - y_{\text{upper}}| \ge 2.5\text{ px}$, and `head_pose.confidence >= 0.35` (plus `not is_low_light` in `routes.py`).
  - **Normalized Iris Ratios:** For each eye (left corners `362, 263`, lids `386, 374`, iris `473`; right corners `33, 133`, lids `159, 145`, iris `468`):
    $$r_x = \operatorname{clip}\!\left(\frac{x_{\text{iris}} - x_{\text{corner1}}}{x_{\text{corner2}} - x_{\text{corner1}}},\; 0.05,\; 0.95\right), \qquad r_y = \operatorname{clip}\!\left(\frac{y_{\text{iris}} - y_{\text{upper}}}{y_{\text{lower}} - y_{\text{upper}}},\; 0.05,\; 0.95\right)$$
    Averaged across both eyes: $\bar{r}_x = \frac{1}{2}(r_{x,L} + r_{x,R})$, $\bar{r}_y = \frac{1}{2}(r_{y,L} + r_{y,R})$ (forced to `0.5` if `not is_reliable`).
  - **Angle Fusion:**
    $$\text{iris\_yaw} = (\bar{r}_x - 0.5) \cdot S_{\text{yaw}}, \qquad \text{iris\_pitch} = (0.5 - \bar{r}_y) \cdot S_{\text{pitch}}$$
    $$\text{raw\_yaw} = \text{head\_yaw} + \text{iris\_yaw}, \qquad \text{raw\_pitch} = \text{head\_pitch} + \text{iris\_pitch}$$
    In `VisionPipeline.from_settings()`, $S_{\text{yaw}} = 45.0^\circ$ (`gaze_iris_yaw_scale`) and $S_{\text{pitch}} = 35.0^\circ$ (`gaze_iris_pitch_scale`), dampened from standalone `GazeEstimator` defaults ($70^\circ / 60^\circ$) to reduce iris jitter caused by low-resolution webcams.
- **Personalized Screen-Viewing Calibration ([baseline.py](../services/src/intelliscreen/vision/baseline.py#L125-L205)):**
  - During Step 5 of check-in, up to 8 frames (4 captured by frontend) are filtered for single-face, reliable, non-blinking frames (`head_pose.confidence >= 0.35`).
  - Computes **median** resting offsets across valid samples: $(\hat{g}_{\text{yaw}}, \hat{g}_{\text{pitch}})$ and $(\hat{h}_{\text{yaw}}, \hat{h}_{\text{pitch}})$, stored per session on `ActiveSession` (fixing an earlier concurrency bug where calibration mutated a shared global `GazeEstimator`).
  - Computes bounded asymmetric tolerances (`settings.gaze_yaw_threshold=16.0`, `settings.gaze_pitch_up_threshold=14.0`, `settings.gaze_pitch_down_threshold=14.0`):
    $$\tau_{\text{yaw}} = \max\!\big(16.0,\; \min\!\big(28.0,\; \max_i |y_i - \hat{g}_{\text{yaw}}| + 6.0\big)\big)$$
    $$\tau_{\text{up}} = \max\!\big(14.0,\; \min\!\big(22.0,\; \max_i \max(0, p_i - \hat{g}_{\text{pitch}}) + 5.0\big)\big)$$
    $$\tau_{\text{down}} = \max\!\big(14.0,\; \min\!\big(26.0,\; \max_i \max(0, \hat{g}_{\text{pitch}} - p_i) + 6.0\big)\big)$$
- **Per-Session EMA Smoothing & Hysteresis ([routes.py](../services/src/intelliscreen/api/routes.py#L549-L615)):**
  - On reliable frames, baseline-relative angles $\Delta \theta_t = \theta_{\text{raw},t} - \hat{\theta}$ are smoothed with Exponential Moving Average ($\alpha = 0.45$):
    $$s_t = 0.45 \cdot \Delta \theta_t + 0.55 \cdot s_{t-1} \qquad (s_0 = \Delta \theta_0)$$
  - **Hysteresis (`hysteresis_exit_ratio = 0.80`):** When `session.gaze_deviation_active` is `False`, entry bounds are $(\tau_{\text{yaw}}, \tau_{\text{up}}, \tau_{\text{down}})$. Once `True`, exit bounds tighten to $0.80 \times (\tau_{\text{yaw}}, \tau_{\text{up}}, \tau_{\text{down}})$ so the candidate must return decisively toward center to clear the state.
  - On unreliable frames (blinks, fallback landmarks, low light), `gaze_out_of_bounds` is forced `False` and `smoothed_gaze` is held without advancing deviation streaks.
  - Classifies 9 directions (`CENTER`, `LEFT`, `RIGHT`, `UP`, `DOWN`, `UP_LEFT`, `UP_RIGHT`, `DOWN_LEFT`, `DOWN_RIGHT`) via `_classify_calibrated_direction`.

```text
ALGORITHM: UpdateSessionGazeAndPose(session, raw_gaze, raw_head_pose, gaze_reliable)
1. IF gaze_reliable:
2.    IF session.baseline_gaze_resting is None: initialize from (raw_gaze.yaw, raw_gaze.pitch)
3.    rel_g <- raw_gaze - session.baseline_gaze_resting
4.    session.smoothed_gaze <- 0.45 * rel_g + 0.55 * session.smoothed_gaze   // (init to rel_g if None)
5.    scale <- 0.80 IF session.gaze_deviation_active ELSE 1.00
6.    gaze_oob <- |s_yaw| > tau_yaw*scale OR s_pitch > tau_up*scale OR s_pitch < -tau_down*scale
7.    session.gaze_deviation_active <- gaze_oob
8. ELSE:
9.    gaze_oob <- False    // Hold previous smoothed_gaze; never flag during blink/low-light
10. Feed calibrated GazeVector + HeadPoseAngles into session.temporal_engine
```

### 2.7 Object Detection, Multiple-Person, Face Absence, and Camera Interruption

- **YOLOv8n Object Detection ([object_detector.py](../services/src/intelliscreen/vision/object_detector.py)):**
  - Runs Ultralytics `YOLO("yolov8n.pt")` on CPU (`confidence_threshold = 0.32` via `settings.object_confidence_threshold`).
  - Filters predictions to four COCO classes: `0: "person"`, `63: "laptop"`, `67: "cell phone"`, `73: "book"`.
  - **Multiple-person detection:** `secondary_person_detected` triggers if YOLO detects `person_count > 1` **or** YuNet/Haar detects `face_count > 1` (`routes.py:513`).
  - **Prohibited objects:** `phone_detected` triggers immediate `CRITICAL` `"prohibited_object"` flags in `routes.py:691-695` (while `TemporalEventEngine.phone_tracker` tracks `PHONE_DETECTED` streaks of `>= 0.8s` for the sliding-window score). `laptop_detected` and `book_detected` are surfaced as boolean/prohibited-item signals on `ObjectDetectionResult` (`laptop_detected` is included in `RealtimeFrameResponse`, whereas `book_detected` is not currently exposed as a top-level anomaly type in `routes.py`).
  - **Stride caching note:** `ProctoringObjectDetector` supports skipping inference every `stride` frames and returning a cached result; in `Settings`, `vision_object_detection_stride` defaults to `1` (runs every frame). Note that `VisionPipeline.reset()` calls `self.object_detector.reset()`, though `ProctoringObjectDetector` does not implement a `reset()` method (only relevant if `VisionPipeline.reset()` is explicitly invoked).
- **Face Absence & Camera Interruption:**
  - When `face_detected` is `False`, `VisionPipeline.process_frame` skips landmarks, head pose, and gaze estimation (still running object detection) and feeds `face_detected=False` into `TemporalEventEngine.absence_tracker` (`FACE_MISSING` after `1.2s`, escalating to `POSSIBLE_ABSENCE` at `10.0s`).
  - Browser-side hardware disconnection (`video_track.onended`) is detected in `ProctorCamera.jsx` and emitted as `client_incident` (`"camera_interruption"`), because frozen/disconnected tracks stop sending new `media_frame` events.

---

## 3. Audio Intelligence Pipeline

### 3.1 Browser Audio Capture, Decoding, and Acoustic Preprocessing

- **Browser Capture ([ProctorCamera.jsx](../frontend/src/components/ProctorCamera.jsx#L90-L180)):**
  - An `AudioContext` + `AnalyserNode` (`fftSize = 64`) measures peak client-side volume (`0–100` scale) via `requestAnimationFrame` for the UI VU meter and `audioLevel` metadata.
  - To avoid Matroska/WebM container-header fragmentation on streamed slices, `ProctorCamera` instantiates a **fresh `MediaRecorder` every 2500 ms** on an audio-only `MediaStream`, probing MIME types in order: `audio/webm;codecs=opus`, `audio/webm`, `audio/mp4`, `audio/ogg`, `""`. Each standalone slice is base64-encoded and emitted as `audio_chunk` with `audioLevel = max(currentVol, slicePeak)`.
- **Server Decoding & Resampling ([audio/preprocessor.py](../services/src/intelliscreen/audio/preprocessor.py#L91-L177)):**
  - `AudioPreprocessor._decode_audio` tries four decoders in cascade: (1) **PyAV (`av`)** using `av.AudioResampler(format="flt", layout="mono", rate=16000)` for WebM/Opus, OGG, AAC, MP3; (2) Python stdlib `wave` for PCM WAV; (3) `soundfile`; (4) raw little-endian `int16` PCM with DC-offset subtraction; finally falling back to 1 second of zeros if all decoders fail or payload `< 16` bytes.
  - Non-PyAV streams with `sr != 16000` are resampled to `16000 Hz` mono `float32` (`[-1.0, 1.0]`) via `np.interp` linear interpolation.
- **Acoustic Feature Equations ([audio/preprocessor.py](../services/src/intelliscreen/audio/preprocessor.py#L180-L216)):** For $N$ normalized samples $x[n]$ at sample rate $f_s = 16000\text{ Hz}$:
  $$\text{RMS} = \sqrt{\frac{1}{N}\sum_{n=0}^{N-1} x[n]^2}, \qquad \text{dBFS} = \begin{cases} 20 \log_{10}(\text{RMS}) & \text{if } \text{RMS} > 10^{-9} \\ -90.0 & \text{otherwise} \end{cases}$$
  $$\text{ZCR} = \frac{1}{N-1}\sum_{n=1}^{N-1} \mathbb{I}\!\big[\tilde{s}(x[n]) \neq \tilde{s}(x[n-1])\big], \quad \tilde{s}(v) = \begin{cases} +1 & v \ge 0 \\ -1 & v < 0 \end{cases}$$
  $$\text{speech\_band\_ratio} = \frac{\sum_{f \in [300,\,3400]\text{ Hz}} |X(f)|^2}{\sum_{f} |X(f)|^2 + 10^{-9}}, \quad X = \operatorname{rFFT}(x)$$
  - Energy gates: `is_silent = (dBFS < -45.0)`, `is_loud_spike = (dBFS > -18.0)`.

### 3.2 Voice Activity Detection (Silero VAD and Spectral Fallback)

- **Silence Gate ([vad.py](../services/src/intelliscreen/audio/vad.py#L71-L80)):** Any chunk with `is_silent` (`dBFS < -45.0`) or empty samples short-circuits immediately (`vad_backend = "silence_gate"`, `is_speech = False`).
- **Primary Engine — Silero VAD ([vad.py](../services/src/intelliscreen/audio/vad.py#L50-L119)):**
  - Loaded via `torch.hub.load("snakers4/silero-vad", "silero_vad", onnx=False, trust_repo=True)`.
  - Resets recurrent hidden states per chunk and evaluates contiguous **512-sample (`32 ms`)** windows at `16 kHz` (zero-padding trailing samples if `< 512`).
  - **Transient Click Suppression:** Let $p_{(1)} \ge p_{(2)} \ge \dots \ge p_{(M)}$ be the window speech probabilities sorted descending. The chunk speech confidence is:
    $$\text{speech\_prob} = \begin{cases} p_{(2)} & \text{if } M \ge 2 \\ p_{(1)} & \text{if } M = 1 \end{cases}, \qquad \text{speech\_ratio} = \frac{1}{M}\sum_{m=1}^{M} \mathbb{I}[p_m \ge 0.50]$$
    Using the second-highest window probability $p_{(2)}$ prevents single `32 ms` clicks or desk taps from triggering `is_speech`.
- **Spectral Heuristic Fallback ([vad.py](../services/src/intelliscreen/audio/vad.py#L125-L198)):**
  - Activated if Silero VAD fails to load or raises at runtime.
  - Computes **normalized spectral entropy** over the real FFT magnitude spectrum $|X(f_k)| + 10^{-12}$ ($K$ frequency bins):
    $$P_k = \frac{|X(f_k)|}{\sum_j |X(f_j)|}, \qquad H_{\text{norm}} = \frac{-\sum_{k=1}^{K} P_k \log_2(P_k)}{\log_2(K)}$$
  - Sums an additive heuristic score (`speech_score` $\in [0, 1]$):
    - `speech_band_ratio`: `+0.45` (`>0.65`), `+0.30` (`>0.45`), or `+0.15` (`>0.30`);
    - `ZCR`: `+0.25` (`[0.04, 0.32]`), or `+0.15` (`[0.02, 0.40]`);
    - `H_norm`: `+0.20` (`<0.75`), or `+0.10` (`<0.85`);
    - `dBFS`: `+0.10` (`[-45.0, -10.0]`), or `-0.10` (`> -10.0`, penalizing loud bangs/knocks).
  - Speech triggers when `confidence >= 0.50` (`audio_speech_confidence_threshold`).

### 3.3 Whisper, Noise, Faster-Whisper STT, and Keyword Detection

- **Whisper & Noise Classification ([vad.py](../services/src/intelliscreen/audio/vad.py#L108, L113, L183-L188)):**
  - `is_whisper = is_speech and (-45.0 <= dBFS <= -26.0)` (`audio_whisper_dbfs_min` to `audio_whisper_dbfs_max`).
  - `is_loud_noise = (dBFS > -18.0)` (`audio_loud_noise_threshold_dbfs`).
- **Faster-Whisper Speech Recognition ([transcriber.py](../services/src/intelliscreen/audio/transcriber.py#L61-L148)):**
  - **VAD Gating:** [AudioPipeline](../services/src/intelliscreen/audio/pipeline.py#L62) invokes `AudioTranscriber.transcribe` **only when `vad_res.is_speech` is `True`**, avoiding expensive Transformer decoding on silent chunks.
  - **Configuration:** Uses `faster_whisper.WhisperModel("base.en", device="cpu", compute_type="int8", cpu_threads=4)` (uses `float16` if `stt_device != "cpu"`). Inference parameters: `beam_size=1`, `language="en"`, `vad_filter=False`, `condition_on_previous_text=False`, `no_speech_threshold=0.6`, `compression_ratio_threshold=2.2`, `log_prob_threshold=-1.0`, `max_new_tokens=64`, `temperature=0.0`.
  - **Hallucination Suppression:** Discards segments with `no_speech_prob > 0.65` or `avg_logprob < -1.2`. For single-segment outputs, suppresses Whisper's common silent-audio hallucinations (`"you"`, `"thank you"`, `"thanks for watching"`, `"bye"`, `"okay."`) and low-confidence segments (`avg_logprob <= -0.85`).
- **Keyword Detection ([transcriber.py](../services/src/intelliscreen/audio/transcriber.py#L19-L47, L151-L160)):**
  - Scans transcripts against **22 case-insensitive `\b...\b` regex patterns** (`SUSPICIOUS_PHRASES`), comprising 17 English academic-help phrases (`what is`, `what's the answer`, `which option`, `option [a-d]`, `question (number )?\d+`, `tell me`, `search for`, `google`, `can you help`, `help me`, `next question`, `true or false`, `write down`, `copy paste`, `how to solve`, `correct answer`, `explain this`) and 5 Hindi/Hinglish phrases (`answer batao`, `kya answer hai`, `kaun sa option`, `jaldi batao`, `madad karo`).
- **Audio Anomaly Generation ([routes.py](../services/src/intelliscreen/api/routes.py#L301-L360)):**
  - `AudioObservation` updates `TemporalEventEngine` (`SpeakingTracker` 2.0 s, `ExcessiveNoiseTracker` 3.0 s).
  - Instantaneous malpractice flagging prevents brief transient clicks from flagging while catching sustained speech (`speech_ratio >= 0.12`, transcript present, active `SPEAKING_DETECTED` streak, or `has_cheating_keywords`) or sustained noise (`EXCESSIVE_NOISE` active + `loud_noise_detected`).
  - Precedence: `suspicious_keywords` → `whisper_detected` → `speaking_detected` → `excessive_noise`.
  - Note on timeouts: `transcriber.py` has no internal timeout wrapper; bounded execution relies on `max_new_tokens=64`, `beam_size=1`, and the backend's `6000 ms` `axios` timeout paired with the Hybrid Volume Guard fallback in `proctoring.socket.js`.
- **Limitations:** Transcriber `language="en"` biases decoding toward English phonetics (which can degrade Hindi/Hinglish phrase transcription), and without speaker enrollment/diarization the audio pipeline cannot distinguish candidate speech from an off-screen television or bystander.

---

## 4. Temporal Reasoning, Scoring, and Multimodal Arbitration

### 4.1 Sliding Window Buffer ([window.py](../services/src/intelliscreen/temporal/window.py))

`SlidingWindowBuffer` maintains three time-ordered `collections.deque`s—`_observations` (`FrameObservation`), `_audio_observations` (`AudioObservation`), and `_events` (`BehaviorEvent`)—over a rolling **`30.0 s`** horizon (`temporal_sliding_window_sec`). On every insertion or summary query, `_prune` advances `_latest_timestamp_sec` monotonically and evicts records older than `current_time_sec - 30.0`. `get_summary()` computes seven empirical ratios in `[0, 1]`:
- Video frame ratios: `face_absence_ratio`, `gaze_deviation_ratio`, `phone_detected_ratio`, `multiple_faces_ratio`;
- Audio chunk ratios: `speech_detected_ratio`, `whisper_detected_ratio`, `noise_anomaly_ratio`;
- Plus `event_counts`, `cumulative_durations`, and `is_critical_flag`.

### 4.2 Condition Trackers and State Machine ([trackers.py](../services/src/intelliscreen/temporal/trackers.py))

Every behavioral condition is monitored by a `BaseConditionTracker` state machine with hysteresis debouncing (`debounce_frames = 2` for vision trackers, `1` for audio trackers) so transient 1–2 frame detector drops do not reset an ongoing violation streak:

```mermaid
stateDiagram-v2
    [*] --> IDLE
    IDLE --> CANDIDATE : "active == True (streak started, t0 = t)"
    CANDIDATE --> CANDIDATE : "active == True & duration < min_duration_sec (gap_count = 0)"
    CANDIDATE --> ACTIVE : "active == True & duration >= min_duration_sec (emit BehaviorEvent)"
    CANDIDATE --> DEBOUNCE_CHECK : "active == False (gap_count += 1)"
    ACTIVE --> ACTIVE : "active == True (extend last_active_time, gap_count = 0)"
    ACTIVE --> DEBOUNCE_CHECK : "active == False (gap_count += 1)"
    DEBOUNCE_CHECK --> CANDIDATE : "active == True before gap_count > debounce & !alert_fired"
    DEBOUNCE_CHECK --> ACTIVE : "active == True before gap_count > debounce & alert_fired"
    DEBOUNCE_CHECK --> IDLE : "gap_count > debounce_frames (finalize event if alert_fired)"
    ACTIVE --> IDLE : "flush(t_end) on session summary"
```

#### Configured Tracker Thresholds (`TemporalEngineConfig.from_settings()`, [engine.py](../services/src/intelliscreen/temporal/engine.py#L38-L110))

| Tracker Class | Emitted `EventType`(s) | Onset `min_duration_sec` | `debounce_frames` |
| :--- | :--- | :---: | :---: |
| `FaceAbsenceTracker` | `FACE_MISSING` / `POSSIBLE_ABSENCE` | `1.2 s` / `10.0 s` | `2` |
| `MultipleFacesTracker` | `MULTIPLE_FACES` | `0.8 s` | `2` |
| `PhoneDetectionTracker` | `PHONE_DETECTED` | `0.8 s` | `2` |
| `GazeDeviationTracker` | `PROLONGED_OFF_SCREEN_GAZE` / `LOOKING_{LEFT,RIGHT,UP,DOWN}` | `1.5 s` / `2.0 s` | `2` |
| `HeadTurnTracker` | `HEAD_TURN` | `2.0 s` | `2` |
| `SpeakingTracker` | `SPEAKING_DETECTED` | `2.0 s` | `1` |
| `ExcessiveNoiseTracker` | `EXCESSIVE_NOISE` | `3.0 s` | `1` |

*(Note: `Settings` also defines `temporal_normal_look_away_max_sec = 1.2`, which is kept aligned in config templates but is not directly read by `TemporalEngineConfig.from_settings()`.)*

`TemporalEventEngine` tracks video timestamps (`_last_processed_time_sec`, raising `TemporalEngineError` on non-monotonic video frames) independently from audio timestamps (`_last_audio_time_sec`) so interleaved async HTTP requests from video and audio workers never conflict.

### 4.3 Multimodal Suspicion Scoring ([proctoring_scorer.py](../services/src/intelliscreen/scoring/proctoring_scorer.py))

`ProctoringScorer.evaluate` computes an explainable composite score $S \in [0.0, 100.0]$ by summing single-modality penalties, multimodal correlation bonuses, and client incidents over the active 30 s window:

$$S = \operatorname{round}\!\Big(\min\!\big(100.0,\; \max\!\big(0.0,\; S_{\text{phone}} + S_{\text{multi}} + S_{\text{gaze}} + S_{\text{abs}} + S_{\text{audio}} + S_{\text{compound}} + S_{\text{incidents}}\big)\big),\; 1\Big)$$

where each term from `proctoring_scorer.py` is defined strictly as:
- **Phone presence** (if $r_{\text{phone}} > 0$): $S_{\text{phone}} = \min(95.0,\; 75.0 + 20.0 \cdot r_{\text{phone}})$
- **Multiple faces** (if $r_{\text{multi}} > 0$): $S_{\text{multi}} = 75.0$
- **Gaze deviation** (if $r_{\text{gaze}} > 0.08$): $S_{\text{gaze}} = \min(80.0,\; 60.0 + 30.0 \cdot r_{\text{gaze}})$ (if $0 < r_{\text{gaze}} \le 0.08$, logs a mitigating cognitive-pause note instead)
- **Face absence** (if $r_{\text{abs}} > 0.05$): $S_{\text{abs}} = \min(85.0,\; 65.0 + 30.0 \cdot r_{\text{abs}})$
- **Audio branch** (mutually exclusive `if / elif`):
  - Speech ($r_{\text{speech}} > 0$ or active `SPEAKING_DETECTED`/`SECONDARY_VOICE`): $\min(85.0,\; 65.0 + 30.0 \cdot r_{\text{speech}})$
  - Else Whisper ($r_{\text{whisper}} > 0$ or active `WHISPERING_DETECTED`): $55.0$
  - Else Persistent Noise ($r_{\text{noise}} > 0.15$): $20.0$ (if $0 < r_{\text{noise}} \le 0.15$, logs a mitigating benign-noise note)
- **Multimodal Correlation Bonuses ($S_{\text{compound}}$):**
  - $+15.0$ if $r_{\text{phone}} > 0$ **and** `LOOKING_DOWN` is active;
  - $+25.0$ if $r_{\text{gaze}} > 0.08$ **and** speech/whisper is active or $r_{\text{speech}} > 0$;
  - $+30.0$ if $r_{\text{multi}} > 0$ **and** speech is active or $r_{\text{speech}} > 0$.
- **Client Incidents:** $+15.0 \times |\text{session.test\_incidents}|$.

**Severity Tiers (`settings.py:157-174`):**
- $S < 30.0 \rightarrow \texttt{LOW}$
- $30.0 \le S < 60.0 \rightarrow \texttt{MEDIUM}$
- $60.0 \le S < 80.0 \rightarrow \texttt{HIGH}$ (`is_malpractice_flagged = True`)
- $S \ge 80.0 \rightarrow \texttt{CRITICAL}$ (`is_malpractice_flagged = True`)

### 4.4 Strike Enforcement, Cooldown Consolidation, Fairness Arbitration, and Isolation

Strike enforcement is owned by the Node.js Socket.IO layer ([proctoring.socket.js](../backend/src/socket/proctoring.socket.js)), keeping Python focused on perception and scoring:

1. **Duplicate & Stale Prevention:**
   - **Python side:** `routes.py` computes `is_malpractice_flagged` and `anomaly_type` exclusively from *active* temporal events and instantaneous hard violations (`phone_detected`, `examinee_verified == False`, `secondary_person`), never falling back to the decaying 30 s window score (`"other"` spam eliminated).
   - **Node side:** Terminal attempts (`status in ["terminated", "completed"]`) immediately ignore incoming events and clear `activeAudioByAttempt`. Within `STRIKE_COOLDOWN_MS` (default `15000 ms`), `consolidateSuppressedLog` updates an existing suppressed `AnomalyLog` (`strikeIssued: false`) of the same `type` by incrementing `metadata.occurrences` and prefixing `[Active Warning xN]`, avoiding database log flooding.
2. **Cross-Modality Fairness Arbitration ([proctoring.socket.js](../backend/src/socket/proctoring.socket.js#L184-L218)):**
   - Because video frames arrive every `500 ms` while audio slices arrive every `2500 ms`, a continuous vision violation could otherwise consume every strike slot right as the 15 s cooldown expires, starving ongoing audio violations.
   - When an audio violation occurs (inside or outside cooldown), Node records `activeAudioByAttempt[attemptId]` with a `4000 ms` freshness window (`ACTIVE_AUDIO_FRESHNESS_MS`); any subsequent clean audio HTTP 200 response deletes this entry immediately so ended speech never causes a delayed strike.
   - If the cooldown just expired (`elapsedMs < cooldownMs + min(3500, cooldownMs)`), the previous strike was `"vision"`, the incoming event is non-critical vision (not `prohibited_object`, `identity_mismatch`, or `multiple_faces`), and a fresh `activeAudioByAttempt` entry exists (`<= 4000 ms`), the vision event yields (`yieldedToActiveAudio: true`, logged suppressed) and the active audio violation is promoted to receive the strike.
3. **Concurrency & Session Isolation:**
   - **Node.js:** `withAttemptLock(attemptId, fn)` serializes Socket.IO anomaly handling and HTTP `/submit` per attempt, backed by atomic Mongoose `findOneAndUpdate` guards checking `strikes: session.strikes` and `status: { $nin: ["terminated", "completed"] }`.
   - **Python FastAPI:** `SessionManager` uses `vision_lock` and `audio_lock` (`threading.Lock`) to serialize calls to shared YuNet/MediaPipe/YOLOv8/Silero/Whisper model instances across AnyIO worker threads, while each `ActiveSession.lock` isolates per-candidate `TemporalEventEngine`, `ProctoringScorer`, calibration parameters, and EMA buffers.

---

## 5. Technical References

1. **YuNet Face Detector:** Wu, W., Peng, H., & Yu, S. (2023). *YuNet: A Tiny Millisecond-level Face Detector*. Machine Intelligence Research. Implementation: [face_detector.py](../services/src/intelliscreen/vision/face_detector.py).
2. **MediaPipe Face Mesh & Attention Mesh (Iris):**
   - Kartynnik, Y., Ablavatski, A., Grishchenko, I., & Grundmann, M. (2019). *Real-time Facial Surface Geometry from Monocular Video on Mobile GPUs*. CVPR Workshop on CV4ARVR.
   - Grishchenko, I., Ablavatski, A., Kartynnik, Y., Raveendran, K., & Grundmann, M. (2020). *Attention Mesh: High-fidelity Face Mesh Prediction in Real-time*. CVPR Workshop on CV4ARVR.
   - Official Docs: [Google AI Edge MediaPipe Face Landmarker](https://developers.google.com/edge/mediapipe/solutions/vision/face_landmarker). Implementation: [landmarks.py](../services/src/intelliscreen/vision/landmarks.py).
3. **Eye Aspect Ratio (EAR):** Soukupová, T., & Čech, J. (2016). *Real-Time Eye Blink Detection using Facial Landmarks*. 21st Computer Vision Winter Workshop (CVWW). Implementation: [landmarks.py](../services/src/intelliscreen/vision/landmarks.py#L100-L128).
4. **Perspective-n-Point (`cv2.solvePnP`):** OpenCV Camera Calibration & 3D Reconstruction (`calib3d`): <https://docs.opencv.org/4.8.0/d9/d0c/group__calib3d.html#ga549c2075fac14829ff4a58bc931c033d>. Implementation: [head_pose.py](../services/src/intelliscreen/vision/head_pose.py).
5. **Ultralytics YOLOv8:** Ultralytics YOLOv8 Documentation (`ultralytics/ultralytics`): <https://docs.ultralytics.com/>. Implementation: [object_detector.py](../services/src/intelliscreen/vision/object_detector.py).
6. **Silero VAD:** Silero Team (`snakers4/silero-vad`), GitHub: <https://github.com/snakers4/silero-vad>. Implementation: [vad.py](../services/src/intelliscreen/audio/vad.py).
7. **Whisper & Faster-Whisper:**
   - Radford, A., Kim, J. W., Xu, T., Brockman, G., McLeavey, C., & Sutskever, I. (2022). *Robust Speech Recognition via Large-Scale Weak Supervision*. OpenAI / arXiv.
   - SYSTRAN `faster-whisper` (CTranslate2 inference engine), GitHub: <https://github.com/SYSTRAN/faster-whisper>. Implementation: [transcriber.py](../services/src/intelliscreen/audio/transcriber.py).
