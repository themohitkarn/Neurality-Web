import axios from "axios";
import commService from "./communication.js";


export const TOKEN_STORAGE_KEY = "neurality_token";

const getEnvVariable = (key, localDefault) => {
  const envVal = import.meta?.env?.[key];
  if (envVal) return envVal;
  
  const isLocal =
    typeof window === "undefined" ||
    window.location.hostname === "localhost" ||
    window.location.hostname === "127.0.0.1";
  if (isLocal) return localDefault;
  throw new Error(`Missing required frontend environment variable: ${key}`);
};

const rawApiUrl = getEnvVariable(
  "VITE_API_URL", 
  "http://localhost:5000/api"
);
export const API_BASE_URL = rawApiUrl.endsWith("/api") ? rawApiUrl : `${rawApiUrl}/api`;

const getBaseUrl = () => {
  try {
    const url = new URL(API_BASE_URL);
    return `${url.protocol}//${url.hostname}`;
  } catch (e) {
    console.error("Invalid VITE_API_URL format:", API_BASE_URL);
    return typeof window !== "undefined" ? window.location.origin : "http://localhost:5000";
  }
};

export const SOCKET_BASE_URL = getBaseUrl();
export const REALTIME_BASE_URL = getEnvVariable(
  "VITE_REALTIME_URL",
  "http://localhost:5001"
);
export const REALTIME_API_URL = import.meta?.env?.VITE_REALTIME_API_URL || `${REALTIME_BASE_URL}/api`;


const api = axios.create({
  baseURL: API_BASE_URL,
  withCredentials: true,
});

const realtimeApi = axios.create({
  baseURL: REALTIME_API_URL,
  withCredentials: true,
});

const setupRequestInterceptor = (instance) => {
  instance.interceptors.request.use((config) => {
    const token = localStorage.getItem(TOKEN_STORAGE_KEY);
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  });
};

setupRequestInterceptor(api);
setupRequestInterceptor(realtimeApi);

let isRefreshing = false;
let failedQueue = [];

const processQueue = (error, token = null) => {
  failedQueue.forEach((prom) => {
    if (error) {
      prom.reject(error);
    } else {
      prom.resolve(token);
    }
  });
  failedQueue = [];
};

const setupResponseInterceptor = (instance) => {
  instance.interceptors.response.use(
    (response) => response,
    async (error) => {
      const originalRequest = error.config;
      
      // Check if error is 401 and hasn't been retried yet
      if (error.response?.status === 401 && !originalRequest._retry) {
        // Skip retry if it was a refresh or credentials request to prevent infinite loops
        const url = originalRequest.url || "";
        const errMsg = String(error.response?.data?.message || "");
        const isAppCredentialCheck =
          url.includes("/app-lock/") ||
          url.includes("/auth/change-password") ||
          url.includes("/auth/delete-account");
        const isTokenAuthError = /(token|session|expired|logged in|banned|suspended)/i.test(errMsg);
        if (
          url.includes("/auth/refresh") ||
          url.includes("/auth/login") ||
          url.includes("/auth/signup") ||
          url.includes("/auth/check-identity") ||
          (isAppCredentialCheck && !isTokenAuthError)
        ) {
          return Promise.reject(error);
        }

        if (isRefreshing) {
          return new Promise((resolve, reject) => {
            failedQueue.push({ resolve, reject });
          })
            .then((token) => {
              originalRequest.headers.Authorization = `Bearer ${token}`;
              return instance(originalRequest);
            })
            .catch((err) => Promise.reject(err));
        }

        originalRequest._retry = true;
        isRefreshing = true;

        try {
          // Send request to /auth/refresh to rotate cookies and get a new access token
          const response = await axios.post(
            `${API_BASE_URL}/auth/refresh`,
            {},
            { withCredentials: true }
          );

          const { token } = response.data;
          localStorage.setItem(TOKEN_STORAGE_KEY, token);

          // Update common authorization header
          api.defaults.headers.common["Authorization"] = `Bearer ${token}`;
          realtimeApi.defaults.headers.common["Authorization"] = `Bearer ${token}`;
          commService.updateToken(token);

          processQueue(null, token);

          originalRequest.headers.Authorization = `Bearer ${token}`;
          return instance(originalRequest);
        } catch (refreshError) {
          processQueue(refreshError, null);
          // If refresh fails, session is completely invalid. Clear tokens.
          localStorage.removeItem(TOKEN_STORAGE_KEY);
          window.location.href = "/login";
          return Promise.reject(refreshError);
        } finally {
          isRefreshing = false;
        }
      }

      return Promise.reject(error);
    }
  );
};

setupResponseInterceptor(api);
setupResponseInterceptor(realtimeApi);

const BATCH_WINDOW_MS = 50;
const pendingGetBatch = [];
let batchTimer = null;

