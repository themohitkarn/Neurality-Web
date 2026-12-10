import React from "react";
import { AnimatePresence, motion } from "framer-motion";
import MessageBubble from "./MessageBubble";
import { X, ArrowDown } from "lucide-react";

export default function MessageArea({
  messages,
  user,
  chatSummary,
  onCloseSummary,
  setReactingTo,
  onReplyClick,
  onRetry,
  onScroll,
  showNewMessagesPill,
  onJumpToBottom,
  messagesEndRef,
  chatContainerRef
}) {
  return (
    <div className="relative flex-1 min-h-0 flex flex-col">
      <div
        ref={chatContainerRef}
        onScroll={onScroll}
        className="flex-1 min-h-0 overflow-y-auto px-3 py-4 sm:px-4 sm:py-6 space-y-3 sm:space-y-4 no-scrollbar bg-[url('/grid-dark.svg')] tracking-wide"
      >
        <AnimatePresence>
          {chatSummary && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              className="mb-6 p-4 bg-accent/5 border border-accent/10 rounded-3xl relative overflow-hidden"
            >
              <button
                type="button"
                onClick={onCloseSummary}
                className="absolute top-3 right-3 min-h-0 text-white/20 hover:text-white"
              >
                <X size={14} />
              </button>
              <p className="text-[10px] uppercase font-black tracking-widest text-accent mb-1">Neural Summary</p>
              <p className="text-xs text-white/70 italic leading-relaxed">"{chatSummary}"</p>
            </motion.div>
          )}
        </AnimatePresence>

        {messages.map((msg, i) => {
          const isFirst = i === 0 || messages[i - 1].sender_id !== msg.sender_id;
          const isLast = i === messages.length - 1 || messages[i + 1].sender_id !== msg.sender_id;
          const stableKey = msg.clientKey || msg.tempId || msg.client_message_id || msg.id || i;

          return (
            <div key={stableKey} id={`msg-${msg.id}`}>
              <MessageBubble
                message={msg}
                isMe={msg.sender_id === user?.id}
                isFirstInGroup={isFirst}
                isLastInGroup={isLast}
                showStatus={isLast && msg.sender_id === user?.id}
                onLongPress={setReactingTo}
                onReplyClick={onReplyClick}
                onRetry={onRetry}
              />
            </div>
          );
        })}

        <div ref={messagesEndRef} className="h-4" />
      </div>

      <AnimatePresence>
        {showNewMessagesPill && (
          <motion.button
            type="button"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 8 }}
            onClick={onJumpToBottom}
            className="absolute bottom-3 left-1/2 -translate-x-1/2 z-30 min-h-0 px-4 py-2 rounded-full bg-accent text-white text-xs font-bold shadow-lg shadow-accent/30 flex items-center gap-1.5"
          >
            <span>New messages</span>
            <ArrowDown size={14} />
          </motion.button>
        )}
      </AnimatePresence>
    </div>
  );
}
