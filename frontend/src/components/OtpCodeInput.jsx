import { useRef } from "react";

export default function OtpCodeInput({ value, onChange, onComplete, autoFocus = true }) {
  const refs = useRef([]);
  const digits = value.padEnd(6, " ").slice(0, 6).split("");
  const update = (raw) => {
    const next = raw.replace(/\D/g, "").slice(0, 6);
    onChange(next);
    if (next.length === 6) onComplete?.(next);
  };
  const handleChange = (index, raw) => {
    const incoming = raw.replace(/\D/g, "");
    if (incoming.length > 1) {
      update((value.slice(0, index) + incoming).slice(0, 6));
      refs.current[Math.min(index + incoming.length, 5)]?.focus();
      return;
    }
    const next = value.split("");
    next[index] = incoming;
    const result = next.join("").slice(0, 6);
    onChange(result);
    if (incoming && index < 5) refs.current[index + 1]?.focus();
    if (result.length === 6) onComplete?.(result);
  };
  return (
    <div className="otp-boxes" role="group" aria-label="Six-digit verification code">
      {digits.map((digit, index) => (
        <input
          key={index}
          ref={(node) => { refs.current[index] = node; }}
          aria-label={`Verification code digit ${index + 1}`}
          autoFocus={autoFocus && index === 0}
          className="otp-box"
          inputMode="numeric"
          autoComplete={index === 0 ? "one-time-code" : "off"}
          pattern="[0-9]*"
          maxLength={index === 0 ? 6 : 1}
          value={digit.trim()}
          onChange={(event) => handleChange(index, event.target.value)}
          onPaste={(event) => { event.preventDefault(); update(event.clipboardData.getData("text")); refs.current[5]?.focus(); }}
          onKeyDown={(event) => {
            if (event.key === "Backspace" && !value[index] && index > 0) refs.current[index - 1]?.focus();
            if (event.key === "ArrowLeft" && index > 0) refs.current[index - 1]?.focus();
            if (event.key === "ArrowRight" && index < 5) refs.current[index + 1]?.focus();
          }}
        />
      ))}
    </div>
  );
}
