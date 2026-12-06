import { useState } from "react";
import { ArrowLeft, ArrowRight, CheckCircle2, LoaderCircle } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";

import AuthShell from "../components/AuthShell";
import OtpCodeInput from "../components/OtpCodeInput";
import TurnstileWidget from "../components/TurnstileWidget";
import { authApi } from "../services/api";

const HAS_TURNSTILE = Boolean(import.meta.env.VITE_TURNSTILE_SITE_KEY);

function errorText(error, fallback) {
  const status = error?.response?.status;
  if (status === 429) return "We’ve had a few requests. Give it a minute and try again.";
  if (status === 503 || status >= 500) return "We’re having a little trouble right now. Please try again shortly.";
  return fallback;
}

export default function ForgotPassword() {
  document.title = "Reset your password | Neurality";
  const navigate = useNavigate();
  const [step, setStep] = useState(1);
  const [identifier, setIdentifier] = useState("");
  const [otp, setOtp] = useState("");
  const [resetToken, setResetToken] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [captchaToken, setCaptchaToken] = useState("");
  const [captchaVersion, setCaptchaVersion] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [complete, setComplete] = useState(false);

  const sendCode = async (event) => {
    event.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      await authApi.sendOtp({ identifier: identifier.trim(), purpose: "password_reset", captcha_token: captchaToken });
      setCaptchaToken("");
      setCaptchaVersion((version) => version + 1);
      setStep(2);
    } catch (error) {
      setError(errorText(error, "We couldn’t send a code. Check your details and try again."));
    } finally { setSubmitting(false); }
  };

  const verifyCode = async (event) => {
    event.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      const response = await authApi.verifyOtp({ identifier: identifier.trim(), otp, purpose: "password_reset", captcha_token: captchaToken });
      if (!response.data.reset_token) {
        setError("We couldn’t find an account for those details. Try another email or username.");
        return;
      }
      setResetToken(response.data.reset_token);
      setCaptchaToken("");
      setCaptchaVersion((version) => version + 1);
      setStep(3);
    } catch (error) {
      setError(errorText(error, "That code didn’t match. Check it and try again."));
      setCaptchaToken("");
      setCaptchaVersion((version) => version + 1);
    } finally { setSubmitting(false); }
  };

  const savePassword = async (event) => {
    event.preventDefault();
    if (password.length < 12) { setError("Use at least 12 characters for your new password."); return; }
    if (password !== confirmation) { setError("Those passwords don’t match yet."); return; }
    setSubmitting(true);
    setError("");
    try {
      await authApi.resetPassword({ reset_token: resetToken, new_password: password });
      setComplete(true);
    } catch (error) {
      setError(errorText(error, "We couldn’t save that password. Please try again."));
    } finally { setSubmitting(false); }
  };

  const captchaRequired = HAS_TURNSTILE && !captchaToken;
  return (
    <AuthShell eyebrow="A fresh start" title="Reset your password" description="We’ll help you get back into your account." footerText={!complete ? "Remembered it?" : "Ready to sign in?"} footerLink="/login" footerLabel="Log in">
      {complete ? <section className="auth-step auth-welcome">
        <div className="welcome-mark"><CheckCircle2 size={27} /></div>
        <h2>Your password is updated.</h2>
        <p>You can sign in with your new password now.</p>
        <button className="auth-primary" type="button" onClick={() => navigate("/login", { replace: true })}>Back to login <ArrowRight size={17} /></button>
      </section> : <section key={`forgot-${step}`} className="auth-step">
        {step > 1 && <button type="button" className="auth-back" onClick={() => { setStep(step - 1); setError(""); }}><ArrowLeft size={17} /> Back</button>}
        {step === 1 && <>
          <header className="auth-step-title"><h2>Where should we find you?</h2><p>Enter the email, username, or phone on your account.</p></header>
          <form onSubmit={sendCode} className="auth-form">
            <div className="auth-field-wrap"><input id="reset-identity" className="auth-field" value={identifier} onChange={(event) => setIdentifier(event.target.value)} placeholder=" " autoComplete="username" autoFocus required /><label htmlFor="reset-identity">Email, username, or phone</label></div>
            <div className="auth-captcha"><TurnstileWidget key={`forgot-send-${captchaVersion}`} onToken={setCaptchaToken} /></div>
            {error && <p className="auth-error" role="alert"><span>!</span>{error}</p>}
            <button className="auth-primary" type="submit" disabled={submitting || captchaRequired}>{submitting ? <><LoaderCircle className="animate-spin" size={18} /> Sending a code…</> : <>Send a reset code <ArrowRight size={17} /></>}</button>
          </form>
        </>}
        {step === 2 && <>
          <header className="auth-step-title"><h2>Check your inbox</h2><p>Enter the six-digit code we sent to <strong className="auth-recipient">{identifier}</strong>.</p></header>
          <form onSubmit={verifyCode} className="auth-form">
            <OtpCodeInput value={otp} onChange={(value) => { setOtp(value); setError(""); }} onComplete={setOtp} />
            <div className="auth-captcha"><TurnstileWidget key={`forgot-verify-${captchaVersion}`} onToken={setCaptchaToken} /></div>
            {error && <p className="auth-error" role="alert"><span>!</span>{error}</p>}
            <button className="auth-primary" type="submit" disabled={submitting || otp.length !== 6 || captchaRequired}>{submitting ? <><LoaderCircle className="animate-spin" size={18} /> Checking…</> : <>Verify code <ArrowRight size={17} /></>}</button>
          </form>
        </>}
        {step === 3 && <>
          <header className="auth-step-title"><h2>Choose a new password</h2><p>Make it at least 12 characters so your account stays safe.</p></header>
          <form onSubmit={savePassword} className="auth-form">
            <FloatingPassword id="reset-password" label="New password" value={password} onChange={setPassword} />
            <FloatingPassword id="reset-confirm" label="Confirm new password" value={confirmation} onChange={setConfirmation} />
            {error && <p className="auth-error" role="alert"><span>!</span>{error}</p>}
            <button className="auth-primary" type="submit" disabled={submitting}>{submitting ? <><LoaderCircle className="animate-spin" size={18} /> Saving…</> : <>Save password <ArrowRight size={17} /></>}</button>
          </form>
        </>}
      </section>}
    </AuthShell>
  );
}

function FloatingPassword({ id, label, value, onChange }) {
  return <div className="auth-field-wrap"><input id={id} className="auth-field" type="password" value={value} onChange={(event) => onChange(event.target.value)} placeholder=" " minLength={12} autoComplete="new-password" required /><label htmlFor={id}>{label}</label></div>;
}
