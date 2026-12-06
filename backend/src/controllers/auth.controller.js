import bcrypt from "bcrypt";
import crypto from "crypto";
import User from "../models/User.js";
import { ApiError } from "../utils/ApiError.js";
import { ApiResponse } from "../utils/ApiResponse.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { generateAccessToken } from "../utils/token.js";

const safeStringEqual = (a, b) => {
  const bufA = Buffer.from(String(a || ""), "utf8");
  const bufB = Buffer.from(String(b || ""), "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
};

// @desc    Register a new admin/educator
// @route   POST /api/auth/register
// @access  Public (configurable via ALLOW_PUBLIC_REGISTRATION / EDUCATOR_INVITE_CODE)
export const register = asyncHandler(async (req, res) => {
  if (String(process.env.ALLOW_PUBLIC_REGISTRATION || "").toLowerCase() === "false") {
    throw new ApiError(403, "Public educator registration is disabled on this deployment.");
  }

  const requiredInvite = (process.env.EDUCATOR_INVITE_CODE || "").trim();
  if (requiredInvite) {
    const providedInvite = String(
      req.body?.inviteCode || req.headers["x-educator-invite-code"] || ""
    ).trim();
    if (!providedInvite || !safeStringEqual(providedInvite, requiredInvite)) {
      throw new ApiError(403, "Valid educator invite code is required to register.");
    }
  }

  const { name, email, password, role } = req.body || {};

  if (
    typeof name !== "string" ||
    typeof email !== "string" ||
    typeof password !== "string" ||
    !name.trim() ||
    !email.trim() ||
    !password
  ) {
    throw new ApiError(400, "Name, email, and password are required");
  }

  if (password.length < 6) {
    throw new ApiError(400, "Password must be at least 6 characters long");
  }

  if (role && role !== "educator") {
    throw new ApiError(
      403,
      "Public registration only permits educator accounts; admin accounts cannot be self-registered"
    );
  }

  const existingUser = await User.findOne({ email: email.toLowerCase().trim() });
  if (existingUser) {
    throw new ApiError(409, "A user with this email already exists");
  }

  const saltRounds = 10;
  const hashedPassword = await bcrypt.hash(password, saltRounds);

  const user = await User.create({
    name: name.trim(),
    email: email.toLowerCase().trim(),
    password: hashedPassword,
    role: "educator",
  });

  const createdUser = await User.findById(user._id).select("-password");
  if (!createdUser) {
    throw new ApiError(500, "Failed to create user");
  }

  const token = generateAccessToken(createdUser);

  return res.status(201).json(
    new ApiResponse(
      201,
      {
        user: createdUser,
        token,
      },
      "Account registered successfully"
    )
  );
});

// @desc    Login admin/educator
// @route   POST /api/auth/login
// @access  Public
export const login = asyncHandler(async (req, res) => {
  const { email, password } = req.body || {};

  if (typeof email !== "string" || typeof password !== "string" || !email.trim() || !password) {
    throw new ApiError(400, "Email and password are required");
  }

  const user = await User.findOne({ email: email.toLowerCase().trim() });
  if (!user) {
    throw new ApiError(401, "Invalid email or password");
  }

  const isPasswordValid = await bcrypt.compare(password, user.password);
  if (!isPasswordValid) {
    throw new ApiError(401, "Invalid email or password");
  }

  const loggedInUser = await User.findById(user._id).select("-password");
  const token = generateAccessToken(loggedInUser);

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        user: loggedInUser,
        token,
      },
      "Logged in successfully"
    )
  );
});

// @desc    Get current user profile
// @route   GET /api/auth/me
// @access  Private (Admin / Educator)
export const getMe = asyncHandler(async (req, res) => {
  return res
    .status(200)
    .json(new ApiResponse(200, req.user, "User profile fetched successfully"));
});
