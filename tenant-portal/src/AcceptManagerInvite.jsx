/**
 * Public page: /accept-invite?token=<uuid>
 *
 * Flow:
 *   1. Parse ?token from URL.
 *   2. If not signed in → show sign-in / sign-up prompt (redirects back with token).
 *   3. Once signed in → call accept-manager-invitation Edge Function with the token.
 *   4. On success → navigate to /manager.
 *   5. Surface friendly errors for expired, revoked, wrong-account, already-accepted.
 */
import { useState, useEffect } from "react";
import { useSearchParams, useNavigate, Link } from "react-router-dom";
import { supabase } from "./supabase";

const C = {
  bg:       "#0B0D10",
  surface:  "#15191F",
  raised:   "#1C2129",
  border:   "#262B33",
  borderStrong: "#3A414C",
  text:     "#F5F2EB",
  textSub:  "#B7BBC4",
  textMuted:"#9298A3",
  action:   "#C9A968",
  onGold:   "#0B0D10",
  goldDim:  "rgba(201,169,104,0.14)",
  green:    "#5DBB63",
  red:      "#F07070",
  amber:    "#E39A35",
};

function ErrorBox({ msg }) {
  return (
    <div style={{ background: `${C.red}18`, border: `1px solid ${C.red}44`, borderRadius: 8, padding: "12px 16px", color: C.red, fontSize: 13, marginTop: 16 }}>
      {msg}
    </div>
  );
}

