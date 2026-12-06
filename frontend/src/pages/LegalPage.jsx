import { Link } from "react-router-dom";
import Footer from "../components/Footer";

const policies = {
  terms: { title: "Terms of Service", updated: "6 December 2026", sections: [
    ["Using Neurality", "You must be at least 18 to create an account. Give accurate account details, protect your credentials, and use the service lawfully. You are responsible for activity under your account."],
    ["Your content", "You keep ownership of content you create. You give Neurality a limited, non-exclusive licence to host, process, display, and distribute that content only to operate the service and according to your audience settings. Remove content or close your account to end this licence, subject to backups and legal retention."],
    ["Acceptable use", "Do not threaten, harass, exploit, impersonate, unlawfully surveil, distribute malware, violate intellectual property, or publish unlawful or non-consensual material. Do not interfere with service security or access controls."],
    ["Moderation and availability", "We may restrict content or accounts that breach these terms or create legal or safety risks. We will provide a reason and an available appeal or grievance route where required by law. Features may change, and the service is provided subject to applicable law."],
    ["Contact and grievances", "For support or a grievance, email support@neurality.in. Replace this draft contact with the operator’s monitored grievance address and required India contact details before launch."]
  ]},
  privacy: { title: "Privacy Policy", updated: "6 December 2026", sections: [
    ["Information we handle", "We process account details, profile and content you submit, messages and interactions, device/session information, and technical logs needed to secure and operate Neurality. Do not upload information about another person without a lawful basis."],
    ["How information is used", "We use information to provide social features, personalise discovery, protect accounts, moderate reports, troubleshoot, and meet legal obligations. Private content is intended for the audiences you select; service providers process it under our instructions."],
    ["Sharing and storage", "Public posts and profiles can be visible to anyone and indexed by search engines. Private account content is limited to approved followers; direct messages are limited to conversation participants. We may disclose information when legally required or to address immediate safety risks."],
    ["Your choices and rights", "You can edit your profile, change privacy settings, download or delete your account, and contact us to request access, correction, erasure, or grievance redressal as applicable under Indian law. Some records may be retained where law requires it."],
    ["Security and children", "We use access controls and security measures but cannot promise absolute security. Neurality is intended for adults aged 18 and over; we do not knowingly create accounts for children. Contact support@neurality.in if you believe a child has an account."],
    ["Operator details", "Before launch, add the legal name and address of the data fiduciary/operator, a monitored grievance contact, retention periods, processor list, cross-border processing details, and the effective date aligned with the actual service."],
  ]},
  community: { title: "Community Guidelines", updated: "6 December 2026", sections: [
    ["Treat people with respect", "Do not use Neurality to threaten, bully, stalk, target, or share private information about someone without permission. Disagreement is welcome; abuse is not."],
    ["Protect safety and consent", "Never post sexual exploitation, non-consensual intimate imagery, child sexual abuse material, credible threats, or instructions that enable serious harm. Report urgent danger to local emergency services."],
    ["Be honest", "Do not impersonate others, run scams, manipulate engagement, spread malware, or mislead people about who you are or what you are offering."],
    ["Respect rights and the law", "Only post content you have the right to share. Do not publish unlawful material, infringe copyright, or use the service for illegal activity."],
    ["Reports and enforcement", "Use in-app reporting or email support@neurality.in. We review reports, may remove content or restrict accounts, and provide an appeal or grievance route where applicable. Good-faith reports help keep the community safer."]
  ]},
};

export default function LegalPage({ type }) {
  const policy = policies[type] || policies.terms;
  document.title = `${policy.title} | Neurality`;
  return <main className="min-h-screen px-5 py-8 sm:px-8" style={{ background: "var(--bg)", color: "var(--text-primary)" }}>
    <div className="mx-auto max-w-3xl"><Link to="/" className="font-semibold" style={{ color: "var(--accent)" }}>Neurality</Link><p className="mt-12 text-xs uppercase tracking-widest" style={{ color: "var(--text-muted)" }}>Updated {policy.updated}</p><h1 className="mt-3 text-4xl font-semibold">{policy.title}</h1>
      <div className="mt-8 space-y-8">{policy.sections.map(([heading, text]) => <section key={heading}><h2 className="text-lg font-semibold">{heading}</h2><p className="mt-2 leading-7" style={{ color: "var(--text-secondary)" }}>{text}</p></section>)}</div>
      <p className="mt-10 text-sm" style={{ color: "var(--text-muted)" }}>These pages are operational drafts and need review against the actual operator, product practices, and applicable Indian law before launch.</p>
    </div><Footer className="mt-12" />
  </main>;
}
