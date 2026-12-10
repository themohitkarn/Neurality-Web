import dotenv from "dotenv";
dotenv.config();

import express from "express";
import { createServer } from "http";
import { Server } from "socket.io";
import { createAdapter } from "@socket.io/redis-adapter";
import cors from "cors";
import cron from "node-cron";
import axios from "axios";
import multer from "multer";
import path from "path";
import fs from "fs";
import { randomUUID } from "crypto";
import { Prisma } from "@prisma/client";
import { socketAuthMiddleware, restAuthMiddleware, AuthenticatedSocket } from "./middlewares/auth";
import prisma from "./utils/prisma";
import redis from "./utils/redis";
import { messageQueue } from "./queues/messageQueue";

import { registerMessageHandler, autoJoinUserConversations, buildMessageTargetRooms } from "./handlers/messageHandler";
import { registerPresenceHandler } from "./handlers/presenceHandler";
import { registerCallHandler } from "./handlers/callHandler";
import { registerGroupHandler } from "./handlers/groupHandler";
import { registerPrivacyHandler } from "./handlers/privacyHandler";
import { registerSettingsHandler } from "./handlers/settingsHandler";
import { purgeExpiredMessages } from "./utils/expiryJob";
import { uploadGroupAvatarViaFlask } from "./utils/groupAvatar";

const app = express();
const httpServer = createServer(app);

const PORT = process.env.PORT || 5001;

const CORS_ORIGIN = process.env.CORS_ORIGIN;
if (!CORS_ORIGIN) {
  throw new Error("CORS_ORIGIN is missing in environment variables");
}
const allowedOrigins = CORS_ORIGIN.split(',').map(o => o.trim());

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  throw new Error("JWT_SECRET is missing in environment variables");
}
if (JWT_SECRET.length < 32) {
  throw new Error("JWT_SECRET must contain at least 32 characters.");
}

app.use(cors({
  origin: function(origin, callback) {
    if (!origin || allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      callback(new Error("Not allowed by CORS"));
    }
  },
  credentials: true
}));

app.get("/health", (req, res) => {
  res.status(200).json({
    status: "ok",
    service: "realtime"
  });
});

app.get("/metrics", async (req, res) => {
  try {
    const sockets = await io.fetchSockets();
    res.status(200).json({
      connections: sockets.length,
      memoryUsage: process.memoryUsage(),
      uptime: process.uptime()
    });
  } catch (error) {
    res.status(500).json({ error: "Failed to fetch metrics" });
  }
});

app.use(express.json());

const chatRestRateBuckets = new Map<string, number[]>();
const chatRestRateLimit = (max: number, windowMs = 60_000) => (req: any, res: any, next: any) => {
  const userId = req.userId;
  const key = `${userId}:${req.path}`;
  const now = Date.now();
  const recent = (chatRestRateBuckets.get(key) || []).filter((at) => now - at < windowMs);
  if (recent.length >= max) return res.status(429).json({ message: "Please slow down and try again." });
  recent.push(now);
  chatRestRateBuckets.set(key, recent);
  next();
};

// --- FILE UPLOAD SETUP (Memory-only; forwarded to Flask/Cloudinary) ---
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    const accepted = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
    if (!accepted.has(file.mimetype)) {
      cb(new Error("Only JPEG, PNG, GIF, or WebP group images are supported."));
      return;
    }
    cb(null, true);
  },
});

const io = new Server(httpServer, {
  cors: {
    origin: allowedOrigins,
    methods: ["GET", "POST"],
    credentials: true,
  },
});

// Redis setup for Socket.IO Adapter (Horizontal Scaling)
const pubClient = redis;
const subClient = pubClient.duplicate();
subClient.on("error", (err) => console.error("Redis SubClient Error:", err.message));
io.adapter(createAdapter(pubClient, subClient));

// Auth Middleware
io.use(socketAuthMiddleware);

// --- INTERNAL PUB/SUB FOR WORKERS ---
subClient.subscribe("realtime:internal", (err) => {
  if (err) console.error("Internal Sub Error:", err);
});

