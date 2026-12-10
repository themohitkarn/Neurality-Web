import { useEffect, useState, useRef, useCallback } from "react";
import { X, Send, Heart, Smile, Volume2, VolumeX, Eye, Trash2, PlusCircle, Share2 } from "lucide-react";
import { useSocket } from "../context/SocketContext";
import { useAuth } from "../context/AuthContext";

import Avatar from "./Avatar";
import { storyApi, highlightApi } from "../services/api";
import { useVideoPlayback } from "../context/VideoPlaybackContext";

const FILTERS = [
  { id: "none", name: "Normal", filter: "none" },
  { id: "clarendon", name: "Aura", filter: "contrast(1.2) saturate(1.35)" },
  { id: "moon", name: "Moon", filter: "grayscale(1) contrast(1.1) brightness(1.1)" },
  { id: "lark", name: "Lark", filter: "brightness(1.1) contrast(0.9) saturate(1.2)" },
  { id: "reyes", name: "Vintage", filter: "sepia(0.3) brightness(1.1) contrast(0.85) saturate(0.75)" },
  { id: "juno", name: "Juno Warm", filter: "sepia(0.18) contrast(1.08) brightness(1.05) saturate(1.16)" },
  { id: "aden", name: "Aden", filter: "sepia(0.2) brightness(1.15) saturate(1.4)" },
  { id: "cyber", name: "Nocturne", filter: "hue-rotate(24deg) saturate(0.82) contrast(1.16) brightness(0.9)" },
  { id: "midnight", name: "Midnight", filter: "brightness(0.8) contrast(1.28) saturate(0.62)" },
];

