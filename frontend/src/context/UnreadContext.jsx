import { createContext, useContext, useState, useEffect, useCallback } from "react";
import { useSocket } from "./SocketContext";
import { useAuth } from "./AuthContext";
import { chatApi } from "../services/api";

const UnreadContext = createContext(null);

export function UnreadProvider({ children }) {
  const { socket } = useSocket();
  const { token, user } = useAuth();
  const [totalUnread, setTotalUnread] = useState(0);
  const [chatUnreads, setChatUnreads] = useState({}); // conversation_id -> count

  const fetchInitialUnread = useCallback(async () => {
    if (!token) {
      setTotalUnread(0);
      setChatUnreads({});
      return;
    }
    try {
      const { data } = await chatApi.getConversations();
      const conversations = Array.isArray(data?.conversations) ? data.conversations : [];
      const sum = conversations.reduce((acc, conv) => acc + (Number(conv.unread_count) || 0), 0);
      setTotalUnread(sum);

      const unreads = {};
      for (const conv of conversations) {
        const count = Number(conv.unread_count) || 0;
        if (count > 0) {
          unreads[conv.id] = count;
          if (conv.type === "direct") {
            const peer = (conv.members || []).find((m) => String(m.user_id) !== String(user?.id));
            if (peer?.user_id) unreads[`user_${peer.user_id}`] = count;
          } else {
            unreads[`group_${conv.id}`] = count;
          }
        }
      }
      setChatUnreads(unreads);
    } catch (err) {
      if (err.response?.status !== 401) {
        console.error("[Unread] Initial fetch failed", err);
      }
    }
  }, [token, user?.id]);

  useEffect(() => {
    fetchInitialUnread();
  }, [fetchInitialUnread]);

  useEffect(() => {
    if (!socket) return;

    const onUnreadUpdate = (data) => {
      if (typeof data?.total_unread === "number") {
        setTotalUnread(data.total_unread);
      } else {
        setTotalUnread((prev) => prev + 1);
      }

      const key = data?.conversationId || (data?.group_id ? `group_${data.group_id}` : data?.sender_id ? `user_${data.sender_id}` : null);
      if (key) {
        setChatUnreads((prev) => ({
          ...prev,
          [key]: (prev[key] || 0) + 1,
        }));
      }
      fetchInitialUnread();
    };

    const onMessagesRead = () => {
      fetchInitialUnread();
    };

    socket.on("unread_update", onUnreadUpdate);
    socket.on("messages_read", onMessagesRead);

    return () => {
      socket.off("unread_update", onUnreadUpdate);
      socket.off("messages_read", onMessagesRead);
    };
  }, [socket, fetchInitialUnread]);

  const value = {
    totalUnread,
    setTotalUnread,
    chatUnreads,
    setChatUnreads,
    refreshUnread: fetchInitialUnread,
  };

  return (
    <UnreadContext.Provider value={value}>
      {children}
    </UnreadContext.Provider>
  );
}

export function useUnread() {
  const context = useContext(UnreadContext);
  if (!context) throw new Error("useUnread must be used within UnreadProvider");
  return context;
}
