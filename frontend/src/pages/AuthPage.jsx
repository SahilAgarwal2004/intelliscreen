import { useState } from "react";
import { Lock, Mail, User, AlertCircle, ArrowRight, Eye, EyeOff } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { BrandMark } from "../components/BrandLogo";

export const AuthPage = ({ onSuccess }) => {
  const [isRegister, setIsRegister] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const requireInviteField = import.meta.env?.VITE_REQUIRE_INVITE_CODE === "true";
  const role = "educator";
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const { login, register } = useAuth();

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");
    setLoading(true);

    try {
      if (isRegister) {
        if (!name.trim()) throw new Error("Full name is required");
        await register(name, email, password, role, inviteCode.trim() || undefined);
      } else {
        await login(email, password);
      }
      onSuccess();
    } catch (err) {
      setError(err.message || "Authentication failed. Please check your credentials.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      style={{
        maxWidth: "440px",
        margin: "56px auto 80px",
        padding: "0 20px",
      }}
    >
      <div className="surface-card" style={{ padding: "36px 32px", boxShadow: "var(--shadow-md)" }}>
        {/* Header */}
        <div style={{ textAlign: "center", marginBottom: "24px" }}>
          <div style={{ display: "inline-flex", marginBottom: "14px" }}>
            <BrandMark size={46} />
          </div>

          <h1 style={{ fontSize: "1.5rem", fontWeight: 800, color: "var(--text-primary)", letterSpacing: "-0.02em" }}>
            {isRegister ? "Create Educator Account" : "Sign in to IntelliScreen"}
          </h1>
          <p style={{ color: "var(--text-secondary)", fontSize: "0.875rem", marginTop: "6px" }}>
            {isRegister
              ? "Register to create assessments and inspect proctoring audits"
              : "Access your assessments, invite links, and candidate reports"}
          </p>
        </div>

        {/* Mode Toggle */}
        <div
          role="group"
          aria-label="Authentication mode"
          style={{
            display: "grid",
            gridTemplateColumns: "1fr 1fr",
            background: "var(--bg-secondary)",
            padding: "4px",
            borderRadius: "var(--radius-md)",
            border: "1px solid var(--border-subtle)",
            marginBottom: "22px",
          }}
        >
          <button
            type="button"
            aria-pressed={!isRegister}
            onClick={() => {
              setIsRegister(false);
              setError("");
            }}
            style={{
              padding: "8px 12px",
              borderRadius: "var(--radius-sm)",
              fontWeight: 600,
              fontSize: "0.875rem",
              background: !isRegister ? "#ffffff" : "transparent",
              color: !isRegister ? "var(--text-primary)" : "var(--text-muted)",
              boxShadow: !isRegister ? "var(--shadow-xs)" : "none",
              transition: "all var(--transition-fast)",
            }}
          >
            Sign In
          </button>
          <button
            type="button"
            aria-pressed={isRegister}
            onClick={() => {
              setIsRegister(true);
              setError("");
            }}
            style={{
              padding: "8px 12px",
              borderRadius: "var(--radius-sm)",
              fontWeight: 600,
              fontSize: "0.875rem",
              background: isRegister ? "#ffffff" : "transparent",
              color: isRegister ? "var(--text-primary)" : "var(--text-muted)",
              boxShadow: isRegister ? "var(--shadow-xs)" : "none",
              transition: "all var(--transition-fast)",
            }}
          >
            Register
          </button>
        </div>

        {/* Error Alert */}
        {error && (
          <div role="alert" className="alert alert-danger" style={{ marginBottom: "18px" }}>
            <AlertCircle size={18} style={{ flexShrink: 0, marginTop: "1px" }} />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
          {isRegister && (
            <div>
              <label htmlFor="auth-name" className="form-label">
                Full Name
              </label>
              <div style={{ position: "relative" }}>
                <input
                  id="auth-name"
                  type="text"
                  required
                  autoComplete="name"
                  placeholder="e.g. Dr. Alan Turing"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="form-input"
                  style={{ paddingLeft: "40px" }}
                />
                <User
                  size={16}
                  color="var(--text-muted)"
                  style={{ position: "absolute", left: "13px", top: "50%", transform: "translateY(-50%)", pointerEvents: "none" }}
                />
              </div>
            </div>
          )}

          <div>
            <label htmlFor="auth-email" className="form-label">
              Email Address
            </label>
            <div style={{ position: "relative" }}>
              <input
                id="auth-email"
                type="email"
                required
                autoComplete="email"
                placeholder="name@institution.edu"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="form-input"
                style={{ paddingLeft: "40px" }}
              />
              <Mail
                size={16}
                color="var(--text-muted)"
                style={{ position: "absolute", left: "13px", top: "50%", transform: "translateY(-50%)", pointerEvents: "none" }}
              />
            </div>
          </div>

          <div>
            <label htmlFor="auth-password" className="form-label">
              Password
            </label>
            <div style={{ position: "relative" }}>
              <input
                id="auth-password"
                type={showPassword ? "text" : "password"}
                required
                autoComplete={isRegister ? "new-password" : "current-password"}
                placeholder="••••••••••••"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="form-input"
                style={{ paddingLeft: "40px", paddingRight: "40px" }}
              />
              <Lock
                size={16}
                color="var(--text-muted)"
                style={{ position: "absolute", left: "13px", top: "50%", transform: "translateY(-50%)", pointerEvents: "none" }}
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? "Hide password" : "Show password"}
                style={{
                  position: "absolute",
                  right: "10px",
                  top: "50%",
                  transform: "translateY(-50%)",
                  padding: "4px",
                  color: "var(--text-muted)",
                  display: "flex",
                  alignItems: "center",
                }}
              >
                {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
          </div>

          {isRegister && requireInviteField && (
            <div>
              <label htmlFor="auth-invite-code" className="form-label">
                Educator Invite Code
              </label>
              <input
                id="auth-invite-code"
                type="text"
                required
                placeholder="Enter organization invite code"
                value={inviteCode}
                onChange={(e) => setInviteCode(e.target.value)}
                className="form-input"
              />
            </div>
          )}

          {isRegister && (
            <div
              style={{
                fontSize: "0.8rem",
                color: "var(--text-secondary)",
                background: "var(--bg-primary)",
                border: "1px solid var(--border-subtle)",
                borderRadius: "var(--radius-md)",
                padding: "10px 12px",
              }}
            >
              New accounts are provisioned with the{" "}
              <strong style={{ color: "var(--brand-primary)" }}>Educator</strong> role.
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="btn-primary"
            style={{ width: "100%", padding: "11px 16px", marginTop: "6px", fontSize: "0.925rem" }}
          >
            {loading ? "Signing in…" : isRegister ? "Create Account" : "Sign In to Dashboard"}
            {!loading && <ArrowRight size={17} />}
          </button>
        </form>
      </div>
    </div>
  );
};
