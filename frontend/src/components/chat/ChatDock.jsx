import React, { useState, useRef, useEffect } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  Camera, Mic, Image as ImageIcon,
  Smile, Plus, Send, X, StopCircle, Loader2, Play
} from "lucide-react";

export default function ChatDock({
  onSend,
  onStickers,
  onTyping,
  isConnected,
  isMediaTrayOpen,
  setIsMediaTrayOpen,
  replyTo,
  onCancelReply,
  editingMessage,
  onSaveEdit,
  onCancelEdit
}) {
  const [text, setText] = useState("");
  const [isRecording, setIsRecording] = useState(false);
  const [recordTime, setRecordTime] = useState(0);
  const [pendingVoice, setPendingVoice] = useState(null);
  const [pendingMedia, setPendingMedia] = useState(null);
  const [pendingMediaPreview, setPendingMediaPreview] = useState(null);
  const textareaRef = useRef(null);
  const timerRef = useRef(null);

  const [audioRecorder, setAudioRecorder] = useState(null);
  const mediaInputRef = useRef(null);
  const cameraInputRef = useRef(null);

  useEffect(() => {
    if (editingMessage) {
      setText(editingMessage.content || "");
      textareaRef.current?.focus();
    }
  }, [editingMessage]);

  // Manage object URL lifecycle cleanly so typing doesn't recreate URLs every render
  useEffect(() => {
    if (!pendingMedia) {
      setPendingMediaPreview(null);
      return undefined;
    }
    const url = URL.createObjectURL(pendingMedia);
    setPendingMediaPreview(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [pendingMedia]);

  // Auto-expand textarea
  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
      textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 120)}px`;
    }
  }, [text]);

  const handleSend = (e) => {
    e?.preventDefault();
    if (editingMessage) {
      const trimmedEdit = text.trim();
      if (!trimmedEdit) return;
      onSaveEdit?.(editingMessage.id, trimmedEdit);
      setText("");
      return;
    }
    if (pendingVoice) {
      const voiceBlob = pendingVoice;
      setPendingVoice(null);
      onSend("[Voice Signal]", "voice", { blob: voiceBlob });
      return;
    }
    if (pendingMedia) {
      const file = pendingMedia;
      setPendingMedia(null);
      onSend("[Media Signal]", file.type?.startsWith("video") ? "video" : "image", { file });
      return;
    }
    const trimmed = text.trim();
    if (!trimmed) return;
    setText("");
    onTyping?.(false);
    onSend(trimmed, "text");
  };

  const handleKeyDown = (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSend(e);
    }
  };

  const startRecording = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      const chunks = [];
      recorder.ondataavailable = (e) => chunks.push(e.data);
      recorder.onstop = () => {
        const blob = new Blob(chunks, { type: "audio/ogg; codecs=opus" });
        setPendingVoice(blob);
        setIsRecording(false);
        setRecordTime(0);
        clearInterval(timerRef.current);
      };
      recorder.start();
      setAudioRecorder(recorder);
      setIsRecording(true);
      setRecordTime(0);
      timerRef.current = setInterval(() => setRecordTime((t) => t + 1), 1000);
    } catch (err) {
      console.error("Mic access denied:", err);
    }
  };

  const stopRecording = () => {
    if (audioRecorder) {
      audioRecorder.stop();
      audioRecorder.stream.getTracks().forEach((t) => t.stop());
    }
  };

  const handleMediaSelect = (e) => {
    const file = e.target.files?.[0];
    if (file) {
      setPendingMedia(file);
    }
    e.target.value = "";
  };

  const formatTime = (s) => `${Math.floor(s / 60)}:${(s % 60).toString().padStart(2, "0")}`;
  const canSend = Boolean(text.trim() || pendingVoice || pendingMedia);

  return (
    <div
      className="w-full bg-bg-amoled border-t border-white/5 pt-2"
      style={{ paddingBottom: "max(env(safe-area-inset-bottom, 0px), 8px)" }}
    >
      {/* Edit Preview */}
      <AnimatePresence>
        {editingMessage && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            className="mx-4 mb-2 bg-accent/10 rounded-2xl p-3 border border-accent/20 flex items-center justify-between overflow-hidden"
          >
            <div className="min-w-0">
              <p className="text-[9px] font-black uppercase text-accent tracking-widest">Editing message</p>
              <p className="text-xs text-white/60 truncate">{editingMessage.content}</p>
            </div>
            <button
              type="button"
              onClick={() => {
                setText("");
                onCancelEdit?.();
              }}
              className="p-1.5 min-h-0 bg-white/5 rounded-full hover:bg-white/10 text-white/50 flex-shrink-0"
              aria-label="Cancel edit"
            >
              <X size={14} />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Reply Preview */}
      <AnimatePresence>
        {replyTo && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            className="mx-4 mb-2 bg-white/5 rounded-2xl p-3 border border-white/10 flex items-center justify-between overflow-hidden"
          >
            <div className="min-w-0">
              <p className="text-[9px] font-black uppercase text-accent tracking-widest">Replying to</p>
              <p className="text-xs text-white/50 truncate italic">{replyTo.content}</p>
            </div>
            <button
              type="button"
              onClick={onCancelReply}
              className="p-1.5 min-h-0 bg-white/5 rounded-full hover:bg-white/10 text-white/50 flex-shrink-0"
              aria-label="Cancel reply"
            >
              <X size={14} />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="flex items-end gap-2 px-3">
        {/* Main Dock */}
        <div
          className={`
            flex-1 min-w-0 flex items-end gap-2 bg-white/10 backdrop-blur-xl rounded-[28px] px-3 py-1.5 transition-colors shadow-inner
            ${isRecording ? "bg-accent/10 border border-accent/20" : "border border-white/20 focus-within:bg-white/[0.15] focus-within:border-white/30"}
          `}
        >
          <button
            type="button"
            onClick={() => {
              cameraInputRef.current?.click();
            }}
            aria-label="Capture photo"
            className="w-10 h-10 min-h-0 flex-shrink-0 bg-accent text-white rounded-full flex items-center justify-center active:scale-90 transition-transform shadow-lg shadow-accent/20"
          >
            <Camera size={20} />
          </button>

          {!isRecording && !pendingVoice && !pendingMedia ? (
            <textarea
              ref={textareaRef}
              rows={1}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                onTyping?.(e.target.value.length > 0);
              }}
              onKeyDown={handleKeyDown}
              placeholder={isConnected ? "Neural message..." : "Queued offline message..."}
              className="flex-1 min-w-0 bg-transparent border-none focus:outline-none focus:ring-0 text-[16px] py-2 text-white placeholder-white/30 resize-none max-h-[120px] min-h-0 leading-snug"
            />
          ) : isRecording ? (
            <div className="flex-1 min-w-0 py-2 flex items-center gap-3 overflow-hidden">
              <div className="flex items-center gap-1 h-4">
                {[...Array(12)].map((_, i) => (
                  <motion.div
                    key={i}
                    animate={{ height: [4, 16, 4] }}
                    transition={{ duration: 0.5, repeat: Infinity, delay: i * 0.05 }}
                    className="w-0.5 bg-accent rounded-full"
                  />
                ))}
              </div>
              <span className="text-sm font-black text-white/80">{formatTime(recordTime)}</span>
              <span className="text-[10px] uppercase font-black tracking-widest text-accent animate-pulse">
                Recording Signal...
              </span>
            </div>
          ) : pendingVoice ? (
            <div className="flex-1 min-w-0 flex items-center gap-4 bg-white/5 px-4 py-2 rounded-2xl border border-white/10">
              <button
                type="button"
                onClick={() => setPendingVoice(null)}
                className="w-8 h-8 min-h-0 rounded-full flex items-center justify-center bg-white/10 text-white/40 hover:text-white"
              >
                <X size={16} />
              </button>
              <div className="flex-1 flex items-center gap-2">
                <Play size={14} fill="currentColor" className="text-accent" />
                <div className="flex-1 h-1 bg-white/10 rounded-full overflow-hidden">
                  <motion.div
                    initial={{ width: 0 }}
                    animate={{ width: "100%" }}
                    transition={{ duration: 1.5 }}
                    className="h-full bg-accent"
                  />
                </div>
                <span className="text-[10px] font-black uppercase tracking-widest opacity-40">Audit</span>
              </div>
            </div>
          ) : (
            <div className="flex-1 min-w-0 py-1.5 flex items-center justify-between">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-xl overflow-hidden bg-white/10 border border-white/10 flex-shrink-0">
                  {pendingMediaPreview ? (
                    pendingMedia.type?.startsWith("video") ? (
                      <video src={pendingMediaPreview} muted playsInline preload="metadata" className="w-full h-full object-cover" aria-label="Video attachment preview" />
                    ) : (
                      <img src={pendingMediaPreview} alt="Attachment preview" className="w-full h-full object-cover" />
                    )
                  ) : (
                    <div className="w-full h-full flex items-center justify-center bg-zinc-800">
                      <Loader2 className="animate-spin text-white/20" size={16} />
                    </div>
                  )}
                </div>
                <span className="text-[10px] font-black uppercase tracking-widest text-white/40 truncate">
                  {pendingMedia.type?.startsWith("video") ? "Video Ready" : "Media Ready"}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setPendingMedia(null)}
                className="p-2 min-h-0 text-white/40 hover:text-white flex-shrink-0"
              >
                <X size={16} />
              </button>
            </div>
          )}

          <div className="flex items-center gap-0.5 mb-0.5 flex-shrink-0">
            <input
              type="file"
              ref={mediaInputRef}
              onChange={handleMediaSelect}
              className="hidden"
              accept="image/*,video/*"
            />
            <input
              type="file"
              ref={cameraInputRef}
              onChange={handleMediaSelect}
              className="hidden"
              accept="image/*"
              capture="environment"
            />
            {!text.trim() && !isRecording && !pendingMedia && !pendingVoice && (
              <>
                <button
                  type="button"
                  onClick={startRecording}
                  aria-label="Record voice note"
                  className="p-2 min-h-0 text-white/40 hover:text-white transition-colors"
                >
                  <Mic size={20} />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    mediaInputRef.current?.click();
                  }}
                  aria-label="Attach image or video"
                  className="p-2 min-h-0 text-white/40 hover:text-white transition-colors"
                >
                  <ImageIcon size={20} />
                </button>
              </>
            )}

            {isRecording && (
              <button type="button" onClick={stopRecording} className="p-2 min-h-0 text-accent animate-bounce">
                <StopCircle size={22} />
              </button>
            )}

            {!isRecording && !pendingMedia && !pendingVoice && (
              <>
                <button
                  type="button"
                  onClick={onStickers}
                  aria-label="Open stickers"
                  className="p-2 min-h-0 text-accent/80 hover:text-accent transition-transform hover:scale-110 active:scale-95"
                >
                  <Smile size={22} strokeWidth={2.5} />
                </button>
                <button
                  type="button"
                  onClick={() => setIsMediaTrayOpen?.(!isMediaTrayOpen)}
                  aria-label="Toggle attachments"
                  className="p-2 min-h-0 text-white/40 hover:text-white"
                >
                  <Plus size={20} />
                </button>
              </>
            )}
          </div>
        </div>

        {/* Fixed-width slot avoids squeezing textarea on first character */}
        <button
          type="button"
          onClick={handleSend}
          disabled={!canSend}
          aria-label="Send message"
          className={`w-11 h-11 min-h-0 rounded-full flex items-center justify-center flex-shrink-0 transition-all ${
            canSend
              ? "bg-accent text-white shadow-lg shadow-accent/20 scale-100 opacity-100"
              : "bg-white/5 text-white/20 scale-95 opacity-50 pointer-events-none"
          }`}
        >
          <Send size={18} />
        </button>
      </div>
    </div>
  );
}
