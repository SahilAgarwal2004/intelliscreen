import { LogOut, User, Layers } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { BrandLogo } from "./BrandLogo";

export const Navbar = ({ currentView, setCurrentView }) => {
  const { user, isAuthenticated, logout } = useAuth();

  return (
    <header
      style={{
        position: "sticky",
        top: 0,
        zIndex: 100,
        background: "var(--bg-header)",
        backdropFilter: "blur(8px)",
        WebkitBackdropFilter: "blur(8px)",
        borderBottom: "1px solid var(--border-subtle)",
      }}
    >
      <div
        style={{
          maxWidth: "1180px",
          margin: "0 auto",
          padding: "12px 24px",
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "12px",
        }}
      >
        {/* Brand Logo */}
        <button
          type="button"
          onClick={() => setCurrentView("landing")}
          aria-label="IntelliScreen home"
          style={{
            display: "flex",
            alignItems: "center",
            textAlign: "left",
            padding: "2px 4px",
            borderRadius: "var(--radius-md)",
          }}
        >
          <BrandLogo size="md" />
        </button>

        {/* Navigation Actions */}
        <nav
          aria-label="Main navigation"
          style={{
            display: "flex",
            alignItems: "center",
            gap: "10px",
            flexWrap: "wrap",
          }}
        >
          {isAuthenticated ? (
            <>
              <button
                type="button"
                onClick={() => setCurrentView("dashboard")}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "6px",
                  padding: "8px 13px",
                  borderRadius: "var(--radius-md)",
                  background: currentView === "dashboard" ? "var(--brand-tint)" : "transparent",
                  color: currentView === "dashboard" ? "var(--brand-primary)" : "var(--text-secondary)",
                  border: `1px solid ${currentView === "dashboard" ? "var(--brand-border)" : "transparent"}`,
                  fontWeight: 600,
                  fontSize: "0.875rem",
                  transition: "all var(--transition-fast)",
                }}
              >
                <Layers size={15} />
                Tests & Exams
              </button>

              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "8px",
                  padding: "5px 12px",
                  background: "var(--bg-primary)",
                  border: "1px solid var(--border-subtle)",
                  borderRadius: "var(--radius-full)",
                  fontSize: "0.83rem",
                }}
              >
                <User size={14} color="var(--brand-primary)" />
                <span style={{ fontWeight: 600, color: "var(--text-primary)" }}>{user?.name}</span>
                <span
                  className={`badge ${user?.role === "admin" ? "badge-danger" : "badge-indigo"}`}
                  style={{ fontSize: "0.64rem", padding: "2px 7px" }}
                >
                  {user?.role}
                </span>
              </div>

              {/* Keep Logout as the final button in <header> for accessibility and E2E selectors */}
              <button
                type="button"
                onClick={() => {
                  logout();
                  setCurrentView("landing");
                }}
                aria-label="Sign out"
                title="Sign out"
                className="btn-ghost"
                style={{ padding: "8px 10px", fontSize: "0.83rem" }}
              >
                <LogOut size={16} />
                <span>Sign out</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => setCurrentView("auth")}
                className="btn-secondary"
                style={{ padding: "8px 15px", fontSize: "0.875rem" }}
              >
                Educator Login
              </button>
              <button
                type="button"
                onClick={() => setCurrentView("candidate_entry")}
                className="btn-primary"
                style={{ padding: "8px 16px", fontSize: "0.875rem" }}
              >
                Candidate Portal
              </button>
            </>
          )}
        </nav>
      </div>
    </header>
  );
};
