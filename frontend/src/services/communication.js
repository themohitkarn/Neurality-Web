import { io } from "socket.io-client";
import { REALTIME_BASE_URL } from "./api.js";

export const QUEUE_KEY = "neurality_offline_queue";
const MAX_PERSISTED_DATA_URL_BYTES = 1_500_000;

export function createClientMessageId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  throw new Error("Secure random IDs are unavailable in this browser.");
}

export function fileToDataUrl(fileOrBlob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error || new Error("Failed to read file"));
    reader.readAsDataURL(fileOrBlob);
  });
}

export function dataUrlToBlob(dataUrl) {
  if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:")) return null;
  const commaIdx = dataUrl.indexOf(",");
  if (commaIdx === -1) return null;
  const header = dataUrl.slice(5, commaIdx);
  const body = dataUrl.slice(commaIdx + 1);
  const isBase64 = header.includes(";base64");
  const mime = header.split(";")[0] || "application/octet-stream";

  if (isBase64) {
    const binary = atob(body);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: mime });
  }
  return new Blob([decodeURIComponent(body)], { type: mime });
}

function readStorageQueue(storage) {
  try {
    const raw = storage?.getItem(QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.map((item) => (item.status === "sending" ? { ...item, status: "queued" } : item))
      : [];
  } catch {
    return [];
  }
}

const MEDIA_DB_NAME = "neurality-chat-outbox";
const MEDIA_STORE_NAME = "attachments";
let mediaDbPromise;

function openMediaDb() {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  if (!mediaDbPromise) {
    mediaDbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(MEDIA_DB_NAME, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(MEDIA_STORE_NAME)) {
          request.result.createObjectStore(MEDIA_STORE_NAME);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("Unable to open chat media storage."));
    }).catch((error) => {
      mediaDbPromise = null;
      throw error;
    });
  }
  return mediaDbPromise;
}

async function storeQueuedFile(tempId, file) {
  const db = await openMediaDb();
  if (!db) return false;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(MEDIA_STORE_NAME, "readwrite");
    tx.objectStore(MEDIA_STORE_NAME).put(file, tempId);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error || new Error("Unable to store queued media."));
    tx.onabort = () => reject(tx.error || new Error("Unable to store queued media."));
  });
}

async function getQueuedFile(tempId) {
  const db = await openMediaDb();
  if (!db) return null;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(MEDIA_STORE_NAME, "readonly");
    const request = tx.objectStore(MEDIA_STORE_NAME).get(tempId);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error || new Error("Unable to restore queued media."));
  });
}

async function deleteQueuedFile(tempId) {
  const db = await openMediaDb();
  if (!db) return;
  await new Promise((resolve, reject) => {
    const tx = db.transaction(MEDIA_STORE_NAME, "readwrite");
    tx.objectStore(MEDIA_STORE_NAME).delete(tempId);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error || new Error("Unable to remove queued media."));
    tx.onabort = () => reject(tx.error || new Error("Unable to remove queued media."));
  });
}

export class CommunicationService {
  constructor(options = {}) {
    this.socket = null;
    this.userId = null;
    this.token = null;
    this.listeners = new Map();
    this.localListeners = new Map();
    this.pendingMediaPayloads = new Map(); // tempId -> { file, fileName, mimeType, targetUserId }
    this.reconnectAttempts = 0;
    this.maxReconnectAttempts = Infinity;
    this.flushing = false;
    this.mediaUploader = null;
    this.storage =
      options.storage !== undefined
        ? options.storage
        : typeof localStorage !== "undefined"
          ? localStorage
          : null;
    this.socketFactory = options.socketFactory || io;
    this.onNetworkOnline = () => {
      if (this.token && this.socket && !this.socket.connected) {
        this.socket.connect();
      }
    };
    if (typeof window !== "undefined") {
      window.addEventListener("online", this.onNetworkOnline);
    }

    this.messageQueue = readStorageQueue(this.storage);
    this.joinedConversations = new Set();
  }

