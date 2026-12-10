import { useState, useRef, useEffect, useCallback } from "react";
import { useLocation, useParams, useNavigate } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { useSocket } from "../context/SocketContext";
import { useCall } from "../context/CallContext";
import { chatApi, getErrorMessage } from "../services/api";
import { createClientMessageId } from "../services/communication";
import { useToast } from "../context/ToastContext";

// Modular Neural Components
import ChatHeader from "../components/chat/ChatHeader";
import MessageArea from "../components/chat/MessageArea";
import ChatDock from "../components/chat/ChatDock";
import ChatDetails from "../components/chat/ChatDetails";
import OverlayManager from "../components/chat/OverlayManager";
import InboxList from "../components/chat/InboxList";
import MessageRequestsPanel from "../components/MessageRequestsPanel";
import EmptyState from "../components/EmptyState";
import ThemeSelector from "../components/chat/ThemeSelector";
import DisappearingMessagesSelector from "../components/chat/DisappearingMessagesSelector";
import StickerPicker from "../components/chat/StickerPicker";
import { useTheme } from "../context/ThemeContext";

import { useUnread } from "../context/UnreadContext";

import { Settings, Users, Search, Pin, X } from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";

function normalizeMessageList(serverMessages, queuedMessages, currentUserId) {
  const byClientId = new Map();
  const result = (serverMessages || []).map((m) => {
    const clientId = m.client_message_id || m.tempId;
    const item = {
      ...m,
      clientKey: clientId || m.id,
      tempId: clientId || undefined,
      is_mine: String(m.sender_id) === String(currentUserId),
      is_optimistic: false,
      status: "sent",
    };
    if (clientId) byClientId.set(String(clientId), true);
    return item;
  });

  for (const qm of queuedMessages || []) {
    const qClientId = qm.client_message_id || qm.tempId || qm.id;
    if (qClientId && byClientId.has(String(qClientId))) continue;
    if (result.some((m) => String(m.id) === String(qm.id))) continue;
    result.push(qm);
  }
  return result;
}

function reconcileIncomingMessage(prev, incoming, currentUserId) {
  const incomingClientId = incoming.client_message_id || incoming.tempId;
  const normalized = {
    ...incoming,
    is_mine: String(incoming.sender_id) === String(currentUserId),
    is_optimistic: false,
    status: "sent",
  };

  const existingByIdIdx = prev.findIndex(
    (m) => !m.is_optimistic && m.id && normalized.id && String(m.id) === String(normalized.id)
  );
  if (existingByIdIdx !== -1) {
    const updated = [...prev];
    const prevItem = updated[existingByIdIdx];
    updated[existingByIdIdx] = {
      ...prevItem,
      ...normalized,
      clientKey: prevItem.clientKey || incomingClientId || normalized.id,
      tempId: prevItem.tempId || incomingClientId,
    };
    return updated;
  }

  if (incomingClientId) {
    const existingByClientIdx = prev.findIndex(
      (m) =>
        (m.tempId && String(m.tempId) === String(incomingClientId)) ||
        (m.client_message_id && String(m.client_message_id) === String(incomingClientId))
    );
    if (existingByClientIdx !== -1) {
      const updated = [...prev];
      const prevItem = updated[existingByClientIdx];
      updated[existingByClientIdx] = {
        ...prevItem,
        ...normalized,
        clientKey: prevItem.clientKey || String(incomingClientId),
        tempId: String(incomingClientId),
      };
      return updated;
    }
  }

  return [
    ...prev,
    {
      ...normalized,
      clientKey: incomingClientId ? String(incomingClientId) : String(normalized.id),
      tempId: incomingClientId ? String(incomingClientId) : undefined,
    },
  ];
}