const flushGetBatch = async () => {
  const batch = pendingGetBatch.splice(0, pendingGetBatch.length);
  batchTimer = null;
  if (batch.length === 0) return;

  try {
    const { data } = await api.post("/batch", {
      requests: batch.map(({ url, config }) => ({
        method: "GET",
        path: url,
        params: config?.params || null,
      })),
    });

    const responses = data?.responses || [];
    batch.forEach((item, index) => {
      const response = responses[index];
      if (!response || response.error) {
        item.reject(response?.error || new Error("Batched request failed"));
        return;
      }

      item.resolve({
        data: response.data,
        status: response.status || 200,
        headers: response.headers || {},
        config: item.config,
      });
    });
  } catch (_) {
    await Promise.all(
      batch.map((item) =>
        api.get(item.url, item.config).then(item.resolve).catch(item.reject),
      ),
    );
  }
};

export const batchApi = {
  get: (url, config = {}) =>
    new Promise((resolve, reject) => {
      pendingGetBatch.push({ url, config, resolve, reject });
      if (!batchTimer) {
        batchTimer = window.setTimeout(flushGetBatch, BATCH_WINDOW_MS);
      }
    }),
  flush: flushGetBatch,
};

export const getErrorMessage = (error) => {
  const msg = error?.response?.data?.message;
  if (!msg) return "Something went wrong. Please try again.";
  
  // Sanitize internal trace leakages
  const lowerMsg = msg.toLowerCase();
  if (
    lowerMsg.includes("sqlalchemy") ||
    lowerMsg.includes("traceback") ||
    lowerMsg.includes("internal server error") ||
    lowerMsg.includes("psycopg2") ||
    lowerMsg.includes("werkzeug")
  ) {
    return "Something went wrong. Please try again later.";
  }
  
  return msg;
};

export const authApi = {
  checkIdentity: (payload) => api.post("/auth/check-identity", payload),
  checkUsername: (username) => api.get("/auth/username-availability", { params: { username } }),
  sendOtp: (payload) => api.post("/auth/send-otp", payload),
  verifyOtp: (payload) => api.post("/auth/verify-otp", payload),
  loginVerify: (payload) => api.post("/auth/login-verify", payload),
  signup: (payload) =>
    api.post("/auth/signup", payload, {
      headers: {
        "Content-Type": "multipart/form-data",
      },
    }),
  login: (payload) => api.post("/auth/login", payload),
  googleLogin: (payload) => api.post("/auth/google-login", payload),
  googleSignup: (payload) => api.post("/auth/google-signup", payload),
  me: () => api.get("/auth/me"),
  changePassword: (payload) => api.post("/auth/change-password", payload),
  deleteAccount: (payload) => api.post("/auth/delete-account", payload),
  getSessions: () => api.get("/auth/sessions"),
  logoutOthers: () => api.post("/auth/sessions/logout-others"),
  logout: () => api.post("/auth/logout"),
  deleteSession: (sessionId) => api.delete(`/auth/sessions/${sessionId}`),
  linkIdentifier: (payload) => api.post("/auth/link-identifier", payload),
  sendLinkIdentifierOtp: (payload) => api.post("/auth/link-identifier/otp/send", payload),
  verifyLinkIdentifierOtp: (payload) => api.post("/auth/link-identifier/otp/verify", payload),
  unlinkIdentifier: (payload) => api.post("/auth/unlink-identifier", payload),
  resetPassword: (payload) => api.post("/auth/reset-password", payload),
};

export const aiApi = {
  generateCaption: (payload) =>
    api.post("/ai/caption", payload, {
      headers: {
        "Content-Type": "multipart/form-data",
      },
    }),
  editSuggestions: (payload) =>
    api.post("/ai/edit-suggestions", payload, {
      headers: {
        "Content-Type": "multipart/form-data",
      },
    }),
  getSmartReplies: (context) => api.post("/ai/suggest-replies", { context }),
  translateText: (text, target_lang) => api.post("/ai/translate", { text, target_lang }),
  summarizeChat: (context) => api.post("/ai/summarize", { context }),
};

export const postApi = {
  create: (payload) =>
    api.post("/posts/create", payload, {
      headers: {
        "Content-Type": "multipart/form-data",
      },
    }),
  feed: (cursor = null, limit = 6) => api.get(`/posts/feed?limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`),
  recommended: (limit = 6) => api.get(`/posts/recommended?limit=${limit}`),
  toggleLike: (postId) => api.post(`/posts/like/${postId}`),
  toggleRepost: (postId) => api.post(`/posts/repost/${postId}`),
  toggleSave: (postId) => api.post(`/posts/save/${postId}`),
  delete: (postId) => api.delete(`/posts/${postId}`),
};

