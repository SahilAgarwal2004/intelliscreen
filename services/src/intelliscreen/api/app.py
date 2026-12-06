"""FastAPI application factory for IntelliScreen AI Proctoring Service."""

from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from intelliscreen.api.routes import manager, router
from intelliscreen.config.settings import get_settings


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """Begin non-blocking AI pipeline initialization when the server starts."""
    manager.start_async_initialization()
    yield


def _parse_cors_origins(raw: str, env: str) -> list[str]:
    stripped = (raw or "").strip()
    if not stripped:
        return []
    if stripped == "*":
        return [] if env == "production" else ["*"]
    return [origin.strip() for origin in stripped.split(",") if origin.strip()]


def create_app() -> FastAPI:
    """Instantiate and configure the IntelliScreen FastAPI application."""
    settings = get_settings()
    app = FastAPI(
        title="IntelliScreen — AI Proctoring Service",
        description=(
            "Real-time, context-aware AI proctoring backend for online MCQ & text-based assessments. "
            "Ingests WebRTC video frames and outputs instant behavioral alerts and explainable suspicion scores."
        ),
        version="0.1.0",
        lifespan=lifespan,
    )

    allowed_origins = _parse_cors_origins(settings.cors_origins, settings.env)
    if allowed_origins:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=allowed_origins,
            allow_credentials=allowed_origins != ["*"],
            allow_methods=["*"],
            allow_headers=["*"],
        )

    app.include_router(router)
    return app


app = create_app()
