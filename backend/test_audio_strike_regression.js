/**
 * Targeted Regression Suite for Audio Event & Strike Consistency (16 Scenarios).
 *
 * Uses isolated MongoMemoryServer + in-process configurable AI stub server
 * to verify exact raw detection, consolidated event, cooldown suppression,
 * hybrid volume guard, warning delivery, reconnect sync, and 3-strike counts.
 */
import http from "http";
import ioClient from "socket.io-client";
import dotenv from "dotenv";

dotenv.config({ path: "./.env" });
// Force isolated test DB & fast deterministic strike cooldown for regression testing
process.env.MONGO_URI = "";
process.env.STRIKE_COOLDOWN_MS = "1500";

const { default: connectDB } = await import("./src/db/index.js");
const { default: app } = await import("./src/app.js");
const { initializeSocket } = await import("./src/socket/proctoring.socket.js");
const { default: AnomalyLog } = await import("./src/models/AnomalyLog.js");
const { default: ProctoringSession } = await import("./src/models/ProctoringSession.js");
const { default: TestAttempt } = await import("./src/models/TestAttempt.js");

const TEST_PORT = 5058;
const AI_STUB_PORT = 5099;
const BASE_URL = `http://localhost:${TEST_PORT}`;

process.env.PYTHON_AI_SERVICE_URL = `http://127.0.0.1:${AI_STUB_PORT}/api/v1`;

let nextAudioAiBehavior = () => ({
  status: 200,
  body: {
    session_id: "stub",
    timestamp_ms: Date.now(),
    speech_detected: false,
    speech_confidence: 0.0,
    whisper_detected: false,
    loud_noise_detected: false,
    rms_dbfs: -60.0,
    transcript: "",
    keywords_matched: [],
    has_cheating_keywords: false,
    active_events: [],
    instantaneous_suspicion_score: 0.0,
    severity: "LOW",
    is_malpractice_flagged: false,
    anomaly_type: null,
    message: null,
    latency_ms: 5.0,
  },
});

let nextFrameAiBehavior = () => ({
  status: 200,
  body: {
    session_id: "stub",
    frame_index: 0,
    timestamp_ms: Date.now(),
    face_detected: true,
    face_count: 1,
    is_looking_away: false,
    gaze_direction: "CENTER",
    phone_detected: false,
    laptop_detected: false,
    secondary_person_detected: false,
    active_events: [],
    instantaneous_suspicion_score: 0.0,
    severity: "LOW",
    is_malpractice_flagged: false,
    examinee_verified: true,
    latency_ms: 5.0,
  },
});

let passed = 0;
let failed = 0;

function check(cond, name, detail = "") {
  if (cond) {
    passed++;
    console.log(`  ✔ PASS: ${name}${detail ? ` (${detail})` : ""}`);
  } else {
    failed++;
    console.error(`  ✖ FAIL: ${name}${detail ? ` (${detail})` : ""}`);
  }
}

