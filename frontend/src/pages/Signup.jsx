import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check, CheckCircle2, Eye, EyeOff, ImagePlus, LoaderCircle, Sparkles, Upload, X } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";

import AuthShell from "../components/AuthShell";
import OtpCodeInput from "../components/OtpCodeInput";
import TurnstileWidget from "../components/TurnstileWidget";
import { useAuth } from "../context/AuthContext";
import { authApi, userApi } from "../services/api";
import { googleAuthConfigured, signInWithGoogle } from "../services/googleAuth";

const STORAGE_KEY = "neurality_signup_progress";
const WELCOME_KEY = "neurality_signup_welcome";
const HAS_TURNSTILE = Boolean(import.meta.env.VITE_TURNSTILE_SITE_KEY);
const INTEREST_CHOICES = [
  ["art", "🎨", "Art"], ["books", "📚", "Books"], ["design", "🪴", "Design"],
  ["food", "🍜", "Food"], ["gaming", "🎮", "Gaming"], ["music", "🎧", "Music"],
  ["nature", "🌿", "Nature"], ["photography", "📷", "Photography"],
  ["sports", "🏃", "Sports"], ["technology", "🧩", "Technology"],
  ["travel", "🧳", "Travel"], ["wellness", "☀️", "Wellness"],
];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const EMPTY_FORM = { full_name: "", username: "", birth_date: "", bio: "", password: "" };

function readProgress() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || "{}");
    return {
      ...saved,
      step: saved.googleMode ? 1 : Math.min(Math.max(Number(saved.step) || 1, 1), 8),
      googleMode: false,
      form: { ...EMPTY_FORM, ...saved.form, password: "" },
      selectedSuggestions: Array.isArray(saved.selectedSuggestions) ? saved.selectedSuggestions : [],
      interests: Array.isArray(saved.interests) ? saved.interests : [],
    };
  } catch {
    return { step: 1, form: EMPTY_FORM, interests: [], selectedSuggestions: [] };
  }
}

function hasWelcomeFlag() {
  try { return sessionStorage.getItem(WELCOME_KEY) === "1"; } catch { return false; }
}

function ageFromDate(dateString) {
  if (!dateString) return -1;
  const birthday = new Date(`${dateString}T00:00:00`);
  if (Number.isNaN(birthday.getTime())) return -1;
  const now = new Date();
  let age = now.getFullYear() - birthday.getFullYear();
  if (now.getMonth() < birthday.getMonth() || (now.getMonth() === birthday.getMonth() && now.getDate() < birthday.getDate())) age -= 1;
  return birthday > now ? -1 : age;
}

function friendlyError(error, fallback) {
  const status = error?.response?.status;
  if (status === 409) return "That email or username is already in use. Try another one.";
  if (status === 429) return "We’ve had a few requests. Give it a minute and try again.";
  if (status === 503) return "We’re having a little trouble right now. Please try again shortly.";
  if (status >= 500) return "Something went wrong on our side. Please try again.";
  return fallback;
}

function FloatingField({ id, label, value, onChange, type = "text", autoComplete, inputMode, maxLength, autoFocus, trailing }) {
  return (
    <div className="auth-field-wrap">
      <input
        id={id}
        className="auth-field"
        type={type}
        value={value}
        onChange={onChange}
        placeholder=" "
        autoComplete={autoComplete}
        inputMode={inputMode}
        maxLength={maxLength}
        autoFocus={autoFocus}
        aria-label={label}
      />
      <label htmlFor={id}>{label}</label>
      {trailing}
    </div>
  );
}

function ProgressBar({ step, steps = 8 }) {
  return (
    <div className="auth-progress" aria-label={`Step ${Math.min(step, steps)} of ${steps}`}>
      {Array.from({ length: steps }, (_, index) => (
        <span key={index} className={index + 1 <= step ? "is-complete" : ""} />
      ))}
      <span className="sr-only">Step {Math.min(step, steps)} of {steps}</span>
    </div>
  );
}

function StepTitle({ title, subtitle }) {
  return <header className="auth-step-title"><h2>{title}</h2><p>{subtitle}</p></header>;
}

function StepBack({ onClick }) {
  return <button type="button" className="auth-back" onClick={onClick}><ArrowLeft size={17} /> Back</button>;
}

