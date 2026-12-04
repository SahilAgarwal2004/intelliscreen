import { Router } from "express";
import { register, login, getMe } from "../controllers/auth.controller.js";
import { verifyJWT } from "../middlewares/auth.middleware.js";
import { createRateLimiter } from "../middlewares/rateLimit.middleware.js";

const router = Router();

const authLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 30,
  envMaxKey: "AUTH_RATE_LIMIT_MAX",
  message: "Too many authentication attempts. Please try again later.",
});

router.post("/register", authLimiter, register);
router.post("/login", authLimiter, login);
router.get("/me", verifyJWT, getMe);

export default router;
