import { useEffect, useState } from "react";
import { ArrowLeft, ArrowRight, CheckCircle2, Eye, EyeOff, ImagePlus } from "lucide-react";
import { useNavigate } from "react-router-dom";

import AuthShell from "../components/AuthShell";
import { useAuth } from "../context/AuthContext";
import { authApi, getErrorMessage } from "../services/api";

const STORAGE_KEY = "neurality_signup_progress";
const emptyForm = { username: "", full_name: "", birth_date: "", password: "", bio: "" };

function readProgress() {
  try {
    return JSON.parse(sessionStorage.getItem(STORAGE_KEY) || "{}");
  } catch {
    return {};
  }
}

export default function Signup() {
  const { signup } = useAuth();
  const navigate = useNavigate();
  const [progress] = useState(readProgress);
  const [step, setStep] = useState(progress.step || 1);
  const [identifier, setIdentifier] = useState(progress.identifier || "");
  const [otp, setOtp] = useState("");
  const [verificationId, setVerificationId] = useState(progress.verificationId || "");
  const [showPassword, setShowPassword] = useState(false);
  const [usernameState, setUsernameState] = useState("idle");
  const [form, setForm] = useState({ ...emptyForm, ...progress.form, password: "", birth_date: "" });
  const [profilePic, setProfilePic] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [resendRemaining, setResendRemaining] = useState(0);

  useEffect(() => {
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify({
        identifier,
        step,
        verificationId,
        form: { username: form.username, full_name: form.full_name, bio: form.bio },
      }));
    } catch {
      // Signup remains usable when storage is unavailable.
    }
  }, [identifier, step, verificationId, form.username, form.full_name, form.bio]);

  useEffect(() => {
    if (resendRemaining <= 0) return undefined;
    const timer = window.setTimeout(() => setResendRemaining((remaining) => remaining - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [resendRemaining]);

  useEffect(() => {
    const username = form.username.trim();
    if (username.length < 3) {
      setUsernameState("idle");
      return undefined;
    }
    setUsernameState("checking");
    const timer = window.setTimeout(async () => {
      try {
        const response = await authApi.checkUsername(username);
        setUsernameState(response.data.available ? "available" : "taken");
      } catch {
        setUsernameState("error");
      }
    }, 350);
    return () => window.clearTimeout(timer);
  }, [form.username]);

  const requestOtp = async () => {
    await authApi.checkIdentity({ identifier, action: "signup" });
    await authApi.sendOtp({ identifier, purpose: "signup" });
    setResendRemaining(60);
    setStep(2);
  };

  const handleIdentityCheck = async (event) => {
    event.preventDefault();
    setError("");
    if (form.password.length < 12) {
      setError("Choose a password with at least 12 characters.");
      return;
    }
    if (new TextEncoder().encode(form.password).length > 72) {
      setError("Password must be no longer than 72 bytes.");
      return;
    }
    setSubmitting(true);
    try {
      await requestOtp();
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifyOtp = async (event) => {
    event.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      const response = await authApi.verifyOtp({ identifier, otp, purpose: "signup" });
      setVerificationId(response.data.verification_id);
      setOtp("");
      setStep(3);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleDetails = (event) => {
    event.preventDefault();
    if (usernameState !== "available") {
      setError(usernameState === "taken" ? "That username is already taken." : "Wait for the username availability check to finish.");
      return;
    }
    const birthday = new Date(`${form.birth_date}T00:00:00`);
    const today = new Date();
    let age = today.getFullYear() - birthday.getFullYear();
    const monthDifference = today.getMonth() - birthday.getMonth();
    if (monthDifference < 0 || (monthDifference === 0 && today.getDate() < birthday.getDate())) age--;
    if (!form.birth_date || Number.isNaN(birthday.getTime()) || age < 13 || birthday > today) {
      setError("You must be at least 13 years old to join Neurality.");
      return;
    }
    setError("");
    setStep(4);
  };

  const createAccount = async (skipProfile = false) => {
    setSubmitting(true);
    setError("");
    try {
      const payload = new FormData();
      payload.append("username", form.username);
      payload.append("full_name", form.full_name);
      payload.append("birth_date", form.birth_date);
      payload.append("email", identifier.includes("@") ? identifier : `${identifier}@temp.neurality.dev`);
      if (!identifier.includes("@")) payload.append("phone_number", identifier);
      payload.append("password", form.password);
      payload.append("bio", skipProfile ? "" : form.bio);
      payload.append("verification_id", verificationId);
      if (profilePic && !skipProfile) payload.append("profile_pic", profilePic);

      await signup(payload);
      sessionStorage.removeItem(STORAGE_KEY);
      navigate("/", { replace: true });
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleFinalSignup = async (event) => {
    event.preventDefault();
    await createAccount(false);
  };

  const back = (target) => {
    setError("");
    setStep(target);
  };

  return (
    <AuthShell
      eyebrow="Get started"
      title="Create your account"
      description=""
      footerText={step === 1 ? "Already have an account?" : ""}
      footerLink={step === 1 ? "/login" : ""}
      footerLabel={step === 1 ? "Log in" : ""}
    >
      <div className="mb-6 flex items-center gap-2" aria-label={`Signup step ${step} of 4`}>
        {[1, 2, 3, 4].map((item) => (
          <span key={item} className="h-1.5 flex-1 rounded-full" style={{ background: item <= step ? "var(--accent)" : "var(--border)" }} />
        ))}
        <span className="sr-only">Step {step} of 4</span>
      </div>

      {step === 1 && (
        <section className="animate-slide-up">
          <h1 className="text-2xl font-bold" style={{ color: "var(--text-primary)" }}>Create your account</h1>
          <p className="mt-1.5 text-sm" style={{ color: "var(--text-muted)" }}>Start with your email or phone and a password.</p>
          <form onSubmit={handleIdentityCheck} className="mt-6 space-y-4">
            <div>
              <label htmlFor="signup-identity" className="mb-1.5 block text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--text-muted)" }}>Email or phone</label>
              <input id="signup-identity" value={identifier} onChange={(event) => setIdentifier(event.target.value)} className="field" placeholder="you@example.com or +1234567890" autoComplete="email" required autoFocus />
            </div>
            <div>
              <label htmlFor="signup-password" className="mb-1.5 block text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--text-muted)" }}>Password</label>
              <div className="relative">
                <input id="signup-password" value={form.password} onChange={(event) => setForm((current) => ({ ...current, password: event.target.value }))} className="field pr-12" type={showPassword ? "text" : "password"} minLength={12} maxLength={72} autoComplete="new-password" placeholder="At least 12 characters" required />
                <button type="button" aria-label={showPassword ? "Hide password" : "Show password"} onClick={() => setShowPassword((visible) => !visible)} className="absolute right-3 top-1/2 -translate-y-1/2" style={{ color: "var(--text-muted)" }}>{showPassword ? <EyeOff size={18} /> : <Eye size={18} />}</button>
              </div>
              <p className="mt-1 text-xs" aria-live="polite" style={{ color: form.password.length >= 12 ? "#22c55e" : "var(--text-muted)" }}>{form.password.length >= 12 ? "Password length looks good." : "Use at least 12 characters."}</p>
            </div>
            {error && <div role="alert" className="rounded-xl px-4 py-3 text-sm" style={{ background: "rgba(239,68,68,0.1)", color: "#f87171" }}>{error}</div>}
            <button type="submit" disabled={submitting} className="btn-primary w-full">{submitting ? "Sending code…" : "Sign up"}<ArrowRight size={16} /></button>
            <p className="text-center text-xs" style={{ color: "var(--text-muted)" }}>By signing up, you agree to our Terms and Privacy Policy.</p>
          </form>
        </section>
      )}

      {step === 2 && (
        <section className="animate-slide-up">
          <button type="button" onClick={() => back(1)} className="mb-4 inline-flex items-center gap-1 text-sm font-medium" style={{ color: "var(--text-muted)" }}><ArrowLeft size={16} /> Back</button>
          <h1 className="text-2xl font-bold" style={{ color: "var(--text-primary)" }}>Verify your contact</h1>
          <p className="mt-1.5 text-sm" style={{ color: "var(--text-muted)" }}>We sent a six-digit code to {identifier}.</p>
          <form onSubmit={handleVerifyOtp} className="mt-6 space-y-4">
            <label htmlFor="signup-otp" className="mb-1.5 block text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--text-muted)" }}>Verification code</label>
            <input id="signup-otp" value={otp} onChange={(event) => setOtp(event.target.value.replace(/\D/g, "").slice(0, 6))} className="field text-center text-2xl tracking-widest" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" placeholder="••••••" required autoFocus />
            {error && <div role="alert" className="rounded-xl px-4 py-3 text-sm" style={{ background: "rgba(239,68,68,0.1)", color: "#f87171" }}>{error}</div>}
            <button type="submit" disabled={submitting || otp.length !== 6} className="btn-primary w-full">{submitting ? "Verifying…" : "Verify code"}<CheckCircle2 size={16} /></button>
          </form>
          <button type="button" disabled={submitting || resendRemaining > 0} onClick={async () => { setError(""); try { await authApi.sendOtp({ identifier, purpose: "signup" }); setResendRemaining(60); } catch (err) { setError(getErrorMessage(err)); } }} className="mt-4 w-full text-sm disabled:opacity-50" style={{ color: "var(--text-muted)" }}>{resendRemaining > 0 ? `Resend in ${resendRemaining}s` : "Resend code"}</button>
        </section>
      )}

      {step === 3 && (
        <section className="animate-slide-up">
          <button type="button" onClick={() => back(2)} className="mb-4 inline-flex items-center gap-1 text-sm font-medium" style={{ color: "var(--text-muted)" }}><ArrowLeft size={16} /> Back</button>
          <h1 className="text-2xl font-bold" style={{ color: "var(--text-primary)" }}>Name and username</h1>
          <p className="mt-1.5 text-sm" style={{ color: "var(--text-muted)" }}>Pick a username people can find you by.</p>
          <form onSubmit={handleDetails} className="mt-6 space-y-4">
            <div><label htmlFor="signup-name" className="mb-1.5 block text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--text-muted)" }}>Full name</label><input id="signup-name" value={form.full_name} onChange={(event) => setForm((current) => ({ ...current, full_name: event.target.value }))} className="field" maxLength={120} autoComplete="name" required autoFocus /></div>
            <div>
              <label htmlFor="signup-username" className="mb-1.5 block text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--text-muted)" }}>Username</label>
              <input id="signup-username" value={form.username} onChange={(event) => setForm((current) => ({ ...current, username: event.target.value }))} className="field" placeholder="yourname" minLength={3} maxLength={30} autoComplete="username" required />
              <p aria-live="polite" className="mt-1 text-xs" style={{ color: usernameState === "available" ? "#22c55e" : usernameState === "taken" ? "#ef4444" : "var(--text-muted)" }}>{({ checking: "Checking availability…", available: "Username is available.", taken: "Username is already taken.", error: "Could not check availability." })[usernameState] || "3–30 letters, numbers, dots, or underscores."}</p>
            </div>
            <div><label htmlFor="signup-birthday" className="mb-1.5 block text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--text-muted)" }}>Birthday</label><input id="signup-birthday" value={form.birth_date} onChange={(event) => setForm((current) => ({ ...current, birth_date: event.target.value }))} className="field" type="date" max={new Date().toISOString().slice(0, 10)} required /><p className="mt-1 text-xs" style={{ color: "var(--text-muted)" }}>You must be 13 or older. Your birthday is checked and not stored.</p></div>
            {error && <div role="alert" className="rounded-xl px-4 py-3 text-sm" style={{ background: "rgba(239,68,68,0.1)", color: "#f87171" }}>{error}</div>}
            <button type="submit" className="btn-primary w-full">Continue<ArrowRight size={16} /></button>
          </form>
        </section>
      )}

      {step === 4 && (
        <section className="animate-slide-up">
          <button type="button" onClick={() => back(3)} className="mb-4 inline-flex items-center gap-1 text-sm font-medium" style={{ color: "var(--text-muted)" }}><ArrowLeft size={16} /> Back</button>
          <h1 className="text-2xl font-bold" style={{ color: "var(--text-primary)" }}>Make it yours</h1>
          <p className="mt-1.5 text-sm" style={{ color: "var(--text-muted)" }}>Add a photo and bio, or skip and edit them later.</p>
          <form onSubmit={handleFinalSignup} className="mt-6 space-y-4">
            {!form.password && <div><label htmlFor="signup-resume-password" className="mb-1.5 block text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--text-muted)" }}>Re-enter your password</label><input id="signup-resume-password" value={form.password} onChange={(event) => setForm((current) => ({ ...current, password: event.target.value }))} className="field" type="password" minLength={12} maxLength={72} autoComplete="new-password" required /></div>}
            <div><label htmlFor="signup-bio" className="mb-1.5 block text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--text-muted)" }}>Bio ({form.bio.length}/255)</label><textarea id="signup-bio" value={form.bio} onChange={(event) => setForm((current) => ({ ...current, bio: event.target.value }))} className="field min-h-[80px] resize-none" placeholder="Tell people about yourself" maxLength={255} /></div>
            <label className="flex cursor-pointer items-center justify-between rounded-xl px-4 py-3.5" style={{ background: "var(--surface)", border: "1px dashed var(--border-strong)" }}>
              <div><p className="text-sm font-medium" style={{ color: "var(--text-primary)" }}>Profile photo</p><p className="text-xs" style={{ color: "var(--text-muted)" }}>{profilePic ? profilePic.name : "Optional"}</p></div>
              <span className="btn-secondary px-3 py-2 text-xs"><ImagePlus size={14} />Select</span>
              <input type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={(event) => setProfilePic(event.target.files?.[0] || null)} />
            </label>
            {error && <div role="alert" className="rounded-xl px-4 py-3 text-sm" style={{ background: "rgba(239,68,68,0.1)", color: "#f87171" }}>{error}</div>}
            <button type="submit" disabled={submitting || !verificationId} className="btn-primary w-full">{submitting ? "Creating…" : "Create account"}<ArrowRight size={16} /></button>
            <button type="button" disabled={submitting} onClick={() => createAccount(true)} className="w-full py-2 text-sm" style={{ color: "var(--text-muted)" }}>Skip photo and bio</button>
          </form>
        </section>
      )}
    </AuthShell>
  );
}