export default function AcceptManagerInvite() {
  const [params] = useSearchParams();
  const navigate  = useNavigate();
  const token     = params.get("token") || "";

  const [phase, setPhase]       = useState("loading"); // loading | needs_auth | accepting | success | error
  const [errorMsg, setErrorMsg] = useState("");
  const [user, setUser]         = useState(null);

  // Auth form state
  const [email, setEmail]       = useState("");
  const [password, setPassword] = useState("");
  const [authMode, setAuthMode] = useState("signup"); // signup | signin
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError]     = useState("");

  useEffect(() => {
    if (!token) { setPhase("error"); setErrorMsg("No invitation token found in this link."); return; }

    // Always sign out any existing session on this page — the invitee must authenticate
    // with the specific account the invitation was sent to.
    supabase.auth.signOut().then(() => {
      setPhase("needs_auth");
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  async function acceptInvitation(currentUser) {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) { setPhase("needs_auth"); return; }

    try {
      const res = await fetch(
        `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/accept-manager-invitation`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${session.access_token}`,
          },
          body: JSON.stringify({ token }),
        }
      );
      const json = await res.json();
      if (json.success) {
        setPhase("success");
        setTimeout(() => navigate("/manager", { replace: true }), 1500);
      } else if (json.error?.includes("different email")) {
        // Signed in as the wrong account — sign out silently and show the auth form for the right one.
        await supabase.auth.signOut();
        setUser(null);
        setPhase("needs_auth");
        setAuthError("You're signed in as a different account. Please sign in with the email address this invitation was sent to.");
      } else {
        setPhase("error");
        setErrorMsg(friendlyError(json.error));
      }
    } catch (err) {
      setPhase("error");
      setErrorMsg("Network error. Please try again.");
    }
  }

  function friendlyError(raw) {
    if (!raw) return "Something went wrong. Please try again.";
    if (raw.includes("expired"))       return "This invitation link has expired. Ask the owner to send a new one.";
    if (raw.includes("revoked"))       return "This invitation has been revoked. Ask the owner to send a new one.";
    if (raw.includes("accepted"))      return "This invitation has already been accepted.";
    if (raw.includes("different email")) return `This invitation was sent to a different email address. Sign in with the correct account or ask for a new invitation.`;
    if (raw.includes("not found"))     return "Invitation not found. The link may be invalid or already used.";
    if (raw.includes("landlord") || raw.includes("tenant")) return "Your account already has a different role. Contact support if you need manager access.";
    return raw;
  }

  async function handleAuth(e) {
    e.preventDefault();
    setAuthLoading(true);
    setAuthError("");

    let result;
    if (authMode === "signup") {
      const redirectTo = `${window.location.origin}/accept-invite?token=${encodeURIComponent(token)}`;
      result = await supabase.auth.signUp({
        email: email.trim().toLowerCase(),
        password,
        options: { emailRedirectTo: redirectTo },
      });
    } else {
      result = await supabase.auth.signInWithPassword({ email: email.trim().toLowerCase(), password });
    }

    if (result.error) {
      setAuthError(result.error.message);
      setAuthLoading(false);
      return;
    }

    const session = result.data?.session;
    if (!session) {
      // Email confirmation required — the confirmation link will redirect back to this page with the token intact.
      setAuthError("Check your email for a confirmation link. Clicking it will bring you right back here to complete the invitation.");
      setAuthLoading(false);
      return;
    }

    setUser(session.user);
    setPhase("accepting");
    setAuthLoading(false);
    acceptInvitation(session.user);
  }

  return (
    <div style={{ minHeight: "100vh", background: C.bg, display: "flex", alignItems: "center", justifyContent: "center", padding: 24, fontFamily: "var(--m-font)" }}>
      <div style={{ width: "100%", maxWidth: 420 }}>
        {/* Logo */}
        <div style={{ textAlign: "center", marginBottom: 32 }}>
          <div style={{ fontSize: 22, fontWeight: 600, color: C.text, letterSpacing: "-0.5px" }}>
            <span style={{ color: C.action }}>Modus</span> PM
          </div>
          <div style={{ fontSize: 13, color: C.textSub, marginTop: 4 }}>Property Manager Invitation</div>
        </div>

        <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: 28 }}>

          {/* Loading */}
          {phase === "loading" && (
            <div style={{ textAlign: "center", color: C.textSub, fontSize: 13, padding: "20px 0" }}>Checking invitation…</div>
          )}

          {/* Needs auth */}
          {phase === "needs_auth" && (
            <>
              <h2 style={{ fontSize: 17, fontWeight: 600, color: C.text, margin: "0 0 6px" }}>Accept Manager Invitation</h2>
              <p style={{ fontSize: 13, color: C.textSub, margin: "0 0 20px", lineHeight: 1.5 }}>
                {authMode === "signin"
                  ? "Sign in to your account to accept this invitation."
                  : "Create a new account to accept this invitation."}
              </p>

              <form onSubmit={handleAuth} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                <div>
                  <label style={{ display: "block", fontSize: 12, color: C.textSub, marginBottom: 4 }}>Email</label>
                  <input type="email" aria-label="Email" autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} required autoFocus
                    placeholder="you@example.com"
                    style={{ width: "100%", background: C.raised, border: `1px solid ${C.borderStrong}`, borderRadius: 7, padding: "9px 12px", color: C.text, fontSize: 13, fontFamily: "var(--m-font)", boxSizing: "border-box" }}/>
                </div>
                <div>
                  <label style={{ display: "block", fontSize: 12, color: C.textSub, marginBottom: 4 }}>Password</label>
                  <input type="password" aria-label="Password" autoComplete={authMode === "signup" ? "new-password" : "current-password"} value={password} onChange={e => setPassword(e.target.value)} required
                    placeholder={authMode === "signup" ? "Create a password" : "Your password"}
                    style={{ width: "100%", background: C.raised, border: `1px solid ${C.borderStrong}`, borderRadius: 7, padding: "9px 12px", color: C.text, fontSize: 13, fontFamily: "var(--m-font)", boxSizing: "border-box" }}/>
                </div>
                {authError && <ErrorBox msg={authError}/>}
                <button type="submit" disabled={authLoading}
                  style={{ minHeight: 44, background: C.action, color: C.onGold, border: "none", borderRadius: 8, padding: "11px 18px", fontSize: 14, fontWeight: 600, cursor: authLoading ? "default" : "pointer", opacity: authLoading ? 0.7 : 1, fontFamily: "var(--m-font)" }}>
                  {authLoading ? "Please wait…" : authMode === "signin" ? "Sign In & Accept" : "Create Account & Accept"}
                </button>
              </form>

              <div style={{ marginTop: 14, textAlign: "center", fontSize: 12, color: C.textSub }}>
                {authMode === "signin" ? (
                  <>No account? <button onClick={() => { setAuthMode("signup"); setAuthError(""); }} style={{ minHeight: 44, background: "none", border: "none", color: C.action, cursor: "pointer", fontSize: 13, fontFamily: "var(--m-font)", padding: "0 6px" }}>Create one</button></>
                ) : (
                  <>Already have an account? <button onClick={() => { setAuthMode("signin"); setAuthError(""); }} style={{ minHeight: 44, background: "none", border: "none", color: C.action, cursor: "pointer", fontSize: 13, fontFamily: "var(--m-font)", padding: "0 6px" }}>Sign in</button></>
                )}
              </div>
            </>
          )}

          {/* Accepting */}
          {phase === "accepting" && (
            <div style={{ textAlign: "center", padding: "20px 0" }}>
              <div style={{ fontSize: 24, marginBottom: 12 }}>⏳</div>
              <div style={{ fontSize: 15, fontWeight: 500, color: C.text, marginBottom: 6 }}>Accepting invitation…</div>
              <div style={{ fontSize: 13, color: C.textSub }}>Setting up your manager workspace.</div>
            </div>
          )}

          {/* Success */}
          {phase === "success" && (
            <div style={{ textAlign: "center", padding: "20px 0" }}>
              <div style={{ fontSize: 32, marginBottom: 12 }}>✅</div>
              <div style={{ fontSize: 15, fontWeight: 600, color: C.green, marginBottom: 6 }}>Invitation accepted!</div>
              <div style={{ fontSize: 13, color: C.textSub }}>Taking you to your manager workspace…</div>
            </div>
          )}

          {/* Error */}
          {phase === "error" && (
            <>
              <div style={{ textAlign: "center", marginBottom: 16 }}>
                <div style={{ fontSize: 28, marginBottom: 10 }}>⚠️</div>
                <div style={{ fontSize: 15, fontWeight: 600, color: C.text, marginBottom: 6 }}>Invitation Problem</div>
              </div>
              <ErrorBox msg={errorMsg}/>
              <div style={{ marginTop: 16, textAlign: "center" }}>
                <Link to="/" style={{ fontSize: 12, color: C.action }}>← Back to home</Link>
              </div>
            </>
          )}
        </div>

        {!token && (
          <div style={{ marginTop: 16, textAlign: "center", fontSize: 12, color: C.textMuted }}>
            Invalid link. Contact the property owner for a new invitation.
          </div>
        )}
      </div>
    </div>
  );
}