subClient.on("message", (channel, message) => {
  if (channel === "realtime:internal") {
    try {
      const data = JSON.parse(message);
      const target = Array.isArray(data.rooms) && data.rooms.length > 0 ? data.rooms : data.room;
      console.log(`[Redis] ACK: Internal message received for target ${Array.isArray(target) ? target.join(",") : target}`);
      if (target) {
        io.to(target).emit(data.event, data.payload);
      }
    } catch (e) {
      console.error("[Redis] Failed to parse internal message", e);
    }
  }
});

io.on("connection", (socket: AuthenticatedSocket) => {
  const userId = socket.user?.id;
  if (!userId) return socket.disconnect();

  // Register Modular Handlers synchronously before awaiting async DB room joins
  registerPresenceHandler(io, socket);
  registerMessageHandler(io, socket);
  registerCallHandler(io, socket);
  registerGroupHandler(io, socket);
  registerPrivacyHandler(io, socket);
  registerSettingsHandler(io, socket);

  socket.on("ping", (cb?: () => void) => {
    if (typeof cb === "function") cb();
  });

  // Auto-join all conversation rooms on every connect / reconnect
  void autoJoinUserConversations(socket, userId);

  console.log("[Neurality] Authenticated socket connected.");
});

// --- REST API FOR HISTORY ---

app.get("/api/conversations", restAuthMiddleware, async (req, res) => {
  const userId = (req as any).userId;
  const startTime = Date.now();
  
  try {

    const dbQuery = prisma.conversations.findMany({
      where: { members: { some: { user_id: userId } } },
      take: 100,
      include: { 
        members: { include: { user: { select: { id: true, username: true, profile_pic: true } } } }, 
        messages: { where: { is_deleted: false, deletions: { none: { user_id: userId } } }, orderBy: [{ created_at: 'desc' }, { id: 'desc' }], take: 1 },
        chat_settings: { where: { user_id: userId } }
      },
      orderBy: { updated_at: 'desc' }
    });

    const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error("Database timeout")), 10000));
    
    // 10s Timeout protection
    const rawConvs = (await Promise.race([dbQuery, timeout])) as any[];

    const now = new Date();
    const myMemberships = rawConvs.map((conv) => {
      const me = (conv.members || []).find((m: any) => m.user_id === userId);
      return { convId: conv.id, lastReadAt: me?.last_read_at || null };
    });

    const unreadCounts = await Promise.all(
      myMemberships.map(async ({ convId, lastReadAt }) => {
        const count = await prisma.messages.count({
          where: {
            conversation_id: convId,
            sender_id: { not: userId },
            is_deleted: false,
            deletions: { none: { user_id: userId } },
            reads: { none: { user_id: userId } },
            ...(lastReadAt ? { created_at: { gt: lastReadAt } } : {}),
            OR: [{ expires_at: null }, { expires_at: { gt: now } }],
          },
        });
        return [convId, count] as const;
      })
    );
    const unreadByConversation = new Map(unreadCounts);
    
    console.log(`[REST] DB Query took ${Date.now() - startTime}ms. Fetched ${rawConvs.length} convs.`);

    // Defensive Serialization
    const serializedConvs = rawConvs.map(conv => {
      return {
        id: conv.id || "",
        type: conv.type || "direct",
        name: conv.name || null,
        description: conv.description || null,
        avatar: conv.avatar || null,
        created_at: conv.created_at ? new Date(conv.created_at).toISOString() : null,
        updated_at: conv.updated_at ? new Date(conv.updated_at).toISOString() : null,
        chat_settings: conv.chat_settings || [],
        unread_count: unreadByConversation.get(conv.id) || 0,
        members: (conv.members || []).map((m: any) => ({
          user_id: m.user_id,
          role: m.role || "member",
          user: m.user ? {
            id: m.user.id,
            username: m.user.username || "Unknown",
            profile_pic: m.user.profile_pic || null
          } : null
        })).filter((m: any) => m.user_id),
        messages: (conv.messages || []).map((msg: any) => ({
          id: msg.id,
          content: msg.content || "",
          type: msg.type || "text",
          sender_id: msg.sender_id,
          created_at: msg.created_at ? new Date(msg.created_at).toISOString() : null
        }))
      };
    });

    const payloadStr = JSON.stringify(serializedConvs);
    const payloadSize = Buffer.byteLength(payloadStr, 'utf8');
    console.log(`[REST] Serialization successful. Payload size: ${(payloadSize / 1024).toFixed(2)} KB`);

    res.status(200).json({ success: true, conversations: serializedConvs });
  } catch (error: any) {
    console.error("[REST] Conversation request failed.");
    res.status(500).json({ success: false, message: "Failed to load conversations" });
  }
});