export const reelApi = {
  upload: (payload, onProgress) =>
    api.post("/reels/upload", payload, {
      headers: {
        "Content-Type": "multipart/form-data",
      },
      onUploadProgress: (progressEvent) => {
        if (onProgress) {
          const percentCompleted = Math.round((progressEvent.loaded * 100) / progressEvent.total);
          onProgress(percentCompleted);
        }
      },
    }),
  feed: (cursor = null, limit = 8) => api.get(`/reels/feed?limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`),
  getUserReels: (userId, cursor = null, limit = 9) => api.get(`/reels/user/${userId}?limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`),
  get: (reelId) => api.get(`/reels/${reelId}`),
  delete: (reelId) => api.delete(`/reels/${reelId}`),
  toggleLike: (reelId) => api.post(`/reels/like/${reelId}`),
  toggleRepost: (reelId) => api.post(`/reels/repost/${reelId}`),
  toggleSave: (reelId) => api.post(`/reels/save/${reelId}`),
  update: (reelId, payload) => api.patch(`/reels/${reelId}`, payload),
  togglePin: (reelId) => api.post(`/reels/${reelId}/pin`),
  insights: (reelId) => api.get(`/reels/${reelId}/insights`),
};

export const commentApi = {
  add: (payload) => api.post("/comments/add", payload),
  remove: (commentId) => api.delete(`/comments/${commentId}`),
  getByPost: (postId) => api.get(`/comments/post/${postId}`),
  getByReel: (reelId) => api.get(`/comments/reel/${reelId}`),
};

export const chatApi = {
  getConversations: () => realtimeApi.get("/conversations"),
  getMessages: (userId) => realtimeApi.get(`/chat/dm/${userId}`),
  getMessageRequests: () => api.get("/chat/requests"),
  createRequest: (payload) => api.post("/chat/request", payload),
  acceptRequest: (payload) => api.post("/chat/accept", payload),
  rejectRequest: (payload) => api.post("/chat/reject", payload),
  
  // Group Chat
  getGroups: () => realtimeApi.get("/conversations"), // Conversations includes groups
  getGroupMessages: (conversationId) => realtimeApi.get(`/messages/${conversationId}`),
  groupDetails: (conversationId) => realtimeApi.get(`/messages/${conversationId}`),
  createGroup: (payload) => realtimeApi.post("/groups/create", payload, {
    headers: { "Content-Type": "multipart/form-data" }
  }),
  saveFCMToken: (payload) => api.post("/user/fcm-token", payload),
  upload: (formData) => api.post("/chat/upload", formData, {
    headers: { "Content-Type": "multipart/form-data" }
  }),
  getSharedMedia: (conversationId) => realtimeApi.get(`/conversations/${conversationId}/media`),
  clearHistory: (conversationId) => realtimeApi.post(`/conversations/${conversationId}/clear-history`),
  searchMessages: (conversationId, q, cursor = null, limit = 20) =>
    realtimeApi.get(
      `/conversations/${conversationId}/search?q=${encodeURIComponent(q)}&limit=${limit}${
        cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""
      }`
    ),
};

export const shareApi = {
  searchUsers: (query) => api.get(`/search-users?q=${encodeURIComponent(query)}`),
  recentChats: () => api.get("/share/recent-chats"),
  following: () => api.get("/share/following"),
  suggestedUsers: () => api.get("/share/suggested-users"),
  sendShare: (payload) => realtimeApi.post("/chat/share", payload),
};

export const userApi = {
  onboardingSuggestions: () => api.get("/user/onboarding/suggestions"),
  getMe: () => api.get("/user/me"),
  getProfile: (userId) => api.get(`/user/${userId}`),
  connections: (userId, type = "followers") => api.get(`/user/${userId}/connections?type=${type}`),
  toggleFollow: (userId) => api.post(`/user/follow/${userId}`),
  getFollowRequests: () => api.get("/user/follow-requests"),
  respondFollowRequest: (payload) => api.post("/user/follow-requests/respond", payload),
  search: (query) => api.get(`/user/search?q=${encodeURIComponent(query)}`),
  updateProfile: (payload) =>
    api.put("/user/me", payload, {
      headers: {
        "Content-Type": "multipart/form-data",
      },
    }),
  getSettings: () => api.get("/user/settings"),
  updateSettings: (payload) => api.put("/user/settings", payload),
};

export const followApi = {
  follow: (userId) => api.post(`/follow/${userId}`),
  unfollow: (userId) => api.post(`/unfollow/${userId}`),
  request: (payload) => api.post("/follow/request", payload),
  requests: () => api.get("/follow/requests"),
  accept: (payload) => api.post("/follow/accept", payload),
  reject: (payload) => api.post("/follow/reject", payload),
};

