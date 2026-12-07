import { useEffect, useState } from "react";
import { Camera, /* baaki icons jo already hain */ } from "lucide-react";
import { ArrowRight, Check, Heart, LockKeyhole, Menu, MessageCircle, Radio, ShieldCheck, Sparkles, UsersRound, X } from "lucide-react";
import { Link } from "react-router-dom";
import Footer from "../components/Footer";

const PAGE_TITLE = "Neurality — a more thoughtful social network";
const PAGE_DESCRIPTION = "Share moments, follow the people who inspire you, and keep private conversations private. Find your people on Neurality.";

function setMeta(selector, attribute, value) {
  let element = document.head.querySelector(selector);
  if (!element) {
    element = document.createElement(selector.startsWith("link") ? "link" : "meta");
    document.head.appendChild(element);
  }
  element.setAttribute(attribute, value);
}

function Brand() {
  return <Link to="/" className="landing-brand" aria-label="Neurality home"><span className="landing-brand-mark" aria-hidden="true">n</span><span>neurality</span></Link>;
}

function Avatar({ initials, className = "" }) {
  return <span className={`landing-avatar ${className}`} aria-label={`${initials} profile avatar`}>{initials}</span>;
}

function AppPreview() {
  return <div className="landing-preview-wrap" aria-label="Preview of a Neurality feed with stories and a private chat">
    <div className="landing-preview-orbit landing-preview-orbit-one" aria-hidden="true" />
    <div className="landing-preview-orbit landing-preview-orbit-two" aria-hidden="true" />
    <div className="landing-phone">
      <div className="landing-phone-top"><span className="landing-phone-brand"><span className="landing-brand-mark">n</span> neurality</span><button className="landing-icon-button" aria-label="Notifications"><Heart size={18} /></button></div>
      <div className="landing-story-row" aria-label="Stories preview">
        <div className="landing-story"><Avatar initials="You" className="landing-avatar-you" /><span>Your story</span></div>
        <div className="landing-story"><Avatar initials="AM" className="landing-avatar-peach" /><span>Amaya</span></div>
        <div className="landing-story"><Avatar initials="RK" className="landing-avatar-lilac" /><span>Rohan</span></div>
        <div className="landing-story"><Avatar initials="SJ" className="landing-avatar-mint" /><span>Sana</span></div>
      </div>
      <article className="landing-post">
        <header><Avatar initials="AM" className="landing-avatar-peach landing-avatar-small" /><span><strong>amaya.m</strong><small>Just now · Close friends</small></span><span className="landing-post-more" aria-hidden="true">···</span></header>
        <div className="landing-post-art" role="img" aria-label="A warm abstract sunset illustration"><span className="landing-sun" /><span className="landing-hill landing-hill-back" /><span className="landing-hill landing-hill-front" /><span className="landing-post-note">slow mornings ☀️</span></div>
        <div className="landing-post-actions"><Heart size={18} /><MessageCircle size={18} /><span>Made for your people</span></div>
      </article>
      <div className="landing-chat-bubble"><span className="landing-chat-icon"><MessageCircle size={17} /></span><span><strong>A little hello</strong><small>“This made me think of you 🌼”</small></span><Avatar initials="RK" className="landing-avatar-lilac landing-avatar-small" /></div>
    </div>
    <div className="landing-float-note"><span className="landing-float-heart"><Heart size={15} fill="currentColor" /></span><span><strong>Your people, your pace</strong><small>Share what feels right</small></span></div>
  </div>;
}

const features = [
  { icon: Camera, title: "Share what matters", body: "Post photos, little moments, and stories that feel like you.", visual: "story" },
  { icon: LockKeyhole, title: "Choose your audience", body: "Set a private profile and decide who can see your stories.", visual: "audience" },
  { icon: MessageCircle, title: "Stay connected", body: "Keep up with friends and make room for thoughtful conversations.", visual: "chat" },
];

function FeatureVisual({ type }) {
  if (type === "story") return <div className="feature-visual feature-story-visual" aria-hidden="true"><span className="feature-story-ring"><Avatar initials="AM" className="landing-avatar-peach" /></span><span className="feature-sparkle"><Sparkles size={17} /></span></div>;
  if (type === "audience") return <div className="feature-visual feature-audience-visual" aria-hidden="true"><span className="feature-audience-icon"><LockKeyhole size={24} /></span><span className="feature-audience-chip"><UsersRound size={14} /> Close friends <Check size={14} /></span></div>;
  return <div className="feature-visual feature-chat-visual" aria-hidden="true"><span className="feature-chat-pill">You made my day 🌼</span><span className="feature-chat-pill feature-chat-pill-reply">Aww, you too!</span><MessageCircle size={19} /></div>;
}