app.post("/api/groups/create", restAuthMiddleware, upload.single("group_pic"), async (req, res) => {
  const userId = (req as any).userId;
  const { name, description, members } = req.body;
  
  // Parse members if sent as string (from FormData)
  let userIds: number[] = [];
  if (Array.isArray(members)) {
    userIds = members.map(id => parseInt(id as any));
  } else if (typeof members === 'string') {
    userIds = members.split(',').map(id => parseInt(id.trim()));
  }

  let avatarUrl: string | null = null;
  if (req.file) {
    try {
      avatarUrl = await uploadGroupAvatarViaFlask(
        req.file,
        req.headers.authorization
      );
    } catch (uploadErr: any) {
      console.error("Group avatar upload error:", uploadErr?.message);
      return res.status(uploadErr?.statusCode || 502).json({
        message: "Unable to upload group avatar.",
      });
    }
  }

  try {
    const conversation = await prisma.conversations.create({
      data: {
        type: "group",
        name: name,
        description: description,
        avatar: avatarUrl,
        members: {
          create: [
            { user_id: userId, role: "admin" },
            ...userIds.filter(id => id !== userId).map(id => ({ user_id: id, role: "member" }))
          ]
        }
      },
      include: { 
        members: { include: { user: { select: { id: true, username: true, profile_pic: true } } } } 
      }
    });
    res.json({ success: true, group: conversation });
  } catch (err: any) {
    console.error("Group creation error:", err.message);
    res.status(500).json({ message: "Failed to create group" });
  }
});

app.get("/api/chat/dm/:targetUserId", restAuthMiddleware, async (req, res) => {
  const userId = (req as any).userId;
  const targetUserId = parseInt(req.params.targetUserId as string);
  
  if (isNaN(targetUserId)) return res.status(400).json({ message: "Invalid user ID" });

  try {
    const now = new Date();
    let conversation = await prisma.conversations.findFirst({
      where: {
        type: "direct",
        AND: [
          { members: { some: { user_id: userId } } },
          { members: { some: { user_id: targetUserId } } }
        ]
      },
      include: {
        chat_settings: { where: { user_id: userId } },
        messages: {
          where: { 
            is_deleted: false,
            deletions: { none: { user_id: userId } },
            OR: [{ expires_at: null }, { expires_at: { gt: now } }]
          },
          include: { 
            sender: { select: { id: true, username: true, profile_pic: true } },
            reactions: { include: { user: { select: { id: true, username: true } } } },
            reads: true,
            reply_to: { select: { id: true, content: true, sender_id: true, type: true, is_deleted: true } },
            edits: { orderBy: { edited_at: 'desc' }, take: 1 }
          },
          orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
          take: 100
        }
      }
    });

    if (!conversation) {
      conversation = await prisma.conversations.create({
        data: {
          type: "direct",
          members: {
            create: [
              { user_id: userId },
              { user_id: targetUserId }
            ]
          }
        },
        include: {
          chat_settings: { where: { user_id: userId } },
          messages: {
            where: { is_deleted: false, OR: [{ expires_at: null }, { expires_at: { gt: now } }] },
            include: { 
              sender: { select: { id: true, username: true, profile_pic: true } },
              reactions: { include: { user: { select: { id: true, username: true } } } },
              reads: true,
              edits: { orderBy: { edited_at: 'desc' }, take: 1 },
              reply_to: { select: { id: true, content: true, sender_id: true, type: true, is_deleted: true } }
            },
            orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
            take: 100
          }
        }
      });
    }

    // Tag messages with is_mine for the requesting user
    const messages = [...(conversation!.messages || [])].reverse().map((m: any) => ({
      ...m,
      is_mine: m.sender_id === userId,
      is_read: m.reads?.some((r: any) => r.user_id !== m.sender_id) || false
    }));

    const pinnedRows = await prisma.pinned_messages.findMany({
      where: { conversation_id: conversation!.id },
      orderBy: { pinned_at: "desc" },
    });
    const visibleById = new Map(messages.map((m: any) => [m.id, m]));
    const pinnedMessages = pinnedRows.map((p: any) => visibleById.get(p.message_id)).filter(Boolean);

    res.json({ 
      conversation: { 
        id: conversation!.id, 
        type: conversation!.type,
        settings: (conversation as any).chat_settings?.[0] || {},
        pinned_messages: pinnedMessages
      }, 
      messages 
    });
  } catch (err) {
    console.error("DM fetch error:", err);
    res.status(500).json({ messages: [] });
  }
});

