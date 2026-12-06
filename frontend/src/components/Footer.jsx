import { Link } from "react-router-dom";

export default function Footer({ className = "" }) {
  const supportPhone = import.meta.env.VITE_SUPPORT_PHONE;
  return (
    <footer className={`mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-4 px-5 py-6 text-xs ${className}`} style={{ color: "var(--text-muted)" }}>
      <span>© {new Date().getFullYear()} Neurality</span>
      <nav aria-label="Legal and contact" className="flex flex-wrap gap-x-5 gap-y-3">
        <Link to="/#about" className="footer-link">About</Link>
        <Link to="/terms" className="footer-link">Terms</Link>
        <Link to="/privacy" className="footer-link">Privacy</Link>
        <Link to="/community-guidelines" className="footer-link">Community Guidelines</Link>
        <a href={`mailto:${import.meta.env.VITE_SUPPORT_EMAIL || "support@neurality.in"}`} className="footer-link">Contact</a>
        {supportPhone && <a href={`tel:${supportPhone}`} className="footer-link">Call</a>}
      </nav>
    </footer>
  );
}
