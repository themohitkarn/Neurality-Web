import { Link } from "react-router-dom";
import Footer from "../components/Footer";

export default function NotFound() {
  document.title = "Page not found | Neurality";
  return <main className="flex min-h-screen flex-col px-5" style={{ background: "var(--bg)", color: "var(--text-primary)" }}><div className="grid flex-1 place-items-center py-16 text-center"><div><p className="text-sm font-semibold uppercase tracking-[.2em]" style={{ color: "var(--accent)" }}>404</p><h1 className="mt-3 text-4xl font-semibold">This page isn’t here</h1><p className="mt-3" style={{ color: "var(--text-muted)" }}>The link may be old, or the page may have moved.</p><Link to="/" className="btn-primary mt-6">Back to Neurality</Link></div></div><Footer /></main>;
}
