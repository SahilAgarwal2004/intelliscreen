/**
 * Reproducible Browser End-to-End QA Suite for IntelliScreen.
 *
 * Verifies:
 *  - Educator Auth + Test Creation + Separate Copy Code vs Copy Link clipboard behavior
 *  - Invalid/non-face baseline rejection in live Candidate Check-In
 *  - Valid face Y4M check-in, retake, confirmation, exam completion & refresh persistence
 *  - Transition Y4M (valid face check-in -> face absence) real AI 3-strike termination & Analytics
 *  - Denied camera/mic error handling + zero console/page/network errors
 */
import { createRequire } from "module";
import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const pwPath = process.env.PW_PATH || "/tmp/qa_pw/node_modules/playwright-core/package.json";
const require = createRequire(fs.existsSync(pwPath) ? pwPath : import.meta.url);
const { chromium } = require("playwright-core");

const FRONTEND_URL = process.env.FRONTEND_URL || "http://localhost:5173";
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

let passed = 0;
let failed = 0;

function check(cond, label, detail = "") {
  if (cond) {
    passed++;
    console.log(`  PASS: ${label}`);
  } else {
    failed++;
    console.error(`  FAIL: ${label}${detail ? ` (${detail})` : ""}`);
  }
}

function generateY4mFixtures(validPath, transitionPath) {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const sampleFace = path.join(repoRoot, "services", "tests", "fixtures", "sample_face.jpg");
  const pyBin = path.join(repoRoot, "services", ".venv", "bin", "python");

  const pyScript = `
import cv2, numpy as np, sys
img = cv2.imread(${JSON.stringify(sampleFace)})
img = cv2.resize(img, (640, 480))
yuv_face = cv2.cvtColor(img, cv2.COLOR_BGR2YUV_I420).tobytes()
black = np.zeros((480, 640, 3), dtype=np.uint8)
yuv_black = cv2.cvtColor(black, cv2.COLOR_BGR2YUV_I420).tobytes()

header = b"YUV4MPEG2 W640 H480 F10:1 Ip A1:1 C420jpeg\\n"
frame_hdr = b"FRAME\\n"

# 1. Pure valid face loop (3 seconds at 10fps)
with open(${JSON.stringify(validPath)}, "wb") as f:
    f.write(header)
    for _ in range(30):
        f.write(frame_hdr + yuv_face)

# 2. Valid face (6 seconds for check-in) followed by 60 seconds blank/away frames
with open(${JSON.stringify(transitionPath)}, "wb") as f:
    f.write(header)
    for _ in range(60):
        f.write(frame_hdr + yuv_face)
    for _ in range(600):
        f.write(frame_hdr + yuv_black)
`;
  execFileSync(pyBin, ["-c", pyScript], { stdio: "pipe" });
}

