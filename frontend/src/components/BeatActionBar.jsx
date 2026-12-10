import { useRef, useState } from "react";
import { Heart, MessageCircle, Send, MoreHorizontal, Repeat2, Bookmark, Copy, Eye, EyeOff, Flag, ShieldAlert, Trash2, Edit3, Archive, Pin, Info, MessageSquareOff } from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";

import BeatComments from "./BeatComments";
import ShareSheet from "./ShareSheet";
import BottomSheet from "./BottomSheet";
import { hapticMedium, hapticLight, hapticHeavy } from "../utils/capacitor";
import { reelApi, socialApi } from "../services/api";
import { getErrorMessage } from "../services/api";
import { useToast } from "../context/ToastContext";

export default function BeatActionBar({ beat, onToggleLike, onAddStory, onDeleteBeat, onHideBeat, onBlockUser, onBeatUpdate, currentUser }) {
  const [showComments, setShowComments] = useState(false);
  const [showShare, setShowShare] = useState(false);
  const [showMenu, setShowMenu] = useState(false);
  const [isSaved, setIsSaved] = useState(beat.is_saved);
  const [isReposted, setIsReposted] = useState(beat.is_reposted);
  const [repostsCount, setRepostsCount] = useState(beat.reposts_count || 0);
  const [isDeleting, setIsDeleting] = useState(false);
  const [likeBusy, setLikeBusy] = useState(false);
  const [repostBusy, setRepostBusy] = useState(false);
  const [saveBusy, setSaveBusy] = useState(false);
  const [ownerActionBusy, setOwnerActionBusy] = useState(false);
  const [showCaptionEditor, setShowCaptionEditor] = useState(false);
  const [captionDraft, setCaptionDraft] = useState(beat.caption || "");
  const [showInsights, setShowInsights] = useState(false);
  const [insights, setInsights] = useState(null);
  const [insightsLoading, setInsightsLoading] = useState(false);
  const [isArchived, setIsArchived] = useState(Boolean(beat.is_archived));
  const [isPinned, setIsPinned] = useState(Boolean(beat.is_pinned));
  const [commentsEnabled, setCommentsEnabled] = useState(beat.comments_enabled !== false);
  const { showToast } = useToast();
  const likeInFlightRef = useRef(false);
  const repostInFlightRef = useRef(false);
  const saveInFlightRef = useRef(false);

  const isOwner = currentUser && String(beat.author.id) === String(currentUser.id);

  const handleToggleLikeSafe = async () => {
    if (likeInFlightRef.current) return;
    likeInFlightRef.current = true;
    setLikeBusy(true);
    if (!beat.is_liked) hapticMedium();
    try {
      await onToggleLike?.(beat.id);
    } finally {
      likeInFlightRef.current = false;
      setLikeBusy(false);
    }
  };

  const handleToggleRepost = async () => {
    if (repostInFlightRef.current) return;
    repostInFlightRef.current = true;
    setRepostBusy(true);
    hapticMedium();
    const prevReposted = isReposted;
    const prevCount = repostsCount;
    setIsReposted(!prevReposted);
    setRepostsCount(Math.max(0, prevCount + (prevReposted ? -1 : 1)));
    try {
      const { data } = await reelApi.toggleRepost(beat.id);
      setIsReposted(Boolean(data.reposted));
      if (typeof data.reposts_count === "number") {
        setRepostsCount(data.reposts_count);
      }
    } catch (err) {
      console.error(err);
      setIsReposted(prevReposted);
      setRepostsCount(prevCount);
    } finally {
      repostInFlightRef.current = false;
      setRepostBusy(false);
    }
  };

  const handleToggleSave = async () => {
    if (saveInFlightRef.current) return;
    saveInFlightRef.current = true;
    setSaveBusy(true);
    hapticLight();
    const prevSaved = isSaved;
    setIsSaved(!prevSaved);
    try {
      const { data } = await reelApi.toggleSave(beat.id);
      setIsSaved(Boolean(data.saved));
    } catch (err) {
      console.error(err);
      setIsSaved(prevSaved);
    } finally {
      saveInFlightRef.current = false;
      setSaveBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!window.confirm("Are you sure you want to delete this beat?")) return;
    
    setIsDeleting(true);
    hapticHeavy();
    try {
      await onDeleteBeat(beat.id);
      setShowMenu(false);
    } catch (err) {
      console.error(err);
      alert("Failed to delete beat");
    } finally {
      setIsDeleting(false);
    }
  };

  const handleHide = async () => {
    try {
      hapticMedium();
      await socialApi.hideContent({ reel_id: beat.id });
      alert("Marked as 'Not interested'. We'll show you fewer beats like this.");
      if (onHideBeat) {
        onHideBeat(beat.id);
      }
      setShowMenu(false);
    } catch (err) {
      console.error(err);
      alert(err.response?.data?.message || "Failed to hide content");
    }
  };

  const handleReport = async () => {
    const reason = window.prompt("Why are you reporting this content? (e.g., spam, hate speech, inappropriate):");
    if (!reason || !reason.trim()) return;

    try {
      hapticMedium();
      await socialApi.report({
        target_type: "reel",
        target_id: beat.id,
        reason: reason.trim(),
        description: "Reported from feed action bar options menu."
      });
      alert("Thank you! Report submitted for review.");
      setShowMenu(false);
    } catch (err) {
      console.error(err);
      alert("Failed to submit report");
    }
  };

  const handleBlock = async () => {
    if (!window.confirm(`Are you sure you want to block @${beat.author.username}? You will no longer see their content.`)) return;

    try {
      hapticHeavy();
      await socialApi.toggleBlock(beat.author.id);
      alert(`@${beat.author.username} has been blocked.`);
      if (onBlockUser) {
        onBlockUser(beat.author.id);
      }
      setShowMenu(false);
    } catch (err) {
      console.error(err);
      alert("Failed to block user");
    }
  };

  const handleUpdateOwnerAction = async (payload, onSuccess) => {
    if (ownerActionBusy) return;
    setOwnerActionBusy(true);
    try {
      const { data } = await reelApi.update(beat.id, payload);
      onSuccess?.(data.reel);
      onBeatUpdate?.(beat.id, data.reel);
      showToast(data.message || "Beat updated.", "success");
      return data.reel;
    } catch (err) {
      showToast(getErrorMessage(err), "error");
      return null;
    } finally {
      setOwnerActionBusy(false);
    }
  };

  const handleSaveCaption = async () => {
    const updated = await handleUpdateOwnerAction({ caption: captionDraft });
    if (updated) setShowCaptionEditor(false);
  };

  const handleArchive = async () => {
    const next = !isArchived;
    const updated = await handleUpdateOwnerAction({ is_archived: next }, () => setIsArchived(next));
    if (updated) setShowMenu(false);
  };

  const handlePin = async () => {
    if (ownerActionBusy) return;
    setOwnerActionBusy(true);
    try {
      const { data } = await reelApi.togglePin(beat.id);
      setIsPinned(Boolean(data.pinned));
      onBeatUpdate?.(beat.id, { ...beat, is_pinned: Boolean(data.pinned) });
      showToast(data.message, "success");
      setShowMenu(false);
    } catch (err) {
      showToast(getErrorMessage(err), "error");
    } finally {
      setOwnerActionBusy(false);
    }
  };

  const handleToggleComments = async () => {
    const next = !commentsEnabled;
    const updated = await handleUpdateOwnerAction({ comments_enabled: next }, () => setCommentsEnabled(next));
    if (updated) setShowMenu(false);
  };

  const handleOpenInsights = async () => {
    setShowMenu(false);
    setShowInsights(true);
    setInsightsLoading(true);
    try {
      const { data } = await reelApi.insights(beat.id);
      setInsights(data.insights);
    } catch (err) {
      showToast(getErrorMessage(err), "error");
      setShowInsights(false);
    } finally {
      setInsightsLoading(false);
    }
  };

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/beat?id=${encodeURIComponent(beat.id)}`);
      showToast("Beat link copied.", "success");
    } catch {
      showToast("Could not copy the beat link.", "error");
    }
  };

  const actions = [
    {
      key: "like",
      icon: Heart,
      label: beat.likes_count,
      active: beat.is_liked,
      disabled: likeBusy,
      onClick: handleToggleLikeSafe,
      activeColor: "#ff2d55",
    },

    {
      key: "comment",
      icon: MessageCircle,
      label: beat.comments_count || "0",
      onClick: () => { setShowComments(true); hapticLight(); },
    },
    {
      key: "share",
      icon: Send,
      label: "",
      onClick: () => { setShowShare(true); hapticLight(); },
    },
    {
      key: "repost",
      icon: Repeat2,
      label: repostsCount > 0 ? repostsCount : "",
      active: isReposted,
      disabled: repostBusy,
      activeColor: "#10b981",
      onClick: handleToggleRepost,
    },
    {
      key: "save",
      icon: Bookmark,
      label: "",
      active: isSaved,
      disabled: saveBusy,
      activeColor: "#f59e0b",
      onClick: handleToggleSave,
    },
    {
      key: "more",
      icon: MoreHorizontal,
      label: "",
      onClick: () => { setShowMenu(true); hapticLight(); },
    },
  ];

  const menuItems = isOwner ? [
    { label: "Delete Beat", icon: Trash2, danger: true, onClick: handleDelete },
    { label: "Edit Caption", icon: Edit3, onClick: () => { setCaptionDraft(beat.caption || ""); setShowCaptionEditor(true); } },
    { label: isArchived ? "Unarchive" : "Archive", icon: Archive, onClick: handleArchive },
    { label: isPinned ? "Unpin from Profile" : "Pin to Profile", icon: Pin, onClick: handlePin },
    { label: commentsEnabled ? "Disable Comments" : "Enable Comments", icon: MessageSquareOff, onClick: handleToggleComments },
    { label: "View Insights", icon: Info, onClick: handleOpenInsights },
    { label: "Copy link", icon: Copy, onClick: handleCopyLink },
  ] : [
    { label: "Not interested", icon: EyeOff, desc: "See fewer beats like this", onClick: handleHide },
    { label: "Report", icon: Flag, desc: "Report inappropriate content", danger: true, onClick: handleReport },
    { label: "Block user", icon: ShieldAlert, desc: `Block @${beat.author.username}`, danger: true, onClick: handleBlock },
    { label: "Copy link", icon: Copy, onClick: handleCopyLink },
  ];

  return (
    <>
      <div className="flex flex-col items-center gap-5">
        {actions.map((action, index) => {
          const Icon = action.icon;
          const isActive = action.active;
          
          return (
            <motion.div
              key={action.key}
              initial={{ opacity: 0, x: 20 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ delay: index * 0.05 }}
              className="flex flex-col items-center gap-1"
            >
              <motion.button
                whileTap={{ scale: 0.9 }}
                whileHover={{ scale: 1.05 }}
                disabled={action.disabled}
                onClick={(e) => { e.stopPropagation(); if (!action.disabled) action.onClick(); }}
                className="relative disabled:opacity-50"
              >
                <div 
                  className="flex items-center justify-center rounded-full transition-all duration-300"
                  style={{ 
                    width: 44, 
                    height: 44, 
                    background: isActive ? "rgba(255,255,255,0.12)" : "rgba(0,0,0,0.25)", 
                    backdropFilter: "blur(20px)",
                    border: isActive ? `1px solid rgba(255,255,255,0.3)` : "1px solid rgba(255,255,255,0.1)",
                  }}
                >
                  <Icon
                    size={22}
                    strokeWidth={isActive ? 2 : 1.5}
                    className="transition-all duration-300"
                    style={{ 
                      color: isActive ? action.activeColor : "white",
                    }}
                    fill={isActive ? "currentColor" : "none"}
                  />
                </div>
              </motion.button>
              
              {action.label !== "" && (
                <span className="text-white text-[11px] font-semibold drop-shadow-[0_2px_4px_rgba(0,0,0,0.8)]">
                  {action.label}
                </span>
              )}
            </motion.div>
          );
        })}
      </div>

      <BeatComments
        open={showComments}
        onClose={() => setShowComments(false)}
        beatId={beat.id}
      />

      <ShareSheet
        open={showShare}
        onClose={() => setShowShare(false)}
        contentType="beat"
        contentId={beat.id}
        title={`Beat by ${beat.author.username}`}
        onAddStory={onAddStory}
      />

      <BottomSheet open={showMenu} onClose={() => setShowMenu(false)} title="Options">
        <div className="space-y-1 pb-6 px-2">
          {menuItems.map((item) => (
            <button
              key={item.label}
              type="button"
              disabled={ownerActionBusy || (isDeleting && item.label === "Delete Beat")}
              onClick={() => { item.onClick?.(); if(item.label !== "Delete Beat") setShowMenu(false); hapticLight(); }}
              className="w-full flex items-center gap-4 rounded-2xl px-4 py-3.5 text-left transition-colors hover:bg-[rgba(255,255,255,0.05)] disabled:opacity-50"
            >
              <div className={`p-2.5 rounded-xl bg-[rgba(255,255,255,0.05)] ${item.danger ? "text-red-500" : "text-[color:var(--text-secondary)]"}`}>
                <item.icon size={20} strokeWidth={1.5} />
              </div>
              <div className="flex-1">
                <p
                  className={`text-[15px] font-semibold ${item.danger ? "text-red-500" : "text-[color:var(--text-primary)]"}`}
                >
                  {ownerActionBusy ? "Saving…" : isDeleting && item.label === "Delete Beat" ? "Deleting..." : item.label}
                </p>
                {item.desc && <p className="text-xs text-[color:var(--text-muted)] mt-0.5">{item.desc}</p>}
              </div>
            </button>
          ))}
        </div>
      </BottomSheet>

      <BottomSheet open={showCaptionEditor} onClose={() => setShowCaptionEditor(false)} title="Edit caption">
        <div className="space-y-4 p-4">
          <textarea value={captionDraft} onChange={(event) => setCaptionDraft(event.target.value)} maxLength={500} rows={4} className="field min-h-28 w-full resize-y" aria-label="Beat caption" />
          <div className="flex items-center justify-between text-xs text-[color:var(--text-muted)]"><span>{captionDraft.length}/500</span><button type="button" disabled={ownerActionBusy} onClick={handleSaveCaption} className="rounded-xl bg-[color:var(--accent)] px-5 py-2.5 font-bold text-white disabled:opacity-50">{ownerActionBusy ? "Saving…" : "Save caption"}</button></div>
        </div>
      </BottomSheet>

      <BottomSheet open={showInsights} onClose={() => setShowInsights(false)} title="Beat insights">
        <div className="grid grid-cols-2 gap-3 p-4">
          {insightsLoading ? <p className="col-span-2 text-sm text-[color:var(--text-muted)]">Loading insights…</p> : insights && Object.entries({ Views: insights.views, Likes: insights.likes, Saves: insights.saves, "Watch time": `${insights.watch_time_seconds}s` }).map(([label, value]) => <div key={label} className="rounded-2xl border border-[color:var(--border)] p-4"><p className="text-xs text-[color:var(--text-muted)]">{label}</p><p className="mt-1 text-xl font-bold text-ink">{value}</p></div>)}
        </div>
      </BottomSheet>
    </>
  );
}
