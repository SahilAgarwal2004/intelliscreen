/**
 * Centralized CORS configuration for Express and Socket.IO.
 * Enforces explicit origin allowlisting in production.
 */
export const parseAllowedOrigins = () => {
  const raw = process.env.CORS_ORIGIN;
  if (!raw || !raw.trim()) {
    return "*";
  }
  const trimmed = raw.trim();
  if (trimmed === "*") {
    return "*";
  }
  return trimmed
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
};

export const validateCorsConfig = () => {
  const allowed = parseAllowedOrigins();
  if (process.env.NODE_ENV === "production") {
    if (allowed === "*" || (Array.isArray(allowed) && allowed.length === 0)) {
      throw new Error("CORS_ORIGIN must be explicitly set (not '*') in production");
    }
  }
  return allowed;
};

export const getCorsOptions = () => {
  const allowed = validateCorsConfig();
  return {
    origin: allowed === "*" ? true : allowed,
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  };
};
