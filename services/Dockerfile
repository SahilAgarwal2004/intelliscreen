FROM python:3.12-slim AS base

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    INTELLISCREEN_ENV=production \
    INTELLISCREEN_STT_DEVICE=cpu \
    INTELLISCREEN_MODEL_DIR=/app/.cache/models \
    TORCH_HOME=/app/.cache/torch \
    HF_HOME=/app/.cache/huggingface \
    YOLO_CONFIG_DIR=/app/.cache/ultralytics \
    MPLCONFIGDIR=/app/.cache/matplotlib \
    PORT=8000

WORKDIR /app

# Install runtime shared libraries required by OpenCV, MediaPipe (EGL/GLESv2), CTranslate2/PyTorch CPU, and PyAV
RUN apt-get update && apt-get install -y --no-install-recommends \
    libgl1 \
    libegl1 \
    libgles2 \
    libglib2.0-0 \
    libgomp1 \
    curl \
  && rm -rf /var/lib/apt/lists/*

# Install CPU-only PyTorch first to avoid downloading CUDA/NVIDIA packages
RUN pip install --no-cache-dir --index-url https://download.pytorch.org/whl/cpu "torch>=2.0.0"

# Copy package definition and source
COPY pyproject.toml ./
COPY src ./src

# Install IntelliScreen AI package + faster-whisper (CPU int8 STT)
RUN pip install --no-cache-dir . "faster-whisper>=1.0.0"

# Create non-root user and writable cache directories for runtime model downloads
RUN groupadd --gid 10001 appgroup \
  && useradd --uid 10001 --gid appgroup --create-home --home-dir /home/appuser appuser \
  && mkdir -p /app/.cache/models /app/.cache/torch /app/.cache/huggingface /app/.cache/ultralytics /app/.cache/matplotlib \
  && chown -R appuser:appgroup /app /home/appuser

USER appuser

ARG GIT_REVISION=dev
LABEL org.opencontainers.image.title="IntelliScreen AI Service" \
      org.opencontainers.image.description="FastAPI CPU inference service (YuNet, MediaPipe, YOLOv8n, Silero VAD, Faster-Whisper) for IntelliScreen" \
      org.opencontainers.image.source="https://github.com/SahilAgarwal2004/intelliscreen" \
      org.opencontainers.image.revision="${GIT_REVISION}" \
      org.opencontainers.image.licenses="AGPL-3.0-only"

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD curl -fsS "http://127.0.0.1:${PORT:-8000}/api/v1/health" || exit 1

# Single worker preserves process-local SessionManager state and avoids duplicate model RAM
CMD ["sh", "-c", "exec uvicorn intelliscreen.api.app:app --host 0.0.0.0 --port ${PORT:-8000} --workers 1"]
