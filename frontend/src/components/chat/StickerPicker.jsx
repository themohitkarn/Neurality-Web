import React, { useRef } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Scissors, X, Smile, Sparkles } from "lucide-react";

export default function StickerPicker({ isOpen, onClose, socket, roomId }) {
  const fileInputRef = useRef(null);

  // Default emoji stickers for the demo
  const defaultStickers = ["😀", "😍", "🔥", "🎉", "✨", "💯", "💀", "👽", "🤖", "👻", "🦄", "🚀"];

  const handleFileSelect = (e) => {
    const file = e.target.files[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = (event) => {
        const base64 = event.target.result;
        if (socket && roomId) {
          socket.emit('chat message', { type: 'sticker', file: base64, roomId });
        }
        onClose();
      };
      reader.readAsDataURL(file);
    }
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <>
          {/* Backdrop */}
          <motion.div 
            initial={{ opacity: 0 }} 
            animate={{ opacity: 1 }} 
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="fixed inset-0 z-[500] bg-black/40 backdrop-blur-sm"
          />

          {/* Bottom Sheet */}
          <motion.div
            initial={{ y: "100%" }}
            animate={{ y: 0 }}
            exit={{ y: "100%" }}
            transition={{ type: "spring", damping: 25, stiffness: 200 }}
            className="fixed bottom-0 left-0 right-0 z-[501] bg-bg-amoled border-t border-white/10 rounded-t-[32px] overflow-hidden flex flex-col max-h-[60vh] lg:max-w-md lg:left-1/2 lg:-translate-x-1/2"
          >
            {/* Handle / Header */}
            <div className="flex items-center justify-between p-4 border-b border-white/5">
              <div className="flex items-center gap-2 text-white">
                <Smile className="text-accent" size={20} />
                <h3 className="font-bold text-lg">Stickers</h3>
              </div>
              <button onClick={onClose} className="p-2 bg-white/5 rounded-full hover:bg-white/10 text-white/50 hover:text-white transition-all">
                <X size={18} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-6">
              
              {/* Cutout Button */}
              <div className="bg-gradient-to-r from-accent/20 to-purple-500/20 border border-accent/30 rounded-2xl p-4 flex flex-col items-center justify-center text-center gap-2 cursor-pointer hover:bg-white/10 transition-all group" onClick={() => fileInputRef.current?.click()}>
                <div className="w-12 h-12 rounded-full bg-accent text-white flex items-center justify-center shadow-lg shadow-accent/20 group-hover:scale-110 transition-transform">
                  <Scissors size={24} />
                </div>
                <div>
                  <h4 className="font-black text-white">Create Cutout</h4>
                  <p className="text-xs text-white/60">Make a custom sticker from your photos</p>
                </div>
                <input 
                  type="file" 
                  ref={fileInputRef} 
                  onChange={handleFileSelect} 
                  className="hidden" 
                  accept="image/*" 
                />
              </div>

              {/* Default Stickers */}
              <div>
                <div className="flex items-center gap-2 mb-3">
                  <Sparkles size={14} className="text-white/40" />
                  <span className="text-xs font-bold text-white/40 uppercase tracking-wider">Trending</span>
                </div>
                <div className="grid grid-cols-4 gap-4">
                  {defaultStickers.map((sticker, idx) => (
                    <button 
                      key={idx}
                      onClick={() => {
                        if (socket && roomId) {
                          socket.emit('chat message', { type: 'sticker', file: sticker, roomId });
                        }
                        onClose();
                      }}
                      className="text-4xl hover:scale-125 active:scale-90 transition-transform flex items-center justify-center aspect-square bg-white/5 rounded-2xl border border-white/5"
                    >
                      {sticker}
                    </button>
                  ))}
                </div>
              </div>

            </div>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
}
