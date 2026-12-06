import { createRequire } from "module";
import User from "../backend/src/models/User.js";
import Test from "../backend/src/models/Test.js";

const require = createRequire(new URL("../backend/package.json", import.meta.url));
const bcrypt = require("bcrypt");
const mongoose = User.base;

const LOCAL_URI = "mongodb://127.0.0.1:27017/intelliscreen";
const DEMO_EDUCATOR = {
  name: "Dr. Maya Rao (Demo)",
  email: "demo.educator@intelliscreen.local",
  password: process.env.DEMO_EDUCATOR_PASSWORD || "DemoPass2026!",
  role: "educator",
};
const DEMO_SHARE_CODE = "cs301demo2026";
const DEMO_TEST_TITLE = "CS-301 Distributed Systems Midterm (Demo)";

async function main() {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Refusing to seed demo educator/assessment when NODE_ENV=production.");
  }

  const uri = process.env.DEMO_MONGO_URI || LOCAL_URI;
  if (!uri.startsWith("mongodb://127.0.0.1:") && !uri.startsWith("mongodb://localhost:")) {
    throw new Error(`Refusing to seed non-local database URI: ${uri}`);
  }

  await mongoose.connect(uri, { dbName: "intelliscreen", serverSelectionTimeoutMS: 5000 });

  let educator = await User.findOne({ email: DEMO_EDUCATOR.email });
  if (!educator) {
    const hashedPassword = await bcrypt.hash(DEMO_EDUCATOR.password, 10);
    educator = await User.create({
      name: DEMO_EDUCATOR.name,
      email: DEMO_EDUCATOR.email,
      password: hashedPassword,
      role: DEMO_EDUCATOR.role,
    });
    console.log(`[Seed] Created demo educator account: ${DEMO_EDUCATOR.email}`);
  } else {
    console.log(`[Seed] Verified existing persistent demo educator: ${DEMO_EDUCATOR.email}`);
  }

  let demoTest = await Test.findOne({ shareableLink: DEMO_SHARE_CODE });
  if (!demoTest) {
    demoTest = await Test.create({
      title: DEMO_TEST_TITLE,
      description:
        "Fictional demonstration examination for live IntelliScreen proctoring walkthrough.",
      createdBy: educator._id,
      duration: 30,
      maxAttempts: 5,
      isActive: true,
      shareableLink: DEMO_SHARE_CODE,
      questions: [
        {
          questionText: "Which theorem states a distributed store cannot simultaneously guarantee Consistency, Availability, and Partition Tolerance?",
          options: ["Amdahl's Law", "CAP Theorem", "Little's Law", "FLP Impossibility"],
          correctAnswer: 1,
          marks: 2,
        },
        {
          questionText: "In Raft consensus, which node role handles client log replication requests in normal operation?",
          options: ["Follower", "Candidate", "Leader", "Observer"],
          correctAnswer: 2,
          marks: 2,
        },
        {
          questionText: "What does an exponential moving average (EMA) filter primarily reduce in real-time gaze tracking?",
          options: ["Database latency", "Frame-to-frame landmark jitter", "Model file size", "Audio sample rate"],
          correctAnswer: 1,
          marks: 2,
        },
        {
          questionText: "Which HTTP status code does the AI service return if a session was lost after restart while strict session continuity is requested?",
          options: ["200 OK", "401 Unauthorized", "409 Conflict", "500 Internal Server Error"],
          correctAnswer: 2,
          marks: 2,
        },
        {
          questionText: "In IntelliScreen's three-strike policy, how is the baseline reference photo handled upon test submission or termination?",
          options: [
            "Archived permanently in cloud storage",
            "Publicly exposed in analytics",
            "Scrubbed (set to null) from the session record",
            "Sent back to candidate localStorage",
          ],
          correctAnswer: 2,
          marks: 2,
        },
      ],
    });
    console.log(`[Seed] Created demo assessment: "${DEMO_TEST_TITLE}" (code: ${demoTest.shareableLink})`);
  } else {
    console.log(`[Seed] Verified existing persistent demo assessment: "${demoTest.title}" (code: ${demoTest.shareableLink})`);
  }

  await mongoose.disconnect();
}

main().catch((err) => {
  console.error("[Seed Error]", err.message);
  process.exit(1);
});
