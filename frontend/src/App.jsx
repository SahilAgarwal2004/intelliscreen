import { useState, useCallback } from "react";
import { AuthProvider, useAuth } from "./context/AuthContext";
import { Navbar } from "./components/Navbar";
import { BrandLogo } from "./components/BrandLogo";
import { LandingPage } from "./pages/LandingPage";
import { AuthPage } from "./pages/AuthPage";
import { EducatorDashboard } from "./pages/EducatorDashboard";
import { TestAnalytics } from "./pages/TestAnalytics";
import { CandidatePortal } from "./pages/CandidatePortal";
import { ExamSession } from "./pages/ExamSession";
import { ExamSubmitted } from "./pages/ExamSubmitted";

const ACTIVE_EXAM_STORAGE_KEY = "intelliscreen_active_exam";
const CANDIDATE_TOKEN_KEY = "intelliscreen_candidate_token";

function MainApp() {
  const { isAuthenticated, loading } = useAuth();
  const initialExamData = (() => {
    try {
      const saved = sessionStorage.getItem(ACTIVE_EXAM_STORAGE_KEY);
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  })();
  const initialTestCode = (() => {
    const path = window.location.pathname;
    if (path.startsWith("/test/")) {
      return path.replace("/test/", "").trim();
    }
    return "";
  })();
  const [currentView, setCurrentView] = useState(() =>
    initialExamData ? "exam_session" : initialTestCode ? "candidate_entry" : "landing"
  );
  const [selectedTestForAnalytics, setSelectedTestForAnalytics] = useState(null);
  const [candidateShareableLink, setCandidateShareableLink] = useState(initialTestCode);
  const [activeExamData, setActiveExamData] = useState(initialExamData);
  const [examResult, setExamResult] = useState(null);

  const handleExamFinished = useCallback((resultPayload) => {
    try {
      sessionStorage.removeItem(ACTIVE_EXAM_STORAGE_KEY);
      sessionStorage.removeItem(CANDIDATE_TOKEN_KEY);
    } catch { /* ignore */ }
    setExamResult(resultPayload);
    setCurrentView("exam_submitted");
  }, []);

  const handleExamTerminated = useCallback(() => {
    try {
      sessionStorage.removeItem(ACTIVE_EXAM_STORAGE_KEY);
      sessionStorage.removeItem(CANDIDATE_TOKEN_KEY);
    } catch { /* ignore */ }
    setActiveExamData(null);
    setCurrentView("landing");
  }, []);

  if (loading) {
    return (
      <div style={{
        height: "100vh",
        display: "flex",
        flexDirection: "column",
        gap: "12px",
        alignItems: "center",
        justifyContent: "center",
        background: "var(--bg-primary)",
        color: "var(--text-secondary)",
        fontSize: "0.95rem",
      }}>
        <BrandLogo size="lg" />
        <span>Initializing IntelliScreen…</span>
      </div>
    );
  }

  return (
    <div style={{ minHeight: "100vh", display: "flex", flexDirection: "column" }}>
      {/* Navbar is hidden during live exam session to provide distraction-free environment */}
      {currentView !== "exam_session" && (
        <Navbar currentView={currentView} setCurrentView={setCurrentView} />
      )}

      <main style={{ flex: 1 }}>
        {currentView === "landing" && (
          <LandingPage
            onGoToAuth={() => setCurrentView(isAuthenticated ? "dashboard" : "auth")}
            onGoToCandidate={() => setCurrentView("candidate_entry")}
            onTestCodeSubmit={(code) => {
              setCandidateShareableLink(code);
              setCurrentView("candidate_entry");
            }}
          />
        )}

        {currentView === "auth" && (
          <AuthPage onSuccess={() => setCurrentView("dashboard")} />
        )}

        {currentView === "dashboard" && (
          <EducatorDashboard
            onSelectTestForAnalytics={(test) => {
              setSelectedTestForAnalytics(test);
              setCurrentView("analytics");
            }}
          />
        )}

        {currentView === "analytics" && selectedTestForAnalytics && (
          <TestAnalytics
            test={selectedTestForAnalytics}
            onBack={() => {
              setSelectedTestForAnalytics(null);
              setCurrentView("dashboard");
            }}
          />
        )}

        {currentView === "candidate_entry" && (
          <CandidatePortal
            initialShareableLink={candidateShareableLink}
            onStartExam={(examPayload) => {
              try {
                sessionStorage.setItem(ACTIVE_EXAM_STORAGE_KEY, JSON.stringify(examPayload));
                if (examPayload?.candidateToken) {
                  sessionStorage.setItem(CANDIDATE_TOKEN_KEY, examPayload.candidateToken);
                }
              } catch { /* ignore storage quota errors */ }
              setActiveExamData(examPayload);
              setCurrentView("exam_session");
            }}
          />
        )}

        {currentView === "exam_session" && activeExamData && (
          <ExamSession
            examData={activeExamData}
            onExamFinished={handleExamFinished}
            onExamTerminated={handleExamTerminated}
          />
        )}

        {currentView === "exam_submitted" && (
          <ExamSubmitted
            result={examResult}
            onHome={() => {
              setActiveExamData(null);
              setExamResult(null);
              setCurrentView("landing");
            }}
          />
        )}
      </main>
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <MainApp />
    </AuthProvider>
  );
}
