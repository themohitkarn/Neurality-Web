import { ArrowUpRight, Heart, MessageCircle, Sparkles } from "lucide-react";
import { Link } from "react-router-dom";

export default function AuthShell({
  eyebrow,
  title,
  description,
  footerText,
  footerLink,
  footerLabel,
  children,
}) {
  return (
    <main className="auth-shell">
      <div className="auth-layout">
        <section className="auth-column" aria-label={title || "Neurality account"}>
          <Link to="/" className="auth-brand" aria-label="Neurality home">
            <span className="auth-brand-mark" aria-hidden="true">n</span>
            <span>neurality</span>
          </Link>

          <div className="auth-card">
            {(eyebrow || title || description) && (
              <header className="auth-heading">
                {eyebrow && <p className="auth-eyebrow">{eyebrow}</p>}
                {title && <h1>{title}</h1>}
                {description && <p>{description}</p>}
              </header>
            )}
            {children}
          </div>

          {footerText && footerLink && (
            <p className="auth-switch">{footerText} <Link to={footerLink}>{footerLabel}</Link></p>
          )}
          <nav aria-label="Legal" className="auth-legal">
            <Link to="/terms">Terms</Link>
            <Link to="/privacy">Privacy</Link>
            <Link to="/community-guidelines">Guidelines</Link>
          </nav>
        </section>

        <aside className="auth-preview" aria-label="A glimpse of the Neurality community">
          <div className="preview-heading">
            <span className="preview-spark"><Sparkles size={17} /></span>
            <span>Little moments, shared</span>
          </div>
          <article className="preview-post">
            <div className="preview-person">
              <span className="preview-avatar avatar-peach">M</span>
              <span><strong>maya.r</strong><small>Somewhere sunny</small></span>
              <ArrowUpRight size={18} className="preview-open" />
            </div>
            <div className="preview-photo" role="img" aria-label="An illustrated warm afternoon with a cup of tea and a plant">
              <span className="photo-sun" />
              <span className="photo-window" />
              <span className="photo-plant">✿</span>
              <span className="photo-cup">☕</span>
              <span className="photo-caption">slow mornings</span>
            </div>
            <div className="preview-actions"><Heart size={17} /><MessageCircle size={17} /><span>little things, lately</span></div>
          </article>
          <p className="preview-note">A softer corner of the internet, made better by you.</p>
          <div className="preview-dots" aria-hidden="true"><i /><i /><i /><i /><i /></div>
        </aside>
      </div>
    </main>
  );
}
