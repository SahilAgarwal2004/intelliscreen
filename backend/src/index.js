import http from "http";
import dotenv from "dotenv";
import mongoose from "mongoose";
import connectDB from "./db/index.js";
import app from "./app.js";
import { initializeSocket } from "./socket/proctoring.socket.js";
import { getJwtSecret } from "./utils/token.js";
import { validateCorsConfig } from "./utils/cors.js";
import { cleanupAbandonedSessions } from "./utils/aiClient.js";

dotenv.config({
  path: "./.env",
});

// Fail fast on startup if required production security config is missing
getJwtSecret();
validateCorsConfig();

const PORT = process.env.PORT || 5001;

// Create standard HTTP server wrapping Express app
const server = http.createServer(app);

// Initialize real-time Socket.IO proctoring engine
const io = initializeSocket(server);

const cleanupIntervalMs = parseInt(process.env.SESSION_CLEANUP_INTERVAL_MS || "60000", 10);
let cleanupTimer = null;

connectDB()
  .then(() => {
    server.listen(PORT, () => {
      console.log(`🚀 IntelliScreen Server is running on port: ${PORT}`);
    });

    if (cleanupIntervalMs > 0) {
      cleanupTimer = setInterval(() => {
        cleanupAbandonedSessions().catch((err) => {
          console.warn("[Cleanup] Abandoned session cleanup warning:", err.message);
        });
      }, cleanupIntervalMs);
      if (typeof cleanupTimer.unref === "function") {
        cleanupTimer.unref();
      }
    }
  })
  .catch((err) => {
    console.error("Failed to connect to the database:", err.message);
  });

let shuttingDown = false;
const gracefulShutdown = (signal) => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[Server] Received ${signal}. Shutting down gracefully...`);
  if (cleanupTimer) clearInterval(cleanupTimer);

  const forceTimer = setTimeout(() => {
    console.error("[Server] Forced exit after shutdown timeout.");
    process.exit(1);
  }, 10_000);
  if (typeof forceTimer.unref === "function") {
    forceTimer.unref();
  }

  io.close(() => {
    server.close(async () => {
      try {
        if (mongoose.connection.readyState !== 0) {
          await mongoose.connection.close();
        }
      } catch (err) {
        console.warn("[Server] MongoDB close warning:", err.message);
      }
      clearTimeout(forceTimer);
      process.exit(0);
    });
  });
};

process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));