app.get("/api/messages/:conversationId", restAuthMiddleware, async (req, res) => {
  const conversationId = req.params.conversationId as string;
  const userId = (req as any).userId;

  try {
    // 1. Authorize membership
    const member = await prisma.conversation_members.findFirst({
      where: { conversation_id: conversationId, user_id: userId }
    });
    if (!member) {
      return res.status(403).json({ message: "Unauthorized: You are not a member of this conversation." });
    }

    const now = new Date();
    const limitValue = Number.parseInt(String(req.query.limit || "50"), 10);
    const limit = Number.isFinite(limitValue) ? Math.min(Math.max(limitValue, 1), 100) : 50;
    const cursorMessage = typeof req.query.cursor === "string" ? await prisma.messages.findFirst({ where: { id: req.query.cursor, conversation_id: conversationId }, select: { created_at: true, id: true } }) : null;
    const where: any = {
        conversation_id: conversationId, 
        is_deleted: false,
        deletions: { none: { user_id: userId } },
        OR: [{ expires_at: null }, { expires_at: { gt: now } }],
        ...(cursorMessage ? { OR: [{ created_at: { lt: cursorMessage.created_at } }, { created_at: cursorMessage.created_at, id: { lt: cursorMessage.id } }] } : {}),
      };
    const [messagesRaw, convSettings, pinnedRows] = await Promise.all([
      prisma.messages.findMany({
        where,
        take: limit + 1,
        include: { 
          reactions: { include: { user: { select: { id: true, username: true } } } }, 
          reads: true,
          reply_to: { select: { id: true, content: true, sender_id: true, type: true, is_deleted: true } },
          sender: { select: { id: true, username: true, profile_pic: true } }
        },
        orderBy: [{ created_at: 'desc' }, { id: 'desc' }]
      }),
      prisma.chat_settings.findFirst({ where: { conversation_id: conversationId, user_id: userId } }),
      prisma.pinned_messages.findMany({ where: { conversation_id: conversationId }, orderBy: { pinned_at: "desc" } }),
    ]);
    const hasMore = messagesRaw.length > limit;
    const pageMessages = messagesRaw.slice(0, limit).reverse().map((m: any) => ({
      ...m,
      is_mine: m.sender_id === userId,
      is_read: m.reads?.some((r: any) => r.user_id !== m.sender_id) || false,
    }));
    const visibleById = new Map(pageMessages.map((m: any) => [m.id, m]));
    const pinnedMessages = pinnedRows.map((p: any) => visibleById.get(p.message_id)).filter(Boolean);
    res.json({
      conversation: { id: conversationId, settings: convSettings || {}, pinned_messages: pinnedMessages },
      messages: pageMessages,
      next_cursor: hasMore ? messagesRaw[limit - 1].id : null,
      has_next: hasMore,
      limit,
    });
  } catch (err) {
    console.error("Messages fetch error:", err);
    res.status(500).json({ message: "Internal server error" });
  }
});

