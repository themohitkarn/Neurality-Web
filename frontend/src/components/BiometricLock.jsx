import { useCallback, useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import {
  AlertCircle,
  Delete,
  Fingerprint,
  KeyRound,
  Lock,
  LogOut,
  ShieldCheck,
} from "lucide-react";
import { appLockApi, getErrorMessage } from "../services/api";
import { getPasskeyAssertion, isWebAuthnSupported } from "../utils/webauthn";

export default function BiometricLock({ onUnlock, onLogout }) {
  const [status, setStatus] = useState(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [mode, setMode] = useState("pin"); // "passkey" | "pin"
  const [pin, setPin] = useState("");
  const [verifying, setVerifying] = useState(false);
  const [unlocked, setUnlocked] = useState(false);
  const [error, setError] = useState("");
  const [lockoutSeconds, setLockoutSeconds] = useState(0);

  const verifyBusyRef = useRef(false);
  const webAuthnAvailable = isWebAuthnSupported();

  const loadStatus = useCallback(async () => {
    setLoadingStatus(true);
    try {
      const { data } = await appLockApi.getStatus();
      setStatus(data);
      const canPasskey =
        Boolean(data?.passkey_count > 0) &&
        Boolean(data?.webauthn_configured) &&
        webAuthnAvailable;

      if (canPasskey && !data?.has_pin) {
        setMode("passkey");
      } else if (canPasskey) {
        setMode("passkey");
      } else {
        setMode("pin");
      }

      if (data?.is_locked_out && data?.retry_after_seconds > 0) {
        setLockoutSeconds(Number(data.retry_after_seconds));
        setError(`Too many failed attempts. Try again in ${data.retry_after_seconds}s.`);
      }
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setLoadingStatus(false);
    }
  }, [webAuthnAvailable]);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  useEffect(() => {
    if (lockoutSeconds <= 0) return undefined;
    const timer = setInterval(() => {
      setLockoutSeconds((prev) => {
        if (prev <= 1) {
          setError("");
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [lockoutSeconds]);

  const completeUnlock = useCallback(() => {
    setUnlocked(true);
    setError("");
    setTimeout(() => {
      onUnlock?.();
    }, 180);
  }, [onUnlock]);

  const handleVerifyPin = async (pinToVerify = pin) => {
    if (verifyBusyRef.current || verifying || lockoutSeconds > 0) return;
    if (!/^\d{4,8}$/.test(pinToVerify)) {
      setError("Enter your 4 to 8 digit PIN.");
      return;
    }

    verifyBusyRef.current = true;
    setVerifying(true);
    setError("");
    try {
      const { data } = await appLockApi.verifyPin(pinToVerify);
      if (data?.verified) {
        completeUnlock();
      } else {
        setError(data?.message || "Verification failed.");
      }
    } catch (err) {
      const payload = err?.response?.data;
      if (err?.response?.status === 429) {
        const retryAfter = Number(payload?.retry_after_seconds || 30);
        setLockoutSeconds(retryAfter);
        setError(payload?.message || `Locked for ${retryAfter}s.`);
      } else {
        setError(payload?.message || getErrorMessage(err));
      }
      setPin("");
    } finally {
      verifyBusyRef.current = false;
      setVerifying(false);
    }
  };

  const handlePasskeyUnlock = async () => {
    if (verifyBusyRef.current || verifying) return;
    verifyBusyRef.current = true;
    setVerifying(true);
    setError("");

    try {
      const { data: optData } = await appLockApi.getAuthenticationOptions();
      const assertion = await getPasskeyAssertion(optData.options);
      const { data: verifyData } = await appLockApi.verifyAuthentication(
        optData.challenge_id,
        assertion
      );
      if (verifyData?.verified) {
        setLockoutSeconds(0);
        completeUnlock();
      } else {
        setError("Passkey verification did not complete.");
      }
    } catch (err) {
      if (err?.name === "NotAllowedError" || err?.name === "AbortError") {
        setError("Passkey verification cancelled. Try again or switch to PIN.");
      } else {
        setError(err?.response?.data?.message || err?.message || getErrorMessage(err));
      }
    } finally {
      verifyBusyRef.current = false;
      setVerifying(false);
    }
  };

  const handleKeypadDigit = (digit) => {
    if (verifying || lockoutSeconds > 0 || pin.length >= 8) return;
    setError("");
    setPin((prev) => prev + digit);
  };

  const handleBackspace = () => {
    if (verifying || lockoutSeconds > 0) return;
    setError("");
    setPin((prev) => prev.slice(0, -1));
  };

  const hasPin = Boolean(status?.has_pin);
  const canUsePasskey =
    Boolean(status?.passkey_count > 0) &&
    Boolean(status?.webauthn_configured) &&
    webAuthnAvailable;

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      data-testid="biometric-lock-overlay"
      className="fixed inset-0 z-[1000] bg-zinc-950/90 backdrop-blur-2xl flex items-center justify-center p-4 sm:p-6 select-none"
    >
      <div className="w-full max-w-sm rounded-[32px] bg-[color:var(--bg-card,#111114)] border border-[color:var(--border,rgba(255,255,255,0.12))] p-6 sm:p-8 flex flex-col items-center text-center shadow-2xl">
        <motion.div
          animate={
            unlocked
              ? { scale: [1, 1.08, 1] }
              : error
              ? { x: [-6, 6, -6, 6, 0] }
              : {}
          }
          transition={{ duration: 0.35 }}
          className={`w-16 h-16 rounded-2xl flex items-center justify-center mb-5 border ${
            unlocked
              ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-500"
              : error
              ? "bg-red-500/15 border-red-500/40 text-red-500"
              : "bg-[color:var(--accent-soft,rgba(244,63,94,0.12))] border-[color:var(--border,rgba(255,255,255,0.1))] text-[color:var(--accent,#f43f5e)]"
          }`}
        >
          {unlocked ? (
            <ShieldCheck size={30} />
          ) : mode === "passkey" && canUsePasskey ? (
            <Fingerprint size={30} />
          ) : (
            <Lock size={28} />
          )}
        </motion.div>

        <h1 className="text-xl font-bold tracking-tight text-ink">
          Neurality Locked
        </h1>
        <p className="mt-1.5 text-xs text-[color:var(--text-muted)]">
          {unlocked
            ? "Identity verified"
            : mode === "passkey" && canUsePasskey
            ? "Verify with your registered device passkey"
            : "Enter your 4–8 digit App Lock PIN"}
        </p>

        {hasPin && canUsePasskey && (
          <div className="mt-5 inline-flex rounded-full p-1 bg-zinc-100 dark:bg-zinc-900 border border-[color:var(--border)]">
            <button
              type="button"
              onClick={() => {
                setMode("passkey");
                setError("");
              }}
              className={`px-3.5 py-1.5 rounded-full text-xs font-semibold transition-all ${
                mode === "passkey"
                  ? "bg-zinc-900 text-white dark:bg-white dark:text-zinc-900 shadow-sm"
                  : "text-[color:var(--text-muted)]"
              }`}
            >
              Passkey
            </button>
            <button
              type="button"
              onClick={() => {
                setMode("pin");
                setError("");
              }}
              className={`px-3.5 py-1.5 rounded-full text-xs font-semibold transition-all ${
                mode === "pin"
                  ? "bg-zinc-900 text-white dark:bg-white dark:text-zinc-900 shadow-sm"
                  : "text-[color:var(--text-muted)]"
              }`}
            >
              PIN
            </button>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="mt-4 w-full flex items-center gap-2 rounded-2xl bg-red-500/10 border border-red-500/20 px-3.5 py-2.5 text-left text-xs text-red-500"
          >
            <AlertCircle size={15} className="shrink-0" />
            <span>
              {lockoutSeconds > 0
                ? `Too many failed attempts. Try again in ${lockoutSeconds}s.`
                : error}
            </span>
          </div>
        )}

        {loadingStatus ? (
          <div className="py-10 text-xs text-[color:var(--text-muted)]">
            Checking security status…
          </div>
        ) : mode === "passkey" && canUsePasskey ? (
          <div className="w-full mt-6 space-y-3">
            <button
              type="button"
              onClick={handlePasskeyUnlock}
              disabled={verifying}
              data-testid="unlock-passkey-btn"
              className="w-full py-3.5 rounded-2xl bg-zinc-900 dark:bg-white text-white dark:text-zinc-900 text-sm font-bold flex items-center justify-center gap-2 shadow-lg transition-all active:scale-[0.98] disabled:opacity-50"
            >
              <Fingerprint size={18} />
              <span>{verifying ? "Waiting for passkey…" : "Unlock with Passkey"}</span>
            </button>
            {hasPin && (
              <button
                type="button"
                onClick={() => {
                  setMode("pin");
                  setError("");
                }}
                className="w-full py-2.5 rounded-2xl border border-[color:var(--border)] text-xs font-semibold text-ink hover:bg-zinc-100/50 dark:hover:bg-zinc-800/40 transition-all"
              >
                Use App PIN instead
              </button>
            )}
          </div>
        ) : hasPin ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleVerifyPin();
            }}
            className="w-full mt-5 space-y-4"
          >
            <input
              type="password"
              inputMode="numeric"
              autoComplete="off"
              maxLength={8}
              value={pin}
              onChange={(e) => {
                if (lockoutSeconds > 0 || verifying) return;
                setError("");
                setPin(e.target.value.replace(/\D/g, "").slice(0, 8));
              }}
              placeholder="Enter PIN (4–8 digits)"
              aria-label="App Lock PIN"
              data-testid="app-lock-pin-input"
              disabled={verifying || lockoutSeconds > 0}
              className="w-full text-center tracking-[0.45em] text-lg font-bold py-3 px-4 rounded-2xl bg-zinc-100 dark:bg-zinc-900/70 border border-[color:var(--border)] text-ink focus:outline-none focus:ring-2 focus:ring-[color:var(--accent,#f43f5e)] disabled:opacity-50"
            />

            <div className="grid grid-cols-3 gap-2.5 max-w-[260px] mx-auto">
              {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((num) => (
                <button
                  key={num}
                  type="button"
                  onClick={() => handleKeypadDigit(String(num))}
                  disabled={verifying || lockoutSeconds > 0}
                  className="h-12 rounded-2xl bg-zinc-100 dark:bg-zinc-900 border border-[color:var(--border)] text-lg font-bold text-ink hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition-all active:scale-95 disabled:opacity-40"
                >
                  {num}
                </button>
              ))}
              <button
                type="button"
                onClick={() => {
                  setPin("");
                  setError("");
                }}
                disabled={verifying || lockoutSeconds > 0}
                className="h-12 rounded-2xl text-xs font-bold uppercase tracking-wider text-[color:var(--text-muted)] hover:text-ink transition-all disabled:opacity-40"
              >
                Clear
              </button>
              <button
                type="button"
                onClick={() => handleKeypadDigit("0")}
                disabled={verifying || lockoutSeconds > 0}
                className="h-12 rounded-2xl bg-zinc-100 dark:bg-zinc-900 border border-[color:var(--border)] text-lg font-bold text-ink hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition-all active:scale-95 disabled:opacity-40"
              >
                0
              </button>
              <button
                type="button"
                onClick={handleBackspace}
                disabled={verifying || lockoutSeconds > 0}
                aria-label="Backspace"
                className="h-12 rounded-2xl flex items-center justify-center text-[color:var(--text-muted)] hover:text-ink transition-all disabled:opacity-40"
              >
                <Delete size={18} />
              </button>
            </div>

            <button
              type="submit"
              disabled={verifying || lockoutSeconds > 0 || pin.length < 4}
              data-testid="unlock-pin-submit"
              className="w-full py-3 rounded-2xl bg-zinc-900 dark:bg-white text-white dark:text-zinc-900 text-sm font-bold flex items-center justify-center gap-2 transition-all active:scale-[0.98] disabled:opacity-45"
            >
              <KeyRound size={16} />
              <span>
                {lockoutSeconds > 0
                  ? `Locked (${lockoutSeconds}s)`
                  : verifying
                  ? "Verifying…"
                  : "Unlock"}
              </span>
            </button>
          </form>
        ) : (
          <div className="w-full mt-5 space-y-3 text-xs text-[color:var(--text-muted)]">
            <p>
              No local unlock factor is available in this browser
              {!webAuthnAvailable && status?.passkey_count > 0
                ? " because WebAuthn is unsupported here."
                : "."}
            </p>
            {status?.passkey_count === 0 && (
              <button
                type="button"
                onClick={completeUnlock}
                className="w-full py-2.5 rounded-2xl bg-zinc-900 dark:bg-white text-white dark:text-zinc-900 font-bold"
              >
                Continue
              </button>
            )}
          </div>
        )}

        {typeof onLogout === "function" && (
          <button
            type="button"
            onClick={onLogout}
            data-testid="app-lock-logout"
            className="mt-6 inline-flex items-center gap-1.5 text-xs font-semibold text-[color:var(--text-muted)] hover:text-ink transition-colors"
          >
            <LogOut size={13} />
            <span>Sign out &amp; switch account</span>
          </button>
        )}
      </div>
    </motion.div>
  );
}
