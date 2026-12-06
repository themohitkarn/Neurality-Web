import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { API_BASE_URL } from "../services/api";
import Footer from "../components/Footer";

export default function PublicPost() {
  const { id } = useParams();
  const [post, setPost] = useState(null);
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    let live = true;
    fetch(`${API_BASE_URL}/posts/public/${encodeURIComponent(id)}`)
      .then((response) => { if (!response.ok) throw new Error("missing"); return response.json(); })
      .then((data) => { if (live) setPost(data.post); })
      .catch(() => { if (live) setMissing(true); });
    return () => { live = false; };
  }, [id]);
  useEffect(() => {
    if (!post) return;
    document.title = `Post by ${post.author?.username || "Neurality member"} | Neurality`;
    const description = post.caption || `A public post by ${post.author?.username || "a Neurality member"}.`;
    document.querySelector('meta[name="description"]')?.setAttribute("content", description.slice(0, 180));
  }, [post]);
  if (missing) return <main className="grid min-h-screen place-items-center px-5 text-center" style={{ background: "var(--bg)", color: "var(--text-primary)" }}><div><h1 className="text-3xl font-semibold">Post not found</h1><p className="mt-3" style={{ color: "var(--text-muted)" }}>This post may be private or no longer available.</p><Link className="btn-primary mt-6" to="/">Explore Neurality</Link></div></main>;
  return <div className="min-h-screen px-4 py-8" style={{ background: "var(--bg)", color: "var(--text-primary)" }}>
    <header className="mx-auto flex max-w-3xl items-center justify-between"><Link to="/" className="font-semibold" style={{ color: "var(--accent)" }}>Neurality</Link><Link to="/signup" className="btn-primary px-4 py-2">Join</Link></header>
    <main className="mx-auto mt-8 max-w-3xl overflow-hidden rounded-2xl border" style={{ borderColor: "var(--border)", background: "var(--surface)" }}>
      {post ? <><img src={post.image_url} alt={post.caption || `Post by ${post.author?.username || "Neurality member"}`} className="max-h-[75vh] w-full object-contain"/><div className="p-5"><Link to={`/profile/${post.author?.id}`} className="font-semibold">@{post.author?.username}</Link>{post.caption && <p className="mt-3 whitespace-pre-wrap leading-7">{post.caption}</p>}</div></> : <div className="p-10 text-center" style={{ color: "var(--text-muted)" }}>Loading public post…</div>}
    </main><Footer className="mt-8" />
  </div>;
}