function BirthdayPicker({ value, onChange }) {
  const [parts, setParts] = useState(() => {
    const [year = "", month = "", day = ""] = value ? value.split("-") : [];
    return { day, month, year };
  });
  const { year, month, day } = parts;
  const maxYear = new Date().getFullYear() - 18;
  const update = (key, nextValue) => {
    const next = { ...parts, [key]: nextValue };
    setParts(next);
    if (next.day && next.month && next.year) onChange(`${next.year}-${String(next.month).padStart(2, "0")}-${String(next.day).padStart(2, "0")}`);
    else onChange("");
  };
  const days = new Date(Number(year) || 2000, Number(month) || 1, 0).getDate();
  return (
    <div className="birthday-grid">
      <label><span>Day</span><select value={day ? String(Number(day)) : ""} onChange={(event) => update("day", event.target.value)}><option value="">DD</option>{Array.from({ length: days }, (_, index) => <option key={index + 1} value={index + 1}>{index + 1}</option>)}</select></label>
      <label><span>Month</span><select value={month ? String(Number(month)) : ""} onChange={(event) => update("month", event.target.value)}><option value="">Month</option>{MONTHS.map((name, index) => <option key={name} value={index + 1}>{name}</option>)}</select></label>
      <label><span>Year</span><select value={year || ""} onChange={(event) => update("year", event.target.value)}><option value="">YYYY</option>{Array.from({ length: 83 }, (_, index) => maxYear - index).map((item) => <option key={item} value={item}>{item}</option>)}</select></label>
    </div>
  );
}

function usernameSuggestions(value) {
  const base = value.toLowerCase().replace(/[^a-z0-9._]/g, "").slice(0, 23) || "you";
  const year = new Date().getFullYear().toString().slice(-2);
  return [...new Set([`${base}_`, `${base}.${year}`, `hey${base}`, `its${base}`])].slice(0, 4);
}

function trackSignupEvent(name, detail = {}) {
  const event = new CustomEvent(`neurality:signup:${name}`, { detail });
  window.dispatchEvent(event);
  window.analytics?.track?.(`signup_${name}`, detail);
}