app.post("/api/conversations/:conversationId/clear-history", restAuthMiddleware, chatRestRateLimit(3), async (req, res) => {
  const conversationId = String(req.params.conversationId || "");
  const userId = (req as any).userId;
  try {
    const member = await prisma.conversation_members.findFirst({ where: { conversation_id: conversationId, user_id: userId } });
    if (!member) return res.status(404).json({ message: "Conversation not found." });
    let cursor: string | undefined;
    let removed = 0;
    for (;;) {
      const page = await prisma.messages.findMany({
        where: { conversation_id: conversationId, is_deleted: false, ...(cursor ? { id: { gt: cursor } } : {}) },
        select: { id: true },
        orderBy: { id: "asc" },
        take: 500,
      });
      if (!page.length) break;
      await prisma.message_deletions.createMany({ data: page.map((item) => ({ message_id: item.id, user_id: userId })), skipDuplicates: true });
      removed += page.length;
      cursor = page[page.length - 1].id;
      if (page.length < 500) break;
    }
    await prisma.conversation_members.updateMany({
      where: { conversation_id: conversationId, user_id: userId },
      data: { last_read_at: new Date() },
    });
    io.to(`user:${userId}`).emit("messages_read", { conversationId });
    return res.json({ message: "Conversation history cleared for your account.", deleted_count: removed });
  } catch (error) {
    console.error("Conversation history clear failed.");
    return res.status(503).json({ message: "Unable to clear conversation history." });
  }
});

