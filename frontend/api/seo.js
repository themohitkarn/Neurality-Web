const escapeHtml = (value = "") => String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);

export default async function handler(req, res) {
  const path = `/${String(req.query.path || "").replace(/^\/+/, "")}`;
  const apiBase = process.env.BACKEND_API_URL;
  let page = { title: "Neurality — a more thoughtful social network", description: "Share moments and connect with your community on Neurality.", canonical: "https://neurality.in/", image: "https://neurality.in/icon-512.png" };
  if (apiBase) {
    try {
      const response = await fetch(`${apiBase.replace(/\/$/, "")}/api/seo/meta?path=${encodeURIComponent(path)}`, { signal: AbortSignal.timeout(4000) });
      if (response.status === 404) return res.status(404).send("<!doctype html><html><head><title>Page not found | Neurality</title></head><body><h1>Page not found</h1></body></html>");
      if (response.ok) page = { ...page, ...(await response.json()) };
    } catch { /* public fallback remains renderable during API outages */ }
  }
  const title = escapeHtml(page.title);
  const description = escapeHtml(page.description);
  const canonical = escapeHtml(page.canonical);
  const image = escapeHtml(page.image);
  const structuredData = JSON.stringify(page.json_ld || { "@context": "https://schema.org", "@type": "WebSite", name: "Neurality", url: canonical }).replace(/</g, "\\u003c");
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "public, s-maxage=300, stale-while-revalidate=3600");
  res.status(200).send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><meta name="description" content="${description}"><link rel="canonical" href="${canonical}"><meta property="og:type" content="website"><meta property="og:title" content="${title}"><meta property="og:description" content="${description}"><meta property="og:url" content="${canonical}"><meta property="og:image" content="${image}"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${title}"><meta name="twitter:description" content="${description}"><meta name="twitter:image" content="${image}"><script type="application/ld+json">${structuredData}</script></head><body><main><h1>${title}</h1><p>${description}</p><a href="/signup">Join Neurality</a></main></body></html>`);
}