export default function Landing() {
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    document.title = PAGE_TITLE;
    setMeta('meta[name="description"]', "content", PAGE_DESCRIPTION);
    setMeta('meta[property="og:type"]', "content", "website");
    setMeta('meta[property="og:title"]', "content", PAGE_TITLE);
    setMeta('meta[property="og:description"]', "content", PAGE_DESCRIPTION);
    setMeta('meta[property="og:url"]', "content", "https://neurality.in/");
    setMeta('meta[name="twitter:card"]', "content", "summary_large_image");
    setMeta('meta[name="twitter:title"]', "content", PAGE_TITLE);
    setMeta('meta[name="twitter:description"]', "content", PAGE_DESCRIPTION);
    setMeta('link[rel="canonical"]', "href", "https://neurality.in/");

    let jsonLd = document.getElementById("neurality-landing-jsonld");
    if (!jsonLd) {
      jsonLd = document.createElement("script");
      jsonLd.id = "neurality-landing-jsonld";
      jsonLd.type = "application/ld+json";
      document.head.appendChild(jsonLd);
    }
    jsonLd.textContent = JSON.stringify({
      "@context": "https://schema.org",
      "@type": "Organization",
      name: "Neurality",
      url: "https://neurality.in/",
      description: PAGE_DESCRIPTION,
    });
    return () => jsonLd?.remove();
  }, []);

  const closeMenu = () => setMenuOpen(false);
  return <div className="landing-page">
    <header className="landing-header">
      <div className="landing-header-inner"><Brand />
        <nav className="landing-desktop-nav" aria-label="Main navigation">
          <Link to="/login" className="landing-login">Log in</Link><Link to="/signup" className="landing-button landing-button-small">Join Neurality <ArrowRight size={16} /></Link>
        </nav>
        <button type="button" className="landing-menu-toggle" aria-label={menuOpen ? "Close navigation menu" : "Open navigation menu"} aria-expanded={menuOpen} aria-controls="landing-mobile-nav" onClick={() => setMenuOpen((open) => !open)}>{menuOpen ? <X size={22} /> : <Menu size={22} />}</button>
      </div>
      {menuOpen && <nav id="landing-mobile-nav" className="landing-mobile-nav" aria-label="Mobile navigation"><Link to="/login" onClick={closeMenu}>Log in</Link><Link to="/signup" className="landing-button" onClick={closeMenu}>Join Neurality <ArrowRight size={16} /></Link></nav>}
    </header>

    <main>
      <section className="landing-hero landing-container" aria-labelledby="landing-title">
        <div className="landing-hero-copy"><p className="landing-eyebrow"><span aria-hidden="true">✳</span> A place to find your people</p>
          <h1 id="landing-title">Make room for the things that connect us.</h1>
          <p className="landing-hero-subtitle">Share moments, follow the people who inspire you, and keep private conversations private.</p>
          <div className="landing-hero-actions"><Link to="/signup" className="landing-button">Create your account <ArrowRight size={18} /></Link><Link to="/login" className="landing-secondary-button">I already have an account</Link></div>
          <p className="landing-reassurance"><ShieldCheck size={17} /> A social space that puts your people first.</p>
        </div><AppPreview />
      </section>

      <section id="features" className="landing-section landing-features" aria-labelledby="features-title"><div className="landing-container">
        <div className="landing-section-heading"><p className="landing-eyebrow">Made for everyday connection</p><h2 id="features-title">Good things happen when it feels like your space.</h2></div>
        <div className="landing-feature-grid">{features.map(({ icon: Icon, title, body, visual }) => <article className="landing-feature-card" key={title}><FeatureVisual type={visual} /><span className="landing-feature-icon"><Icon size={19} /></span><h3>{title}</h3><p>{body}</p></article>)}</div>
      </div></section>

      <section className="landing-section landing-how" aria-labelledby="how-title"><div className="landing-container"><div className="landing-section-heading"><p className="landing-eyebrow">A few easy steps</p><h2 id="how-title">Make yourself at home.</h2></div>
        <ol className="landing-steps"><li><span className="landing-step-number">01</span><span className="landing-step-icon"><UsersRound size={21} /></span><h3>Sign up</h3><p>Set up your profile and choose a username that feels like you.</p></li><li><span className="landing-step-number">02</span><span className="landing-step-icon"><Sparkles size={21} /></span><h3>Pick your interests</h3><p>Choose a few things you enjoy to help shape your feed.</p></li><li><span className="landing-step-number">03</span><span className="landing-step-icon"><Heart size={21} /></span><h3>Follow and share</h3><p>Find people you like, then share as much or as little as you want.</p></li></ol>
      </div></section>

      <section className="landing-section landing-privacy" id="about" aria-labelledby="privacy-title"><div className="landing-container landing-privacy-inner"><div className="landing-privacy-icon" aria-hidden="true"><LockKeyhole size={27} /></div><div><p className="landing-eyebrow">Your space, your choices</p><h2 id="privacy-title">Connection feels better with control.</h2><p className="landing-privacy-copy">Choose a private profile, manage who can see your stories, and use block or report tools when you need them. You can manage or delete your account from Settings.</p><Link to="/privacy" className="landing-text-link">Read our privacy policy <ArrowRight size={16} /></Link></div><div className="landing-privacy-list"><p><Check size={17} /> Private profile controls</p><p><Check size={17} /> Story audience choices</p><p><Check size={17} /> Block and report tools</p><p><Check size={17} /> Account deletion in Settings</p></div></div></section>

      <section className="landing-final-cta"><div className="landing-container landing-final-inner"><span className="landing-cta-flower" aria-hidden="true">✳</span><h2>There’s room for you here.</h2><p>Bring your interests, your people, and the little things worth sharing.</p><Link to="/signup" className="landing-button">Join Neurality <ArrowRight size={18} /></Link></div></section>
    </main>
    <Footer className="landing-footer" />
  </div>;
}