app.get("/api/conversations/:conversationId/search", restAuthMiddleware, chatRestRateLimit(30), async (req, res) => {
  const conversationId = String(req.params.conversationId || "");
  const userId = (req as any).userId;
  const queryText = typeof req.query.q === "string" ? req.query.q.trim() : "";
  const limitValue = Number.parseInt(String(req.query.limit || "20"), 10);
  const limit = Number.isFinite(limitValue) ? Math.min(Math.max(limitValue, 1), 50) : 20;
  if (queryText.length < 2 || queryText.length > 100) return res.status(400).json({ message: "Enter a search between 2 and 100 characters." });
  try {
    const member = await prisma.conversation_members.findFirst({ where: { conversation_id: conversationId, user_id: userId } });
    if (!member) return res.status(404).json({ message: "Conversation not found." });
    let cursorDate: Date | null = null;
    let cursorId: string | null = null;
    if (typeof req.query.cursor === "string") {
      try {
        const decoded = Buffer.from(req.query.cursor, "base64url").toString("utf8");
        const splitAt = decoded.indexOf("|");
        cursorDate = new Date(decoded.slice(0, splitAt));
        cursorId = decoded.slice(splitAt + 1);
        if (splitAt < 1 || Number.isNaN(cursorDate.getTime()) || !cursorId) throw new Error("invalid cursor");
      } catch {
        return res.status(400).json({ message: "Invalid search cursor." });
      }
    }
    const rows = await prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT m.id, m.conversation_id, m.sender_id, m.content, m.type, m.created_at,
             ts_headline('simple', coalesce(m.content, ''), websearch_to_tsquery('simple', ${queryText})) AS snippet
      FROM messages AS m
      WHERE m.conversation_id = ${conversationId}
        AND m.is_deleted = FALSE
        AND (m.expires_at IS NULL OR m.expires_at > CURRENT_TIMESTAMP)
        AND m.search_vector @@ websearch_to_tsquery('simple', ${queryText})
        AND NOT EXISTS (SELECT 1 FROM message_deletions d WHERE d.message_id = m.id AND d.user_id = ${userId})
        AND (${cursorDate}::timestamp IS NULL OR (m.created_at, m.id) < (${cursorDate}::timestamp, ${cursorId}::text))
      ORDER BY m.created_at DESC, m.id DESC
      LIMIT ${limit + 1}
    `);
    const hasMore = rows.length > limit;
    const messages = rows.slice(0, limit);
    const last = messages[messages.length - 1];
    const nextCursor = hasMore && last ? Buffer.from(`${new Date(last.created_at).toISOString()}|${last.id}`).toString("base64url") : null;
    return res.json({ messages, next_cursor: nextCursor, has_next: hasMore, limit });
  } catch (error) {
    console.error("Conversation search failed.");
    return res.status(503).json({ message: "Search is temporarily unavailable." });
  }
});

app.get("/api/conversations/:conversationId/media", restAuthMiddleware, async (req, res) => {
  const conversationId = req.params.conversationId as string;
  const userId = (req as any).userId;

  try {
    // 1. Authorize membership
    const member = await prisma.conversation_members.findFirst({
      where: { conversation_id: conversationId, user_id: userId }
    });
    if (!member) {
      return res.status(403).json({ message: "Unauthorized: You are not a member of this conversation." });
    }

    const mediaMessages = await prisma.messages.findMany({
      where: {
        conversation_id: conversationId,
        is_deleted: false,
        type: { in: ["image", "video", "shared_post", "shared_reel"] },
        deletions: { none: { user_id: userId } }
      },
      select: {
        id: true,
        content: true,
        type: true,
        created_at: true,
        sender_id: true
      },
      orderBy: { created_at: 'desc' }
    });

    // Transform shared content if needed (parsing JSON for shared items)
    const media = mediaMessages.map(m => {
      if (m.type.startsWith("shared_")) {
        try {
          const data = JSON.parse(m.content || "");
          return { ...m, url: data.thumbnail || data.video_path || data.image_path };
        } catch (e) { return { ...m, url: m.content }; }
      }
      return { ...m, url: m.content };
    });

    res.json({ media });
  } catch (err) {
    console.error("Media fetch error:", err);
    res.status(500).json({ media: [] });
  }
});


// Helper: Get or Create DM conversation (handled by first handler above)

// Share content API
app.post("/api/chat/share", restAuthMiddleware, async (req, res) => {
  const userId = (req as any).userId;
  const { userIds, postId, reelId, text } = req.body;

  if (!userIds || !Array.isArray(userIds) || userIds.length === 0) {
    return res.status(400).json({ message: "No users selected" });
  }

  try {
    let contentData: any = {};
    let mType = "shared_post";

    if (postId) {
      const post = await prisma.posts.findUnique({
        where: { id: parseInt(postId) },
        include: { user: { select: { username: true, profile_pic: true } } }
      });
      if (post) {
        contentData = {
          id: post.id,
          type: "post",
          title: post.caption || "Post",
          thumbnail: post.image_path,
          route: `/profile/${post.user_id}`,
          creator: { username: post.user.username, profile_pic: post.user.profile_pic }
        };
      }
    } else if (reelId) {
      const reel = await prisma.reels.findUnique({
        where: { id: parseInt(reelId) },
        include: { user: { select: { username: true, profile_pic: true } } }
      });
      if (reel) {
        mType = "shared_reel";
        contentData = {
          id: reel.id,
          type: "reel",
          title: reel.caption || "Reel",
          thumbnail: reel.thumbnail_path || reel.video_path,
          route: `/beat?id=${reel.id}`,
          creator: { username: reel.user.username, profile_pic: reel.user.profile_pic }
        };
      }
    }

    const contentJson = JSON.stringify(contentData);

    for (const targetId of userIds) {
      if (targetId === userId) continue;

      // Get/Create conversation
      let conv = await prisma.conversations.findFirst({
        where: {
          type: "direct",
          AND: [
            { members: { some: { user_id: userId } } },
            { members: { some: { user_id: targetId } } }
          ]
        }
      });

      if (!conv) {
        conv = await prisma.conversations.create({
          data: {
            type: "direct",
            members: { create: [{ user_id: userId }, { user_id: targetId }] }
          }
        });
      }

      // Create message
      const message = await prisma.messages.create({
        data: {
          conversation_id: conv.id,
          sender_id: userId,
          content: contentJson,
          type: mType
        },
        include: { sender: { select: { id: true, username: true, profile_pic: true } } }
      });

      // Emit realtime to conversation room and both users' personal rooms
      io.to(buildMessageTargetRooms(conv.id, [{ user_id: userId }, { user_id: targetId }])).emit("message:received", {
        ...message,
        is_mine: false,
      });
      
      // If the sender is also in a room for this conversation (they usually are if they just sent it)
      // but message:received is for others. The sender gets message:sent.
      // Wait, since this is a loop for multiple receivers, we don't emit message:sent here,
      // instead we just finish and the frontend can assume success or we return the count.
    }

    res.json({ message: `Successfully shared with ${userIds.length} users` });
  } catch (err) {
    console.error("Share error:", err);
    res.status(500).json({ message: "Internal server error" });
  }
});

// ── CRON JOBS ──
cron.schedule("* * * * *", async () => {
  try {
    const purgedCount = await purgeExpiredMessages(prisma, io);
    if (purgedCount > 0) {
      console.log(`[Vanish] Purged ${purgedCount} expired signals.`);
    }
  } catch (err) {
    console.error("Vanish cron error:", err);
  }
});

httpServer.listen(PORT, () => {
  console.log(`[Neurality Realtime] Engine active on port ${PORT}`);
});
