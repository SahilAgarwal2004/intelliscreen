# IntelliScreen Technical Documentation

This directory contains the comprehensive technical documentation for **IntelliScreen**, a context-aware, multimodal AI proctoring and online assessment platform, verified against baseline commit `0476754d6a52910ecccd3340b8bb611ceda563b8`.

All technical descriptions, schemas, routes, thresholds, equations, and test results in these documents are derived directly from the repository source code and recorded execution evidence.

## Documentation Index and Recommended Reading Order

| Order | Document | Purpose & Major Contents |
| :---: | :--- | :--- |
| 1 | [PROJECT_OVERVIEW.md](./PROJECT_OVERVIEW.md) | Abstract, background, problem statement, motivation, objectives, scope, proposed multimodal solution, functional/non-functional requirements, technology stack, technical feasibility, team contributions, and conclusion/future scope. |
| 2 | [SYSTEM_ARCHITECTURE.md](./SYSTEM_ARCHITECTURE.md) | Three-service architecture (React/Vite, Node.js/Express/MongoDB, Python/FastAPI), data flows, session management, strike enforcement, educator analytics, repository module breakdown, and 7 Mermaid architecture/workflow/sequence diagrams. |
| 3 | [AI_METHODOLOGY.md](./AI_METHODOLOGY.md) | Deep technical specification of the Computer Vision pipeline (YuNet, Haar fallback, MediaPipe 478 landmarks, EAR, PnP 3D head pose, gaze estimation, calibration, EMA, hysteresis, YOLOv8n), Audio Intelligence pipeline (PyAV, acoustic features, Silero VAD, spectral fallback, Faster-Whisper, keyword scanning), and Temporal Reasoning & Scoring (`SlidingWindowBuffer`, state machines, `ProctoringScorer`, Node arbitration), including formulas, pseudocode, and verified references. |
| 4 | [SYSTEM_IMPLEMENTATION.md](./SYSTEM_IMPLEMENTATION.md) | Detailed implementation of the React frontend, Node.js/Express backend, Socket.IO server, end-to-end lifecycle integration, and environment/startup reference. |
| 5 | [API_AND_DATABASE.md](./API_AND_DATABASE.md) | Complete REST API reference (Node.js & FastAPI), Socket.IO event catalog, Mongoose Entity-Relationship diagram, and full collection data dictionary with constraints and status values. |
| 6 | [TESTING_AND_RESULTS.md](./TESTING_AND_RESULTS.md) | Automated unit, regression, API/security, browser E2E, and real-media verification methodology; verified check counts (247 combined checks across 4 suites); performance benchmarking setup; engineering challenges & fixes; and explicit boundaries of unrecorded metrics. |
| 7 | [SECURITY_AND_LIMITATIONS.md](./SECURITY_AND_LIMITATIONS.md) | Implemented authentication, authorization, rate limiting, CORS, and biometric data minimization safeguards; technical, fairness, and scalability limitations; and demonstration vs. production readiness gap analysis. |
| 8 | [DEPLOYMENT_GUIDE.md](./DEPLOYMENT_GUIDE.md) | Phase 3.1 containerization, Azure Container Apps Consumption architecture, Vercel & MongoDB Atlas configuration, model licensing/caching, cold-start readiness, and cost-protection guide. |

## Repository Quick Reference

- **Repository:** <https://github.com/SahilAgarwal2004/intelliscreen>
- **Verified Commit:** `0476754d6a52910ecccd3340b8bb611ceda563b8`
- **Root Installation & Run Guide:** [../README.md](../README.md)
- **Services:**
  - Frontend SPA: [../frontend/](../frontend/) (React 19 + Vite, port `5173`)
  - Backend API & Socket.IO Server: [../backend/](../backend/) (Express 5 + Mongoose + Socket.IO, port `5001`)
  - Python AI/ML Microservice: [../services/](../services/) (FastAPI + Uvicorn, port `8000`)
