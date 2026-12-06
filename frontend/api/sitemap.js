export default async function handler(req, res) {
  const base = process.env.BACKEND_API_URL;
  if (!base) return res.status(503).send("Sitemap service is not configured.");
  const route = req.query.kind && req.query.page
    ? `/api/seo/sitemap-${encodeURIComponent(req.query.kind)}-${encodeURIComponent(req.query.page)}.xml`
    : "/api/seo/sitemap.xml";
  try {
    const upstream = await fetch(`${base.replace(/\/$/, "")}${route}`, { signal: AbortSignal.timeout(8000) });
    res.status(upstream.status);
    res.setHeader("Content-Type", "application/xml; charset=utf-8");
    res.setHeader("Cache-Control", "public, s-maxage=300, stale-while-revalidate=3600");
    res.send(await upstream.text());
  } catch {
    res.status(502).send("Sitemap is temporarily unavailable.");
  }
}
