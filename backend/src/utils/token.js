import jwt from "jsonwebtoken";

export const getJwtSecret = () => {
  const secret = process.env.JWT_SECRET;
  if (!secret || !secret.trim()) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("JWT_SECRET environment variable must be set in production");
    }
    return "intelliscreen_jwt_secret_key_default";
  }
  return secret;
};

export const generateAccessToken = (user) => {
  return jwt.sign(
    {
      _id: user._id,
      email: user.email,
      role: user.role,
      name: user.name,
    },
    getJwtSecret(),
    {
      expiresIn: process.env.JWT_EXPIRES_IN || "7d",
    }
  );
};

export const generateCandidateToken = ({ attemptId, sessionId, candidateId }) => {
  return jwt.sign(
    {
      attemptId: String(attemptId),
      sessionId: String(sessionId),
      candidateId: String(candidateId),
      scope: "candidate_attempt",
    },
    getJwtSecret(),
    {
      expiresIn: "12h",
    }
  );
};

export const verifyCandidateToken = (token) => {
  const decoded = jwt.verify(token, getJwtSecret());
  if (!decoded || decoded.scope !== "candidate_attempt" || !decoded.attemptId || !decoded.sessionId) {
    throw new Error("Invalid candidate attempt token");
  }
  return decoded;
};