  _persistQueue() {
    if (!this.storage) return;
    const serializable = this.messageQueue.map((item) => ({
      tempId: item.tempId,
      ownerUserId: item.ownerUserId ?? this.userId ?? null,
      data: item.data,
      display: item.display || null,
      status: item.status || "queued",
      uploadPending: Boolean(item.uploadPending),
      fileDataUrl: item.fileDataUrl || undefined,
      fileName: item.fileName || undefined,
      mimeType: item.mimeType || undefined,
      targetUserId: item.targetUserId ?? undefined,
      needsReattach: Boolean(item.needsReattach),
    }));
    try {
      this.storage.setItem(QUEUE_KEY, JSON.stringify(serializable));
    } catch {
      // Fallback: strip data URLs if storage quota is tight so text + metadata still persist
      const compact = serializable.map(({ fileDataUrl, ...rest }) => ({
        ...rest,
        needsReattach: Boolean(rest.uploadPending && !this.pendingMediaPayloads.has(rest.tempId)),
      }));
      try {
        this.storage.setItem(QUEUE_KEY, JSON.stringify(compact));
      } catch {
        // Ignore storage write failure in restricted contexts
      }
    }
  }

  onLocal(event, callback) {
    if (!this.localListeners.has(event)) {
      this.localListeners.set(event, []);
    }
    const list = this.localListeners.get(event);
    if (!list.includes(callback)) list.push(callback);
  }

  offLocal(event, callback) {
    const list = this.localListeners.get(event);
    if (!list) return;
    this.localListeners.set(
      event,
      list.filter((fn) => fn !== callback)
    );
  }

  _notifyLocal(event, payload) {
    const list = this.localListeners.get(event) || [];
    list.forEach((cb) => {
      try {
        cb(payload);
      } catch (err) {
        console.error(`[CommSDK] Local listener error for ${event}:`, err);
      }
    });
  }

  setMediaUploader(uploader) {
    this.mediaUploader = uploader;
    if (this.socket?.connected) {
      void this.flushQueue();
    }
  }

  connect(token, userId) {
    this.token = token;
    if (this.socket) {
      if (this.socket.connected && this.userId === userId) {
        this.socket.auth = { ...(this.socket.auth || {}), token };
        console.log("[CommSDK] Socket already connected for user:", userId);
        return;
      }
      if (this.userId === userId) {
        this.socket.auth = { ...(this.socket.auth || {}), token };
        console.log("[CommSDK] Socket exists but disconnected. Calling connect().");
        this.socket.connect();
        return;
      }
      console.log("[CommSDK] User changed or socket obsolete. Recreating...");
      this.disconnect();
    }

    this.token = token;
    this.userId = userId;
    const realtimeUrl = REALTIME_BASE_URL;

    console.log("[CommSDK] Connecting to Realtime Engine:", realtimeUrl);

    this.socket = this.socketFactory(realtimeUrl, {
      auth: { token },
      transports: ["websocket", "polling"],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
      randomizationFactor: 0.5,
      timeout: 20000,
      upgrade: true,
      rememberUpgrade: true,
    });

    this.setupDefaultListeners();
    this.reapplyListeners();
  }

  updateToken(newToken) {
    this.token = newToken;
    if (this.socket) {
      this.socket.auth = { ...(this.socket.auth || {}), token: newToken };
      if (!this.socket.connected) {
        this.socket.connect();
      }
    }
  }

  setupDefaultListeners() {
    this.socket.on("connect", () => {
      console.log("[CommSDK] Connected to Realtime Engine");
      this.reconnectAttempts = 0;
      for (const conversationId of this.joinedConversations) {
        this.socket.emit("conversation:join", conversationId);
      }
      this.flushQueue();
    });

    this.socket.on("disconnect", (reason) => {
      console.warn("[CommSDK] Disconnected:", reason);
    });

    this.socket.on("connect_error", (error) => {
      console.error("[CommSDK] Connection Error:", error);
    });
  }

  reapplyListeners() {
    if (!this.socket) return;
    this.listeners.forEach((callbacks, event) => {
      callbacks.forEach((callback) => {
        this.socket.on(event, callback);
      });
    });
  }

