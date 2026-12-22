import { useState } from "react";
import { Building2, ShieldCheck } from "lucide-react";
import { registerWithFirebase, signInWithFirebase } from "../lib/firebase.ts";
import type { AuthUser } from "../lib/types.ts";

interface Props {
  onAuthenticate: (user: AuthUser) => void;
}

export function AuthScreen({ onAuthenticate }: Props) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [name, setName] = useState("Dr. Harsha Rao");
  const [hospital, setHospital] = useState("City General Hospital");
  const [email, setEmail] = useState("admin@citygeneral.org");
  const [password, setPassword] = useState("demo-password");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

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
    const slug = hospital.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 20) || "demo";
    try {
      const cred =
        mode === "register"
          ? await registerWithFirebase(email.trim(), password, name.trim())
          : await signInWithFirebase(email.trim(), password);
      onAuthenticate({
        id: cred.user.uid,
        tenant_id: `tnt_${slug}`,
        hospital_name: hospital.trim() || "City General Hospital",
        name: cred.user.displayName || (mode === "register" ? name.trim() : "Hospital Admin"),
        email: cred.user.email || email.trim(),
        role: "admin",
        onboarded: mode === "login",
      });
    } catch (err) {
      const code = (err as { code?: string })?.code ?? "";
      if (code === "auth/operation-not-allowed" || code === "auth/configuration-not-found") {
        // Fallback when Email/Password provider isn't enabled yet in Firebase Console.
        onAuthenticate({
          id: `usr_${Date.now().toString(36)}`,
          tenant_id: `tnt_${slug}`,
          hospital_name: hospital.trim() || "City General Hospital",
          name: mode === "register" ? name.trim() || "Hospital Admin" : "Hospital Admin",
          email: email.trim(),
          role: "admin",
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
      <div className="auth-hero">
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <div className="brand-mark" style={{ background: "#14b8a6", color: "#0f172a" }}>C</div>
            <span style={{ fontWeight: 700, fontSize: 18 }}>CarePath Portal</span>
          </div>
          <h1>Turn architectural floor plans into accessible 2.5D navigation.</h1>
          <p>
            Upload DXF, SVG, PDF, or raster floor plans. Validate geometry, review flagged
            accessibility issues, generate deterministic 2.5D environments, and publish immutable
            navigation bundles compatible with mobile QR + PDR positioning.
          </p>
          <div className="auth-steps">
            <div className="auth-step"><strong>01 · Upload</strong>SHA-256 verified CAD/SVG/PDF ingestion</div>
            <div className="auth-step"><strong>02 · Process</strong>Formal state machine &amp; parser routing</div>
            <div className="auth-step"><strong>03 · Verify</strong>2D authoritative editor &amp; QA gate</div>
            <div className="auth-step"><strong>04 · Publish</strong>Three.js 2.5D + step-free A* routing</div>
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, opacity: 0.78 }}>
          <ShieldCheck size={16} />
          Tenant-isolated workspace · Firebase project: carepath-67e3a
        </div>
      </div>

      <div className="auth-card-wrap">
        <div className="auth-card">
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
            <Building2 size={20} color="#0f766e" />
            <h2 style={{ margin: 0, fontSize: 20 }}>
              {mode === "login" ? "Sign in to CarePath" : "Create hospital workspace"}
            </h2>
          </div>
          <p style={{ margin: "0 0 20px", fontSize: 13, color: "var(--text-subtle)" }}>
            {mode === "login"
              ? "Access your hospital digitization projects and published maps."
              : "Set up an isolated tenant for your hospital campus."}
          </p>

          {error && <div className="notice notice-danger" style={{ marginBottom: 14 }}>{error}</div>}

          <form onSubmit={handleSubmit}>
            {mode === "register" && (
              <div className="field">
                <label>Full Name</label>
                <input className="input" value={name} onChange={(e) => setName(e.target.value)} required />
              </div>
            )}
            <div className="field">
              <label>Hospital / Organization</label>
              <input className="input" value={hospital} onChange={(e) => setHospital(e.target.value)} required />
            </div>
            <div className="field">
              <label>Work Email</label>
              <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
            </div>
            <div className="field">
              <label>Password</label>
              <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required />
            </div>
            <button type="submit" disabled={submitting} className="btn btn-primary" style={{ width: "100%", marginTop: 6 }}>
              {submitting ? "Please wait..." : mode === "login" ? "Sign in" : "Create workspace"}
            </button>
          </form>

          <div style={{ marginTop: 18, textAlign: "center", fontSize: 12.5, color: "var(--text-subtle)" }}>
            {mode === "login" ? "New hospital? " : "Already have an account? "}
            <button
              type="button"
              onClick={() => { setError(null); setMode(mode === "login" ? "register" : "login"); }}
              style={{ background: "none", border: "none", color: "var(--primary)", fontWeight: 600, cursor: "pointer" }}
            >
              {mode === "login" ? "Register workspace" : "Sign in"}
            </button>
          </div>
          <div className="notice notice-info" style={{ marginTop: 16 }}>
            <strong>Firebase Connected:</strong> Uses Firebase Auth (<span className="mono">carepath-67e3a</span>). Enable Email/Password sign-in in Firebase Console for cloud accounts; falls back to local session if disabled.
          </div>
        </div>
      </div>
    </div>
  );
}
