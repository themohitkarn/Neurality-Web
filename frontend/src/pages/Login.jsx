import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, LoaderCircle } from "lucide-react";
import { Link, useLocation, useNavigate } from "react-router-dom";

import AuthShell from "../components/AuthShell";
import OtpCodeInput from "../components/OtpCodeInput";
import TurnstileWidget from "../components/TurnstileWidget";
import { useAuth } from "../context/AuthContext";
import { googleAuthConfigured, signInWithGoogle } from "../services/googleAuth";

const HAS_TURNSTILE = Boolean(import.meta.env.VITE_TURNSTILE_SITE_KEY);

function friendlyAuthError(error, fallback) {
  const status = error?.response?.status;
  if (status === 401) return "That email, username, or password doesn’t look right.";
  if (status === 404) return "No account is connected to that Google email yet. You can create one in a moment.";
  if (status === 400 || status === 403) return "Please check the form and security check, then try again.";
  if (status === 429) return "We’ve had a few requests. Give it a minute and try again.";
  if (status === 503 || status >= 500) return "We’re having a little trouble right now. Please try again shortly.";
  return fallback;
}

export default function Login() {
  document.title = "Log in | Neurality";
  const { login, verifyLogin, googleLogin } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [step, setStep] = useState(1);
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [otp, setOtp] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [captchaToken, setCaptchaToken] = useState("");
  const [captchaVersion, setCaptchaVersion] = useState(0);
  const autoSubmittedOtp = useRef("");
  const destination = location.state?.from?.pathname || "/home";

  const handleSubmit = async (event) => {
    event.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      const result = await login({ identifier: identifier.trim(), password, captcha_token: captchaToken });
      setCaptchaToken("");
      if (result?.requires_verification) {
        if (result.identifier) setIdentifier(result.identifier);
        setStep(2);
      } else navigate(destination, { replace: true });
    } catch (error) {
      setError(friendlyAuthError(error, "We couldn’t sign you in. Check your details and try again."));
    } finally {
      setCaptchaVersion((version) => version + 1);
      setSubmitting(false);
    }
  };

  const submitOtp = useCallback(async () => {
    if (otp.length !== 6 || submitting || (HAS_TURNSTILE && !captchaToken)) return;
    setSubmitting(true);
    setError("");
    try {
      await verifyLogin({ identifier, otp, captcha_token: captchaToken });
      navigate(destination, { replace: true });
    } catch (error) {
      autoSubmittedOtp.current = otp;
      setError(friendlyAuthError(error, "That code didn’t match. Check it and try again."));
      setCaptchaToken("");
      setCaptchaVersion((version) => version + 1);
    } finally {
      setSubmitting(false);
    }
  }, [otp, submitting, captchaToken, identifier, verifyLogin, navigate, destination]);

  useEffect(() => {
    if (step !== 2 || otp.length !== 6 || (HAS_TURNSTILE && !captchaToken) || submitting || autoSubmittedOtp.current === otp) return;
    autoSubmittedOtp.current = otp;
    const timer = window.setTimeout(() => submitOtp(), 220);
    return () => window.clearTimeout(timer);
  }, [step, otp, captchaToken, submitting, submitOtp]);

  const handleGoogleLogin = async () => {
    setSubmitting(true);
    setError("");
    try {
      const id_token = await signInWithGoogle();
      await googleLogin({ id_token, captcha_token: captchaToken });
      navigate(destination, { replace: true });
    } catch (error) {
      setError(friendlyAuthError(error, "Google sign-in didn’t work just now. Please try again."));
    } finally {
      setCaptchaToken("");
      setCaptchaVersion((version) => version + 1);
      setSubmitting(false);
    }
  };

  const captchaRequired = HAS_TURNSTILE && !captchaToken;
  return (
    <AuthShell
      eyebrow={step === 1 ? "Good to see you again" : "One last check"}
      title="Welcome back"
      description="Pick up right where you left off."
      footerText={step === 1 ? "New to Neurality?" : ""}
      footerLink={step === 1 ? "/signup" : ""}
      footerLabel={step === 1 ? "Create an account" : ""}
    >
      {step === 1 ? <section key="login-form" className="auth-step">
        <form onSubmit={handleSubmit} className="auth-form">
          <FloatingLoginField id="login-identifier" label="Email or username" value={identifier} onChange={(event) => setIdentifier(event.target.value)} autoComplete="username" autoFocus />
          <FloatingLoginField id="login-password" label="Password" type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" />
          <div className="auth-captcha"><TurnstileWidget key={`login-captcha-${captchaVersion}`} onToken={setCaptchaToken} /></div>
          {error && <p className="auth-error" role="alert" aria-live="polite"><span>!</span>{error}</p>}
          <button type="submit" className="auth-primary" disabled={submitting || captchaRequired}>{submitting ? <><LoaderCircle className="animate-spin" size={18} /> Signing you in…</> : <>Log in <ArrowRight size={17} /></>}</button>
        </form>
        <Link to="/forgot-password" className="auth-forgot-link">Forgot your password?</Link>
        {googleAuthConfigured && <><div className="auth-divider"><span>or</span></div><button type="button" className="auth-google" onClick={handleGoogleLogin} disabled={submitting || captchaRequired}><GoogleMark />Continue with Google</button></>}
      </section> : <section key="login-otp" className="auth-step">
        <button type="button" className="auth-back" onClick={() => { setStep(1); setError(""); setOtp(""); }}><ArrowLeft size={17} /> Back</button>
        <header className="auth-step-title"><h2>Check your inbox</h2><p>We sent a six-digit sign-in code to <strong className="auth-recipient">{identifier}</strong>.</p></header>
        <form onSubmit={(event) => { event.preventDefault(); autoSubmittedOtp.current = ""; submitOtp(); }} className="auth-form">
          <OtpCodeInput value={otp} onChange={(value) => { setOtp(value); autoSubmittedOtp.current = ""; setError(""); }} onComplete={setOtp} />
          <div className="auth-captcha"><TurnstileWidget key={`login-otp-captcha-${captchaVersion}`} onToken={setCaptchaToken} /></div>
          {error && <p className="auth-error" role="alert" aria-live="polite"><span>!</span>{error}</p>}
          <button type="submit" className="auth-primary" disabled={submitting || otp.length !== 6 || captchaRequired}>{submitting ? <><LoaderCircle className="animate-spin" size={18} /> Checking…</> : <>Verify and continue <ArrowRight size={17} /></>}</button>
        </form>
      </section>}
    </AuthShell>
  );
}