async function runBrowserQA() {
  console.log("=== IntelliScreen Real Browser E2E QA (Real Face Y4M + Invalid Fixtures) ===");
  const ts = Date.now();
  const validY4m = `/tmp/qa_valid_face_${ts}.y4m`;
  const transitionY4m = `/tmp/qa_transition_face_${ts}.y4m`;
  const invalidProfile = `/tmp/qa_chrome_invalid_${ts}`;
  const validProfile = `/tmp/qa_chrome_valid_${ts}`;
  const strikeProfile = `/tmp/qa_chrome_strike_${ts}`;
  const deniedProfile = `/tmp/qa_chrome_denied_${ts}`;

  generateY4mFixtures(validY4m, transitionY4m);

  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];

  const attachObservers = (page) => {
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));
    page.on("requestfailed", (req) =>
      failedRequests.push(`${req.method()} ${req.url()}: ${req.failure()?.errorText}`)
    );
    page.on("dialog", async (dialog) => {
      await dialog.accept();
    });
  };

  let contextInvalid;
  let contextValid;
  let contextStrike;
  let contextDenied;

  try {
    // ── CONTEXT 1: Educator Dashboard Clipboard + Invalid Baseline Check-In Rejection ──
    contextInvalid = await chromium.launchPersistentContext(invalidProfile, {
      executablePath: CHROME_PATH,
      headless: true,
      args: [
        "--use-fake-ui-for-media-stream",
        "--use-fake-device-for-media-stream",
        "--no-first-run",
        "--no-default-browser-check",
      ],
    });
    await contextInvalid.grantPermissions(["clipboard-read", "clipboard-write", "camera", "microphone"], {
      origin: FRONTEND_URL,
    });
    const page = contextInvalid.pages()[0] || (await contextInvalid.newPage());
    attachObservers(page);

    await page.goto(FRONTEND_URL, { waitUntil: "networkidle" });
    check(await page.locator("text=IntelliScreen").first().isVisible(), "Landing page renders IntelliScreen");

    // Register & auth flow
    await page.getByRole("button", { name: "Educator Login" }).first().click();
    await page.getByRole("button", { name: "Register" }).click();
    const eduEmail = `qa_edu_${ts}@intelliscreen.dev`;
    await page.getByPlaceholder("e.g. Dr. Alan Turing").fill("QA Educator");
    await page.getByPlaceholder("name@institution.edu").fill(eduEmail);
    await page.getByPlaceholder("••••••••••••").fill("Password123!");
    await page.locator('form button[type="submit"]').click();
    await page.waitForSelector("text=Educator Control Center", { timeout: 10000 });
    check(true, "Educator registration navigates to Educator Dashboard");

    await page.locator("header button").last().click();
    await page.waitForSelector("text=Educator Login", { timeout: 5000 });
    check(true, "Educator logout returns to public view");

    await page.getByRole("button", { name: "Educator Login" }).first().click();
    await page.getByPlaceholder("name@institution.edu").fill(eduEmail);
    await page.getByPlaceholder("••••••••••••").fill("WrongPass!");
    await page.locator('form button[type="submit"]').click();
    await page.waitForSelector("text=Invalid email or password", { timeout: 5000 });
    check(true, "Invalid login shows error banner");

    await page.getByPlaceholder("••••••••••••").fill("Password123!");
    await page.locator('form button[type="submit"]').click();
    await page.waitForSelector("text=Educator Control Center", { timeout: 10000 });
    check(true, "Valid login succeeds");

    // Create assessment
    await page.getByRole("button", { name: /Create New Assessment/i }).click();
    await page.getByPlaceholder(/Distributed Systems/i).fill("Browser E2E Midterm");
    await page.getByPlaceholder("Enter multiple-choice question prompt here...").first().fill("What is 2 + 2?");
    await page.getByPlaceholder("Option A").first().fill("3");
    await page.getByPlaceholder("Option B").first().fill("4");
    await page.getByPlaceholder("Option C").first().fill("5");
    await page.getByPlaceholder("Option D").first().fill("6");
    await page.locator('input[type="radio"][name="correct_answer_0"]').nth(1).check();
    await page.getByRole("button", { name: /Publish Assessment/i }).click();
    await page.waitForSelector("text=Browser E2E Midterm", { timeout: 10000 });

    const shareCode = (await page.locator('[data-testid="test-share-code"]').first().innerText()).trim();
    const displayedUrl = (await page.locator('[data-testid="test-share-url"]').first().innerText()).trim();
    check(shareCode.length >= 6 && displayedUrl.endsWith(`/test/${shareCode}`), `Displayed separate code (${shareCode}) and link (${displayedUrl})`);

    // Clipboard separation check: Copy Code vs Copy Link
    await page.getByRole("button", { name: /^Copy Code$/i }).first().click();
    await page.waitForSelector("text=Code copied", { timeout: 4000 });
    const clipCode = await page.evaluate(() => navigator.clipboard.readText());
    check(clipCode === shareCode, "Copy Code copies ONLY the exact test code", `clipboard=${clipCode}`);

    await page.getByRole("button", { name: /^Copy Link$/i }).first().click();
    await page.waitForSelector("text=Link copied", { timeout: 4000 });
    const clipLink = await page.evaluate(() => navigator.clipboard.readText());
    check(clipLink === `${FRONTEND_URL}/test/${shareCode}`, "Copy Link copies full test URL", `clipboard=${clipLink}`);

    // Logout educator
    await page.locator("header button").last().click();
    await page.waitForSelector("text=Candidate Portal", { timeout: 5000 });

    // Candidate Portal: invalid test code
    await page.getByRole("button", { name: "Candidate Portal" }).first().click();
    await page.getByPlaceholder("e.g. a19dbcf7cbec").fill("invalid_xyz_code");
    await page.getByRole("button", { name: "Lookup" }).click();
    await page.waitForSelector("text=Test not found", { timeout: 5000 });
    check(true, "Invalid test code displays error message");

    // Candidate Portal with invalid fake bouncing-dot camera -> baseline MUST be rejected
    await page.getByPlaceholder("e.g. a19dbcf7cbec").fill(shareCode);
    await page.getByRole("button", { name: "Lookup" }).click();
    await page.waitForSelector("text=Browser E2E Midterm", { timeout: 5000 });
    await page.getByPlaceholder("Jane Doe").fill("Invalid Cam Candidate");
    await page.getByPlaceholder("jane@university.edu").fill(`invalid_cam_${ts}@test.edu`);
    await page.locator('form button[type="submit"]').click();
    await page.getByRole("button", { name: /Grant Camera & Mic/i }).click();
    await page.waitForSelector('[data-testid="baseline-feedback"]', { timeout: 6000 });
    await page.waitForTimeout(1600);
    const reviewDisabled = await page.getByRole("button", { name: /Review Identity Photo/i }).isDisabled();
    check(reviewDisabled, "Non-face bouncing-dot camera is rejected (Review Identity Photo disabled)");

    await page.getByRole("button", { name: /Capture Photo/i }).click();
    await page.waitForTimeout(1200);
    const reviewStillDisabled = await page.getByRole("button", { name: /Review Identity Photo/i }).isDisabled();
    const feedbackMsg = await page.locator('[data-testid="baseline-feedback"]').innerText();
    check(
      reviewStillDisabled && feedbackMsg.length > 0,
      `Manual capture on non-face frame rejected with live message: "${feedbackMsg}"`
    );
    await contextInvalid.close();
    contextInvalid = null;

    // ── CONTEXT 2: Valid Face Y4M Check-In -> Retake -> Exam Completion -> Refresh Restore -> Submit ──
    contextValid = await chromium.launchPersistentContext(validProfile, {
      executablePath: CHROME_PATH,
      headless: true,
      args: [
        "--use-fake-ui-for-media-stream",
        "--use-fake-device-for-media-stream",
        `--use-file-for-fake-video-capture=${validY4m}`,
        "--no-first-run",
        "--no-default-browser-check",
      ],
    });
    const vPage = contextValid.pages()[0] || (await contextValid.newPage());
    attachObservers(vPage);
    const wsFramesSent = [];
    vPage.on("websocket", (ws) => {
      ws.on("framesent", (f) => wsFramesSent.push(String(f.payload).slice(0, 80)));
    });

    await vPage.goto(`${FRONTEND_URL}/test/${shareCode}`, { waitUntil: "networkidle" });
    await vPage.waitForSelector("text=Browser E2E Midterm", { timeout: 6000 });
    await vPage.getByPlaceholder("Jane Doe").fill("Alice BrowserQA");
    await vPage.getByPlaceholder("jane@university.edu").fill(`alice_${ts}@test.edu`);
    await vPage.locator('form button[type="submit"]').click();

    await vPage.getByRole("button", { name: /Grant Camera & Mic/i }).click();
    await vPage.waitForSelector("button:has-text('Retake Photo')", { timeout: 12000 });
    check(true, "Valid real-face Y4M auto-captures after live validation stability check");

    await vPage.getByRole("button", { name: /Retake Photo/i }).click();
    await vPage.waitForSelector("button:has-text('Review Identity Photo'):not([disabled])", { timeout: 12000 });
    check(true, "Retake Photo re-validates real face and captures cleanly");

    await vPage.getByRole("button", { name: /Review Identity Photo/i }).click();
    await vPage.waitForSelector("text=Is this you?", { timeout: 5000 });
    await vPage.getByRole("button", { name: /Yes, This Is Me/i }).click();
    await vPage.waitForSelector("button:has-text('Recalibrate Gaze')", { timeout: 5000 });
    check(true, "Screen-viewing gaze calibration step displayed cleanly");
    await vPage.getByRole("button", { name: /Begin Proctored Examination/i }).click();

    await vPage.waitForSelector("text=What is 2 + 2?", { timeout: 10000 });
    check(true, "Verified baseline allows entering active proctored exam");

    const timerText1 = await vPage.locator("header").innerText();
    check(/\d{2}:\d{2}/.test(timerText1), "Countdown timer visible in ExamSession header");

    await vPage.locator("text=4").first().click();
    await vPage.waitForTimeout(3000);
    check(wsFramesSent.some((s) => s.includes("media_frame")), "Browser streams media_frame over Socket.IO");
    check(wsFramesSent.some((s) => s.includes("audio_chunk")), "Browser streams audio_chunk over Socket.IO");

    await vPage.reload({ waitUntil: "networkidle" });
    await vPage.waitForSelector("text=What is 2 + 2?", { timeout: 10000 });
    check(true, "Page refresh restores authenticated ExamSession cleanly");

    await vPage.getByRole("button", { name: /Submit Exam/i }).click();
    await vPage.waitForSelector("text=Assessment Submitted Successfully", { timeout: 10000 });
    await vPage.waitForSelector("text=100%", { timeout: 5000 });
    check((await vPage.locator("video").count()) === 0, "ProctorCamera unmounted cleanly after manual submission");
    check(true, "Manual submission calculates and displays 100% score");
    await contextValid.close();
    contextValid = null;

    // ── CONTEXT 3: Valid Face Check-In -> Candidate Walks Away -> Real AI Strikes 1-3 + Educator Analytics ──
    contextStrike = await chromium.launchPersistentContext(strikeProfile, {
      executablePath: CHROME_PATH,
      headless: true,
      args: [
        "--use-fake-ui-for-media-stream",
        "--use-fake-device-for-media-stream",
        `--use-file-for-fake-video-capture=${transitionY4m}`,
        "--no-first-run",
        "--no-default-browser-check",
      ],
    });
    const sPage = contextStrike.pages()[0] || (await contextStrike.newPage());
    attachObservers(sPage);

    await sPage.goto(`${FRONTEND_URL}/test/${shareCode}`, { waitUntil: "networkidle" });
    await sPage.waitForSelector("text=Browser E2E Midterm", { timeout: 6000 });
    await sPage.getByPlaceholder("Jane Doe").fill("Bob StrikeQA");
    await sPage.getByPlaceholder("jane@university.edu").fill(`bob_${ts}@test.edu`);
    await sPage.locator('form button[type="submit"]').click();
    await sPage.getByRole("button", { name: /Grant Camera & Mic/i }).click();
    await sPage.waitForSelector("button:has-text('Review Identity Photo'):not([disabled])", { timeout: 12000 });
    await sPage.getByRole("button", { name: /Review Identity Photo/i }).click();
    await sPage.getByRole("button", { name: /Yes, This Is Me/i }).click();
    await sPage.getByRole("button", { name: /Begin Proctored Examination/i }).click();
    await sPage.waitForSelector("text=What is 2 + 2?", { timeout: 10000 });

    await sPage.waitForSelector("text=STRIKE 1 OF 3", { timeout: 22000 });
    check(true, "Real AI Strike 1/3 warning modal displayed");
    await sPage.getByRole("button", { name: /I Understand & Resume Assessment/i }).waitFor({ timeout: 8000 });
    await sPage.getByRole("button", { name: /I Understand & Resume Assessment/i }).click({ force: true });

    await sPage.waitForSelector("text=STRIKE 2 OF 3", { timeout: 24000 });
    check(true, "Real AI Strike 2/3 warning modal displayed after 15s cooldown");
    await sPage.getByRole("button", { name: /I Understand & Resume Assessment/i }).waitFor({ timeout: 8000 });
    await sPage.getByRole("button", { name: /I Understand & Resume Assessment/i }).click({ force: true });

    await sPage.waitForSelector("text=Assessment Session Locked", { timeout: 24000 });
    check((await sPage.locator("video").count()) === 0, "ProctorCamera unmounted immediately upon Strike 3 termination");
    check(true, "Real AI Strike 3/3 triggers TerminationModal (Assessment Session Locked)");
    await sPage.getByRole("button", { name: /Exit Assessment Portal/i }).click();

    // Educator Analytics inspection
    await sPage.getByRole("button", { name: "Educator Login" }).first().click();
    await sPage.getByPlaceholder("name@institution.edu").fill(eduEmail);
    await sPage.getByPlaceholder("••••••••••••").fill("Password123!");
    await sPage.locator('form button[type="submit"]').click();
    await sPage.waitForSelector("text=Browser E2E Midterm", { timeout: 10000 });
    await sPage.getByRole("button", { name: /Analytics & Audit/i }).first().click();
    await sPage.waitForSelector("text=Alice BrowserQA", { timeout: 10000 });
    await sPage.waitForSelector("text=Bob StrikeQA", { timeout: 10000 });
    await sPage.waitForSelector("text=Logged Events:", { timeout: 5000 });
    check(
      (await sPage.locator("text=Violations:").count()) === 0,
      "Submission cards display 'Logged Events:' instead of misleading 'Violations:'"
    );
    check(true, "Educator Analytics lists both submitted and terminated candidate attempts");

    await sPage.locator("text=Bob StrikeQA").first().click();
    await sPage.getByRole("button", { name: /AI Proctoring Audit/i }).click();
    await sPage.waitForSelector("text=Strikes Enforced:", { timeout: 5000 });
    await sPage.waitForSelector("text=Cooldown Suppressed", { timeout: 5000 });
    check(true, "Educator Analytics distinguishes enforced strikes vs cooldown-suppressed events");
    await contextStrike.close();
    contextStrike = null;

    // ── CONTEXT 4: Denied Camera/Mic Permissions ──
    contextDenied = await chromium.launchPersistentContext(deniedProfile, {
      executablePath: CHROME_PATH,
      headless: true,
      args: ["--no-first-run", "--no-default-browser-check"],
    });
    const dPage = contextDenied.pages()[0] || (await contextDenied.newPage());
    attachObservers(dPage);
    await contextDenied.clearPermissions();
    await dPage.goto(`${FRONTEND_URL}/test/${shareCode}`, { waitUntil: "networkidle" });
    await dPage.waitForSelector("text=Browser E2E Midterm", { timeout: 6000 });
    await dPage.getByPlaceholder("Jane Doe").fill("Denied Cam");
    await dPage.getByPlaceholder("jane@university.edu").fill(`denied_${ts}@test.edu`);
    await dPage.locator('form button[type="submit"]').click();
    await dPage.getByRole("button", { name: /Grant Camera & Mic/i }).click();
    await dPage.waitForSelector("text=Please grant camera and microphone permissions", { timeout: 8000 });
    check(true, "Denied camera/mic permissions handled gracefully with user-facing error");
    await contextDenied.close();
    contextDenied = null;

    const unexpectedErrors = consoleErrors.filter(
      (e) =>
        !e.includes("401") &&
        !e.includes("404") &&
        !e.includes("Media permission error: NotAllowedError")
    );
    check(pageErrors.length === 0, `Zero uncaught React/page errors (count=${pageErrors.length})`, pageErrors.join("; "));
    check(unexpectedErrors.length === 0, `Zero unexpected console errors (count=${unexpectedErrors.length})`, unexpectedErrors.join("; "));
    check(failedRequests.length === 0, `Zero failed network requests (count=${failedRequests.length})`, failedRequests.join("; "));
  } finally {
    if (contextInvalid) await contextInvalid.close().catch(() => {});
    if (contextValid) await contextValid.close().catch(() => {});
    if (contextStrike) await contextStrike.close().catch(() => {});
    if (contextDenied) await contextDenied.close().catch(() => {});
    for (const p of [validY4m, transitionY4m, invalidProfile, validProfile, strikeProfile, deniedProfile]) {
      fs.rmSync(p, { recursive: true, force: true });
    }
  }

  console.log(`\nBrowser E2E QA Summary: ${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

runBrowserQA().catch((err) => {
  console.error("Fatal browser QA error:", err);
  process.exit(1);
});
