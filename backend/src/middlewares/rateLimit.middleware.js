/**
 * Lightweight in-memory sliding-window rate limiter middleware (zero external dependencies).
 */
export const createRateLimiter = ({
  windowMs = 15 * 60 * 1000,
  maxRequests = 30,
  envMaxKey = null,
  message = "Too many requests, please try again later.",
} = {}) => {
  const hits = new Map();

  // Periodic cleanup to bound map size
  const timer = setInterval(() => {
    const cutoff = Date.now() - windowMs;
    for (const [key, timestamps] of hits.entries()) {
      const fresh = timestamps.filter((t) => t > cutoff);
      if (fresh.length === 0) {
        hits.delete(key);
      } else {
        hits.set(key, fresh);
      }
    }
  }, Math.min(windowMs, 60_000));
  if (typeof timer.unref === "function") {
    timer.unref();
  }

  return (req, res, next) => {
    const limit =
      envMaxKey && process.env[envMaxKey]
        ? parseInt(process.env[envMaxKey], 10)
        : maxRequests;

    const ip = req.ip || req.socket?.remoteAddress || "unknown";
    const key = `${req.baseUrl}:${req.path}:${ip}`;
    const now = Date.now();
    const cutoff = now - windowMs;

    const existing = (hits.get(key) || []).filter((t) => t > cutoff);
    if (existing.length >= limit) {
      const retryAfterSec = Math.max(1, Math.ceil((existing[0] + windowMs - now) / 1000));
      res.setHeader("Retry-After", String(retryAfterSec));
      return res.status(429).json({
        success: false,
        statusCode: 429,
        message,
      });
    }

    existing.push(now);
    hits.set(key, existing);
    next();
  };
};