  on(event, callback) {
    if (!this.listeners.has(event)) {
      this.listeners.set(event, []);
    }
    const callbacks = this.listeners.get(event);
    if (callbacks.includes(callback)) return;

    callbacks.push(callback);
    this.socket?.on(event, callback);
  }

  off(event, callback) {
    const callbacks = this.listeners.get(event);
    if (callbacks) {
      this.listeners.set(
        event,
        callbacks.filter((l) => l !== callback)
      );
    }
    this.socket?.off(event, callback);
  }

  emit(event, data, ...args) {
    if (event === "conversation:join" && data) {
      this.joinedConversations.add(String(data));
    }
    if (!this.socket?.connected) {
      console.warn(`[CommSDK] Attempted to emit ${event} while disconnected.`);
      return;
    }
    this.socket.emit(event, data, ...args);
  }

  emitWithAck(event, data, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      if (!this.socket?.connected) {
        reject(new Error("Socket disconnected"));
        return;
      }

      const timer = setTimeout(() => {
        reject(new Error(`Timeout: No ACK received for ${event} after ${timeoutMs}ms`));
      }, timeoutMs);

      this.socket.emit(event, data, (response) => {
        clearTimeout(timer);
        if (response?.success) {
          resolve(response);
        } else {
          reject(new Error(response?.error || "Request failed"));
        }
      });
    });
  }

  async _dispatchQueueItem(item) {
    let payloadData = { ...item.data };

    if (item.uploadPending) {
      let mediaEntry = this.pendingMediaPayloads.get(item.tempId);
      if (!mediaEntry && !item.fileDataUrl) {
        try {
          const file = await getQueuedFile(item.tempId);
          if (file) {
            mediaEntry = {
              file,
              fileName: item.fileName || file.name || "attachment",
              mimeType: item.mimeType || file.type,
              targetUserId: item.targetUserId ?? payloadData.receiverId,
            };
            this.pendingMediaPayloads.set(item.tempId, mediaEntry);
          }
        } catch (error) {
          console.error("[CommSDK] Could not restore queued media:", error?.message || error);
        }
      }
      if (!mediaEntry && item.fileDataUrl) {
        const blob = dataUrlToBlob(item.fileDataUrl);
        if (blob) {
          mediaEntry = {
            file: blob,
            fileName: item.fileName || "attachment",
            mimeType: item.mimeType || blob.type,
            targetUserId: item.targetUserId ?? payloadData.receiverId,
          };
        }
      }

      if (!mediaEntry || !this.mediaUploader) {
        throw new Error("Media upload attachment is unavailable for retry.");
      }

      const uploaded = await this.mediaUploader({
        file: mediaEntry.file,
        fileName: mediaEntry.fileName,
        mimeType: mediaEntry.mimeType,
        type: payloadData.type,
        conversationId: payloadData.conversationId,
        targetUserId: mediaEntry.targetUserId ?? payloadData.receiverId,
      });

      payloadData = {
        ...payloadData,
        conversationId: uploaded.conversationId || payloadData.conversationId,
        content: uploaded.url,
      };
      item.data = payloadData;
      item.uploadPending = false;
      this.pendingMediaPayloads.delete(item.tempId);
      void deleteQueuedFile(item.tempId).catch(() => {});
      if (item.display) {
        item.display.content = uploaded.url;
        item.display.conversation_id = payloadData.conversationId;
      }
      this._persistQueue();
    }

    const res = await this.emitWithAck("message:send", payloadData);
    return res;
  }

  async flushQueue() {
    if (this.flushing || !this.socket?.connected) return;
    const queuedItems = this.messageQueue.filter(
      (item) =>
        item.status === "queued" &&
        (item.ownerUserId == null || this.userId == null || String(item.ownerUserId) === String(this.userId))
    );
    if (queuedItems.length === 0) return;

    this.flushing = true;
    console.log(`[CommSDK] Flushing ${queuedItems.length} queued messages...`);

    try {
      for (const item of queuedItems) {
        if (!this.socket?.connected) break;
        try {
          const res = await this._dispatchQueueItem(item);
          this.messageQueue = this.messageQueue.filter((m) => m.tempId !== item.tempId);
          this.pendingMediaPayloads.delete(item.tempId);
          void deleteQueuedFile(item.tempId).catch(() => {});
          this._persistQueue();

          if (item.onSuccess) item.onSuccess(res);
          this._notifyLocal("queue:item_sent", { tempId: item.tempId, response: res });
        } catch (err) {
          console.error("[CommSDK] Queue item failed to send:", err);
          if (!this.socket?.connected) {
            // Keep as "queued" for next reconnect
            break;
          }
          // Connected but rejected/failed: keep entry as "failed" so user can manually Retry
          item.status = "failed";
          this._persistQueue();
          if (item.onFail) item.onFail(err);
          this._notifyLocal("queue:item_failed", { tempId: item.tempId, error: err });
        }
      }
    } finally {
      this.flushing = false;
    }
  }

  async queueMessage(data, onSuccess, onFail, extra = {}) {
    const tempId = data.tempId || data.client_message_id || createClientMessageId();
    const normalizedData = { ...data, tempId };

    const existingIdx = this.messageQueue.findIndex((m) => m.tempId === tempId);
    const entry = {
      tempId,
      ownerUserId: extra.ownerUserId ?? this.userId ?? null,
      data: normalizedData,
      display: extra.display || null,
      status: extra.status || "queued",
      uploadPending: Boolean(extra.uploadPending),
      fileDataUrl: extra.fileDataUrl,
      fileName: extra.fileName,
      mimeType: extra.mimeType,
      targetUserId: extra.targetUserId,
      needsReattach: Boolean(extra.needsReattach),
      onSuccess,
      onFail,
    };

    if (extra.file) {
      this.pendingMediaPayloads.set(tempId, {
        file: extra.file,
        fileName: extra.fileName || extra.file.name || "attachment",
        mimeType: extra.mimeType || extra.file.type,
        targetUserId: extra.targetUserId ?? normalizedData.receiverId,
      });

      try {
        entry.needsReattach = !(await storeQueuedFile(tempId, extra.file));
      } catch {
        entry.needsReattach = true;
      }

      if (!entry.fileDataUrl && entry.needsReattach && extra.file.size <= MAX_PERSISTED_DATA_URL_BYTES) {
        try {
          entry.fileDataUrl = await fileToDataUrl(extra.file);
          entry.needsReattach = false;
        } catch {
          // Non-fatal: still queued in memory
        }
      }
    }

    if (existingIdx !== -1) {
      this.messageQueue[existingIdx] = { ...this.messageQueue[existingIdx], ...entry };
    } else {
      this.messageQueue.push(entry);
    }

    this._persistQueue();
    this._notifyLocal("queue:item_updated", entry);
    console.log(`[CommSDK] Message stored in queue (${entry.status}). Queue size: ${this.messageQueue.length}`);
    return entry;
  }

  recordFailedMessage(data, extra = {}) {
    return this.queueMessage(data, extra.onSuccess, extra.onFail, {
      ...extra,
      status: "failed",
    });
  }

  async retryMessage(tempId) {
    const item = this.messageQueue.find((m) => m.tempId === tempId);
    if (!item) {
      throw new Error("Queued message not found");
    }

    if (!this.socket?.connected) {
      item.status = "queued";
      this._persistQueue();
      this._notifyLocal("queue:item_updated", item);
      return { queued: true, tempId };
    }

    item.status = "sending";
    this._persistQueue();
    this._notifyLocal("queue:item_updated", item);

    try {
      const res = await this._dispatchQueueItem(item);
      this.messageQueue = this.messageQueue.filter((m) => m.tempId !== tempId);
      this.pendingMediaPayloads.delete(tempId);
      void deleteQueuedFile(tempId).catch(() => {});
      this._persistQueue();
      if (item.onSuccess) item.onSuccess(res);
      this._notifyLocal("queue:item_sent", { tempId, response: res });
      return res;
    } catch (err) {
      item.status = this.socket?.connected ? "failed" : "queued";
      this._persistQueue();
      if (item.onFail) item.onFail(err);
      this._notifyLocal("queue:item_failed", { tempId, error: err });
      throw err;
    }
  }

  removeQueuedMessage(tempId) {
    this.messageQueue = this.messageQueue.filter((m) => m.tempId !== tempId);
    this.pendingMediaPayloads.delete(tempId);
    void deleteQueuedFile(tempId).catch(() => {});
    this._persistQueue();
  }

  getQueuedMessages({ conversationId, contactId, userId } = {}) {
    const activeUid = userId ?? this.userId;
    return this.messageQueue
      .filter((item) => {
        if (item.ownerUserId != null && activeUid != null && String(item.ownerUserId) !== String(activeUid)) {
          return false;
        }
        if (!conversationId && !contactId) return true;
        const d = item.data || {};
        const matchesConv =
          conversationId && d.conversationId && String(d.conversationId) === String(conversationId);
        const matchesContact =
          contactId &&
          ((d.receiverId && String(d.receiverId) === String(contactId)) ||
            (d.groupId && String(d.groupId) === String(contactId)) ||
            (item.targetUserId && String(item.targetUserId) === String(contactId)));
        return Boolean(matchesConv || matchesContact);
      })
      .map((item) => {
        const displayContent = item.display?.content || "";
        const safeContent =
          item.fileDataUrl && (!displayContent || displayContent.startsWith("blob:"))
            ? item.fileDataUrl
            : displayContent.startsWith("blob:") && !this.pendingMediaPayloads.has(item.tempId)
              ? ""
              : displayContent || item.data?.content || "";
        return {
          ...(item.display || {}),
          id: item.tempId,
          tempId: item.tempId,
          client_message_id: item.tempId,
          clientKey: item.tempId,
          conversation_id: item.data?.conversationId || item.display?.conversation_id || null,
          content: safeContent,
          type: item.data?.type || item.display?.type || "text",
          sender_id: item.display?.sender_id ?? activeUid,
          is_mine: true,
          is_optimistic: true,
          status: item.status === "failed" ? "failed" : "queued",
          created_at: item.display?.created_at || new Date().toISOString(),
          uploadPending: Boolean(item.uploadPending),
          needsReattach: Boolean(
            item.uploadPending && item.needsReattach && !this.pendingMediaPayloads.has(item.tempId) && !item.fileDataUrl
          ),
        };
      });
  }

  // --- High Level Messaging API ---

  sendMessage(conversationId, content, options = {}) {
    const tempId = options.tempId || createClientMessageId();
    this.emit("message:send", {
      conversationId,
      content,
      tempId,
      type: options.type || "text",
      replyToId: options.replyToId,
      isVanish: options.isVanish,
      expiresIn: options.expiresIn,
    });
  }

  sendTyping(conversationId, isTyping) {
    this.emit("message:typing", { conversationId, isTyping });
  }

  markAsSeen(conversationId, messageIds) {
    this.emit("message:seen", { conversationId, messageIds });
  }

  toggleReaction(messageId, emoji) {
    this.emit("reaction:toggle", { messageId, emoji });
  }

  // --- Calling API ---

  initiateCall(receiverId, type, signal) {
    this.emit("call:initiate", { receiverId, type, signal });
  }

  acceptCall(callerId, signal) {
    this.emit("call:accept", { callerId, signal });
  }

  closeCall(to) {
    this.emit("call:end", { to });
  }

  rejectCall(to) {
    this.emit("call:reject", { to });
  }

  disconnect() {
    if (this.socket) {
      console.log("[CommSDK] Disconnecting socket cleanly.");
      this.socket.removeAllListeners();
      this.socket.disconnect();
      this.socket = null;
    }
    this.userId = null;
    this.token = null;
    this.listeners.clear();
    this.joinedConversations.clear();
  }
}

export const commService = new CommunicationService();
export default commService;
