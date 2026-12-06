import { useEffect, useRef } from "react";

const SITE_KEY = import.meta.env.VITE_TURNSTILE_SITE_KEY;

export default function TurnstileWidget({ onToken }) {
  const container = useRef(null);
  useEffect(() => {
    if (!SITE_KEY || !container.current) return undefined;
    let widgetId;
    let disposed = false;
    const render = () => {
      if (disposed || !window.turnstile || !container.current) return;
      widgetId = window.turnstile.render(container.current, {
        sitekey: SITE_KEY,
        theme: "dark",
        callback: (token) => onToken(token),
        "expired-callback": () => onToken(""),
        "error-callback": () => onToken(""),
      });
    };
    if (window.turnstile) render();
    else {
      const existing = document.querySelector("script[data-turnstile]");
      if (!existing) {
        const script = document.createElement("script");
        script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
        script.async = true;
        script.defer = true;
        script.dataset.turnstile = "true";
        script.addEventListener("load", render, { once: true });
        document.head.appendChild(script);
      } else existing.addEventListener("load", render, { once: true });
    }
    return () => {
      disposed = true;
      if (widgetId && window.turnstile) window.turnstile.remove(widgetId);
    };
  }, [onToken]);
  return SITE_KEY ? <div ref={container} className="min-h-[66px]" aria-label="Security verification" /> : null;
}
