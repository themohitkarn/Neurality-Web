import { useEffect, useRef, useState } from "react";
import { Send, Loader2 } from "lucide-react";

import BottomSheet from "./BottomSheet";
import Avatar from "./Avatar";
import { hapticLight } from "../utils/capacitor";
import { commentApi } from "../services/api";


export default function BeatComments({ open, onClose, beatId }) {
  const [comments, setComments] = useState([]);
  const [draft, setDraft] = useState("");
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const submitInFlightRef = useRef(false);

  useEffect(() => {
    if (!open || !beatId) return;

    let isMounted = true;
    setLoading(true);

    commentApi
      .getByReel(beatId)
      .then(({ data }) => {
        if (isMounted) {
          setComments(data.comments || []);
        }
      })
      .catch((err) => console.error("Reel comments fetch error:", err))
      .finally(() => {
        if (isMounted) setLoading(false);
      });

    return () => {
      isMounted = false;
    };
  }, [open, beatId]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!draft.trim() || submitInFlightRef.current || submitting || !beatId) return;
    submitInFlightRef.current = true;
    hapticLight();
    const content = draft.trim();
    setSubmitting(true);

    try {
      const { data } = await commentApi.add({ reel_id: beatId, content });
      if (data.comment) {
        setComments((prev) => [...prev, data.comment]);
      }
      setDraft("");
    } catch (err) {
      console.error("Failed to add reel comment:", err);
    } finally {
      submitInFlightRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <BottomSheet open={open} onClose={onClose} title={`Comments`} snapPoints={["55vh", "85vh"]}>
      <div className="flex flex-col h-full">
        {/* Comments list */}
        <div className="flex-1 overflow-y-auto space-y-4 pb-4">
          {loading ? (
            <div className="flex justify-center py-12">
              <Loader2 className="animate-spin text-[color:var(--accent)]" size={24} />
            </div>
          ) : comments.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 text-center">
              <p className="text-lg font-semibold" style={{ color: "var(--text-primary)" }}>
                No comments yet
              </p>
              <p className="text-sm mt-1" style={{ color: "var(--text-muted)" }}>
                Start the conversation.
              </p>
            </div>
          ) : (
            comments.map((comment) => {
              const username = comment.author?.username || comment.username || "Anonymous";
              const avatarPic = comment.author?.profile_pic;
              return (
                <div key={comment.id} className="flex gap-3">
                  <Avatar name={username} src={avatarPic} size="sm" />
                  <div className="flex-1">
                    <p className="text-sm">
                      <span className="font-semibold mr-1.5" style={{ color: "var(--text-primary)" }}>
                        {username}
                      </span>
                      <span style={{ color: "var(--text-secondary)" }}>{comment.content}</span>
                    </p>
                    <p className="text-[11px] mt-1" style={{ color: "var(--text-muted)" }}>
                      {comment.created_at ? new Date(comment.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : "Just now"}
                    </p>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Comment input */}
        <form
          onSubmit={handleSubmit}
          className="flex items-center gap-3 pt-3 pb-[calc(env(safe-area-inset-bottom,0px)+16px)] border-t border-[color:var(--border)]"
        >
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Add a comment…"
            className="flex-1 bg-transparent text-sm outline-none py-2"
            style={{ color: "var(--text-primary)" }}
            maxLength={280}
          />
          {draft.trim() ? (
            <button
              type="submit"
              disabled={submitting}
              className="transition-transform active:scale-90 disabled:opacity-50"
              style={{ color: "var(--accent)" }}
            >
              <Send size={20} />
            </button>
          ) : null}
        </form>
      </div>
    </BottomSheet>
  );
}
