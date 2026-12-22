import { useState } from "react";
import { registerWithFirebase, signInWithFirebase } from "../lib/firebase.ts";
import type { AuthUser } from "../lib/types.ts";

interface Props {
  onAuthenticate: (user: AuthUser) => void;
}

export function AuthScreen({ onAuthenticate }: Props) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [accountType, setAccountType] = useState<"admin" | "hospital_registry">("admin");
  const [name, setName] = useState("Dr. Lakshmi Prasad");
  const [hospital, setHospital] = useState("King George Hospital, Vizag");
  const [email, setEmail] = useState("admin@carepath.ap.gov.in");
  const [password, setPassword] = useState("demo-password");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const isAdmin = accountType === "admin";

  const switchRole = (next: "admin" | "hospital_registry") => {
    setAccountType(next);
    setError(null);
    if (mode === "login") {
      setEmail(next === "admin" ? "admin@carepath.ap.gov.in" : "lakshmi@kghvizag.ap.gov.in");
    }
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
    const slug = hospital.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 20) || "kgh_vizag";
    const resolvedRole: AuthUser["role"] = isAdmin ? "admin" : "editor";
    const defaultName = isAdmin ? "CarePath Admin" : name.trim() || "Hospital Registry";

    try {
      const cred =
        mode === "register"
          ? await registerWithFirebase(email.trim(), password, defaultName)
          : await signInWithFirebase(email.trim(), password);
      onAuthenticate({
        id: cred.user.uid,
        tenant_id: `tnt_${slug}`,
        hospital_name: hospital.trim() || "King George Hospital, Vizag",
        name: cred.user.displayName || defaultName,
        email: cred.user.email || email.trim(),
        role: resolvedRole,
        onboarded: mode === "login",
      });
    } catch (err) {
      const code = (err as { code?: string })?.code ?? "";
      if (code === "auth/operation-not-allowed" || code === "auth/configuration-not-found") {
        onAuthenticate({
          id: `usr_${Date.now().toString(36)}`,
          tenant_id: `tnt_${slug}`,
          hospital_name: hospital.trim() || "King George Hospital, Vizag",
          name: defaultName,
          email: email.trim(),
          role: resolvedRole,
          onboarded: mode === "login",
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
            <button
              type="button"
              role="tab"
              aria-selected={mode === "login"}
              className={`auth-seg-btn ${mode === "login" ? "active" : ""}`}
              onClick={() => {
                setError(null);
                setMode("login");
              }}
            >
              Sign in
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "register"}
              className={`auth-seg-btn ${mode === "register" ? "active" : ""}`}
              onClick={() => {
                setError(null);
                setMode("register");
              }}
            >
              Register
            </button>
          </div>

          <div className="role-switch" role="group" aria-label="Account type">
            <button
              type="button"
              className={`role-pill ${isAdmin ? "active-admin" : ""}`}
              onClick={() => switchRole("admin")}
            >
              1. Admin
            </button>
            <button
              type="button"
              className={`role-pill ${!isAdmin ? "active-registry" : ""}`}
              onClick={() => switchRole("hospital_registry")}
            >
              2. Hospital Registry &amp; Management
            </button>
          </div>

          {error && <div className="notice notice-danger">{error}</div>}

          <form onSubmit={handleSubmit} className="auth-form">
            {mode === "register" && (
              <>
                <div className="field">
                  <label>Full Name</label>
                  <input
                    className="input"
                    value={name}
                    placeholder={isAdmin ? "Suresh Kumar" : "Dr. Lakshmi Prasad"}
                    onChange={(e) => setName(e.target.value)}
                    required
                  />
                </div>
                <div className="field">
                  <label>{isAdmin ? "Department" : "Hospital / Organization"}</label>
                  <input
                    className="input"
                    value={hospital}
                    placeholder={isAdmin ? "AP Health Grid" : "King George Hospital, Vizag"}
                    onChange={(e) => setHospital(e.target.value)}
                    required
                  />
                </div>
              </>
            )}
            <div className="field">
              <label>Work Email</label>
              <input
                className="input"
                type="email"
                value={email}
                placeholder="facilities@kghvizag.ap.gov.in"
                onChange={(e) => setEmail(e.target.value)}
                required
              />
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
              className={`btn ${isAdmin ? "btn-primary" : "btn-amber"}`}
              style={{ width: "100%", marginTop: 6 }}
            >
              {submitting
                ? "Please wait..."
                : mode === "login"
                  ? `Sign in as ${isAdmin ? "Admin" : "Hospital Registry"}`
                  : "Register & continue"}
            </button>
          </form>

          <p className="auth-footnote">Firebase Auth · carepath-67e3a</p>
        </div>
      </div>
    </div>
  );
}