export default function StoryViewer({ group, open, onClose, allGroups, onNextGroup }) {
  const { user } = useAuth();
  const [activeIndex, setActiveIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [swipeY, setSwipeY] = useState(0);
  const [swipeX, setSwipeX] = useState(0);
  const [swipeScale, setSwipeScale] = useState(1);
  const [dragging, setDragging] = useState(false);
  const pointerRef = useRef({ active: false, startX: 0, startY: 0, axis: null });
  const rafRef = useRef(null);
  const elapsedMsRef = useRef(0);
  const containerRef = useRef(null);
  const videoRef = useRef(null);
  const replyInFlightRef = useRef(false);
  const deleteInFlightRef = useRef(false);
  const STORY_DURATION = 5000;
  const { socket, isConnected } = useSocket();
  const [replyText, setReplyText] = useState("");
  const [showReactions, setShowReactions] = useState(false);
  const [showViewersSheet, setShowViewersSheet] = useState(false);
  const [viewersData, setViewersData] = useState([]);
  const [loadingViewers, setLoadingViewers] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  // Video-specific states
  const [storyProgress, setStoryProgress] = useState(0);
  const [isMuted, setIsMuted] = useState(true);

  const { isPlaybackEnabled, pausePlayback, resumePlayback } = useVideoPlayback() || {};
  const activeStory = group?.stories?.[activeIndex];
  const isOwnStory = user && group && user.id === group.user.id;

  // Handle modal playback state
  useEffect(() => {
    if (open && pausePlayback) {
      pausePlayback();
    }
    return () => {
      if (open && resumePlayback) resumePlayback();
    };
  }, [open, pausePlayback, resumePlayback]);

  /* Handle play/pause based on global active state and local pause state */
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    if (isPlaybackEnabled && !paused) {
      video.play().catch(() => {});
    } else {
      video.pause();
    }
  }, [isPlaybackEnabled, paused, activeIndex]);

  /* Reset on group change */
  useEffect(() => {
    setActiveIndex(0);
    setPaused(false);
    elapsedMsRef.current = 0;
    setStoryProgress(0);
  }, [group?.user?.id]);

  /* Reset video progress when active story changes */
  useEffect(() => {
    elapsedMsRef.current = 0;
    setStoryProgress(0);
    replyInFlightRef.current = false;
  }, [activeIndex, open]);

  /* Mark story as seen */
  useEffect(() => {
    if (open && activeStory) {
      storyApi.markSeen(activeStory.id).catch(console.error);
    }
  }, [activeStory?.id, open]);

  /* Keyboard */
  useEffect(() => {
    if (!open) return;
    const handleKey = (e) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowRight") goNext();
      if (e.key === "ArrowLeft") goPrev();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [open, activeIndex, group]);

  /* Lock body scroll */
  useEffect(() => {
    if (open) {
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = "";
    }
    return () => { document.body.style.overflow = ""; };
  }, [open]);

  const goPrev = useCallback(() => {
    if (activeIndex > 0) {
      setActiveIndex(activeIndex - 1);
    } else if (allGroups && onNextGroup) {
      // Try going to PREVIOUS user
      const idx = allGroups.findIndex((g) => g.user.id === group.user.id);
      if (idx > 0) {
        const prevGroup = allGroups[idx - 1];
        onNextGroup(prevGroup);
        setActiveIndex(prevGroup.stories.length - 1);
      }
    }
  }, [activeIndex, allGroups, group, onNextGroup]);

  const goNext = useCallback(() => {
    if (!group) return;
    if (activeIndex < group.stories.length - 1) {
      setActiveIndex(activeIndex + 1);
    } else if (allGroups && onNextGroup) {
      // Try going to NEXT user
      const idx = allGroups.findIndex((g) => g.user.id === group.user.id);
      if (idx < allGroups.length - 1) {
        onNextGroup(allGroups[idx + 1]);
      } else {
        onClose();
      }
    } else {
      onClose();
    }
  }, [activeIndex, group, allGroups, onNextGroup, onClose]);

  /* requestAnimationFrame-driven story progress. */
  useEffect(() => {
    if (!open || !activeStory || paused) {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      return undefined;
    }

    let cancelled = false;

    if (activeStory.media_type === "video") {
      const tickVideo = () => {
        if (cancelled) return;
        const video = videoRef.current;
        if (video?.duration) {
          setStoryProgress(Math.min((video.currentTime / video.duration) * 100, 100));
        }
        rafRef.current = requestAnimationFrame(tickVideo);
      };

      rafRef.current = requestAnimationFrame(tickVideo);
      return () => {
        cancelled = true;
        if (rafRef.current) cancelAnimationFrame(rafRef.current);
      };
    }

    const startedAt = performance.now() - elapsedMsRef.current;
    const tickImage = (now) => {
      if (cancelled) return;

      const elapsed = now - startedAt;
      elapsedMsRef.current = elapsed;
      const progress = Math.min((elapsed / STORY_DURATION) * 100, 100);
      setStoryProgress(progress);

      if (elapsed >= STORY_DURATION) {
        elapsedMsRef.current = 0;
        goNext();
        return;
      }

      rafRef.current = requestAnimationFrame(tickImage);
    };

    rafRef.current = requestAnimationFrame(tickImage);
    return () => {
      cancelled = true;
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [activeStory?.id, activeStory?.media_type, goNext, open, paused]);

  const completeGesture = useCallback((event) => {
    const state = pointerRef.current;
    if (!state.active) return;

    const dx = (event.clientX || state.startX) - state.startX;
    const dy = (event.clientY || state.startY) - state.startY;
    const isTap = Math.abs(dx) < 10 && Math.abs(dy) < 10;

    try {
      event.currentTarget.releasePointerCapture?.(event.pointerId);
    } catch (_) {}

    pointerRef.current = { active: false, startX: 0, startY: 0, axis: null };
    setDragging(false);
    setPaused(false);

    if (isTap && containerRef.current) {
      const rect = containerRef.current.getBoundingClientRect();
      const ratio = (state.startX - rect.left) / rect.width;
      if (ratio < 0.3) goPrev();
      else goNext();
    } else if (state.axis === "y" && dy > 120) {
      onClose();
    } else if (state.axis === "x" && Math.abs(dx) > 80) {
      if (allGroups && onNextGroup && group) {
        const idx = allGroups.findIndex((g) => g.user.id === group.user.id);
        if (dx > 0) {
          if (idx > 0) {
            onNextGroup(allGroups[idx - 1]);
            setActiveIndex(0);
          }
        } else {
          if (idx < allGroups.length - 1) {
            onNextGroup(allGroups[idx + 1]);
            setActiveIndex(0);
          } else {
            onClose();
          }
        }
      } else {
        onClose();
      }
    }

    setSwipeX(0);
    setSwipeY(0);
    setSwipeScale(1);
  }, [goNext, goPrev, onClose, allGroups, onNextGroup, group]);

  const handleGesturePointerDown = useCallback((event) => {
    if (event.button !== undefined && event.button !== 0) return;

    pointerRef.current = {
      active: true,
      startX: event.clientX,
      startY: event.clientY,
      axis: null,
    };

    setDragging(true);
    setPaused(true);
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }, []);

  const handleGesturePointerMove = useCallback((event) => {
    const state = pointerRef.current;
    if (!state.active) return;

    const dx = event.clientX - state.startX;
    const dy = event.clientY - state.startY;

    if (!state.axis && Math.max(Math.abs(dx), Math.abs(dy)) > 8) {
      state.axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
    }

    if (state.axis === "x") {
      event.preventDefault();
      setSwipeX(dx);
      return;
    }

    if (state.axis === "y" && dy > 0) {
      setSwipeY(dy);
      setSwipeScale(Math.max(1 - dy / 800, 0.85));
    }
  }, []);

  const handleGesturePointerCancel = useCallback((event) => {
    if (!pointerRef.current.active) return;
    try {
      event.currentTarget.releasePointerCapture?.(event.pointerId);
    } catch (_) {}
    pointerRef.current = { active: false, startX: 0, startY: 0, axis: null };
    setDragging(false);
    setPaused(false);
    setSwipeX(0);
    setSwipeY(0);
    setSwipeScale(1);
  }, []);

  const handleSendReply = (e) => {
    if (e) e.preventDefault();
    if (!replyText.trim() || !socket || !isConnected || replyInFlightRef.current) return;
    replyInFlightRef.current = true;

    socket.emit("message:send", {
      content: replyText.trim(),
      receiverId: group.user.id,
      type: "text",
      metadata: {
        storyId: activeStory.id,
        storyUrl: activeStory.image_url
      }
    });

    setReplyText("");
    onClose();
  };

  const handleQuickReaction = (emoji) => {
    if (!socket || !isConnected || replyInFlightRef.current) return;
    replyInFlightRef.current = true;
    
    socket.emit("message:send", {
      content: emoji,
      receiverId: group.user.id,
      type: "text",
      metadata: {
        storyId: activeStory.id,
        storyUrl: activeStory.image_url,
        isReaction: true
      }
    });
    onClose();
  };

  const fetchViewers = async () => {
    if (!activeStory?.id) return;
    setLoadingViewers(true);
    setPaused(true);
    try {
      const res = await storyApi.getViewers(activeStory.id);
      setViewersData(res.data?.viewers || []);
      setShowViewersSheet(true);
    } catch (err) {
      console.error("Failed to fetch story viewers:", err);
    } finally {
      setLoadingViewers(false);
    }
  };

  const handleDeleteStory = async () => {
    if (!activeStory?.id || deleteInFlightRef.current || isDeleting) return;
    deleteInFlightRef.current = true;
    setIsDeleting(true);
    try {
      await storyApi.delete(activeStory.id);
      setShowDeleteConfirm(false);
      onClose();
    } catch (err) {
      console.error("Failed to delete story:", err);
    } finally {
      deleteInFlightRef.current = false;
      setIsDeleting(false);
    }
  };

  if (!open || !group || !activeStory) return null;

  // Parse rich overlay styles
  const overlayData = (() => {
    if (!activeStory?.text_style) return null;
    if (typeof activeStory.text_style === "string") {
      try {
        return JSON.parse(activeStory.text_style);
      } catch (e) {
        return null;
      }
    }
    return activeStory.text_style;
  })();

  const selectedFilter = overlayData?.selectedFilter || "none";
  const adjustments = overlayData?.adjustments || {
    brightness: 100,
    contrast: 100,
    saturate: 100,
    sepia: 0,
    hueRotate: 0,
    blur: 0,
  };
  const imageRotation = overlayData?.imageRotation || 0;

  const getFilterString = () => {
    const base = FILTERS.find(f => f.id === selectedFilter)?.filter || "none";
    const adj = `brightness(${adjustments.brightness}%) contrast(${adjustments.contrast}%) saturate(${adjustments.saturate}%) sepia(${adjustments.sepia}%) hue-rotate(${adjustments.hueRotate}deg) blur(${adjustments.blur}px)`;
    return base === "none" ? adj : `${base} ${adj}`;
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#050505] overflow-hidden">
      <div
        ref={containerRef}
        role="region"
        aria-roledescription="carousel"
        aria-live="polite"
        aria-label={`Stories from ${group.user.username}. Story ${activeIndex + 1} of ${group.stories.length}.`}
        className="relative w-full h-full max-w-[480px] mx-auto bg-black overflow-hidden shadow-2xl flex flex-col items-center justify-center animate-in fade-in duration-300"
        style={{
          transform: `translate3d(${swipeX}px, ${swipeY}px, 0) scale(${swipeScale})`,
          transition: dragging ? "none" : "transform 0.4s cubic-bezier(0.16, 1, 0.3, 1)",
          borderRadius: swipeY > 0 ? "24px" : "0px",
        }}
      >
        {/* Story media & dynamic overlays container */}
        <div className="absolute inset-0 w-full h-full flex items-center justify-center overflow-hidden pointer-events-none">
          {activeStory.media_type === "video" ? (
            <video 
              ref={videoRef}
              src={activeStory.image_url} 
              playsInline 
              muted={isMuted}
              aria-label={`Video story ${activeIndex + 1} from ${group.user.username}`}
              className="w-full h-full object-contain pointer-events-auto"
              style={{
                filter: getFilterString(),
                transform: `rotate(${imageRotation}deg)`,
                transformOrigin: "center center"
              }}
              onEnded={goNext}
            />
          ) : (
            <img
              src={activeStory.image_url}
              alt={`Story ${activeIndex + 1} from ${group.user.username}`}
              className="w-full h-full object-contain pointer-events-auto"
              style={{
                filter: getFilterString(),
                transform: `rotate(${imageRotation}deg)`,
                transformOrigin: "center center"
              }}
              draggable={false}
            />
          )}

          {/* SVG Drawings Overlay */}
          {overlayData?.paths && overlayData.paths.length > 0 && (
            <div className="absolute inset-0 z-10 pointer-events-none">
              <svg className="w-full h-full pointer-events-none" viewBox="0 0 100 100" preserveAspectRatio="none">
                {overlayData.paths.map((path, i) => (
                  <polyline
                    key={i}
                    points={path.points.map(p => `${p.x},${p.y}`).join(" ")}
                    fill="none"
                    stroke={path.color}
                    strokeWidth={path.size / 5}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                ))}
              </svg>
            </div>
          )}

          {/* Dynamic Layers Overlay (text, sticker, image overlays) */}
          {overlayData?.layers?.map((layer) => (
            <div
              key={layer.id}
              className="absolute pointer-events-none select-none p-2 rounded-lg z-20"
              style={{ 
                left: `${layer.x}%`, 
                top: `${layer.y}%`, 
                transform: `translate(-50%, -50%) scale(${layer.scale}) rotate(${layer.rotation}deg)`,
                transformOrigin: "center center"
              }}
            >
              {layer.type === "text" ? (
                <div
                  style={{
                    color: layer.color,
                    fontSize: layer.fontSize,
                    fontWeight: "bold",
                    textShadow: "0 2px 10px rgba(0,0,0,0.5)",
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-word",
                    maxWidth: "250px",
                  }}
                >
                  {layer.content}
                </div>
              ) : layer.type === "image" ? (
                <img
                  src={layer.content}
                  crossOrigin="anonymous"
                  className="max-w-[200px] rounded-2xl shadow-2xl"
                  draggable={false}
                />
              ) : (
                <div className="text-6xl">
                  {layer.content}
                </div>
              )}
            </div>
          ))}
        </div>

        <div
          className="story-gesture-surface absolute inset-0 z-[25]"
          aria-hidden="true"
          onPointerDown={handleGesturePointerDown}
          onPointerMove={handleGesturePointerMove}
          onPointerUp={completeGesture}
          onPointerCancel={handleGesturePointerCancel}
        />

        {/* Progress bars */}
        <div className="absolute inset-x-0 top-0 z-40 flex gap-1 px-2 pt-2" style={{ paddingTop: "calc(env(safe-area-inset-top, 0px) + 8px)" }}>
          {group.stories.map((story, index) => (
            <div key={story.id} className="h-1 flex-1 overflow-hidden rounded-full bg-white/20" aria-hidden="true">
              <div
                className="h-full rounded-full shadow-[0_0_4px_rgba(214,173,91,0.45)]"
                style={
                  index < activeIndex
                    ? { width: "100%", background: "var(--accent-strong)" }
                    : index === activeIndex
                      ? {
                          width: `${storyProgress}%`,
                          background: "var(--accent-metal)",
                          transition: paused ? "none" : "width 80ms linear",
                        }
                      : { width: 0 }
                }
              />
            </div>
          ))}
        </div>

        {/* Header */}
        <div
          className="absolute inset-x-0 top-0 z-30 flex items-center justify-between px-4 w-full"
          style={{ paddingTop: "calc(env(safe-area-inset-top, 0px) + 24px)" }}
        >
          <div className="flex items-center gap-3">
            <Avatar src={group.user.profile_pic} name={group.user.username} size="sm" className="border border-white/20 shadow-md" />
            <div>
              <p className="text-sm font-bold text-white drop-shadow-md">{group.user.username}</p>
              <p className="text-[11px] text-white/70 drop-shadow-sm font-medium">
                {new Date(activeStory.created_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
              </p>
            </div>
          </div>

          {/* Volume and Close Actions */}
          <div className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
            {activeStory.media_type === "video" && (
              <button
                type="button"
                aria-label={isMuted ? "Unmute story video" : "Mute story video"}
                onClick={(e) => { e.stopPropagation(); setIsMuted(!isMuted); }}
                className="flex items-center justify-center rounded-full text-white transition active:scale-90"
                style={{ width: 36, height: 36, background: "rgba(0,0,0,0.3)", backdropFilter: "blur(8px)", border: "1px solid rgba(255,255,255,0.1)" }}
              >
                {isMuted ? <VolumeX size={18} /> : <Volume2 size={18} />}
              </button>
            )}
            <button
              type="button"
              aria-label="Close story viewer"
              onClick={(e) => { e.stopPropagation(); onClose(); }}
              className="flex items-center justify-center rounded-full text-white transition active:scale-90"
              style={{ width: 36, height: 36, background: "rgba(0,0,0,0.3)", backdropFilter: "blur(8px)", border: "1px solid rgba(255,255,255,0.1)" }}
            >
              <X size={20} />
            </button>
          </div>
        </div>

        {/* Bottom gradient */}
        <div className="absolute bottom-0 inset-x-0 h-40 bg-gradient-to-t from-black/80 to-transparent pointer-events-none z-20" />

        {/* Action Bar (Own Story vs External Story) */}
        <div 
          className="absolute bottom-0 inset-x-0 z-40 p-4 flex flex-col gap-4"
          style={{ paddingBottom: "calc(env(safe-area-inset-bottom, 0px) + 16px)" }}
          onClick={(e) => e.stopPropagation()}
        >
          {isOwnStory ? (
            /* Own Story Bottom Toolbar: Viewers, Delete, Share */
            <div className="flex items-center justify-between px-2">
              <button
                onClick={fetchViewers}
                className="flex items-center gap-2 px-4 py-2 rounded-full border border-white/20 bg-white/10 text-white backdrop-blur-md text-xs font-semibold active:scale-95 transition-transform"
              >
                <Eye size={16} />
                <span>{loadingViewers ? "Loading..." : `Viewers (${activeStory.view_count || activeStory.views_count || 0})`}</span>
              </button>

              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    setPaused(true);
                    setShowDeleteConfirm(true);
                  }}
                  className="flex h-9 w-9 items-center justify-center rounded-full border border-red-500/30 bg-red-500/20 text-red-400 backdrop-blur-md active:scale-90 transition-transform"
                  title="Delete Story"
                >
                  <Trash2 size={16} />
                </button>
              </div>
            </div>
          ) : (
            /* External Story Reply Bar */
            <>
              {showReactions && (
                <div className="flex items-center justify-between px-2 animate-in slide-in-from-bottom-4 duration-300">
                  {["😂", "😮", "😍", "😢", "👏", "🔥", "❤️", "🙌"].map(emoji => (
                    <button
                      key={emoji}
                      onClick={() => handleQuickReaction(emoji)}
                      className="text-2xl transition-transform active:scale-125 hover:scale-110"
                    >
                      {emoji}
                    </button>
                  ))}
                </div>
              )}

              <div className="flex items-center gap-3">
                <form 
                  onSubmit={handleSendReply}
                  className="flex-1 flex items-center gap-3 rounded-full border border-white/20 bg-white/10 px-4 py-2.5 backdrop-blur-md"
                >
                  <input
                    value={replyText}
                    onChange={(e) => setReplyText(e.target.value)}
                    onFocus={() => {
                      setPaused(true);
                      setShowReactions(true);
                    }}
                    onBlur={() => {
                      setPaused(false);
                      setTimeout(() => setShowReactions(false), 200);
                    }}
                    placeholder="Send message"
                    className="flex-1 bg-transparent text-sm text-white outline-none placeholder:text-white/50"
                  />
                  {replyText.trim() ? (
                    <button type="submit" className="text-white transition-transform active:scale-90">
                      <Send size={18} />
                    </button>
                  ) : (
                    <button 
                      type="button"
                      onClick={() => setShowReactions(!showReactions)}
                      className="text-white/70"
                    >
                      <Smile size={20} />
                    </button>
                  )}
                </form>
                <button
                  onClick={() => handleQuickReaction("❤️")}
                  className="flex h-10 w-10 items-center justify-center rounded-full border border-white/20 bg-white/10 text-white backdrop-blur-md transition-all active:scale-90"
                >
                  <Heart size={20} />
                </button>
              </div>
            </>
          )}
        </div>

        {/* Viewers Bottom Sheet */}
        {showViewersSheet && (
          <div className="absolute inset-x-0 bottom-0 z-50 rounded-t-3xl bg-zinc-900/95 border-t border-white/10 p-5 shadow-2xl backdrop-blur-xl animate-in slide-in-from-bottom duration-300 max-h-[70vh] flex flex-col">
            <div className="flex items-center justify-between pb-4 border-b border-white/10">
              <div className="flex items-center gap-2">
                <Eye size={18} className="text-accent" />
                <h3 className="text-base font-bold text-white">Story Viewers ({viewersData.length})</h3>
              </div>
              <button
                onClick={() => {
                  setShowViewersSheet(false);
                  setPaused(false);
                }}
                className="p-1 rounded-full text-white/70 hover:text-white"
              >
                <X size={20} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto py-3 flex flex-col gap-3 max-h-[50vh]">
              {viewersData.length === 0 ? (
                <p className="text-center text-sm text-white/50 py-8">No viewers yet</p>
              ) : (
                viewersData.map((viewer) => (
                  <div key={viewer.id} className="flex items-center justify-between py-1">
                    <div className="flex items-center gap-3">
                      <Avatar src={viewer.profile_pic} name={viewer.username} size="sm" />
                      <div>
                        <p className="text-sm font-semibold text-white">{viewer.username}</p>
                        {viewer.viewed_at && (
                          <p className="text-[11px] text-white/50">
                            {new Date(viewer.viewed_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
                          </p>
                        )}
                      </div>
                    </div>
                    {viewer.reaction && (
                      <span className="text-xl">{viewer.reaction}</span>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* Delete Confirmation Modal */}
        {showDeleteConfirm && (
          <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-6 animate-in fade-in duration-200">
            <div className="w-full max-w-xs rounded-2xl bg-zinc-900 border border-white/10 p-5 text-center flex flex-col gap-4 shadow-2xl">
              <h4 className="text-base font-bold text-white">Delete Story?</h4>
              <p className="text-xs text-white/60">This action cannot be undone and will permanently remove this story.</p>
              <div className="flex items-center gap-3 pt-2">
                <button
                  onClick={() => {
                    setShowDeleteConfirm(false);
                    setPaused(false);
                  }}
                  className="flex-1 rounded-xl border border-white/10 py-2.5 text-xs font-semibold text-white hover:bg-white/5"
                >
                  Cancel
                </button>
                <button
                  onClick={handleDeleteStory}
                  disabled={isDeleting}
                  className="flex-1 rounded-xl bg-red-600 py-2.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                >
                  {isDeleting ? "Deleting..." : "Delete"}
                </button>
              </div>
            </div>
          </div>
        )}

      </div>
    </div>
  );
}
