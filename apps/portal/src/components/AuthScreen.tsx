import { useState } from "react";
import { useLenis } from "../lib/useLenis.ts";
import { registerWithFirebase, signInWithFirebase } from "../lib/firebase.ts";
import type { AuthUser } from "../lib/types.ts";

interface Props {
  onAuthenticate: (user: AuthUser) => void;
  onOpenVisitor?: () => void;
}

export function AuthScreen({ onAuthenticate, onOpenVisitor }: Props) {
  useLenis();
  const [mode, setMode] = useState<"login" | "register">("login");
  const [hasSwitched, setHasSwitched] = useState(false);
  const [name, setName] = useState("");
  const [hospital, setHospital] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const isRegister = mode === "register";

  const inferRole = (addr: string): AuthUser["role"] => {
    const clean = addr.trim().toLowerCase();
    return clean === "admin@gmail.com" || clean.startsWith("admin@")
      ? "admin"
      : "editor";
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.includes("@")) {
      setError("Enter a valid email address.");
      return;
    }
    if (password.length < 6) {
      setError("Password must be at least 6 characters.");
      return;
    }
    setError(null);
    setSubmitting(true);
    const cleanEmail = email.trim();
    const resolvedRole = inferRole(cleanEmail);
    const slug = hospital.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 20) || "kgh_vizag";
    const defaultName =
      resolvedRole === "admin"
        ? "CarePath Admin"
        : isRegister
          ? name.trim() || "Hospital Manager"
          : cleanEmail.split("@")[0].replace(/[._-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

    try {
      const cred = isRegister
        ? await registerWithFirebase(cleanEmail, password, defaultName, hospital.trim())
        : await signInWithFirebase(cleanEmail, password);
      onAuthenticate({
        id: cred.user.uid,
        tenant_id: `tnt_${slug}`,
        hospital_name: hospital.trim() || "King George Hospital, Vizag",
        name: cred.user.displayName || defaultName,
        email: cred.user.email || cleanEmail,
        role: resolvedRole,
        onboarded: !isRegister,
      });
    } catch (err) {
      const code = (err as { code?: string })?.code ?? "";
      if (code === "auth/operation-not-allowed" || code === "auth/configuration-not-found") {
        onAuthenticate({
          id: `usr_${Date.now().toString(36)}`,
          tenant_id: `tnt_${slug}`,
          hospital_name: hospital.trim() || "King George Hospital, Vizag",
          name: defaultName,
          email: cleanEmail,
          role: resolvedRole,
          onboarded: !isRegister,
        });
      } else {
        setError(err instanceof Error ? err.message : "Authentication failed.");
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="auth-page">
      <div className="auth-ambient" aria-hidden="true">
        <div className="auth-orb orb-mint" />
        <div className="auth-orb orb-peach" />
        <div className="auth-torus" />
      </div>

      <section className="auth-hero">
        <div className="auth-brand">
          <div className="brand-mark">CP</div>
          <div>
            <div className="brand-title">CarePath Studio</div>
            <div className="brand-sub">Hospital Floor-Plan Portal</div>
          </div>
        </div>

        <h1>Hospital floor plans, ready to navigate.</h1>

        <div className="iso-stage" aria-hidden="true">
          <div className="iso-stack">
            <div className="iso-plate iso-plate-1">
              <div className="iso-bar" style={{ top: 22, left: 22, width: 54, height: 12 }} />
              <div className="iso-bar" style={{ bottom: 22, right: 22, width: 72, height: 12 }} />
            </div>
            <div className="iso-plate iso-plate-2">
              <div className="iso-bar" style={{ top: 24, left: 24, width: 82, height: 14, background: "rgba(40,181,168,0.22)" }} />
              <div className="iso-bar" style={{ bottom: 24, left: 24, width: 46, height: 14, background: "rgba(243,152,26,0.25)" }} />
            </div>
            <div className="iso-plate iso-plate-3">
              <div className="iso-bar" style={{ top: 22, left: 22, width: 68, height: 12 }} />
              <div className="iso-bar" style={{ bottom: 22, right: 22, width: 48, height: 12 }} />
            </div>
            <div className="iso-pin" />
          </div>
        </div>
      </section>

      <div className="auth-card-wrap">
        <div className="auth-card">
          <div className="auth-seg" role="tablist" aria-label="Authentication mode">
            <div
              className={`auth-seg-thumb ${isRegister ? "is-right" : ""} ${hasSwitched ? "animate" : ""}`}
              aria-hidden="true"
            />
            <button
              type="button"
              role="tab"
              aria-selected={!isRegister}
              className={`auth-seg-btn ${!isRegister ? "active" : ""}`}
              onClick={() => {
                setError(null);
                setHasSwitched(true);
                setMode("login");
              }}
            >
              Sign in
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={isRegister}
              className={`auth-seg-btn ${isRegister ? "active" : ""}`}
              onClick={() => {
                setError(null);
                setHasSwitched(true);
                setMode("register");
              }}
            >
              Register
            </button>
          </div>

          {error && <div className="notice notice-danger">{error}</div>}

          <form onSubmit={handleSubmit} className="auth-form">
            <div className={`auth-expand ${isRegister ? "open" : ""}`} aria-hidden={!isRegister}>
              <div className="auth-expand-inner">
                <div className="field">
                  <label>Full Name</label>
                  <input
                    className="input"
                    value={name}
                    placeholder="Full name"
                    onChange={(e) => setName(e.target.value)}
                    required={isRegister}
                    tabIndex={isRegister ? 0 : -1}
                  />
                </div>
                <div className="field">
                  <label>Hospital / Organization</label>
                  <input
                    className="input"
                    value={hospital}
                    placeholder="King George Hospital, Vizag"
                    onChange={(e) => setHospital(e.target.value)}
                    required={isRegister}
                    tabIndex={isRegister ? 0 : -1}
                  />
                </div>
              </div>
            </div>

            <div className="field">
              <label>Work Email</label>
              <input
                className="input"
                type="email"
                value={email}
                placeholder="admin@gmail.com or hospital@gov.in"
                onChange={(e) => setEmail(e.target.value)}
                required
              />
              <div style={{ display: "flex", gap: 6, marginTop: 4 }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ fontSize: 11, padding: "2px 8px" }}
                  onClick={() => setEmail("admin@gmail.com")}
                >
                  admin@gmail.com
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ fontSize: 11, padding: "2px 8px" }}
                  onClick={() => setEmail("hospital@gov.in")}
                >
                  hospital@gov.in
                </button>
              </div>
            </div>
            <div className="field">
              <label>Password</label>
              <input
                className="input"
                type="password"
                value={password}
                placeholder="Enter password"
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </div>
            <button
              type="submit"
              disabled={submitting}
              className="btn btn-primary"
              style={{ width: "100%", marginTop: 6 }}
            >
              {submitting ? "Please wait..." : isRegister ? "Create account" : "Sign in"}
            </button>
          </form>

          {onOpenVisitor && (
            <div style={{ marginTop: 14, paddingTop: 14, borderTop: "1px solid rgba(30,39,56,0.08)", textAlign: "center" }}>
              <div style={{ fontSize: 12, color: "var(--text-subtle)", marginBottom: 8 }}>
                Visiting campus? No login required.
              </div>
              <button
                type="button"
                className="btn btn-sm"
                style={{ width: "100%", justifyContent: "center", fontWeight: 700 }}
                onClick={onOpenVisitor}
              >
                Open GVP Rushikonda Visitor Wayfinding →
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
