import { ArrowRight, LockKeyhole, Radio, UsersRound } from "lucide-react";
import { Link } from "react-router-dom";
import Footer from "../components/Footer";

export default function Landing() {
  document.title = "Neurality — a more thoughtful social network";
  return (
    <div className="min-h-screen overflow-x-hidden" style={{ background: "var(--bg)", color: "var(--text-primary)" }}>
      <header className="mx-auto flex max-w-6xl items-center justify-between px-5 py-5 sm:px-8">
        <Link to="/" aria-label="Neurality home" className="text-xl font-bold tracking-tight" style={{ color: "var(--accent)" }}>Neurality</Link>
        <nav className="flex items-center gap-4 text-sm">
          <Link to="/login" className="hidden sm:inline">Log in</Link>
          <Link to="/signup" className="btn-primary px-4 py-2">Join Neurality</Link>
        </nav>
      </header>
      <main>
        <section className="mx-auto grid max-w-6xl items-center gap-12 px-5 pb-20 pt-12 sm:px-8 sm:pt-20 lg:grid-cols-[1.05fr_.95fr] lg:pb-28">
          <div>
            <p className="mb-5 text-xs font-semibold uppercase tracking-[.24em]" style={{ color: "var(--accent)" }}>A place to find your signal</p>
            <h1 className="max-w-3xl text-5xl font-semibold leading-[1.04] tracking-tight sm:text-6xl lg:text-7xl">Make room for the things that connect us.</h1>
            <p className="mt-6 max-w-xl text-base leading-7 sm:text-lg" style={{ color: "var(--text-secondary)" }}>Share moments, follow the people who inspire you, and keep private conversations private.</p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Link to="/signup" className="btn-primary">Create your account <ArrowRight size={16} /></Link>
              <Link to="/login" className="btn-secondary">I already have an account</Link>
            </div>
            <p className="mt-5 text-xs" style={{ color: "var(--text-muted)" }}>Built for real conversations and communities.</p>
          </div>
          <div className="relative min-h-[300px] overflow-hidden rounded-[2rem] border p-6 sm:min-h-[390px] sm:p-8" style={{ borderColor: "var(--border)", background: "radial-gradient(circle at 75% 25%, rgba(139,92,246,.36), transparent 42%), linear-gradient(145deg,#171421,#0b0b10 70%)" }} aria-label="Abstract glowing constellation representing community">
            <div className="absolute inset-0 opacity-30" style={{ backgroundImage: "linear-gradient(rgba(255,255,255,.06) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,.06) 1px, transparent 1px)", backgroundSize: "34px 34px" }} />
            <div className="relative flex h-full min-h-[260px] flex-col justify-between sm:min-h-[330px]">
              <div className="flex items-start justify-between"><span className="rounded-full border border-white/10 bg-black/20 px-3 py-1.5 text-xs text-white/70">Your space, your pace</span><Radio className="text-violet-300" /></div>
              <div className="mx-auto grid h-44 w-44 place-items-center rounded-full border border-violet-200/20 bg-violet-400/10 shadow-[0_0_90px_rgba(139,92,246,.25)] sm:h-56 sm:w-56">
                <div className="grid h-28 w-28 place-items-center rounded-full border border-white/15 bg-white/5 text-4xl font-semibold text-white sm:h-36 sm:w-36">N</div>
              </div>
              <div className="grid grid-cols-3 gap-2 text-xs text-white/75 sm:gap-3">
                {[ [LockKeyhole,"Private by design"], [UsersRound,"Your people"], [Radio,"Fresh ideas"] ].map(([Icon,label]) => <div key={label} className="flex min-h-14 items-center gap-2 rounded-xl border border-white/10 bg-black/20 p-2 sm:p-3"><Icon size={16} className="shrink-0 text-violet-300"/><span>{label}</span></div>)}
              </div>
            </div>
          </div>
        </section>
        <section className="border-y px-5 py-14 sm:px-8" style={{ borderColor: "var(--border)", background: "var(--surface)" }}>
          <div className="mx-auto grid max-w-6xl gap-8 sm:grid-cols-3">
            {[ ["Share what matters","Photos, stories, and short videos belong in one place."], ["Choose your audience","Private profiles and story audiences put control in your hands."], ["Stay connected","Chat and discover creators who share your interests."] ].map(([title,body]) => <article key={title}><h2 className="text-lg font-semibold">{title}</h2><p className="mt-2 text-sm leading-6" style={{ color: "var(--text-secondary)" }}>{body}</p></article>)}
          </div>
        </section>
      </main>
      <Footer />
    </div>
  );
}