async function api(endpoint, options = {}) {
  const res = await fetch(`${BASE_URL}${endpoint}`, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
  });
  const body = await res.json();
  return { status: res.status, body };
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function run() {
  console.log("=== Audio Proctoring & Strike Consistency Regression Suite (16 Scenarios) ===");

  // Start in-process controllable AI stub
  const aiServer = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", async () => {
      if (req.url.endsWith("/baseline/validate")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ valid: true, code: "VALID", message: "Face verified.", face_count: 1 }));
        return;
      }
      if (req.url.endsWith("/sessions/start")) {
        res.writeHead(201, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ session_id: "stub", candidate_id: "cand", status: "ACTIVE", created_at: Date.now() }));
        return;
      }
      if (req.url.includes("/audio-chunk")) {
        const result = await nextAudioAiBehavior(JSON.parse(raw || "{}"));
        if (result.delayMs) await sleep(result.delayMs);
        if (result.drop) {
          res.destroy();
          return;
        }
        res.writeHead(result.status || 200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(result.body));
        return;
      }
      if (req.url.includes("/frame-base64")) {
        const result = await nextFrameAiBehavior(JSON.parse(raw || "{}"));
        res.writeHead(result.status || 200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(result.body));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok" }));
    });
  });

  await new Promise((resolve) => aiServer.listen(AI_STUB_PORT, resolve));
  await connectDB();
  const server = http.createServer(app);
  initializeSocket(server);
  await new Promise((resolve) => server.listen(TEST_PORT, resolve));

  try {
    // Seed educator + test
    const ts = Date.now();
    const reg = await api("/api/auth/register", {
      method: "POST",
      body: JSON.stringify({ name: "Audio QA", email: `audio_qa_${ts}@test.edu`, password: "Password123!" }),
    });
    const eduToken = reg.body.data.token;

    const testRes = await api("/api/tests", {
      method: "POST",
      headers: { Authorization: `Bearer ${eduToken}` },
      body: JSON.stringify({
        title: "Audio Strike Audit Test",
        duration: 30,
        maxAttempts: 5,
        questions: [{ questionText: "Q1", options: ["A", "B"], correctAnswer: 0, marks: 1 }],
      }),
    });
    const shareCode = testRes.body.data.shareableLink;

    const startCandidate = async (tag) => {
      const r = await api("/api/candidate/start-attempt", {
        method: "POST",
        body: JSON.stringify({
          shareableLink: shareCode,
          name: `Cand ${tag}`,
          email: `cand_${tag}_${ts}@test.edu`,
          baselinePhoto: "data:image/jpeg;base64,/9j/4AAQSkZJRg==",
        }),
      });
      return r.body.data;
    };

    const connectCandidateSocket = async (cand) => {
      const sock = ioClient(BASE_URL, {
        auth: { token: cand.candidateToken },
        transports: ["websocket"],
        reconnection: false,
      });
      const events = { warnings: [], terminates: [], joined: null };
      sock.on("joined_session", (d) => (events.joined = d));
      sock.on("warning_issued", (d) => events.warnings.push(d));
      sock.on("force_terminate", (d) => events.terminates.push(d));
      await new Promise((res) => sock.on("connect", res));
      await new Promise((res) => {
        sock.once("joined_session", res);
        sock.emit("join_proctoring", {
          attemptId: cand.attemptId,
          sessionId: cand.sessionId,
          candidateToken: cand.candidateToken,
        });
      });
      return { sock, events };
    };

    // ── SCENARIO 1 & 2: Complete silence + steady low background noise (fan) ──
    const c1 = await startCandidate("silence");
    const { sock: s1, events: e1 } = await connectCandidateSocket(c1);
    nextAudioAiBehavior = () => ({
      body: {
        speech_detected: false, whisper_detected: false, loud_noise_detected: false,
        has_cheating_keywords: false, is_malpractice_flagged: false, rms_dbfs: -55,
        instantaneous_suspicion_score: 0, severity: "LOW", latency_ms: 4, speech_confidence: 0.02,
      },
    });
    s1.emit("audio_chunk", { attemptId: c1.attemptId, audioBase64: "dGVzdA==", audioLevel: 1, timestamp: Date.now() });
    s1.emit("audio_chunk", { attemptId: c1.attemptId, audioBase64: "dGVzdA==", audioLevel: 6, timestamp: Date.now() + 100 });
    await sleep(250);
    const logs1 = await AnomalyLog.countDocuments({ attemptId: c1.attemptId });
    const sess1 = await ProctoringSession.findById(c1.sessionId);
    check(logs1 === 0 && sess1.strikes === 0 && e1.warnings.length === 0, "Scenario 1-2: Silence & low fan noise -> 0 logs, 0 strikes");

    // ── SCENARIO 7: Single transient audio click while AI offline/fails (loudStreak=1, level=70) ──
    nextAudioAiBehavior = () => ({ status: 500, body: { detail: "Simulated temporary error" } });
    s1.emit("audio_chunk", { attemptId: c1.attemptId, audioBase64: "dGVzdA==", audioLevel: 70, timestamp: Date.now() + 200 });
    await sleep(250);
    const sess1AfterClick = await ProctoringSession.findById(c1.sessionId);
    check(sess1AfterClick.strikes === 0, "Scenario 7: Single transient loud click does NOT misfire Hybrid Guard", `strikes=${sess1AfterClick.strikes}`);

    // ── SCENARIO 8: Sustained vocal slices (>=2 consecutive chunks >=12) when AI unavailable -> Hybrid Guard ──
    s1.emit("audio_chunk", { attemptId: c1.attemptId, audioBase64: "dGVzdA==", audioLevel: 25, timestamp: Date.now() + 300 });
    await sleep(250);
    const sess1AfterSustained = await ProctoringSession.findById(c1.sessionId);
    check(sess1AfterSustained.strikes === 1 && e1.warnings.length === 1, "Scenario 8: Sustained loud slices when AI offline triggers Hybrid Guard strike", `strikes=${sess1AfterSustained.strikes}`);
    s1.disconnect();

    // ── SCENARIOS 3, 4, 5, 6, 10, 11, 12, 13, 14: Speech, Keywords, Cooldown Consolidation, Simultaneous Vision+Audio, Reconnect Sync, Dashboard ──
    const c2 = await startCandidate("multi");
    const { sock: s2, events: e2 } = await connectCandidateSocket(c2);

    // Scenario 3 & 4 & 12: Background/candidate speech -> Strike 1 + warning_issued delivered
    nextAudioAiBehavior = () => ({
      body: {
        speech_detected: true, whisper_detected: false, loud_noise_detected: false,
        transcript: "Checking notes quietly", keywords_matched: [], has_cheating_keywords: false,
        is_malpractice_flagged: true, anomaly_type: "speaking_detected",
        message: "Candidate is speaking or unauthorized human voice was detected",
        severity: "MEDIUM", instantaneous_suspicion_score: 65, speech_confidence: 0.91, latency_ms: 8,
      },
    });
    s2.emit("audio_chunk", { attemptId: c2.attemptId, audioBase64: "dGVzdA==", audioLevel: 18, timestamp: Date.now() });
    await sleep(250);
    check(e2.warnings.length === 1 && e2.warnings[0].strike === 1, "Scenario 3-4 & 12: First audio violation issues Strike 1 and delivers warning_issued", `warnings=${e2.warnings.length}`);

    // Scenario 6 & 10 & 11: Rapid continuous audio chunks + simultaneous vision violation during 1.5s cooldown
    nextFrameAiBehavior = () => ({
      body: {
        face_detected: false, face_count: 0, is_looking_away: false, phone_detected: false,
        secondary_person_detected: false, is_malpractice_flagged: true, examinee_verified: true,
        severity: "MEDIUM", active_events: ["FACE_MISSING"], instantaneous_suspicion_score: 60, latency_ms: 4,
      },
    });
    for (let i = 0; i < 5; i++) {
      s2.emit("audio_chunk", { attemptId: c2.attemptId, audioBase64: "dGVzdA==", audioLevel: 20, timestamp: Date.now() + 50 * i });
    }
    s2.emit("media_frame", { attemptId: c2.attemptId, frameBase64: "dGVzdA==", frameIndex: 1, timestamp: Date.now() + 100 });
    await sleep(450);

    const logsDuringCooldown = await AnomalyLog.find({ attemptId: c2.attemptId }).lean();
    const audioSuppressed = logsDuringCooldown.find((l) => l.type === "speaking_detected" && !l.strikeIssued);
    check(
      e2.warnings.length === 1 && logsDuringCooldown.length === 3 && audioSuppressed?.metadata?.occurrences === 5,
      "Scenario 6, 10, 11: Cooldown deduplication consolidates 5 repeated audio chunks into 1 log (occurrences=5) + 1 simultaneous vision log; strikes remain 1",
      `logs=${logsDuringCooldown.length}, audioOccurrences=${audioSuppressed?.metadata?.occurrences}`
    );

    // Scenario 13: Reconnect / page refresh syncs strikes in joined_session & GET /attempt/:id
    s2.disconnect();
    const { sock: s2Reconnected, events: e2Recon } = await connectCandidateSocket(c2);
    const statusRes = await api(`/api/candidate/attempt/${c2.attemptId}`, {
      headers: { "X-Candidate-Token": c2.candidateToken },
    });
    check(
      e2Recon.joined?.strikes === 1 && statusRes.body.data?.strikes === 1,
      "Scenario 13: Refresh/reconnect syncs strike count (joined_session + attempt API)",
      `joinedStrikes=${e2Recon.joined?.strikes}, apiStrikes=${statusRes.body.data?.strikes}`
    );

    // Wait for 1.5s cooldown to expire -> Scenario 5 & 9: Cheating keyword triggers Strike 2/3
    await sleep(1650);
    nextAudioAiBehavior = () => ({
      body: {
        speech_detected: true, whisper_detected: false, loud_noise_detected: false,
        transcript: "what is the correct answer for option b", keywords_matched: ["what is", "option b", "correct answer"],
        has_cheating_keywords: true, is_malpractice_flagged: true, anomaly_type: "speaking_detected",
        message: "Cheating keywords detected in spoken audio",
        severity: "HIGH", instantaneous_suspicion_score: 92, speech_confidence: 0.96, latency_ms: 8,
      },
    });
    s2Reconnected.emit("audio_chunk", { attemptId: c2.attemptId, audioBase64: "dGVzdA==", audioLevel: 22, timestamp: Date.now() });
    await sleep(300);
    check(
      e2Recon.warnings.length === 1 && e2Recon.warnings[0].strike === 2,
      "Scenario 5 & 9: Post-cooldown cheating keyword audio issues Strike 2/3",
      `strike=${e2Recon.warnings[0]?.strike}`
    );

    // Scenario 15: Wait past cooldown -> 3rd strike via audio terminates exam & emits force_terminate
    await sleep(1650);
    s2Reconnected.emit("audio_chunk", { attemptId: c2.attemptId, audioBase64: "dGVzdA==", audioLevel: 24, timestamp: Date.now() });
    await sleep(300);
    const terminatedAttempt = await TestAttempt.findById(c2.attemptId);
    const terminatedSess = await ProctoringSession.findById(c2.sessionId);
    check(
      e2Recon.terminates.length === 1 && terminatedSess.strikes === 3 && terminatedAttempt.status === "terminated",
      "Scenario 15: 3rd audio strike triggers force_terminate and terminates session & attempt",
      `terminates=${e2Recon.terminates.length}, strikes=${terminatedSess.strikes}, status=${terminatedAttempt.status}`
    );

    // Scenario 16: Post-termination audio chunks are ignored (no extra logs or strikes)
    const countBeforePostTerm = await AnomalyLog.countDocuments({ attemptId: c2.attemptId });
    s2Reconnected.emit("audio_chunk", { attemptId: c2.attemptId, audioBase64: "dGVzdA==", audioLevel: 30, timestamp: Date.now() });
    await sleep(250);
    const countAfterPostTerm = await AnomalyLog.countDocuments({ attemptId: c2.attemptId });
    check(
      countAfterPostTerm === countBeforePostTerm,
      "Scenario 16a: Post-termination audio chunks create 0 new logs",
      `before=${countBeforePostTerm}, after=${countAfterPostTerm}`
    );

    // Scenario 14: Dashboard audit aggregation distinguishes raw vs suppressed vs strikes
    const auditRes = await api(`/api/dashboard/attempts/${c2.attemptId}/proctoring`, {
      headers: { Authorization: `Bearer ${eduToken}` },
    });
    const summary = auditRes.body.data.anomalySummary;
    check(
      summary.strikesIssued === 3 && summary.suppressedEvents === 2 && summary.rawDetections === 9 && summary.confirmedEvents === 5,
      "Scenario 14: Dashboard proctoring audit accurately reports strikes=3, suppressed=2, logged=5, rawDetections=9",
      JSON.stringify(summary)
    );

    // Scenario 16b: Submitted attempt also rejects post-submission audio chunks
    s2Reconnected.disconnect();
    const c3 = await startCandidate("submitted");
    const { sock: s3 } = await connectCandidateSocket(c3);
    await api("/api/candidate/submit", {
      method: "POST",
      headers: { "X-Candidate-Token": c3.candidateToken },
      body: JSON.stringify({ attemptId: c3.attemptId }),
    });
    s3.emit("audio_chunk", { attemptId: c3.attemptId, audioBase64: "dGVzdA==", audioLevel: 28, timestamp: Date.now() });
    await sleep(250);
    const postSubmitLogs = await AnomalyLog.countDocuments({ attemptId: c3.attemptId });
    check(postSubmitLogs === 0, "Scenario 16b: Post-submission audio chunks ignored (0 logs)");
    s3.disconnect();

    // ── SCENARIO 17: Cross-modality fairness (speech starts during vision cooldown & persists past expiry -> audio promoted!) ──
    const c4 = await startCandidate("fairness");
    const { sock: s4, events: e4 } = await connectCandidateSocket(c4);
    nextFrameAiBehavior = () => ({
      body: {
        face_detected: true, face_count: 1, is_looking_away: true, gaze_direction: "LEFT",
        phone_detected: false, secondary_person_detected: false, is_malpractice_flagged: true,
        anomaly_type: "gaze_deviation", message: "Candidate gaze off-screen",
        examinee_verified: true, severity: "HIGH", active_events: ["PROLONGED_OFF_SCREEN_GAZE"],
        instantaneous_suspicion_score: 70, latency_ms: 4,
      },
    });
    s4.emit("media_frame", { attemptId: c4.attemptId, frameBase64: "dGVzdA==", frameIndex: 1, timestamp: Date.now() });
    await sleep(250);
    // Speech begins during cooldown
    nextAudioAiBehavior = () => ({
      body: {
        speech_detected: true, whisper_detected: false, loud_noise_detected: false,
        transcript: "tell me the answer", keywords_matched: ["the answer"], has_cheating_keywords: true,
        is_malpractice_flagged: true, anomaly_type: "suspicious_keywords",
        message: "Suspicious keywords spoken", severity: "HIGH", instantaneous_suspicion_score: 90,
        speech_confidence: 0.94, latency_ms: 5,
      },
    });
    s4.emit("audio_chunk", { attemptId: c4.attemptId, audioBase64: "dGVzdA==", audioLevel: 24, timestamp: Date.now() });
    await sleep(200);
    // Wait until cooldown expires, keep vision firing BEFORE next audio arrives
    await sleep(1400);
    s4.emit("media_frame", { attemptId: c4.attemptId, frameBase64: "dGVzdA==", frameIndex: 2, timestamp: Date.now() });
    await sleep(300);
    const fairnessLogs = await AnomalyLog.find({ attemptId: c4.attemptId }).sort({ detectedAt: 1 }).lean();
    const strike2Audio = fairnessLogs.find((l) => l.strikeIssued && l.strikeNumber === 2);
    check(
      e4.warnings.length === 2 && strike2Audio?.type === "suspicious_keywords",
      "Scenario 17: Ongoing audio promoted at cooldown expiry even when vision frame arrives first (no vision starvation)",
      `warnings=${e4.warnings.length}, strike2Type=${strike2Audio?.type}`
    );

    // ── SCENARIO 18: Ended speech before cooldown expiry -> NEVER causes a delayed strike ──
    nextAudioAiBehavior = () => ({
      body: {
        speech_detected: false, whisper_detected: false, loud_noise_detected: false,
        has_cheating_keywords: false, is_malpractice_flagged: false, rms_dbfs: -52,
        instantaneous_suspicion_score: 0, severity: "LOW", latency_ms: 4, speech_confidence: 0.02,
      },
    });
    // Send clean audio (clears activeAudioByAttempt) & ALSO test high audioLevel when AI responds HTTP 200 speech_detected=false
    s4.emit("audio_chunk", { attemptId: c4.attemptId, audioBase64: "dGVzdA==", audioLevel: 80, timestamp: Date.now() });
    await sleep(250);
    const logsAfterCleanLoud = await AnomalyLog.countDocuments({ attemptId: c4.attemptId });
    await sleep(1400);
    // Non-audio vision clean frame should NOT revive cleared audio
    nextFrameAiBehavior = () => ({
      body: {
        face_detected: true, face_count: 1, is_looking_away: false, phone_detected: false,
        secondary_person_detected: false, is_malpractice_flagged: false, examinee_verified: true,
        severity: "LOW", active_events: [], instantaneous_suspicion_score: 0, latency_ms: 4,
      },
    });
    s4.emit("media_frame", { attemptId: c4.attemptId, frameBase64: "dGVzdA==", frameIndex: 3, timestamp: Date.now() });
    await sleep(250);
    const sess4Final = await ProctoringSession.findById(c4.sessionId);
    check(
      sess4Final.strikes === 2 && logsAfterCleanLoud === fairnessLogs.length,
      "Scenario 18: Ended speech + AI HTTP 200 speech_detected=false never cause delayed strike or Hybrid Guard misfire",
      `strikes=${sess4Final.strikes}`
    );

    // ── SCENARIO 19: Simultaneous prohibited_object + speech -> critical object never starved & distinct event types preserved ──
    const c5 = await startCandidate("critical-phone-audio");
    const { sock: s5, events: e5 } = await connectCandidateSocket(c5);
    nextAudioAiBehavior = () => ({
      body: {
        speech_detected: true, whisper_detected: true, loud_noise_detected: false,
        transcript: "whispering", keywords_matched: [], has_cheating_keywords: false,
        is_malpractice_flagged: true, anomaly_type: "whisper_detected",
        message: "Whispering detected", severity: "MEDIUM", instantaneous_suspicion_score: 55,
        speech_confidence: 0.82, latency_ms: 5,
      },
    });
    s5.emit("audio_chunk", { attemptId: c5.attemptId, audioBase64: "dGVzdA==", audioLevel: 20, timestamp: Date.now() });
    await sleep(250);
    // Phone appears during whisper cooldown: phone is critical -> logged cleanly (even if cooldown-suppressed), never mapped to OTHER
    nextFrameAiBehavior = () => ({
      body: {
        face_detected: true, face_count: 1, is_looking_away: false, phone_detected: true,
        secondary_person_detected: false, is_malpractice_flagged: true,
        anomaly_type: "prohibited_object", message: "Mobile phone detected",
        examinee_verified: true, severity: "CRITICAL", active_events: ["PHONE_DETECTED"],
        instantaneous_suspicion_score: 95, latency_ms: 4,
      },
    });
    s5.emit("media_frame", { attemptId: c5.attemptId, frameBase64: "dGVzdA==", frameIndex: 1, timestamp: Date.now() });
    await sleep(250);
    const c5Logs = await AnomalyLog.find({ attemptId: c5.attemptId }).lean();
    check(
      c5Logs.some((l) => l.type === "whisper_detected") &&
        c5Logs.some((l) => l.type === "prohibited_object") &&
        !c5Logs.some((l) => l.type === "other") &&
        e5.warnings.length === 1,
      "Scenario 19: Simultaneous whisper + phone logs explicit 'whisper_detected' and 'prohibited_object' (never 'other')",
      `types=${c5Logs.map((l) => l.type).join(",")}`
    );
    s4.disconnect();
    s5.disconnect();

    // ── SCENARIO 20: Tab-Switch Behavior (1st Switch, Duplicate Suppression, Cooldown vs Post-Cooldown, Analytics) ──
    const c6 = await startCandidate("tab-switch-standalone");
    const { sock: s6, events: e6 } = await connectCandidateSocket(c6);
    // 20a: First tab switch outside cooldown issues Strike 1 immediately (NOT tolerated silently)
    s6.emit("client_incident", {
      attemptId: c6.attemptId,
      sessionId: c6.sessionId,
      incidentType: "tab_switch",
      details: { timestamp: Date.now() },
    });
    await sleep(250);
    // Duplicate/rapid second tab switch inside cooldown -> consolidated cleanly (no double strike)
    s6.emit("client_incident", {
      attemptId: c6.attemptId,
      sessionId: c6.sessionId,
      incidentType: "tab_switch",
      details: { timestamp: Date.now() + 50 },
    });
    await sleep(250);
    // Wait for cooldown expiry -> 2nd & 3rd effective switches issue Strike 2 & Strike 3 (terminate)
    await sleep(1400);
    s6.emit("client_incident", { attemptId: c6.attemptId, sessionId: c6.sessionId, incidentType: "tab_switch" });
    await sleep(1650);
    s6.emit("client_incident", { attemptId: c6.attemptId, sessionId: c6.sessionId, incidentType: "tab_switch" });
    await sleep(300);

    const tabAudit = await api(`/api/dashboard/attempts/${c6.attemptId}/proctoring`, {
      headers: { Authorization: `Bearer ${eduToken}` },
    });
    const tabLogs = tabAudit.body.data?.logs || [];
    check(
      e6.warnings.length === 2 &&
        e6.terminates.length === 1 &&
        tabAudit.body.data?.anomalySummary?.strikesIssued === 3 &&
        tabAudit.body.data?.anomalySummary?.byType?.tab_switch === 4 &&
        tabLogs.filter((l) => l.type === "tab_switch" && l.strikeIssued).length === 3,
      "Scenario 20a: Standalone tab switches enforce Strikes 1->3 cleanly with duplicate cooldown consolidation and complete Analytics audit",
      JSON.stringify(tabAudit.body.data?.anomalySummary)
    );
    s6.disconnect();

    // 20b: Reproduces manual retest sequence: Gaze Strike 1 -> Tab Switch 1 inside cooldown (suppressed & logged) -> Tab Switch 2 after cooldown (Strike 2)
    const c7 = await startCandidate("tab-switch-after-gaze");
    const { sock: s7, events: e7 } = await connectCandidateSocket(c7);
    nextFrameAiBehavior = () => ({
      body: {
        face_detected: true, face_count: 1, is_looking_away: true, gaze_direction: "LEFT",
        phone_detected: false, secondary_person_detected: false, is_malpractice_flagged: true,
        anomaly_type: "gaze_deviation", message: "Candidate gaze off-screen",
        examinee_verified: true, severity: "HIGH", active_events: ["PROLONGED_OFF_SCREEN_GAZE"],
        instantaneous_suspicion_score: 70, latency_ms: 4,
      },
    });
    s7.emit("media_frame", { attemptId: c7.attemptId, frameBase64: "dGVzdA==", frameIndex: 1, timestamp: Date.now() });
    await sleep(250);
    // First tab switch during cooldown (like 10s after Strike 1) -> logged with strikeIssued=false
    s7.emit("client_incident", { attemptId: c7.attemptId, sessionId: c7.sessionId, incidentType: "tab_switch" });
    await sleep(1650);
    // Second tab switch after cooldown -> issues Strike 2
    s7.emit("client_incident", { attemptId: c7.attemptId, sessionId: c7.sessionId, incidentType: "tab_switch" });
    await sleep(250);
    const retestAudit = await api(`/api/dashboard/attempts/${c7.attemptId}/proctoring`, {
      headers: { Authorization: `Bearer ${eduToken}` },
    });
    const retestTabs = (retestAudit.body.data?.logs || []).filter((l) => l.type === "tab_switch");
    check(
      e7.warnings.length === 2 &&
        retestTabs.length === 2 &&
        retestTabs[0].strikeIssued === false &&
        retestTabs[1].strikeIssued === true &&
        retestTabs[1].strikeNumber === 2,
      "Scenario 20b: Manual retest sequence confirmed — 1st tab switch inside cooldown logged (suppressed), 2nd post-cooldown enforces Strike 2/3",
      JSON.stringify(retestTabs.map((t) => ({ strikeIssued: t.strikeIssued, strikeNumber: t.strikeNumber })))
    );
    s7.disconnect();
  } finally {
    server.close();
    aiServer.close();
  }

  console.log(`\nAudio & Strike Consistency Summary: ${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

run().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
