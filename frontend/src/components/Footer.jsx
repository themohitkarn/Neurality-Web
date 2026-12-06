import { Link } from "react-router-dom";

export default function Footer({ className = "" }) {
  const supportPhone = import.meta.env.VITE_SUPPORT_PHONE;
  return (
    <footer className={`mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-4 px-5 py-6 text-xs ${className}`} style={{ color: "var(--text-muted)" }}>
      <span>© {new Date().getFullYear()} Neurality</span>
      <nav aria-label="Legal and contact" className="flex flex-wrap gap-x-4 gap-y-2">
        <Link to="/terms" className="hover:text-white">Terms</Link>
        <Link to="/privacy" className="hover:text-white">Privacy</Link>
        <Link to="/community-guidelines" className="hover:text-white">Community Guidelines</Link>
        <a href={`mailto:${import.meta.env.VITE_SUPPORT_EMAIL || "support@neurality.in"}`} className="hover:text-white">Contact</a>
        {supportPhone && <a href={`tel:${supportPhone}`} className="hover:text-white">Call</a>}
      </nav>
    </footer>
  );
}
