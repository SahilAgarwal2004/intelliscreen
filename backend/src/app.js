import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import mongoose from "mongoose";
import authRoutes from "./routes/auth.routes.js";
import testRoutes from "./routes/test.routes.js";
import candidateRoutes from "./routes/candidate.routes.js";
import dashboardRoutes from "./routes/dashboard.routes.js";
import { errorHandler } from "./middlewares/error.middleware.js";
import { getCorsOptions } from "./utils/cors.js";
import { fetchAiReadiness } from "./utils/aiClient.js";

const app = express();

// Global Middlewares
app.use(cors(getCorsOptions()));

app.use(express.json({ limit: "5mb" }));
app.use(express.urlencoded({ extended: true, limit: "5mb" }));
app.use(cookieParser());

// Health & Readiness Endpoints
app.get("/health", (req, res) => {
  res.status(200).json({
    status: "ok",
    service: "IntelliScreen Backend API",
    timestamp: new Date().toISOString(),
  });
});

const handleReadiness = async (req, res) => {
  const dbReady = mongoose.connection.readyState === 1;
  const ai = await fetchAiReadiness(3000);
  const aiRequiredAndReady = !ai.configured || ai.ready;
  const ready = dbReady && aiRequiredAndReady;

  return res.status(ready ? 200 : 503).json({
    ready,
    status: ready ? "ready" : "initializing",
    timestamp: new Date().toISOString(),
    database: {
      ready: dbReady,
      state: mongoose.connection.readyState,
    },
    aiService: ai,
  });
};

app.get("/ready", handleReadiness);
app.get("/api/ready", handleReadiness);

// Mount Application Routes
app.use("/api/auth", authRoutes);
app.use("/api/tests", testRoutes);
app.use("/api/candidate", candidateRoutes);
app.use("/api/dashboard", dashboardRoutes);

// Centralized Error Handler
app.use(errorHandler);

export default app;