export default function Signup() {
  document.title = "Create your account | Neurality";
  const { signup, googleSignup } = useAuth();
  const navigate = useNavigate();
  const [progress] = useState(readProgress);
  const [step, setStep] = useState(() => hasWelcomeFlag() ? 9 : progress.step || 1);
  const [identifier, setIdentifier] = useState(progress.identifier || "");
  const [form, setForm] = useState(progress.form || EMPTY_FORM);
  const [interests, setInterests] = useState(progress.interests || []);
  const [selectedSuggestions, setSelectedSuggestions] = useState(progress.selectedSuggestions || []);
  const [suggestedUsers, setSuggestedUsers] = useState([]);
  const [suggestionsLoading, setSuggestionsLoading] = useState(false);
  const [otp, setOtp] = useState("");
  const [verificationId, setVerificationId] = useState(progress.verificationId || "");
  const [usernameState, setUsernameState] = useState("idle");
  const [profilePic, setProfilePic] = useState(null);
  const [avatarUrl, setAvatarUrl] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [resendRemaining, setResendRemaining] = useState(0);
  const [captchaToken, setCaptchaToken] = useState("");
  const [captchaVersion, setCaptchaVersion] = useState(0);
  const [googleMode, setGoogleMode] = useState(false);
  const [googleToken, setGoogleToken] = useState("");
  const [passwordNeeded, setPasswordNeeded] = useState(false);
  const [welcomeName, setWelcomeName] = useState(form.full_name || "friend");
  const autoSubmittedOtp = useRef("");
  const currentStep = useRef(step);
  currentStep.current = step;

  useEffect(() => {
    if (step === 9) return;
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify({
        step: googleMode ? 1 : step,
        identifier,
        verificationId,
        googleMode: false,
        form: { full_name: form.full_name, username: form.username, birth_date: form.birth_date, bio: form.bio },
        interests,
        selectedSuggestions,
      }));
    } catch { /* Progress saving is best effort. */ }
  }, [identifier, step, verificationId, form.full_name, form.username, form.birth_date, form.bio, interests, selectedSuggestions, googleMode]);

  useEffect(() => {
    trackSignupEvent("step_view", { step });
  }, [step]);

  useEffect(() => {
    const onPageHide = () => {
      if (currentStep.current < 9) trackSignupEvent("dropoff", { step: currentStep.current });
    };
    window.addEventListener("pagehide", onPageHide);
    return () => window.removeEventListener("pagehide", onPageHide);
  }, []);

  useEffect(() => {
    if (step !== 8 || suggestedUsers.length || suggestionsLoading) return;
    setSuggestionsLoading(true);
    userApi.onboardingSuggestions()
      .then(({ data }) => setSuggestedUsers(data.users || []))
      .catch(() => setSuggestedUsers([]))
      .finally(() => setSuggestionsLoading(false));
  }, [step, suggestedUsers.length, suggestionsLoading]);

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
    let active = true;
    const timer = window.setTimeout(async () => {
      try {
        const response = await authApi.checkUsername(username);
        if (active) setUsernameState(response.data.available ? "available" : "taken");
      } catch {
        if (active) setUsernameState("error");
      }
    }, 350);
    return () => { active = false; window.clearTimeout(timer); };
  }, [form.username]);

  useEffect(() => {
    if (!profilePic) { setAvatarUrl(""); return undefined; }
    const url = URL.createObjectURL(profilePic);
    setAvatarUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [profilePic]);

  const updateForm = (key, value) => setForm((current) => ({ ...current, [key]: value }));
  const setStepWithReset = (nextStep) => { setError(""); setStep(nextStep); };
  const back = () => setStepWithReset(step === 5 ? 3 : Math.max(1, step - 1));

  const passwordStrength = useMemo(() => {
    if (!form.password) return 0;
    return [form.password.length >= 12, /[A-Z]/.test(form.password), /\d/.test(form.password), /[^A-Za-z0-9]/.test(form.password)].filter(Boolean).length;
  }, [form.password]);
  const passwordHint = !form.password ? "Use 12 or more characters." : form.password.length < 12 ? "A few more characters will make it stronger." : !/\d/.test(form.password) ? "Add a number to make it stronger." : passwordStrength < 3 ? "Nice start. A symbol can make it stronger." : "That’s a strong password.";

  const continueFromEmail = (event) => {
    event.preventDefault();
    setError("");
    if (!identifier.trim()) { setError("Add your email or phone number to continue."); return; }
    if (identifier.includes("@") && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(identifier.trim())) { setError("That email doesn’t look quite right."); return; }
    if (!identifier.includes("@") && !/^\+[1-9]\d{7,14}$/.test(identifier.trim())) { setError("Use an email or a phone number with its country code."); return; }
    if (form.password.length < 12) { setError("Choose a password with at least 12 characters."); return; }
    if (new TextEncoder().encode(form.password).length > 72) { setError("That password is too long. Try one under 72 characters."); return; }
    setStepWithReset(2);
  };

  const startGoogleSignup = async () => {
    setSubmitting(true);
    setError("");
    try {
      setGoogleToken(await signInWithGoogle());
      setGoogleMode(true);
      setStepWithReset(2);
    } catch {
      setError("Google sign-in didn’t work just now. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  const continueFromName = (event) => {
    event.preventDefault();
    if (form.full_name.trim().length < 1) { setError("What should we call you?"); return; }
    if (usernameState !== "available") {
      setError(usernameState === "taken" ? "That username is already taken. Try one of these." : usernameState === "error" ? "We couldn’t check that username. Please try again." : "Wait for us to check your username.");
      return;
    }
    setError("");
    setStepWithReset(3);
  };

  const requestOtp = async () => {
    setSubmitting(true);
    setError("");
    try {
      await authApi.checkIdentity({ identifier: identifier.trim(), action: "signup" });
      await authApi.sendOtp({ identifier: identifier.trim(), purpose: "signup", captcha_token: captchaToken });
      setCaptchaToken("");
      setCaptchaVersion((version) => version + 1);
      setResendRemaining(60);
      setStepWithReset(4);
    } catch (error) {
      setError(friendlyError(error, error?.response?.status === 400 ? "Check the email or phone number and try again." : "We couldn’t send your code. Please try again."));
    } finally {
      setSubmitting(false);
    }
  };

  const continueFromBirthday = async (event) => {
    event.preventDefault();
    const age = ageFromDate(form.birth_date);
    if (age < 0) { setError("Choose a valid birthday in the past."); return; }
    if (age < 18) { setError("You need to be 18 or older to join Neurality. You can come back when you’re old enough."); return; }
    setError("");
    if (googleMode) { setStepWithReset(5); return; }
    await requestOtp();
  };

  const verifyOtp = useCallback(async () => {
    if (otp.length !== 6 || submitting || (HAS_TURNSTILE && !captchaToken)) return;
    setSubmitting(true);
    setError("");
    try {
      const response = await authApi.verifyOtp({ identifier: identifier.trim(), otp, purpose: "signup", captcha_token: captchaToken });
      setVerificationId(response.data.verification_id);
      setOtp("");
      setCaptchaToken("");
      setCaptchaVersion((version) => version + 1);
      setStepWithReset(5);
    } catch (error) {
      autoSubmittedOtp.current = otp;
      setError(friendlyError(error, error?.response?.status === 400 ? "That code didn’t match. Check it and try again." : "We couldn’t verify that code. Please try again."));
      setCaptchaToken("");
      setCaptchaVersion((version) => version + 1);
    } finally {
      setSubmitting(false);
    }
  }, [otp, submitting, captchaToken, identifier]);

  useEffect(() => {
    if (step !== 4 || otp.length !== 6 || (HAS_TURNSTILE && !captchaToken) || submitting || autoSubmittedOtp.current === otp) return;
    autoSubmittedOtp.current = otp;
    const timer = window.setTimeout(() => verifyOtp(), 220);
    return () => window.clearTimeout(timer);
  }, [step, otp, captchaToken, submitting, verifyOtp]);

  const resendCode = async () => {
    setError("");
    setSubmitting(true);
    try {
      await authApi.sendOtp({ identifier: identifier.trim(), purpose: "signup", captcha_token: captchaToken });
      setResendRemaining(60);
      setCaptchaToken("");
      setCaptchaVersion((version) => version + 1);
    } catch (error) {
      setError(friendlyError(error, "We couldn’t send a new code. Please try again."));
      setCaptchaToken("");
      setCaptchaVersion((version) => version + 1);
    } finally {
      setSubmitting(false);
    }
  };

  const choosePhoto = (file) => {
    if (!file) return;
    if (!file.type.startsWith("image/")) { setError("Choose a JPG, PNG, or WebP photo."); return; }
    if (file.size > 8 * 1024 * 1024) { setError("Choose a photo smaller than 8 MB."); return; }
    setError("");
    setProfilePic(file);
  };

  const finishSignup = async (skipSuggestions = false) => {
    if (!googleMode && !form.password) { setPasswordNeeded(true); setError("Add your password again to finish setting up your account."); return; }
    if (HAS_TURNSTILE && !captchaToken) { setError("Please complete the quick security check first."); return; }
    setSubmitting(true);
    setError("");
    try {
      if (googleMode) {
        await googleSignup({
          id_token: googleToken,
          username: form.username,
          birth_date: form.birth_date,
          captcha_token: captchaToken,
          interests,
          suggested_user_ids: skipSuggestions ? [] : selectedSuggestions,
        });
      } else {
        const payload = new FormData();
        payload.append("username", form.username.trim());
        payload.append("full_name", form.full_name.trim());
        payload.append("birth_date", form.birth_date);
        payload.append("email", identifier.includes("@") ? identifier.trim() : `${identifier.trim()}@temp.neurality.dev`);
        if (!identifier.includes("@")) payload.append("phone_number", identifier.trim());
        payload.append("password", form.password);
        payload.append("bio", form.bio);
        payload.append("verification_id", verificationId);
        payload.append("captcha_token", captchaToken);
        payload.append("interests", JSON.stringify(interests));
        payload.append("suggested_user_ids", JSON.stringify(skipSuggestions ? [] : selectedSuggestions));
        if (profilePic) payload.append("profile_pic", profilePic);
        await signup(payload);
      }
      try { sessionStorage.removeItem(STORAGE_KEY); sessionStorage.setItem(WELCOME_KEY, "1"); } catch { /* Welcome can still be shown for this visit. */ }
      setWelcomeName(form.full_name.trim() || "friend");
      setCaptchaToken("");
      setStep(9);
    } catch (error) {
      setError(friendlyError(error, "We couldn’t finish creating your account. Please check your details and try again."));
      setCaptchaToken("");
      setCaptchaVersion((version) => version + 1);
    } finally {
      setSubmitting(false);
    }
  };

  const goToFeed = () => {
    try { sessionStorage.removeItem(WELCOME_KEY); sessionStorage.removeItem(STORAGE_KEY); } catch { /* No saved progress to clear. */ }
    trackSignupEvent("complete", { step: 9 });
    navigate("/home", { replace: true });
  };

  const toggleInterest = (key) => setInterests((current) => current.includes(key)
    ? current.filter((interest) => interest !== key)
    : current.length < 8 ? [...current, key] : current);
  const toggleSuggestion = (id) => setSelectedSuggestions((current) => current.includes(id)
    ? current.filter((selected) => selected !== id)
    : current.length < 10 ? [...current, id] : current);
  const captchaRequired = HAS_TURNSTILE && !captchaToken;
  const progressCount = googleMode ? 7 : 8;
  const displayUsername = form.username.trim() || "yourname";

  const renderError = error && <p className="auth-error" role="alert" aria-live="polite"><span aria-hidden="true">!</span>{error}</p>;
  const renderProgress = step < 9 && <ProgressBar step={googleMode ? step - 1 : step} steps={progressCount} />;

  return (
    <AuthShell
      footerText={step === 1 ? "Already part of Neurality?" : ""}
      footerLink={step === 1 ? "/login" : ""}
      footerLabel={step === 1 ? "Log in" : ""}
    >
      {renderProgress}

      {step === 1 && <section key="signup-email" className="auth-step" aria-labelledby="signup-email-title">
        <StepTitle title="Let’s get you started" subtitle="Use your email or phone to make your account." />
        <form onSubmit={continueFromEmail} className="auth-form">
          <FloatingField id="signup-identity" label="Email or phone number" value={identifier} onChange={(event) => setIdentifier(event.target.value)} autoComplete="email" inputMode="email" autoFocus />
          <div className="auth-field-wrap">
            <input id="signup-password" className="auth-field auth-field-with-action" type={showPassword ? "text" : "password"} value={form.password} onChange={(event) => updateForm("password", event.target.value)} placeholder=" " autoComplete="new-password" minLength={12} maxLength={72} aria-describedby="password-help" required />
            <label htmlFor="signup-password">Create a password</label>
            <button type="button" className="auth-field-action" onClick={() => setShowPassword((value) => !value)} aria-label={showPassword ? "Hide password" : "Show password"}>{showPassword ? <EyeOff size={19} /> : <Eye size={19} />}</button>
          </div>
          <div className="password-strength" aria-live="polite" id="password-help">
            <div className="password-strength-bars" aria-label={`Password strength ${passwordStrength} out of 4`}>{[1, 2, 3, 4].map((bar) => <span key={bar} className={bar <= passwordStrength ? "active" : ""} />)}</div>
            <p>{passwordHint}</p>
          </div>
          {renderError}
          <button className="auth-primary" type="submit">Continue <ArrowRight size={17} /></button>
        </form>
        {googleAuthConfigured && <><div className="auth-divider"><span>or</span></div><button type="button" className="auth-google" onClick={startGoogleSignup} disabled={submitting}>{submitting ? <LoaderCircle className="animate-spin" size={18} /> : <GoogleMark />}Continue with Google</button></>}
        <p className="auth-small-print">By continuing, you agree to our <Link to="/terms">Terms</Link> and <Link to="/privacy">Privacy Policy</Link>.</p>
      </section>}

      {step === 2 && <section key="signup-name" className="auth-step" aria-labelledby="signup-name-title">
        <StepBack onClick={() => { if (googleMode) { setGoogleMode(false); setGoogleToken(""); } setStepWithReset(1); }} />
        <StepTitle title="What should we call you?" subtitle="Pick a name and a username people will remember." />
        <form onSubmit={continueFromName} className="auth-form">
          <FloatingField id="signup-name" label="Your name" value={form.full_name} onChange={(event) => updateForm("full_name", event.target.value)} maxLength={120} autoComplete="name" autoFocus />
          <div>
            <FloatingField id="signup-username" label="Username" value={form.username} onChange={(event) => updateForm("username", event.target.value.replace(/\s/g, ""))} autoComplete="username" maxLength={30} trailing={<span className={`username-status ${usernameState}`} aria-label={usernameState === "available" ? "Username available" : usernameState === "taken" ? "Username taken" : usernameState === "checking" ? "Checking username" : ""}>{usernameState === "checking" ? <LoaderCircle size={18} className="animate-spin" /> : usernameState === "available" ? <CheckCircle2 size={19} /> : usernameState === "taken" ? <X size={19} /> : null}</span>} />
            <p className={`username-feedback ${usernameState}`} aria-live="polite">{({ checking: "Checking that for you…", available: "Lovely, that one’s yours.", taken: "That one’s taken. Try one of these:", error: "We couldn’t check right now." })[usernameState] || "Use 3–30 letters, numbers, dots, or underscores."}</p>
            {usernameState === "taken" && <div className="username-suggestions">{usernameSuggestions(form.username).map((suggestion) => <button type="button" key={suggestion} onClick={() => updateForm("username", suggestion)}>@{suggestion}</button>)}</div>}
          </div>
          <div className="username-preview"><span className="username-preview-avatar">{form.full_name.trim().charAt(0).toUpperCase() || "N"}</span><span><small>Your profile</small><strong>neurality.online/@{displayUsername}</strong></span><Check size={17} /></div>
          {renderError}
          <button className="auth-primary" type="submit">Continue <ArrowRight size={17} /></button>
        </form>
      </section>}

      {step === 3 && <section key="signup-birthday" className="auth-step" aria-labelledby="signup-birthday-title">
        <StepBack onClick={() => setStepWithReset(2)} />
        <StepTitle title="When’s your birthday?" subtitle="It helps us keep Neurality right for you." />
        <form onSubmit={continueFromBirthday} className="auth-form">
          <BirthdayPicker value={form.birth_date} onChange={(birth_date) => updateForm("birth_date", birth_date)} />
          <p className="auth-helper">You need to be 18 or older to join. Your birthday won’t appear on your profile.</p>
          {!googleMode && <div className="auth-captcha"><p>One quick check before we send your code</p><TurnstileWidget key={`signup-send-captcha-${captchaVersion}`} onToken={setCaptchaToken} /></div>}
          {renderError}
          <button className="auth-primary" type="submit" disabled={submitting || (!googleMode && captchaRequired)}>{submitting ? <><LoaderCircle className="animate-spin" size={18} /> Sending your code…</> : <>Continue <ArrowRight size={17} /></>}</button>
        </form>
      </section>}

      {step === 4 && <section key="signup-otp" className="auth-step" aria-labelledby="signup-otp-title">
        <StepBack onClick={() => setStepWithReset(3)} />
        <StepTitle title="Check your inbox" subtitle={<>We sent a six-digit code to <strong className="auth-recipient">{identifier}</strong>.</>} />
        <form onSubmit={(event) => { event.preventDefault(); autoSubmittedOtp.current = ""; verifyOtp(); }} className="auth-form">
          <OtpCodeInput value={otp} onChange={(value) => { setOtp(value); autoSubmittedOtp.current = ""; setError(""); }} onComplete={(value) => setOtp(value)} />
          <p className="auth-helper">It can take a minute to arrive. Check your spam folder too.</p>
          <div className="auth-captcha"><TurnstileWidget key={`signup-verify-captcha-${captchaVersion}`} onToken={setCaptchaToken} /></div>
          {renderError}
          <button className="auth-primary" type="submit" disabled={submitting || otp.length !== 6 || captchaRequired}>{submitting ? <><LoaderCircle className="animate-spin" size={18} /> Checking…</> : <>Verify code <ArrowRight size={17} /></>}</button>
        </form>
        <button className="auth-text-button" type="button" disabled={submitting || resendRemaining > 0 || captchaRequired} onClick={resendCode}>{resendRemaining > 0 ? `Send a new code in ${resendRemaining}s` : "Didn’t get a code? Send a new one"}</button>
      </section>}

      {step === 5 && <section key="signup-photo" className="auth-step" aria-labelledby="signup-photo-title">
        <StepBack onClick={() => setStepWithReset(googleMode ? 3 : 3)} />
        <StepTitle title="Add a profile photo" subtitle="A friendly face helps people recognize you." />
        <label className="photo-drop" onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); choosePhoto(event.dataTransfer.files?.[0]); }}>
          {avatarUrl ? <img className="avatar-preview" src={avatarUrl} alt="Preview of your profile photo" /> : <span className="avatar-placeholder"><ImagePlus size={30} /></span>}
          <span className="photo-drop-title">{profilePic ? "Looking good!" : "Drop a photo here"}</span>
          <span className="photo-drop-copy">or tap to choose from your phone</span>
          <span className="photo-select"><Upload size={16} /> Choose photo</span>
          <input type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" onChange={(event) => choosePhoto(event.target.files?.[0])} />
        </label>
        {profilePic && <button type="button" className="auth-text-button" onClick={() => setProfilePic(null)}>Remove photo</button>}
        {renderError}
        <button className="auth-primary mt-5" type="button" onClick={() => setStepWithReset(6)}>Continue <ArrowRight size={17} /></button>
        <button type="button" className="auth-skip" onClick={() => { setProfilePic(null); setStepWithReset(6); }}>Skip for now</button>
      </section>}

      {step === 6 && <section key="signup-bio" className="auth-step" aria-labelledby="signup-bio-title">
        <StepBack onClick={() => setStepWithReset(5)} />
        <StepTitle title="A little about you" subtitle="Add a few words so people know who they’re meeting." />
        <form onSubmit={(event) => { event.preventDefault(); setStepWithReset(7); }} className="auth-form">
          <label htmlFor="signup-bio" className="auth-label">Your bio</label>
          <textarea id="signup-bio" className="auth-textarea" value={form.bio} onChange={(event) => updateForm("bio", event.target.value)} placeholder="Usually outside, always looking for good noodles…" maxLength={255} autoFocus />
          <p className="auth-character-count">{form.bio.length}/255</p>
          <button className="auth-primary" type="submit">Continue <ArrowRight size={17} /></button>
        </form>
        <button type="button" className="auth-skip" onClick={() => { updateForm("bio", ""); setStepWithReset(7); }}>Skip for now</button>
      </section>}

      {step === 7 && <section key="signup-interests" className="auth-step" aria-labelledby="signup-interests-title">
        <StepBack onClick={() => setStepWithReset(6)} />
        <StepTitle title="What are you into?" subtitle="Pick at least three and we’ll make your feed feel like yours." />
        <fieldset className="interest-list">
          <legend className="sr-only">Choose at least three interests</legend>
          {INTEREST_CHOICES.map(([key, emoji, label]) => <button type="button" className={`interest-chip ${interests.includes(key) ? "selected" : ""}`} key={key} aria-pressed={interests.includes(key)} onClick={() => toggleInterest(key)}><span>{emoji}</span>{label}{interests.includes(key) && <Check size={15} />}</button>)}
        </fieldset>
        <p className="auth-helper" aria-live="polite">{interests.length < 3 ? `Choose ${3 - interests.length} more to continue.` : `${interests.length} picked — nice mix.`}</p>
        <button className="auth-primary" type="button" disabled={interests.length < 3} onClick={() => setStepWithReset(8)}>Continue <ArrowRight size={17} /></button>
        <button type="button" className="auth-skip" onClick={() => { setInterests([]); setStepWithReset(8); }}>Skip interests</button>
      </section>}

      {step === 8 && <section key="signup-follows" className="auth-step" aria-labelledby="signup-follows-title">
        <StepBack onClick={() => setStepWithReset(7)} />
        <StepTitle title="Find your people" subtitle="A few good follows make a great first feed. You can change this anytime." />
        {suggestionsLoading ? <div className="suggestion-list" aria-label="Loading suggested people">{[1, 2, 3].map((item) => <div className="suggestion-skeleton" key={item}><i /><span><b /><em /></span><i /></div>)}</div> : suggestedUsers.length > 0 ? <div className="suggestion-list">{suggestedUsers.slice(0, 6).map((person) => <article className={`suggestion-person ${selectedSuggestions.includes(person.id) ? "following" : ""}`} key={person.id}>
          {person.profile_pic ? <img src={person.profile_pic} alt="" className="suggestion-avatar" /> : <span className="suggestion-avatar suggestion-initial">{person.username?.charAt(0)?.toUpperCase() || "N"}</span>}
          <span className="suggestion-name"><strong>{person.full_name || person.username}</strong><small>@{person.username}</small></span>
          <button type="button" aria-pressed={selectedSuggestions.includes(person.id)} onClick={() => toggleSuggestion(person.id)}>{selectedSuggestions.includes(person.id) ? <><Check size={15} /> Following</> : "Follow"}</button>
        </article>)}</div> : <div className="suggestions-empty"><span>🌱</span><p>Your feed will grow as you meet people.</p></div>}
        {suggestedUsers.length > 0 && <button type="button" className="auth-text-button" onClick={() => setSelectedSuggestions(selectedSuggestions.length === suggestedUsers.length ? [] : suggestedUsers.slice(0, 10).map((person) => person.id))}>{selectedSuggestions.length === suggestedUsers.length ? "Unfollow all" : "Follow all"}</button>}
        {!googleMode && passwordNeeded && <div className="auth-form mt-4"><FloatingField id="signup-resume-password" label="Your password" value={form.password} onChange={(event) => updateForm("password", event.target.value)} type="password" autoComplete="new-password" autoFocus /></div>}
        {!googleMode && !verificationId && <p className="auth-helper">Please go back and verify your email before finishing.</p>}
        <div className="auth-captcha mt-4"><TurnstileWidget key={`signup-final-captcha-${captchaVersion}`} onToken={setCaptchaToken} /></div>
        {renderError}
        <button className="auth-primary" type="button" onClick={() => finishSignup(false)} disabled={submitting || (!googleMode && !verificationId) || captchaRequired}>{submitting ? <><LoaderCircle className="animate-spin" size={18} /> Getting things ready…</> : <>Finish signup <ArrowRight size={17} /></>}</button>
        <button type="button" className="auth-skip" onClick={() => finishSignup(true)}>Skip for now</button>
      </section>}

      {step === 9 && <section key="signup-welcome" className="auth-step auth-welcome" aria-labelledby="welcome-title">
        <div className="welcome-confetti" aria-hidden="true">{["✦", "·", "✿", "·", "✦", "·", "✿", "·", "✦"].map((item, index) => <span key={index}>{item}</span>)}</div>
        <div className="welcome-mark"><Sparkles size={27} /></div>
        <p className="auth-eyebrow">You made it</p>
        <h2 id="welcome-title">Welcome to Neurality,<br />{welcomeName}!</h2>
        <p>Your corner is ready. Go find something lovely.</p>
        <button className="auth-primary" type="button" onClick={goToFeed}>Go to my feed <ArrowRight size={17} /></button>
      </section>}
    </AuthShell>
  );
}

function GoogleMark() {
  return <svg aria-hidden="true" width="19" height="19" viewBox="0 0 48 48"><path fill="#4285F4" d="M43.6 24.5c0-1.4-.1-2.8-.4-4.1H24v7.8h11a9.4 9.4 0 0 1-4.1 6.2v5.1h6.7c3.9-3.6 6-8.8 6-15Z"/><path fill="#34A853" d="M24 44c5.5 0 10.1-1.8 13.5-4.9l-6.7-5.1c-1.8 1.2-4.1 2-6.8 2-5.2 0-9.5-3.5-11.1-8.1H6v5.3A20 20 0 0 0 24 44Z"/><path fill="#FBBC05" d="M12.9 27.9a12 12 0 0 1 0-7.8v-5.3H6a20 20 0 0 0 0 18.4l6.9-5.3Z"/><path fill="#EA4335" d="M24 12c3 0 5.7 1 7.8 3l5.9-5.9A19.7 19.7 0 0 0 24 4 20 20 0 0 0 6 14.8l6.9 5.3C14.5 15.5 18.8 12 24 12Z"/></svg>;
}
