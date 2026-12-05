import { useState, useEffect, useMemo } from "react";
import {
  Plus,
  Copy,
  Link2,
  Check,
  BarChart3,
  RefreshCw,
  Trash2,
  Clock,
  Users,
  FileText,
  Search,
  ShieldCheck,
  CheckCircle2,
} from "lucide-react";
import { testApi } from "../api/client";
import { buildTestInviteUrl, copyTextToClipboard } from "../utils/testLink";
import { CreateTestModal } from "./CreateTestModal";

export const EducatorDashboard = ({ onSelectTestForAnalytics }) => {
  const [tests, setTests] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [copiedState, setCopiedState] = useState(null); // { key: string, type: "code" | "link" }
  const [actionMessage, setActionMessage] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all"); // "all" | "active" | "inactive"

  const fetchTests = async () => {
    try {
      setLoading(true);
      const res = await testApi.getMyTests();
      if (res.success) {
        setTests(res.data || []);
      }
    } catch (err) {
      console.error("Failed to load tests:", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    fetchTests();
  }, []);

  const handleCopyCode = async (shareableLink) => {
    try {
      await copyTextToClipboard(String(shareableLink || ""));
      setCopiedState({ key: shareableLink, type: "code" });
      setTimeout(
        () =>
          setCopiedState((prev) =>
            prev?.key === shareableLink && prev?.type === "code" ? null : prev
          ),
        2500
      );
    } catch {
      setActionMessage("Failed to copy test code to clipboard");
      setTimeout(() => setActionMessage(""), 3000);
    }
  };

  const handleCopyLink = async (shareableLink) => {
    try {
      const fullUrl = buildTestInviteUrl(shareableLink);
      await copyTextToClipboard(fullUrl);
      setCopiedState({ key: shareableLink, type: "link" });
      setTimeout(
        () =>
          setCopiedState((prev) =>
            prev?.key === shareableLink && prev?.type === "link" ? null : prev
          ),
        2500
      );
    } catch {
      setActionMessage("Failed to copy shareable link to clipboard");
      setTimeout(() => setActionMessage(""), 3000);
    }
  };

  const handleToggleStatus = async (testId) => {
    try {
      const res = await testApi.toggleStatus(testId);
      if (res.success) {
        setTests((prev) =>
          prev.map((t) => (t._id === testId ? { ...t, isActive: res.data.isActive } : t))
        );
      }
    } catch (err) {
      console.error("Toggle status error:", err);
    }
  };

  const handleRegenerateLink = async (testId) => {
    if (
      !window.confirm(
        "Regenerating this link will invalidate the old link for candidates. Proceed?"
      )
    )
      return;
    try {
      const res = await testApi.regenerateLink(testId);
      if (res.success) {
        setTests((prev) =>
          prev.map((t) =>
            t._id === testId ? { ...t, shareableLink: res.data.shareableLink } : t
          )
        );
        setActionMessage("Test link regenerated successfully!");
        setTimeout(() => setActionMessage(""), 3000);
      }
    } catch (err) {
      console.error("Regenerate link error:", err);
    }
  };

  const handleDeleteTest = async (testId) => {
    if (
      !window.confirm(
        "Are you sure you want to delete this test and its candidate attempts?"
      )
    )
      return;
    try {
      const res = await testApi.deleteTest(testId);
      if (res.success) {
        setTests((prev) => prev.filter((t) => t._id !== testId));
      }
    } catch (err) {
      console.error("Delete test error:", err);
    }
  };

  const totalAttempts = tests.reduce((sum, t) => sum + (t.attemptsCount || 0), 0);
  const activeTests = tests.filter((t) => t.isActive).length;

  const filteredTests = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return tests.filter((t) => {
      if (statusFilter === "active" && !t.isActive) return false;
      if (statusFilter === "inactive" && t.isActive) return false;
      if (!q) return true;
      return (
        String(t.title || "").toLowerCase().includes(q) ||
        String(t.description || "").toLowerCase().includes(q) ||
        String(t.shareableLink || "").toLowerCase().includes(q)
      );
    });
  }, [tests, searchQuery, statusFilter]);

  return (
    <div className="container-page">
      {/* Page Header */}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "16px",
          marginBottom: "28px",
        }}
      >
        <div>
          <h1
            style={{
              fontSize: "1.75rem",
              fontWeight: 800,
              color: "var(--text-primary)",
              letterSpacing: "-0.02em",
            }}
          >
            Educator Control Center
          </h1>
          <p style={{ color: "var(--text-secondary)", fontSize: "0.93rem", marginTop: "4px" }}>
            Create assessments, manage invitation links, and review AI proctoring audits.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowCreateModal(true)}
          className="btn-primary"
          style={{ padding: "11px 20px" }}
        >
          <Plus size={17} />
          Create New Assessment
        </button>
      </div>

      {/* Action Notification */}
      {actionMessage && (
        <div
          role="status"
          className="alert alert-success"
          style={{ marginBottom: "20px", alignItems: "center" }}
        >
          <CheckCircle2 size={17} />
          <span>{actionMessage}</span>
        </div>
      )}

      {/* KPI Metrics Row */}
      <div className="grid-3" style={{ marginBottom: "32px" }}>
        <div className="surface-card" style={{ padding: "22px" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <span style={{ color: "var(--text-muted)", fontSize: "0.78rem", fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.04em" }}>
              Total Assessments
            </span>
            <span className="badge badge-indigo">Overview</span>
          </div>
          <div style={{ fontSize: "2rem", fontWeight: 800, marginTop: "10px", color: "var(--text-primary)" }}>
            {tests.length}
          </div>
          <div style={{ fontSize: "0.82rem", color: "var(--text-secondary)", marginTop: "4px" }}>
            {activeTests} {activeTests === 1 ? "test" : "tests"} currently accepting candidates
          </div>
        </div>

        <div className="surface-card" style={{ padding: "22px" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <span style={{ color: "var(--text-muted)", fontSize: "0.78rem", fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.04em" }}>
              Candidate Submissions
            </span>
            <span className="badge badge-success">Evaluated</span>
          </div>
          <div style={{ fontSize: "2rem", fontWeight: 800, marginTop: "10px", color: "var(--success-text)" }}>
            {totalAttempts}
          </div>
          <div style={{ fontSize: "0.82rem", color: "var(--text-secondary)", marginTop: "4px" }}>
            Scored with full AI proctoring event logs
          </div>
        </div>

        <div className="surface-card" style={{ padding: "22px" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <span style={{ color: "var(--text-muted)", fontSize: "0.78rem", fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.04em" }}>
              Proctoring Engine
            </span>
            <span className="badge badge-purple">Active</span>
          </div>
          <div
            style={{
              fontSize: "1.1rem",
              fontWeight: 700,
              marginTop: "14px",
              display: "flex",
              alignItems: "center",
              gap: "8px",
              color: "var(--text-primary)",
            }}
          >
            <ShieldCheck size={19} color="var(--success)" />
            Vision & Voice AI Ready
          </div>
          <div style={{ fontSize: "0.82rem", color: "var(--text-secondary)", marginTop: "8px" }}>
            Server-side 3-strike enforcement enabled
          </div>
        </div>
      </div>

      {/* Assessments Section Header + Search/Filter */}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "12px",
          marginBottom: "16px",
        }}
      >
        <h2 style={{ fontSize: "1.2rem", fontWeight: 700, color: "var(--text-primary)" }}>
          Your Assessments
        </h2>

        {tests.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "10px" }}>
            <div style={{ position: "relative", minWidth: "220px" }}>
              <Search
                size={15}
                color="var(--text-muted)"
                style={{
                  position: "absolute",
                  left: "11px",
                  top: "50%",
                  transform: "translateY(-50%)",
                  pointerEvents: "none",
                }}
              />
              <input
                type="search"
                aria-label="Filter assessments"
                placeholder="Search title or code..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="form-input"
                style={{ padding: "7px 12px 7px 34px", fontSize: "0.85rem" }}
              />
            </div>

            <div
              role="group"
              aria-label="Filter by status"
              style={{
                display: "inline-flex",
                background: "var(--bg-secondary)",
                padding: "3px",
                borderRadius: "var(--radius-md)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              {[
                { id: "all", label: "All" },
                { id: "active", label: "Active" },
                { id: "inactive", label: "Inactive" },
              ].map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setStatusFilter(opt.id)}
                  style={{
                    padding: "5px 11px",
                    borderRadius: "var(--radius-sm)",
                    fontSize: "0.8rem",
                    fontWeight: 600,
                    background: statusFilter === opt.id ? "#ffffff" : "transparent",
                    color: statusFilter === opt.id ? "var(--text-primary)" : "var(--text-muted)",
                    boxShadow: statusFilter === opt.id ? "var(--shadow-xs)" : "none",
                  }}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Tests List */}
      {loading ? (
        <div className="surface-card" style={{ textAlign: "center", padding: "56px 24px", color: "var(--text-muted)" }}>
          Loading your assessments…
        </div>
      ) : tests.length === 0 ? (
        <div className="surface-card" style={{ textAlign: "center", padding: "56px 24px" }}>
          <div
            style={{
              width: "48px",
              height: "48px",
              borderRadius: "12px",
              background: "var(--brand-tint)",
              border: "1px solid var(--brand-border)",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              marginBottom: "14px",
            }}
          >
            <FileText size={22} color="var(--brand-primary)" />
          </div>
          <h3 style={{ fontSize: "1.15rem", fontWeight: 700, color: "var(--text-primary)" }}>
            No Assessments Created Yet
          </h3>
          <p style={{ color: "var(--text-secondary)", maxWidth: "420px", margin: "8px auto 22px", fontSize: "0.9rem" }}>
            Create your first MCQ assessment to generate an invitation code and proctored candidate link.
          </p>
          <button type="button" onClick={() => setShowCreateModal(true)} className="btn-primary">
            <Plus size={16} />
            Create Assessment Now
          </button>
        </div>
      ) : filteredTests.length === 0 ? (
        <div className="surface-card" style={{ textAlign: "center", padding: "40px 24px", color: "var(--text-secondary)" }}>
          No assessments match your current search or filter.
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
          {filteredTests.map((test) => {
            const isCodeCopied =
              copiedState?.key === test.shareableLink && copiedState?.type === "code";
            const isLinkCopied =
              copiedState?.key === test.shareableLink && copiedState?.type === "link";
            const questionCount = test.totalQuestions ?? test.questions?.length ?? 0;
            const totalMarks =
              test.totalMarks ??
              test.questions?.reduce((sum, q) => sum + (q.marks || 1), 0) ??
              0;

            return (
              <article
                key={test._id}
                className="surface-card"
                style={{
                  padding: "22px 24px",
                  display: "flex",
                  flexDirection: "column",
                  gap: "16px",
                }}
              >
                {/* Top Row: Title + Metadata + Primary Actions */}
                <div
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    alignItems: "flex-start",
                    justifyContent: "space-between",
                    gap: "16px",
                  }}
                >
                  <div style={{ flex: "1 1 340px", minWidth: 0 }}>
                    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "10px", marginBottom: "6px" }}>
                      <h3 style={{ fontSize: "1.1rem", fontWeight: 700, color: "var(--text-primary)" }}>
                        {test.title}
                      </h3>
                      <span className={`badge ${test.isActive ? "badge-success" : "badge-danger"}`}>
                        {test.isActive ? "ACTIVE" : "INACTIVE"}
                      </span>
                    </div>

                    <p style={{ color: "var(--text-secondary)", fontSize: "0.875rem", marginBottom: "12px" }}>
                      {test.description || "No description provided."}
                    </p>

                    <div
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        alignItems: "center",
                        gap: "8px 16px",
                        fontSize: "0.825rem",
                        color: "var(--text-muted)",
                      }}
                    >
                      <span style={{ display: "inline-flex", alignItems: "center", gap: "5px" }}>
                        <Clock size={14} /> {test.duration} {test.duration === 1 ? "Minute" : "Minutes"}
                      </span>
                      <span>•</span>
                      <span>
                        {questionCount} {questionCount === 1 ? "Question" : "Questions"}
                      </span>
                      <span>•</span>
                      <span>
                        {totalMarks} {totalMarks === 1 ? "Total Mark" : "Total Marks"}
                      </span>
                      <span>•</span>
                      <span
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: "5px",
                          color: "var(--brand-primary)",
                          fontWeight: 600,
                        }}
                      >
                        <Users size={14} /> {test.attemptsCount || 0} Submissions
                      </span>
                    </div>
                  </div>

                  {/* Action Buttons */}
                  <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px" }}>
                    <button
                      type="button"
                      onClick={() => handleToggleStatus(test._id)}
                      className="btn-secondary"
                      style={{ padding: "8px 13px", fontSize: "0.83rem" }}
                    >
                      {test.isActive ? "Deactivate" : "Activate"}
                    </button>

                    <button
                      type="button"
                      onClick={() => onSelectTestForAnalytics(test)}
                      className="btn-primary"
                      style={{ padding: "8px 15px", fontSize: "0.83rem" }}
                    >
                      <BarChart3 size={15} />
                      Analytics & Audit
                    </button>

                    <button
                      type="button"
                      onClick={() => handleDeleteTest(test._id)}
                      className="btn-ghost"
                      style={{ padding: "8px", color: "var(--text-muted)" }}
                      title="Delete assessment"
                      aria-label={`Delete ${test.title}`}
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                </div>

                {/* Bottom Strip: Separated Invite Code & URL + Copy / Regenerate */}
                <div
                  style={{
                    background: "var(--bg-primary)",
                    border: "1px solid var(--border-subtle)",
                    borderRadius: "var(--radius-md)",
                    padding: "10px 14px",
                    display: "flex",
                    flexWrap: "wrap",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "12px",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      alignItems: "center",
                      gap: "10px 16px",
                      fontSize: "0.8rem",
                      color: "var(--text-secondary)",
                      minWidth: 0,
                    }}
                  >
                    <span>
                      Code:{" "}
                      <code
                        data-testid="test-share-code"
                        style={{
                          fontFamily: "var(--font-mono)",
                          color: "var(--brand-primary)",
                          background: "var(--brand-tint)",
                          border: "1px solid var(--brand-border)",
                          padding: "2px 7px",
                          borderRadius: "var(--radius-sm)",
                          fontWeight: 600,
                        }}
                      >
                        {test.shareableLink}
                      </code>
                    </span>
                    <span style={{ wordBreak: "break-all" }}>
                      Link:{" "}
                      <span
                        data-testid="test-share-url"
                        style={{
                          fontFamily: "var(--font-mono)",
                          color: "var(--text-primary)",
                        }}
                      >
                        {buildTestInviteUrl(test.shareableLink)}
                      </span>
                    </span>
                  </div>

                  <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px" }}>
                    <button
                      type="button"
                      onClick={() => handleCopyCode(test.shareableLink)}
                      className="btn-secondary"
                      style={{
                        padding: "6px 11px",
                        fontSize: "0.78rem",
                        borderColor: isCodeCopied ? "var(--success-border)" : undefined,
                        background: isCodeCopied ? "var(--success-bg)" : undefined,
                        color: isCodeCopied ? "var(--success-text)" : undefined,
                      }}
                      title="Copy only the test join code"
                    >
                      {isCodeCopied ? (
                        <>
                          <Check size={13} />
                          Code copied
                        </>
                      ) : (
                        <>
                          <Copy size={13} />
                          Copy Code
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => handleCopyLink(test.shareableLink)}
                      className="btn-secondary"
                      style={{
                        padding: "6px 11px",
                        fontSize: "0.78rem",
                        borderColor: isLinkCopied ? "var(--success-border)" : undefined,
                        background: isLinkCopied ? "var(--success-bg)" : undefined,
                        color: isLinkCopied ? "var(--success-text)" : undefined,
                      }}
                      title="Copy full candidate invitation URL"
                    >
                      {isLinkCopied ? (
                        <>
                          <Check size={13} />
                          Link copied
                        </>
                      ) : (
                        <>
                          <Link2 size={13} />
                          Copy Link
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => handleRegenerateLink(test._id)}
                      className="btn-secondary"
                      style={{ padding: "6px 9px" }}
                      title="Regenerate unique test link"
                      aria-label="Regenerate unique test link"
                    >
                      <RefreshCw size={14} />
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {showCreateModal && (
        <CreateTestModal
          onClose={() => setShowCreateModal(false)}
          onSuccess={(newTest) => {
            setTests([newTest, ...tests]);
            setActionMessage(`Assessment "${newTest.title}" published successfully!`);
            setTimeout(() => setActionMessage(""), 3500);
          }}
        />
      )}
    </div>
  );
};
