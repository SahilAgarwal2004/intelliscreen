# Third-Party Notices & Attributions

IntelliScreen's original application source code is licensed under **GNU Affero General Public License v3.0 only (`AGPL-3.0-only`)** (see [LICENSE](./LICENSE)). This project builds upon third-party open-source libraries, pre-trained machine learning models, and container base images whose respective copyrights, licenses, and terms remain with their original authors and are **not** relicensed by IntelliScreen.

## Pre-Trained Models & AI Frameworks (`services/`)

| Component | Upstream Project / Author | License | Notes |
| :--- | :--- | :--- | :--- |
| **Ultralytics / YOLOv8n (`yolov8n.pt`)** | Ultralytics (<https://www.ultralytics.com/license>) | **AGPL-3.0** | `ultralytics` Python package installed in the AI container image; `yolov8n.pt` weights downloaded at runtime. Commercial license available separately from Ultralytics. |
| **PyTorch & TorchVision** | Linux Foundation / PyTorch Contributors | **BSD-3-Clause** (and bundled permissive components) | CPU-only build (`https://download.pytorch.org/whl/cpu`). |
| **MediaPipe FaceLandmarker (`face_landmarker.task`)** | Google LLC | **Apache-2.0** | 478 3D face landmarks downloaded at runtime. |
| **YuNet (`face_detection_yunet_2023mar.onnx`)** | OpenCV Zoo / Shiqi Yu et al. | **MIT** | Lightweight ONNX face detector downloaded at runtime. |
| **OpenCV (`opencv-python`, `opencv-contrib-python`)** | OpenCV Team | **Apache-2.0** | Computer vision primitives and YuNet ONNX runtime integration. |
| **Silero VAD (`snakers4/silero-vad`)** | Silero Team | **MIT** | Voice Activity Detection downloaded at runtime via Torch Hub. |
| **Faster-Whisper & CTranslate2** | Systran / Guillaume Klein | **MIT** | `base.en` int8 quantized speech-to-text model cached at runtime from Hugging Face. |
| **ONNX Runtime** | Microsoft Corporation | **MIT** | Inference engine dependency. |
| **Hugging Face Hub (`huggingface-hub`)** | Hugging Face | **Apache-2.0** | Model download & caching client. |
| **PyAV (`av`) & Bundled FFmpeg** | PyAV Contributors / FFmpeg Developers | **BSD-3-Clause** (`av`), **LGPL-2.1+ / GPL** (FFmpeg codecs depending on wheel build) | Binary `av` PyPI wheel bundles FFmpeg shared libraries for decoding WebM/Opus audio chunks without external binaries. |
| **FastAPI / Pydantic / NumPy** | Tiangolo / Pydantic Services / NumPy Developers | **MIT** / **BSD-3-Clause** | API framework, validation, and array compute. |

## Backend & Frontend Dependencies (`backend/`, `frontend/`)

- **Express, Socket.IO, Mongoose, Axios, Cors, Cookie-Parser, JsonWebToken, Bcrypt:** MIT / BSD / Apache-2.0.
- **React 19, Vite, Lucide React:** MIT / ISC.

## Container Base Images & OS Runtime Libraries

- **Backend image (`backend/Dockerfile`):** Based on `node:22-alpine` (Node.js MIT; Alpine Linux apk packages including musl/libstdc++).
- **AI image (`services/Dockerfile`):** Based on `python:3.12-slim-bookworm` (PSF License; Debian GNU/Linux Bookworm packages including `libgl1`, `libegl1`, `libgles2`, `libglib2.0-0`, `libgomp1`, `curl`).
- Complete corresponding source code for Debian and Alpine system packages is provided by their respective upstream distribution repositories (`deb.debian.org` and `dl-cdn.alpinelinux.org`).
