import jwt from "jsonwebtoken";
import User from "../models/User.js";
import { ApiError } from "../utils/ApiError.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { getJwtSecret, verifyCandidateToken } from "../utils/token.js";

export const verifyJWT = asyncHandler(async (req, res, next) => {
  const token =
    req.cookies?.accessToken ||
    req.header("Authorization")?.replace("Bearer ", "");

  if (!token) {
    throw new ApiError(401, "Unauthorized request: No token provided");
  }

  try {
    const decodedToken = jwt.verify(token, getJwtSecret());

    const user = await User.findById(decodedToken._id).select("-password");

    if (!user) {
      throw new ApiError(401, "Invalid token: User not found");
    }

    req.user = user;
    next();
  } catch (error) {
    throw new ApiError(401, error?.message || "Invalid Access Token");
  }
});

export const authorizeRoles = (...roles) => {
  return (req, res, next) => {
    if (!roles.includes(req.user?.role)) {
      throw new ApiError(
        403,
        `Access denied: Role '${req.user?.role}' is not authorized to access this resource`
      );
    }
    next();
  };
};

export const verifyCandidateAttempt = asyncHandler(async (req, res, next) => {
  const candidateToken =
    req.header("X-Candidate-Token") ||
    req.header("Authorization")?.replace("Bearer ", "");

  if (!candidateToken) {
    throw new ApiError(401, "Unauthorized candidate request: Missing attempt token");
  }

  let decoded;
  try {
    decoded = verifyCandidateToken(candidateToken);
  } catch {
    throw new ApiError(401, "Invalid or expired candidate attempt token");
  }

  const targetAttemptId = req.body?.attemptId || req.params?.attemptId;
  if (targetAttemptId && String(decoded.attemptId) !== String(targetAttemptId)) {
    throw new ApiError(403, "Access denied: Token does not match requested attempt");
  }

  req.candidateAuth = decoded;
  next();
});