export const storyApi = {
  create: (payload) =>
    api.post("/stories/create", payload, {
      headers: {
        "Content-Type": "multipart/form-data",
      },
    }),
  feed: () => api.get("/stories/feed"),
  markSeen: (storyId) => api.post(`/stories/${storyId}/seen`),
  react: (storyId, emoji) => api.post(`/stories/${storyId}/react`, { emoji }),
  getViewers: (storyId) => api.get(`/stories/${storyId}/viewers`),
  delete: (storyId) => api.delete(`/stories/${storyId}`),
};

export const notificationApi = {
  list: (page = 1) => api.get(`/notifications?page=${page}`),
  markRead: (ids = null) => api.post("/notifications/read", ids ? { ids } : {}),
  unreadCount: () => api.get("/notifications/unread-count"),
};

export const socialApi = {
  toggleSave: (postId) => api.post(`/social/posts/${postId}/save`),
  getSaved: (page = 1) => api.get(`/social/saved?page=${page}`),
  togglePin: (postId) => api.post(`/social/posts/${postId}/pin`),
  toggleBlock: (userId) => api.post(`/social/users/${userId}/block`),
  listBlocked: () => api.get("/social/blocked"),
  listMuted: () => api.get("/social/muted"),
  mute: (userId) => api.post(`/social/users/${userId}/mute`),
  unmute: (userId) => api.delete(`/social/users/${userId}/mute`),
  listRestricted: () => api.get("/social/restricted"),
  restrict: (userId) => api.post(`/social/users/${userId}/restrict`),
  unrestrict: (userId) => api.delete(`/social/users/${userId}/restrict`),
  report: (payload) => api.post("/social/report", payload),
  hideContent: (payload) => api.post("/social/hide", payload),
};

export const supportApi = {
  createTicket: (payload) => api.post("/support/tickets", payload),
  listTickets: () => api.get("/support/tickets"),
};

export const highlightApi = {
  create: (payload) =>
    api.post("/highlights/create", payload, {
      headers: { "Content-Type": "multipart/form-data" },
    }),
  addStories: (highlightId, storyIds) =>
    api.post(`/highlights/${highlightId}/add`, { story_ids: storyIds }),
  getUserHighlights: (userId) => api.get(`/highlights/user/${userId}`),
  getStories: (highlightId) => api.get(`/highlights/${highlightId}/stories`),
  delete: (highlightId) => api.delete(`/highlights/${highlightId}`),
  toggleCloseFriend: (userId) => api.post(`/highlights/close-friends/${userId}`),
  listCloseFriends: () => api.get("/highlights/close-friends"),
};

// ── Admin API ──
export const adminApi = {
  dashboard: () => api.get("/admin/dashboard"),
  listUsers: (page = 1, q = "") => api.get(`/admin/users?page=${page}&q=${encodeURIComponent(q)}`),
  toggleVerify: (userId) => api.post(`/admin/users/${userId}/verify`),
  banUser: (userId) => api.post(`/admin/users/${userId}/ban`),
  toggleAdmin: (userId) => api.post(`/admin/users/${userId}/make-admin`),
  listReports: (page = 1, status = "") =>
    api.get(`/admin/reports?page=${page}${status ? `&status=${status}` : ""}`),
  resolveReport: (reportId, action) =>
    api.post(`/admin/reports/${reportId}/resolve`, { action }),
  deletePost: (postId) => api.delete(`/admin/posts/${postId}`),
  deleteReel: (reelId) => api.delete(`/admin/reels/${reelId}`),
};

// ── App Lock & WebAuthn Passkeys API ──
export const appLockApi = {
  getStatus: () => api.get("/app-lock/status"),
  setPin: (pin, enableLock = true) =>
    api.post("/app-lock/pin/set", { pin, enable_lock: enableLock }),
  changePin: (password, newPin) =>
    api.post("/app-lock/pin/change", { password, new_pin: newPin }),
  removePin: (password) =>
    api.post("/app-lock/pin/remove", { password }),
  verifyPin: (pin) =>
    api.post("/app-lock/pin/verify", { pin }),
  getRegistrationOptions: () => api.post("/app-lock/webauthn/register/options"),
  verifyRegistration: (challengeId, credential, deviceName, enableLock = true) =>
    api.post("/app-lock/webauthn/register/verify", {
      challenge_id: challengeId,
      credential,
      device_name: deviceName,
      enable_lock: enableLock,
    }),
  getAuthenticationOptions: () => api.post("/app-lock/webauthn/authenticate/options"),
  verifyAuthentication: (challengeId, credential) =>
    api.post("/app-lock/webauthn/authenticate/verify", {
      challenge_id: challengeId,
      credential,
    }),
  deletePasskey: (credId) => api.delete(`/app-lock/webauthn/credentials/${credId}`),
};

export default api;