function FloatingLoginField({ id, label, type = "text", value, onChange, autoComplete, autoFocus }) {
  return <div className="auth-field-wrap"><input id={id} className="auth-field" type={type} value={value} onChange={onChange} placeholder=" " autoComplete={autoComplete} autoFocus={autoFocus} aria-label={label} required /><label htmlFor={id}>{label}</label></div>;
}

function GoogleMark() {
  return <svg aria-hidden="true" width="19" height="19" viewBox="0 0 48 48"><path fill="#4285F4" d="M43.6 24.5c0-1.4-.1-2.8-.4-4.1H24v7.8h11a9.4 9.4 0 0 1-4.1 6.2v5.1h6.7c3.9-3.6 6-8.8 6-15Z"/><path fill="#34A853" d="M24 44c5.5 0 10.1-1.8 13.5-4.9l-6.7-5.1c-1.8 1.2-4.1 2-6.8 2-5.2 0-9.5-3.5-11.1-8.1H6v5.3A20 20 0 0 0 24 44Z"/><path fill="#FBBC05" d="M12.9 27.9a12 12 0 0 1 0-7.8v-5.3H6a20 20 0 0 0 0 18.4l6.9-5.3Z"/><path fill="#EA4335" d="M24 12c3 0 5.7 1 7.8 3l5.9-5.9A19.7 19.7 0 0 0 24 4 20 20 0 0 0 6 14.8l6.9 5.3C14.5 15.5 18.8 12 24 12Z"/></svg>;
}
