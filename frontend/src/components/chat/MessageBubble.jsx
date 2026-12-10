import React, { useRef } from "react";
import { motion } from "framer-motion";
import { Check, CheckCheck, Loader2, Clock, RefreshCw, Pin } from "lucide-react";
import SharedContentCard from "../SharedContentCard";
import VoiceMessage from "./VoiceMessage";
import { useMedia } from "../../context/MediaContext";

export default function MessageBubble({
  message,
  isMe,
  showStatus,
  isFirstInGroup,
  isLastInGroup,
  onLongPress,
  onReplyClick,
  onRetry
}) {
  const { openMedia } = useMedia();
  const longPressTimerRef = useRef(null);

  const bubbleRadius = isMe
    ? `rounded-[22px] ${isFirstInGroup ? "rounded-tr-lg" : ""} ${isLastInGroup ? "rounded-br-lg" : ""}`
    : `rounded-[22px] ${isFirstInGroup ? "rounded-tl-lg" : ""} ${isLastInGroup ? "rounded-bl-lg" : ""}`;

  const [timeLeft, setTimeLeft] = React.useState(null);

  React.useEffect(() => {
    if (!message.expires_at || message.is_deleted) return undefined;

    const updateTimer = () => {
      const remaining = Math.max(0, Math.floor((new Date(message.expires_at).getTime() - Date.now()) / 1000));
      setTimeLeft(remaining);
    };

    updateTimer();
    const interval = setInterval(updateTimer, 1000);
    return () => clearInterval(interval);
  }, [message.expires_at, message.is_deleted]);

  const clearLongPress = () => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  const startLongPress = () => {
    if (!onLongPress) return;
    clearLongPress();
    longPressTimerRef.current = setTimeout(() => {
      onLongPress(message);
    }, 450);
  };

  const hasReactions = Array.isArray(message.reactions) && message.reactions.length > 0;
  const isImageSticker =
    message.type === "sticker" &&
    typeof message.content === "string" &&
    (message.content.startsWith("data:image") || message.content.startsWith("http") || message.content.startsWith("/"));

  return (
    <div className={`flex flex-col w-full ${isMe ? "items-end" : "items-start"} ${hasReactions ? "mb-3" : "mb-1"}`}>
      <motion.div
        initial={{ opacity: 0, scale: 0.95, y: 5 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        className="max-w-[75%] sm:max-w-[70%] lg:max-w-[65%] relative group"
        onContextMenu={(e) => {
          e.preventDefault();
          if (onLongPress) onLongPress(message);
        }}
        onTouchStart={startLongPress}
        onTouchEnd={clearLongPress}
        onTouchCancel={clearLongPress}
        onTouchMove={clearLongPress}
        whileTap={{ scale: 0.98 }}
      >
        {/* TTL Countdown Overlay */}
        {timeLeft !== null && timeLeft < 3600 && (
          <div className={`absolute top-0 ${isMe ? "-left-8" : "-right-8"} h-full flex items-center`}>
            <div className="flex flex-col items-center gap-0.5 opacity-20 group-hover:opacity-100 transition-opacity">
              <Clock size={10} className={timeLeft < 10 ? "text-rose-500 animate-pulse" : "text-amber-500"} />
              <span className={`text-[8px] font-black tracking-tighter ${timeLeft < 10 ? "text-rose-500" : "text-white"}`}>
                {timeLeft}S
              </span>
            </div>
          </div>
        )}

        {/* Reply Context */}
        {message.reply_to && (
          <div
            onClick={() => onReplyClick && onReplyClick(message.reply_to_id || message.reply_to.id)}
            className={`
              mb-1 px-3 py-1.5 rounded-2xl text-[11px] opacity-40 italic truncate cursor-pointer hover:opacity-60 transition-opacity
              ${isMe ? "bg-white/10 border-r-2 border-accent" : "bg-white/5 border-l-2 border-white/20"}
            `}
          >
            {message.reply_to.is_deleted ? "Message unsent" : message.reply_to.content}
          </div>
        )}

        <div
          className={`
            relative px-4 py-2.5 text-[15px] leading-relaxed shadow-sm transition-colors duration-300
            ${isMe ? "" : "text-zinc-100"}
            ${bubbleRadius}
            ${message.type === "image" || message.type === "video" ? "p-1" : ""}
            ${message.type === "sticker" ? "bg-transparent shadow-none !p-0" : ""}
          `}
          style={{
            background: message.type === "sticker" ? "transparent" : isMe ? "var(--chat-gradient)" : "var(--chat-bubble-bg)",
            color: isMe ? "white" : "var(--chat-text)",
            boxShadow: message.type === "sticker" ? "none" : isMe ? "0 4px 15px -3px var(--chat-accent-opaque)" : "none"
          }}
        >
          {message.type === "image" ? (
            !message.content ? (
              <div className="flex w-[220px] sm:w-[260px] aspect-[4/3] items-center justify-center rounded-xl bg-white/5 px-4 text-center text-xs text-white/55">
                {message.uploadPending ? "Photo queued · will upload when you’re back" : "Photo unavailable"}
              </div>
            ) : (
            <div
              className="relative group/img w-[220px] sm:w-[260px] aspect-[4/3] overflow-hidden rounded-xl bg-white/5 cursor-pointer"
              onClick={() => openMedia(message.content, "image", { username: isMe ? "You" : "Neural Signal" })}
            >
              <img
                src={message.content}
                width={260}
                height={195}
                className="w-full h-full block object-cover transition-transform group-hover/img:scale-105"
                alt="Neural Signal"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-black/60 to-transparent opacity-0 group-hover/img:opacity-100 transition-opacity flex items-end p-3">
                <span className="text-[10px] font-black uppercase tracking-widest">Signal Encrypted</span>
              </div>
            </div>
            )
          ) : message.type === "video" ? (
            message.content ? (
              <div className="relative w-[220px] sm:w-[260px] aspect-video overflow-hidden rounded-xl bg-black">
                <video
                  src={message.content}
                  controls
                  playsInline
                  preload="metadata"
                  className="w-full h-full object-contain"
                />
              </div>
            ) : (
              <div className="flex w-[220px] sm:w-[260px] aspect-video items-center justify-center rounded-xl bg-black px-4 text-center text-xs text-white/55">
                {message.uploadPending ? "Video queued · will upload when you’re back" : "Video unavailable"}
              </div>
            )
          ) : message.type === "voice" ? (
            <VoiceMessage url={message.content} isMe={isMe} />
          ) : message.type === "sticker" ? (
            isImageSticker ? (
              <div className="w-[160px] h-[160px] flex items-center justify-center overflow-hidden rounded-xl">
                <img
                  src={message.content}
                  width={160}
                  height={160}
                  className="w-full h-full object-contain drop-shadow-2xl cursor-pointer hover:scale-105 transition-transform"
                  alt="Sticker"
                  onClick={() => openMedia(message.content, "image", { username: isMe ? "You" : "Neural Signal" })}
                />
              </div>
            ) : (
              <div className="w-20 h-20 flex items-center justify-center text-[64px] drop-shadow-2xl leading-none select-none">
                {message.content}
              </div>
            )
          ) : message.type?.startsWith("shared_") ? (
            <SharedContentCard type={message.type} data={message.content} />
          ) : (
            <p className="whitespace-pre-wrap break-words">{message.content}</p>
          )}
          {(message.is_edited || message.is_pinned) && (
            <div className="mt-1 flex items-center justify-end gap-1.5 text-[9px] uppercase tracking-wider opacity-60">
              {message.is_pinned && (
                <span className="inline-flex items-center gap-0.5">
                  <Pin size={9} /> Pinned
                </span>
              )}
              {message.is_edited && <span>(edited)</span>}
            </div>
          )}

          {/* Reactions Attached Below Bubble */}
          {hasReactions && (
            <div
              className={`
                absolute left-2 right-2 flex ${isMe ? "justify-end" : "justify-start"}
                translate-y-1/2 pointer-events-none z-10
              `}
            >
              <div className="flex gap-1 bg-zinc-900 border border-white/10 rounded-full px-1.5 py-0.5 text-[11px] shadow-xl pointer-events-auto">
                {Object.entries(
                  message.reactions.reduce((acc, r) => {
                    acc[r.emoji] = (acc[r.emoji] || 0) + 1;
                    return acc;
                  }, {})
                ).map(([emoji, count]) => (
                  <span key={emoji} className="flex items-center gap-0.5">
                    {emoji} {count > 1 && <span className="text-[9px] opacity-60">{count}</span>}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Status Indicators */}
        {isMe && (showStatus || message.status === "failed" || message.status === "queued" || message.status === "sending") && (
          <div className={`flex items-center gap-1.5 ${hasReactions ? "mt-3" : "mt-1"} mr-1 justify-end opacity-80`}>
            {message.status === "failed" ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onRetry?.(message);
                }}
                className="min-h-0 px-2 py-0.5 rounded-full bg-rose-500/15 border border-rose-500/30 text-[9px] font-black uppercase tracking-[0.15em] flex items-center gap-1 text-rose-400 hover:bg-rose-500/25 cursor-pointer"
              >
                <RefreshCw size={10} />
                FAILED · RETRY
              </button>
            ) : message.status === "queued" ? (
              <span className="text-[9px] font-black uppercase tracking-[0.2em] flex items-center gap-1 text-amber-400">
                <Clock size={10} /> QUEUED
              </span>
            ) : message.status === "sending" || message.is_optimistic ? (
              <span className="text-[9px] font-black uppercase tracking-[0.2em] flex items-center gap-1">
                <Loader2 size={10} className="animate-spin" /> SENDING
              </span>
            ) : (
              <div className="flex items-center gap-1 opacity-75">
                <span className="text-[9px] font-black uppercase tracking-[0.2em]">
                  {message.is_read ? "SEEN" : "SENT"}
                </span>
                {message.is_read ? <CheckCheck size={12} className="text-accent" /> : <Check size={12} />}
              </div>
            )}
          </div>
        )}
      </motion.div>
    </div>
  );
}
