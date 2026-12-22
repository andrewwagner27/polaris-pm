// The sign-in form in the public header. Owners, managers and residents all use it (see lib/signIn.js).
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Eye, EyeOff } from "lucide-react";
import { currentHome, signIn } from "./lib/signIn";

export default function SignInForm() {
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    currentHome().then((to) => { if (live && to) navigate(to, { replace: true }); }).catch(() => {});
    return () => { live = false; };
  }, [navigate]);

  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    if (!email.trim() || !password) { setError("Please enter your email and password."); return; }
    setBusy(true); setError("");
    let result;
    try { result = await signIn(email, password); } catch { result = { error: "We couldn't reach Modus. Check your connection and try again." }; }
    if (result.to) { navigate(result.to); return; }
    setBusy(false); setError(result.error);
  }

  return (
    <form className="lp-signin-form" onSubmit={submit} noValidate>
      <h2>Log in to Modus</h2>
      <p>Owners, managers and residents all sign in here.</p>
      {error && <div role="alert" className="lp-signin-error">{error}</div>}
      <label htmlFor="sign-in-email">Email</label>
      <input id="sign-in-email" name="email" type="email" autoComplete="username" autoFocus required value={email} onChange={(e) => { setEmail(e.target.value); setError(""); }}/>
      <label htmlFor="sign-in-password">Password</label>
      <div className="lp-signin-pw">
        <input id="sign-in-password" name="password" type={showPw ? "text" : "password"} autoComplete="current-password" required value={password} onChange={(e) => { setPassword(e.target.value); setError(""); }}/>
        <button type="button" aria-label={showPw ? "Hide password" : "Show password"} aria-pressed={showPw} aria-controls="sign-in-password" onClick={() => setShowPw((v) => !v)}>
          {showPw ? <EyeOff size={18} aria-hidden="true"/> : <Eye size={18} aria-hidden="true"/>}
        </button>
      </div>
      <button type="submit" className="lp-btn lp-btn-primary" disabled={busy}>{busy ? "Logging in…" : "Log in"}</button>
      <a href="/forgot-password" onClick={(e) => { e.preventDefault(); navigate("/forgot-password"); }}>Forgot password?</a>
      <small>New resident? Your property manager sends you an invitation by email.</small>
    </form>
  );
}