export default function Chat() {
  const { user } = useAuth();
  const { injectChatTheme } = useTheme();
  const { socket, isConnected, commService } = useSocket();
  const { initiateCall } = useCall();
  const { showToast } = useToast();
  const { refreshUnread } = useUnread();
  const { conversationId: urlConvId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();

  // ── States ──
  const [contacts, setContacts] = useState([]);
  const [selectedContact, setSelectedContact] = useState(null);
  const [messages, setMessages] = useState([]);
  const [requests, setRequests] = useState({ incoming: [], outgoing: [] });
  const [requestActionKey, setRequestActionKey] = useState(null);
  const [contactSearch, setContactSearch] = useState("");
  const [typingUserId, setTypingUserId] = useState(null);
  const [replyTo, setReplyTo] = useState(null);
  const [editingMessage, setEditingMessage] = useState(null);
  const [pinnedMessages, setPinnedMessages] = useState([]);
  const [reactingTo, setReactingTo] = useState(null);
  const [isVanishMode] = useState(false);
  const [suggestions, setSuggestions] = useState([]);
  const [chatSummary, setChatSummary] = useState(null);
  const [conversationId, setConversationId] = useState(urlConvId || null);
  const [chatSettings, setChatSettings] = useState({});
  const [activeTheme, setActiveTheme] = useState("default");
  const [isMediaTrayOpen, setIsMediaTrayOpen] = useState(false);
  const [showNewMessagesPill, setShowNewMessagesPill] = useState(false);
  const [viewportHeight, setViewportHeight] = useState(() =>
    typeof window !== "undefined" && window.visualViewport ? window.visualViewport.height : null
  );

  // UI States
  const isThreadOpen = !!urlConvId || !!selectedContact;
  const isDetailsOpen = location.pathname.endsWith("/details");
  const [isThemeOpen, setIsThemeOpen] = useState(false);
  const [isVanishOpen, setIsVanishOpen] = useState(false);
  const [activeVanish, setActiveVanish] = useState(0);
  const [activeSidebarTab, setActiveSidebarTab] = useState("chats");
  const [isGroupCreatorOpen, setIsGroupCreatorOpen] = useState(false);
  const [isStickerPickerOpen, setIsStickerPickerOpen] = useState(false);

  const messagesEndRef = useRef(null);
  const chatContainerRef = useRef(null);
  const selectedContactRef = useRef(null);
  const conversationIdRef = useRef(conversationId);
  const isNearBottomRef = useRef(true);
  const shouldSnapBottomRef = useRef(true);
  const prevMsgCountRef = useRef(0);
  const consumedCallStateRef = useRef(null);

  useEffect(() => {
    selectedContactRef.current = selectedContact;
  }, [selectedContact]);

  useEffect(() => {
    conversationIdRef.current = conversationId;
  }, [conversationId]);

  useEffect(() => {
    if (urlConvId && String(urlConvId) !== String(conversationIdRef.current)) {
      setConversationId(urlConvId);
      shouldSnapBottomRef.current = true;
    }
  }, [urlConvId]);

  // ── VisualViewport keyboard sizing on mobile ──
  useEffect(() => {
    const vv = typeof window !== "undefined" ? window.visualViewport : null;
    if (!vv) return undefined;
    const syncViewport = () => {
      setViewportHeight(vv.height);
      if (isNearBottomRef.current && chatContainerRef.current) {
        requestAnimationFrame(() => {
          if (chatContainerRef.current) {
            chatContainerRef.current.scrollTop = chatContainerRef.current.scrollHeight;
          }
        });
      }
    };
    syncViewport();
    vv.addEventListener("resize", syncViewport);
    vv.addEventListener("scroll", syncViewport);
    return () => {
      vv.removeEventListener("resize", syncViewport);
      vv.removeEventListener("scroll", syncViewport);
    };
  }, []);

  // ── Global Shell Fix (Hiding Navbar for entire Chat route) ──
  useEffect(() => {
    document.body.classList.add("chat-active");
    return () => {
      document.body.classList.remove("chat-active");
      document.body.classList.remove("chat-thread-active");
    };
  }, []);

  useEffect(() => {
    if (isThreadOpen) {
      document.body.classList.add("chat-thread-active");
    } else {
      document.body.classList.remove("chat-thread-active");
    }
  }, [isThreadOpen]);

  // Register media uploader so CommSDK can upload queued offline media automatically on reconnect
  const uploadChatMedia = useCallback(async ({ file, fileName, conversationId: cid, targetUserId }) => {
    let targetConvId = cid;
    if (!targetConvId && targetUserId) {
      const dmRes = await chatApi.getMessages(targetUserId);
      targetConvId = dmRes?.data?.conversation?.id;
      if (targetConvId) {
        setConversationId((prev) => prev || targetConvId);
        conversationIdRef.current = conversationIdRef.current || targetConvId;
      }
    }
    if (!targetConvId) {
      throw new Error("Conversation could not be established for media upload.");
    }
    const formData = new FormData();
    formData.append("file", file, fileName || file?.name || "media");
    formData.append("conversation_id", targetConvId);
    const res = await chatApi.upload(formData);
    return { url: res.data.url, conversationId: targetConvId };
  }, []);

  useEffect(() => {
    if (!commService) return undefined;
    commService.setMediaUploader(uploadChatMedia);
    return () => commService.setMediaUploader(null);
  }, [commService, uploadChatMedia]);

  // ── Logic Core ──
  const refreshSidebar = useCallback(async () => {
    try {
      const [convsRes, reqsRes] = await Promise.all([chatApi.getConversations(), chatApi.getMessageRequests()]);
      const convs = convsRes?.data?.conversations || [];
      const mappedContacts = convs.map((c) => {
        const settings = c.chat_settings?.[0] || {};
        if (c.type === "direct") {
          const other = c.members.find((m) => m.user_id !== user?.id);
          const alias = settings.nickname_peer || other?.user?.username;
          return {
            ...other?.user,
            name: alias,
            nickname_peer: settings.nickname_peer,
            conversationId: c.id,
            unread_count: c.unread_count,
            last_message: c.messages?.[0],
            is_group: false,
          };
        }
        return { ...c, group_pic: c.group_pic || c.avatar || null, is_group: true, conversationId: c.id, nickname_peer: settings.nickname_peer };
      });
      setContacts(mappedContacts);
      setRequests(reqsRes?.data || { incoming: [], outgoing: [] });

      if (urlConvId && !selectedContactRef.current) {
        const match = mappedContacts.find((c) => String(c.conversationId) === String(urlConvId));
        if (match) setSelectedContact(match);
      } else if (!urlConvId && location.state?.selectUser) {
        const passedUser = location.state.selectUser;
        const existingConv = mappedContacts.find((c) => !c.is_group && String(c.id) === String(passedUser.id));
        const nextState = location.state?.initiateCall ? { initiateCall: location.state.initiateCall } : null;
        if (existingConv) {
          navigate(`/chat/${existingConv.conversationId}`, { replace: true, state: nextState });
        } else {
          setSelectedContact(passedUser);
          navigate("/chat", { replace: true, state: nextState });
        }
      }
    } catch (err) {
      console.error(err);
      // Fallback rehydration if initial sidebar request fails while offline on a thread URL
      if (urlConvId && !selectedContactRef.current && commService) {
        const queued = commService.getQueuedMessages({ conversationId: urlConvId });
        if (queued.length > 0) {
          setSelectedContact({
            id: queued[0].receiverId || null,
            username: queued[0].recipientUsername || "Conversation",
            conversationId: urlConvId,
            is_group: Boolean(queued[0].groupId),
          });
          setMessages((prev) => normalizeMessageList(prev, queued, user?.id));
        }
      }
    }
  }, [user, urlConvId, location.state, navigate, commService]);

  useEffect(() => {
    const callType = location.state?.initiateCall;
    if (!callType || !selectedContact) return;

    const requestKey = `${location.key}:${selectedContact.id}:${callType}`;
    if (consumedCallStateRef.current === requestKey) return;
    consumedCallStateRef.current = requestKey;

    initiateCall(selectedContact, callType);
    const nextState = { ...location.state };
    delete nextState.initiateCall;
    navigate(location.pathname, {
      replace: true,
      state: Object.keys(nextState).length ? nextState : null,
    });
  }, [initiateCall, location.key, location.pathname, location.state, navigate, selectedContact]);

  const handleRequestResponse = async (requestItem, action) => {
    const requestKey = `${action}-${requestItem.id}`;
    setRequestActionKey(requestKey);
    try {
      const respond = action === "accepted" ? chatApi.acceptRequest : chatApi.rejectRequest;
      await respond({ request_id: requestItem.id });
      await refreshSidebar();
      showToast(action === "accepted" ? "Message request accepted." : "Message request rejected.", "success");

      if (action === "accepted") {
        const requester = requestItem.sender || requestItem.receiver;
        setSelectedContact({ ...requester, is_group: false, can_message: true, message_request_status: "accepted" });
        setConversationId(null);
        navigate("/chat", { replace: true, state: null });
      }
    } catch (err) {
      showToast(getErrorMessage(err), "error");
    } finally {
      setRequestActionKey(null);
    }
  };

  const handleSelectRequestContact = (contact) => {
    setSelectedContact({ ...contact, is_group: false });
    setConversationId(contact.conversationId || null);
    navigate("/chat", { replace: true, state: null });
  };

  const filteredContacts = contactSearch.trim()
    ? contacts.filter((contact) => [contact.name, contact.username, contact.full_name]
      .filter(Boolean)
      .some((value) => value.toLowerCase().includes(contactSearch.trim().toLowerCase())))
    : contacts;

  const loadMessages = useCallback(
    async (contact) => {
      if (!contact) return;
      shouldSnapBottomRef.current = true;
      setShowNewMessagesPill(false);

      const fallbackCid = contact.conversationId || (contact.is_group ? contact.id : urlConvId);
      const initialQueued =
        commService?.getQueuedMessages({ conversationId: fallbackCid, contactId: contact.id }) || [];

      if (initialQueued.length > 0) {
        setMessages((prev) => normalizeMessageList(prev, initialQueued, user?.id));
      }

      try {
        const res = contact.is_group
          ? await chatApi.getGroupMessages(contact.conversationId || contact.id)
          : await chatApi.getMessages(contact.id);
        const data = res?.data || {};
        const resolvedConvId = data.conversation?.id || fallbackCid || null;
        setConversationId(resolvedConvId);
        conversationIdRef.current = resolvedConvId;

        const queuedForThread =
          commService?.getQueuedMessages({ conversationId: resolvedConvId, contactId: contact.id }) || [];
        setMessages(normalizeMessageList(data.messages || [], queuedForThread, user?.id));

        const settings = data.conversation?.settings || {};
        setPinnedMessages(data.conversation?.pinned_messages || []);
        setChatSettings(settings);
        if (settings.theme_color) {
          injectChatTheme(settings.theme_color);
          setActiveTheme(settings.theme_color);
        } else if (settings.theme_id) {
          injectChatTheme(settings.theme_id);
          setActiveTheme(settings.theme_id);
        } else {
          const defaultTheme = user?.settings?.default_chat_theme || "default";
          injectChatTheme(defaultTheme);
          setActiveTheme(defaultTheme);
        }
        setActiveVanish(settings.disappearing_timer ?? (user?.settings?.default_disappearing_timer || 0));

        if (resolvedConvId) {
          commService?.emit("conversation:join", resolvedConvId);
          const unreadIncomingIds = (data.messages || [])
            .filter((m) => String(m.sender_id) !== String(user?.id) && !m.is_read && m.id && !m.is_optimistic)
            .map((m) => m.id)
            .slice(-100);
          if (unreadIncomingIds.length > 0) {
            commService?.markAsSeen(resolvedConvId, unreadIncomingIds);
            refreshUnread?.();
          }
        }
      } catch (err) {
        console.error(err);
        if (initialQueued.length > 0) {
          setMessages((prev) => normalizeMessageList(prev, initialQueued, user?.id));
        }
      }
    },
    [commService, injectChatTheme, refreshUnread, urlConvId, user?.id, user?.settings?.default_chat_theme, user?.settings?.default_disappearing_timer]
  );

  useEffect(() => {
    refreshSidebar();
  }, [refreshSidebar]);

  useEffect(() => {
    if (selectedContact) loadMessages(selectedContact);
  }, [selectedContact, loadMessages]);

  // ── Socket Event Lifecycle (re-joins room on reconnect + strict conversation filtering) ──
  useEffect(() => {
    if (!commService) return undefined;

    const onConnect = () => {
      const activeCid = conversationIdRef.current || selectedContactRef.current?.conversationId;
      if (activeCid) {
        commService.emit("conversation:join", activeCid);
      }
    };

    const onReceive = (msg) => {
      const activeCid = conversationIdRef.current || selectedContactRef.current?.conversationId;
      const incomingClientId = msg.client_message_id || msg.tempId;
      const belongsToOpenConv = activeCid && msg.conversation_id && String(msg.conversation_id) === String(activeCid);

      if (belongsToOpenConv) {
        setMessages((prev) => reconcileIncomingMessage(prev, msg, user?.id));
        if (String(msg.sender_id) !== String(user?.id) && msg.id && !msg.is_optimistic) {
          commService.markAsSeen(activeCid, [msg.id]);
          refreshUnread?.();
        }
      } else if (!activeCid && incomingClientId) {
        setMessages((prev) => {
          const matchesLocal = prev.some(
            (m) =>
              ((m.client_message_id && String(m.client_message_id) === String(incomingClientId)) ||
                (m.tempId && String(m.tempId) === String(incomingClientId))) &&
              (!m.conversation_id || String(m.conversation_id) === String(msg.conversation_id))
          );
          if (!matchesLocal) return prev;
          if (msg.conversation_id) {
            setConversationId(msg.conversation_id);
            conversationIdRef.current = msg.conversation_id;
            commService.emit("conversation:join", msg.conversation_id);
          }
          return reconcileIncomingMessage(prev, msg, user?.id);
        });
      }

      refreshSidebar();
    };

    const onDeleted = ({ messageId }) => {
      setMessages((prev) => prev.filter((m) => String(m.id) !== String(messageId)));
      setPinnedMessages((prev) => prev.filter((p) => String(p.id) !== String(messageId)));
      refreshSidebar();
    };

    const onDeletedForMe = ({ messageId }) => {
      setMessages((prev) => prev.filter((m) => String(m.id) !== String(messageId)));
      setPinnedMessages((prev) => prev.filter((p) => String(p.id) !== String(messageId)));
    };

    const onUpdated = ({ messageId, content }) => {
      setMessages((prev) =>
        prev.map((m) => (String(m.id) === String(messageId) ? { ...m, content, is_edited: true } : m))
      );
      setPinnedMessages((prev) =>
        prev.map((p) => (String(p.id) === String(messageId) ? { ...p, content, is_edited: true } : p))
      );
    };

    const onPinned = ({ conversationId: pinCid, messageId, pinned, message }) => {
      const activeCid = conversationIdRef.current || selectedContactRef.current?.conversationId;
      if (pinCid && activeCid && String(pinCid) !== String(activeCid)) return;
      setMessages((prev) =>
        prev.map((m) => (String(m.id) === String(messageId) ? { ...m, is_pinned: Boolean(pinned) } : m))
      );
      setPinnedMessages((prev) => {
        if (!pinned) return prev.filter((p) => String(p.id) !== String(messageId));
        if (prev.some((p) => String(p.id) === String(messageId))) return prev;
        if (message) return [message, ...prev];
        return prev;
      });
    };

    const onSeenUpdate = ({ conversationId: seenCid, messageIds }) => {
      const activeCid = conversationIdRef.current || selectedContactRef.current?.conversationId;
      if (seenCid && activeCid && String(seenCid) !== String(activeCid)) return;
      const idSet = new Set((messageIds || []).map(String));
      if (!idSet.size) return;
      setMessages((prev) =>
        prev.map((m) => (idSet.has(String(m.id)) ? { ...m, is_read: true } : m))
      );
    };

    const onReactionUpdate = ({ messageId, reactions }) => {
      setMessages((prev) => prev.map((m) => (String(m.id) === String(messageId) ? { ...m, reactions } : m)));
    };

    const onTyping = (d) => {
      const activeCid = conversationIdRef.current || selectedContactRef.current?.conversationId;
      if (activeCid && String(d.conversationId) === String(activeCid) && String(d.userId) !== String(user?.id)) {
        setTypingUserId(d.isTyping ? d.userId : null);
      }
    };

    const onAiSuggestions = (d) => {
      if (selectedContactRef.current && String(d.senderId) === String(selectedContactRef.current.id)) {
        setSuggestions(d.suggestions || []);
      }
    };

    const onError = (err) => {
      console.error("[Socket Error]", err);
    };

    const onSettingsSync = (data) => {
      const activeCid = conversationIdRef.current || urlConvId;
      if (activeCid && String(data.conversationId) === String(activeCid)) {
        setChatSettings((prev) => ({
          ...prev,
          [data.key === "theme_id" ? "theme_color" : data.key]: data.value,
        }));
        if (data.key === "theme_id" || data.key === "theme_color") {
          injectChatTheme(data.value);
          setActiveTheme(data.value);
        }
        if (data.key === "disappearing_timer") setActiveVanish(data.value);
        if (data.key === "nickname_peer") {
          setContacts((prev) =>
            prev.map((c) =>
              String(c.conversationId) === String(data.conversationId)
                ? { ...c, name: data.value || c.username, nickname_peer: data.value }
                : c
            )
          );
          setSelectedContact((prev) =>
            prev && String(prev.conversationId) === String(data.conversationId)
              ? { ...prev, name: data.value || prev.username, nickname_peer: data.value }
              : prev
          );
        }
      }
    };

    const onBlocked = (data) => {
      if (selectedContactRef.current?.id === data.blockerId || selectedContactRef.current?.id === data.blockedId) {
        navigate("/chat");
        refreshSidebar();
      }
    };

    const onQueueItemSent = ({ tempId, response }) => {
      if (response?.message) {
        const activeCid = conversationIdRef.current || selectedContactRef.current?.conversationId;
        const responseCid = response.message.conversation_id;
        if (activeCid && responseCid && String(activeCid) !== String(responseCid)) {
          refreshSidebar();
          return;
        }
        if (!conversationIdRef.current && response.message.conversation_id) {
          setConversationId(response.message.conversation_id);
          conversationIdRef.current = response.message.conversation_id;
        }
        setMessages((prev) =>
          reconcileIncomingMessage(prev, { ...response.message, client_message_id: tempId }, user?.id)
        );
      } else {
        setMessages((prev) =>
          prev.map((m) =>
            m.tempId === tempId || m.id === tempId ? { ...m, status: "sent", is_optimistic: false } : m
          )
        );
      }
      refreshSidebar();
    };

    const onQueueItemFailed = ({ tempId }) => {
      setMessages((prev) =>
        prev.map((m) =>
          m.tempId === tempId || m.client_message_id === tempId || m.id === tempId
            ? { ...m, status: "failed", is_optimistic: true }
            : m
        )
      );
    };

    const onQueueItemUpdated = (entry) => {
      setMessages((prev) =>
        prev.map((m) =>
          m.tempId === entry.tempId || m.id === entry.tempId
            ? {
                ...m,
                status: entry.status,
                content: entry.display?.content || m.content,
              }
            : m
        )
      );
    };

    const onUnreadSocket = () => {
      refreshSidebar();
      refreshUnread?.();
    };

    commService.on("connect", onConnect);
    commService.on("message:received", onReceive);
    commService.on("message:deleted", onDeleted);
    commService.on("message:deleted_for_me", onDeletedForMe);
    commService.on("message:updated", onUpdated);
    commService.on("message:pinned", onPinned);
    commService.on("message:seen_update", onSeenUpdate);
    commService.on("reaction:update", onReactionUpdate);
    commService.on("message:typing", onTyping);
    commService.on("ai:suggestions", onAiSuggestions);
    commService.on("error", onError);
    commService.on("unread_update", onUnreadSocket);
    commService.on("messages_read", onUnreadSocket);
    commService.on("settings:sync", onSettingsSync);
    commService.on("privacy:blocked", onBlocked);

    commService.onLocal("queue:item_sent", onQueueItemSent);
    commService.onLocal("queue:item_failed", onQueueItemFailed);
    commService.onLocal("queue:item_updated", onQueueItemUpdated);

    return () => {
      commService.off("connect", onConnect);
      commService.off("message:received", onReceive);
      commService.off("message:deleted", onDeleted);
      commService.off("message:deleted_for_me", onDeletedForMe);
      commService.off("message:updated", onUpdated);
      commService.off("message:pinned", onPinned);
      commService.off("message:seen_update", onSeenUpdate);
      commService.off("reaction:update", onReactionUpdate);
      commService.off("message:typing", onTyping);
      commService.off("ai:suggestions", onAiSuggestions);
      commService.off("error", onError);
      commService.off("unread_update", onUnreadSocket);
      commService.off("messages_read", onUnreadSocket);
      commService.off("settings:sync", onSettingsSync);
      commService.off("privacy:blocked", onBlocked);

      commService.offLocal("queue:item_sent", onQueueItemSent);
      commService.offLocal("queue:item_failed", onQueueItemFailed);
      commService.offLocal("queue:item_updated", onQueueItemUpdated);
    };
  }, [commService, user?.id, urlConvId, injectChatTheme, refreshSidebar, refreshUnread, navigate]);

  const handleSendMessage = async (content, type = "text", metadata = {}) => {
    if (!content || !selectedContact) return;

    const tempId = createClientMessageId();
    const isMediaType = type === "image" || type === "video" || type === "voice";
    const attachment = metadata.file || metadata.blob || null;
    const localPreviewUrl =
      isMediaType && attachment ? URL.createObjectURL(attachment) : content;

    let activeConvId = conversationIdRef.current || selectedContact.conversationId || null;

    const optimisticEntry = {
      id: tempId,
      tempId,
      client_message_id: tempId,
      clientKey: tempId,
      conversation_id: activeConvId,
      content: localPreviewUrl,
      sender_id: user.id,
      is_mine: true,
      is_optimistic: true,
      status: isConnected ? "sending" : "queued",
      reply_to: replyTo,
      reply_to_id: replyTo?.id,
      type,
      created_at: new Date().toISOString(),
    };

    shouldSnapBottomRef.current = false;
    setMessages((prev) => [...prev, optimisticEntry]);
    setReplyTo(null);

    const messageData = {
      tempId,
      conversationId: activeConvId,
      content: localPreviewUrl,
      type,
      receiverId: selectedContact.is_group ? undefined : selectedContact.id,
      groupId: selectedContact.is_group ? selectedContact.id : undefined,
      isVanish: isVanishMode,
      replyToId: replyTo?.id,
    };

    const onSuccess = (res) => {
      if (isMediaType && localPreviewUrl.startsWith("blob:")) {
        URL.revokeObjectURL(localPreviewUrl);
      }
      if (res?.request && !res?.message) {
        setMessages((prev) =>
          prev.map((m) =>
            m.tempId === tempId || m.id === tempId ? { ...m, status: "sent", is_optimistic: false } : m
          )
        );
        showToast(res.error || "Message sent as a request.", "info");
        refreshSidebar();
        return;
      }
      if (!conversationIdRef.current && res?.message?.conversation_id) {
        setConversationId(res.message.conversation_id);
        conversationIdRef.current = res.message.conversation_id;
        commService.emit("conversation:join", res.message.conversation_id);
      }
      setMessages((prev) =>
        reconcileIncomingMessage(prev, { ...res.message, client_message_id: tempId }, user?.id)
      );
      refreshSidebar();
    };

    const onFail = () => {
      setMessages((prev) =>
        prev.map((m) =>
          m.tempId === tempId || m.id === tempId ? { ...m, status: "failed", is_optimistic: true } : m
        )
      );
    };

    // Offline path: queue both text & media durably so they survive reload & auto-send on reconnect
    if (!isConnected) {
      await commService.queueMessage(messageData, onSuccess, onFail, {
        ownerUserId: user.id,
        uploadPending: Boolean(isMediaType && attachment),
        file: attachment,
        fileName: attachment?.name || (type === "voice" ? "voice.ogg" : "media"),
        mimeType: attachment?.type,
        targetUserId: selectedContact.is_group ? undefined : selectedContact.id,
        display: {
          ...optimisticEntry,
          recipientUsername: selectedContact.username,
          receiverId: selectedContact.is_group ? undefined : selectedContact.id,
          groupId: selectedContact.is_group ? selectedContact.id : undefined,
        },
      });
      return;
    }

    // Online upload for image, video, or voice before emitting socket message
    let payloadToSend = { ...messageData };
    if (isMediaType && attachment) {
      try {
        const uploaded = await uploadChatMedia({
          file: attachment,
          fileName: attachment.name || (type === "voice" ? "voice.ogg" : "media"),
          conversationId: activeConvId,
          targetUserId: selectedContact.is_group ? undefined : selectedContact.id,
        });
        activeConvId = uploaded.conversationId || activeConvId;
        payloadToSend = {
          ...payloadToSend,
          conversationId: activeConvId,
          content: uploaded.url,
        };
        setMessages((prev) =>
          prev.map((m) =>
            m.tempId === tempId ? { ...m, content: uploaded.url, conversation_id: activeConvId } : m
          )
        );
      } catch (uploadErr) {
        console.error("Media upload failed:", uploadErr);
        await commService.recordFailedMessage(payloadToSend, {
          ownerUserId: user.id,
          onSuccess,
          onFail,
          uploadPending: true,
          file: attachment,
          fileName: attachment.name || (type === "voice" ? "voice.ogg" : "media"),
          mimeType: attachment.type,
          targetUserId: selectedContact.is_group ? undefined : selectedContact.id,
          display: {
            ...optimisticEntry,
            recipientUsername: selectedContact.username,
          },
        });
        onFail(uploadErr);
        return;
      }
    }

    try {
      const res = await commService.emitWithAck("message:send", payloadToSend);
      onSuccess(res);
    } catch (err) {
      console.error("Signal delivery failed:", err);
      if (!commService.socket?.connected) {
        await commService.queueMessage(payloadToSend, onSuccess, onFail, {
          ownerUserId: user.id,
          display: {
            ...optimisticEntry,
            content: payloadToSend.content,
            conversation_id: payloadToSend.conversationId,
            status: "queued",
          },
        });
        setMessages((prev) =>
          prev.map((m) => (m.tempId === tempId ? { ...m, status: "queued" } : m))
        );
      } else {
        await commService.recordFailedMessage(payloadToSend, {
          ownerUserId: user.id,
          onSuccess,
          onFail,
          display: {
            ...optimisticEntry,
            content: payloadToSend.content,
            conversation_id: payloadToSend.conversationId,
            status: "failed",
          },
        });
        onFail(err);
      }
    }
  };

  const handleRetryMessage = useCallback(
    async (failedMsg) => {
      const tempId = failedMsg.tempId || failedMsg.client_message_id || failedMsg.id;
      if (!tempId) return;

      setMessages((prev) =>
        prev.map((m) =>
          m.tempId === tempId || m.client_message_id === tempId || m.id === tempId
            ? { ...m, status: isConnected ? "sending" : "queued" }
            : m
        )
      );

      try {
        await commService.retryMessage(tempId);
      } catch (err) {
        if (err?.message === "Queued message not found" && selectedContactRef.current) {
          // Fallback if message only lived in React state (no queue item found): resend directly with the same tempId
          try {
            const retryPayload = {
              tempId,
              conversationId: failedMsg.conversation_id || conversationIdRef.current || selectedContactRef.current.conversationId,
              content: failedMsg.content,
              type: failedMsg.type || "text",
              receiverId: selectedContactRef.current.is_group ? undefined : selectedContactRef.current.id,
              groupId: selectedContactRef.current.is_group ? selectedContactRef.current.id : undefined,
              replyToId: failedMsg.reply_to_id || failedMsg.reply_to?.id,
            };
            if (!commService.socket?.connected) {
              await commService.queueMessage(retryPayload, null, null, {
                ownerUserId: user?.id,
                display: { ...failedMsg, status: "queued" },
              });
              return;
            }
            const res = await commService.emitWithAck("message:send", retryPayload);
            setMessages((prev) =>
              reconcileIncomingMessage(prev, { ...res.message, client_message_id: tempId }, user?.id)
            );
          } catch {
            setMessages((prev) =>
              prev.map((m) => (m.tempId === tempId || m.id === tempId ? { ...m, status: "failed" } : m))
            );
          }
        }
      }
    },
    [commService, isConnected, user?.id]
  );

  const handleAction = (action, message) => {
    if (action === "reply") {
      setEditingMessage(null);
      setReplyTo(message);
    } else if (action === "edit") {
      setReplyTo(null);
      setEditingMessage(message);
    } else if (action === "pin") {
      if (message?.id && !message.is_optimistic) {
        commService?.emit("message:pin", { messageId: message.id });
      }
    } else if (action === "unsend") {
      commService?.emit("message:delete", { messageId: message.id });
      setMessages((prev) => prev.filter((m) => String(m.id) !== String(message.id)));
    } else if (action === "delete") {
      commService?.emit("message:delete_for_me", { messageId: message.id });
      setMessages((prev) => prev.filter((m) => String(m.id) !== String(message.id)));
    } else if (action === "sticker") {
      setIsStickerPickerOpen(true);
    }
  };

  const handleSaveEdit = (messageId, newContent) => {
    const trimmed = newContent?.trim();
    if (!messageId || !trimmed) return;
    commService?.emit("message:edit", { messageId, newContent: trimmed });
    setMessages((prev) =>
      prev.map((m) => (String(m.id) === String(messageId) ? { ...m, content: trimmed, is_edited: true } : m))
    );
    setPinnedMessages((prev) =>
      prev.map((p) => (String(p.id) === String(messageId) ? { ...p, content: trimmed, is_edited: true } : p))
    );
    setEditingMessage(null);
  };

  const scrollToMessage = (messageId) => {
    const el = document.getElementById(`msg-${messageId}`);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      el.classList.add("highlight-message");
      setTimeout(() => el.classList.remove("highlight-message"), 2000);
    }
  };

  const handleMessagesScroll = useCallback(() => {
    const el = chatContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distanceFromBottom <= 140;
    isNearBottomRef.current = nearBottom;
    if (nearBottom) {
      setShowNewMessagesPill(false);
    }
  }, []);

  const jumpToBottom = useCallback(() => {
    const el = chatContainerRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    isNearBottomRef.current = true;
    setShowNewMessagesPill(false);
  }, []);

  // Smart scroll: snap on initial load, smooth scroll only when near bottom or own message, else show pill
  useEffect(() => {
    const el = chatContainerRef.current;
    if (!el) {
      prevMsgCountRef.current = messages.length;
      return;
    }

    const prevCount = prevMsgCountRef.current;
    prevMsgCountRef.current = messages.length;

    if (shouldSnapBottomRef.current) {
      el.scrollTop = el.scrollHeight;
      shouldSnapBottomRef.current = false;
      isNearBottomRef.current = true;
      setShowNewMessagesPill(false);
      return;
    }

    if (messages.length > prevCount) {
      const latest = messages[messages.length - 1];
      if (isNearBottomRef.current) {
        el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
        isNearBottomRef.current = true;
        setShowNewMessagesPill(false);
      } else {
        setShowNewMessagesPill(true);
      }
    }
  }, [messages, user?.id]);

  return (
    <div
      className="h-[100dvh] w-full bg-bg-amoled text-white flex items-stretch overflow-hidden relative"
      style={viewportHeight ? { height: `${viewportHeight}px` } : undefined}
    >
      {/* 1. SIDEBAR */}
      <aside
        className={`
          flex-shrink-0 flex-col h-full border-r border-white/5 bg-bg-amoled z-20
          ${isThreadOpen ? "hidden lg:flex" : "flex w-full lg:w-[380px] xl:w-[420px]"}
        `}
      >
        <header className="px-6 py-5 flex items-center justify-between">
          <h1 className="text-xl font-black tracking-tight text-white uppercase italic">Signals</h1>
          <div className="flex gap-1">
            <button
              type="button"
              onClick={() => setIsGroupCreatorOpen(true)}
              className="w-10 h-10 flex items-center justify-center bg-white/5 rounded-xl transition-all"
            >
              <Users size={18} />
            </button>
            <button
              type="button"
              onClick={() => navigate("/settings/chat-controls")}
              aria-label="Chat settings"
              title="Chat settings"
              className="w-10 h-10 flex items-center justify-center bg-white/5 rounded-xl transition-all"
            >
              <Settings size={18} />
            </button>
          </div>
        </header>
        <div className="px-4 pb-4">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" size={16} />
            <input
              value={contactSearch}
              onChange={(event) => setContactSearch(event.target.value)}
              placeholder="Search signals..."
              aria-label="Search signals"
              className="w-full bg-white/5 border border-white/5 rounded-xl py-2.5 pl-10 pr-4 text-sm focus:bg-white/10 outline-none"
            />
          </div>
        </div>
        <div className="flex p-1 bg-white/5 mx-4 rounded-xl border border-white/5 mb-2">
          {["chats", "requests"].map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setActiveSidebarTab(t)}
              style={{ backgroundColor: activeSidebarTab === t ? "var(--accent)" : "transparent" }}
              className={`flex-1 py-2 text-[10px] font-black uppercase tracking-widest rounded-lg transition-all ${
                activeSidebarTab === t ? "text-white" : "text-white/40"
              }`}
            >
              {t}
            </button>
          ))}
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar">
          {activeSidebarTab === "chats" ? (
            <InboxList
              contacts={filteredContacts}
              selectedId={selectedContact?.id}
              onSelect={(c) => {
                setSelectedContact(c);
                navigate(`/chat/${c.conversationId}`);
              }}
              currentUser={user}
            />
          ) : (
            <MessageRequestsPanel
              requests={requests}
              loading={Boolean(requestActionKey)}
              requestActionKey={requestActionKey}
              onRefresh={refreshSidebar}
              onSelectContact={handleSelectRequestContact}
              onRespond={handleRequestResponse}
            />
          )}
        </div>
      </aside>

      {/* 2. CHAT THREAD / DETAILS */}
      <main
        className={`
          flex-1 flex flex-col min-w-0 min-h-0 relative h-full
          ${!isThreadOpen ? "hidden lg:flex" : "flex"}
        `}
      >
        {selectedContact ? (
          <>
            {isDetailsOpen ? (
              <ChatDetails
                contact={selectedContact}
                settings={chatSettings}
                onCall={(type) => initiateCall(selectedContact, type)}
                onClose={() => navigate(`/chat/${urlConvId}`)}
                onUpdateSettings={(key, val) => {
                  if (key === "theme") setIsThemeOpen(true);
                  else if (key === "disappearing") setIsVanishOpen(true);
                  else {
                    setChatSettings((prev) => ({ ...prev, [key]: val }));
                    if (key === "nickname_peer") {
                      setContacts((prev) =>
                        prev.map((c) =>
                          String(c.conversationId) === String(urlConvId)
                            ? { ...c, name: val || c.username, nickname_peer: val }
                            : c
                        )
                      );
                      setSelectedContact((prev) =>
                        prev ? { ...prev, name: val || prev.username, nickname_peer: val } : prev
                      );
                    }
                  }
                }}
                onClearChat={() => {
                  setMessages([]);
                  setPinnedMessages([]);
                  refreshSidebar();
                  refreshUnread?.();
                  navigate(`/chat/${urlConvId}`);
                }}
                onJumpToMessage={(messageId) => {
                  navigate(`/chat/${urlConvId}`);
                  setTimeout(() => scrollToMessage(messageId), 150);
                }}
                onBlock={() => {
                  if (
                    window.confirm(
                      `Block ${selectedContact.username}? They will not be able to message you or see your presence.`
                    )
                  ) {
                    commService?.emit("user:block", { targetId: Number(selectedContact.id) });
                    navigate("/chat");
                  }
                }}
                onRestrict={() => {
                  commService?.emit("user:restrict", { targetId: Number(selectedContact.id) });
                  refreshSidebar();
                }}
                onReport={() => {
                  const numericId = Number(selectedContact.id);
                  if (!Number.isSafeInteger(numericId) || numericId <= 0) {
                    showToast("Invalid report target.", "error");
                    return;
                  }
                  const reason = window.prompt("Reason for report (harassment, spam, etc.):");
                  if (reason && reason.trim()) {
                    commService?.emit("content:report", {
                      targetType: "user",
                      targetId: numericId,
                      reason: reason.trim().slice(0, 50),
                    });
                    showToast("Report submitted.", "success");
                  }
                }}
              />
            ) : (
              <>
                <ChatHeader
                  contact={selectedContact}
                  typingUserId={typingUserId}
                  onBack={() => {
                    setSelectedContact(null);
                    navigate("/chat");
                  }}
                  onDetails={() => navigate(`/chat/${conversationId || urlConvId}/details`)}
                  onCall={(type) => initiateCall(selectedContact, type)}
                />

                {/* ── Offline Reconnecting Banner ── */}
                {!isConnected && (
                  <div className="bg-rose-500/10 text-rose-500 text-[11px] font-bold uppercase tracking-widest text-center py-2 border-b border-rose-500/20 flex items-center justify-center gap-2 flex-shrink-0">
                    <span className="w-1.5 h-1.5 rounded-full bg-rose-500 animate-pulse"></span>
                    Reconnecting to Neural Network...
                  </div>
                )}

                {pinnedMessages.length > 0 && (
                  <div className="flex items-center justify-between gap-3 border-b border-white/10 bg-white/[0.03] px-4 py-2 text-xs flex-shrink-0">
                    <button
                      type="button"
                      onClick={() => scrollToMessage(pinnedMessages[0].id)}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left text-white/80 hover:text-white min-h-0"
                    >
                      <Pin size={14} className="shrink-0 text-accent" />
                      <span className="truncate font-medium">
                        {pinnedMessages[0].type === "text"
                          ? pinnedMessages[0].content
                          : `Pinned ${pinnedMessages[0].type || "message"}`}
                      </span>
                      {pinnedMessages.length > 1 && (
                        <span className="shrink-0 rounded-full bg-white/10 px-1.5 py-0.5 text-[10px]">
                          +{pinnedMessages.length - 1}
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      aria-label="Unpin message"
                      onClick={() => commService?.emit("message:pin", { messageId: pinnedMessages[0].id })}
                      className="shrink-0 p-1 text-white/40 hover:text-white min-h-0"
                    >
                      <X size={14} />
                    </button>
                  </div>
                )}

                <MessageArea
                  messages={messages}
                  user={user}
                  chatSummary={chatSummary}
                  onCloseSummary={() => setChatSummary(null)}
                  setReactingTo={setReactingTo}
                  onReplyClick={scrollToMessage}
                  onRetry={handleRetryMessage}
                  onScroll={handleMessagesScroll}
                  showNewMessagesPill={showNewMessagesPill}
                  onJumpToBottom={jumpToBottom}
                  messagesEndRef={messagesEndRef}
                  chatContainerRef={chatContainerRef}
                />
                <div className={`flex flex-col bg-bg-amoled flex-shrink-0 ${isThemeOpen ? "hidden lg:flex" : "flex"}`}>
                  <AnimatePresence>
                    {suggestions.length > 0 && (
                      <motion.div
                        initial={{ height: 0 }}
                        animate={{ height: "auto" }}
                        className="flex gap-2 overflow-x-auto no-scrollbar px-4 pb-3"
                      >
                        {suggestions.map((s, i) => (
                          <button
                            key={i}
                            type="button"
                            onClick={() => handleSendMessage(s)}
                            className="flex-shrink-0 px-4 py-2 bg-white/5 rounded-full text-[11px] font-bold text-white/60"
                          >
                            {s}
                          </button>
                        ))}
                      </motion.div>
                    )}
                  </AnimatePresence>
                  <ChatDock
                    onSend={handleSendMessage}
                    onStickers={() => setIsStickerPickerOpen(true)}
                    onTyping={(it) =>
                      commService?.emit("message:typing", {
                        conversationId: conversationIdRef.current,
                        isTyping: it,
                      })
                    }
                    isConnected={isConnected}
                    isMediaTrayOpen={isMediaTrayOpen}
                    setIsMediaTrayOpen={setIsMediaTrayOpen}
                    replyTo={replyTo}
                    onCancelReply={() => setReplyTo(null)}
                    editingMessage={editingMessage}
                    onSaveEdit={handleSaveEdit}
                    onCancelEdit={() => setEditingMessage(null)}
                  />
                </div>
              </>
            )}
          </>
        ) : (
          <div className="flex-1 flex items-center justify-center p-12 text-center">
            <EmptyState title="Neural Signal Offline" description="Select a path to begin encrypted communication." />
          </div>
        )}
      </main>

      {/* 3. MODALS & OVERLAYS */}
      <ThemeSelector
        isOpen={isThemeOpen}
        onClose={() => setIsThemeOpen(false)}
        onSelect={(themeId) => {
          injectChatTheme(themeId);
          commService?.emit("settings:update", {
            conversationId: conversationId || urlConvId,
            key: "theme_id",
            value: themeId,
          });
          setIsThemeOpen(false);
        }}
      />

      <DisappearingMessagesSelector
        isOpen={isVanishOpen}
        activeValue={activeVanish}
        onClose={() => setIsVanishOpen(false)}
        onSelect={(val) => {
          setActiveVanish(val);
          commService?.emit("settings:update", {
            conversationId: conversationId || urlConvId,
            key: "disappearing_timer",
            value: val,
          });
          setIsVanishOpen(false);
        }}
      />

      <OverlayManager
        isDetailsOpen={isDetailsOpen}
        selectedContact={selectedContact}
        activeTheme={activeTheme}
        onCloseDetails={() => navigate(`/chat/${urlConvId}`)}
        onOpenTheme={() => {
          navigate(`/chat/${urlConvId}`);
          setIsThemeOpen(true);
        }}
        isThemeOpen={isThemeOpen}
        setActiveTheme={setActiveTheme}
        onCloseTheme={() => setIsThemeOpen(false)}
        isGroupCreatorOpen={isGroupCreatorOpen}
        onCloseGroupCreator={() => setIsGroupCreatorOpen(false)}
        onGroupCreated={(c) => {
          setIsGroupCreatorOpen(false);
          const cid = c.id || c.conversationId;
          setSelectedContact({ ...c, conversationId: cid, is_group: true });
          navigate(`/chat/${cid}`);
        }}
        reactingTo={reactingTo}
        setReactingTo={setReactingTo}
        onReaction={(e) => {
          commService?.emit("reaction:toggle", { messageId: reactingTo.id, emoji: e });
          setReactingTo(null);
        }}
        onAction={handleAction}
        currentUser={user}
      />

      <StickerPicker
        isOpen={isStickerPickerOpen}
        onClose={() => setIsStickerPickerOpen(false)}
        socket={socket}
        roomId={conversationId}
      />
    </div>
  );
}
