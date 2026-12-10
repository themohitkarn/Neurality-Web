import test from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import {
  verifyRealtimeAuthToken,
  createSocketAuthMiddleware,
  RealtimeAuthError,
} from "../middlewares/auth";
import {
  createMessageHandler,
  autoJoinUserConversations,
  buildMessageTargetRooms,
} from "../handlers/messageHandler";
import { registerPrivacyHandler } from "../handlers/privacyHandler";
import { registerSettingsHandler } from "../handlers/settingsHandler";
import { registerCallHandler } from "../handlers/callHandler";
import { uploadGroupAvatarViaFlask } from "../utils/groupAvatar";
import { purgeExpiredMessages } from "../utils/expiryJob";
import { SocketRateLimiter } from "../utils/socketRateLimiter";

const TEST_SECRET = "test-realtime-secret-32-characters-long!!";

function makeToken(claims: Record<string, any>) {
  return jwt.sign(
    {
      iss: "neurality",
      aud: "neurality-api",
      sub: String(claims.user_id || 1),
      user_id: 1,
      ver: 1,
      sid: "sess-1",
      ...claims,
    },
    TEST_SECRET,
    { expiresIn: "15m" }
  );
}

function createFakeIo() {
  const emitted: Array<{ rooms: string[]; event: string; payload: any }> = [];
  return {
    emitted,
    to(rooms: string | string[]) {
      const targetRooms = Array.isArray(rooms) ? rooms : [rooms];
      return {
        emit(event: string, payload: any) {
          emitted.push({ rooms: targetRooms, event, payload });
        },
      };
    },
  };
}

function createFakeSocket(userId = 1, socketId = "sock-1") {
  const handlers = new Map<string, Function[]>();
  const joinedRooms = new Set<string>();
  const selfEmits: Array<{ event: string; payload: any }> = [];

  const socket: any = {
    id: socketId,
    user: { id: userId, username: `user_${userId}` },
    handshake: { auth: {}, headers: {} },
    joinedRooms,
    selfEmits,
    on(event: string, fn: Function) {
      if (!handlers.has(event)) handlers.set(event, []);
      handlers.get(event)!.push(fn);
    },
    async join(roomOrRooms: string | string[]) {
      const list = Array.isArray(roomOrRooms) ? roomOrRooms : [roomOrRooms];
      for (const r of list) joinedRooms.add(r);
    },
    emit(event: string, payload: any) {
      selfEmits.push({ event, payload });
    },
    to(room: string) {
      return { emit: (_event: string, _payload: any) => {} };
    },
    async trigger(event: string, ...args: any[]) {
      const fns = handlers.get(event) || [];
      for (const fn of fns) {
        await fn(...args);
      }
    },
  };

  return socket;
}

test("verifyRealtimeAuthToken rejects banned user, wrong token_version, revoked and expired sessions", async () => {
  const activeUser = { id: 1, username: "alice", account_type: "personal", token_version: 2 };
  const validSession = {
    id: "sess-1",
    user_id: 1,
    revoked_at: null,
    expires_at: new Date(Date.now() + 60_000),
  };

  // Valid token passes
  const okPrisma = {
    users: { findUnique: async () => activeUser },
    device_sessions: { findUnique: async () => validSession },
  };
  const verified = await verifyRealtimeAuthToken(makeToken({ user_id: 1, ver: 2, sid: "sess-1" }), okPrisma, TEST_SECRET);
  assert.equal(verified.id, 1);
  assert.equal(verified.token_version, 2);

  // Banned user rejected with 403
  const bannedPrisma = {
    users: { findUnique: async () => ({ ...activeUser, account_type: "banned" }) },
    device_sessions: { findUnique: async () => validSession },
  };
  await assert.rejects(
    verifyRealtimeAuthToken(makeToken({ user_id: 1, ver: 2, sid: "sess-1" }), bannedPrisma, TEST_SECRET),
    (err: any) => err instanceof RealtimeAuthError && err.statusCode === 403
  );

  // Wrong token_version rejected with 401
  await assert.rejects(
    verifyRealtimeAuthToken(makeToken({ user_id: 1, ver: 1, sid: "sess-1" }), okPrisma, TEST_SECRET),
    (err: any) => err instanceof RealtimeAuthError && err.statusCode === 401
  );
  await assert.rejects(
    verifyRealtimeAuthToken(makeToken({ user_id: 1, ver: undefined, sid: "sess-1" }), okPrisma, TEST_SECRET),
    (err: any) => err instanceof RealtimeAuthError && err.statusCode === 401
  );
  await assert.rejects(
    verifyRealtimeAuthToken(makeToken({ user_id: 1, ver: 2, sid: null, session_id: null }), okPrisma, TEST_SECRET),
    (err: any) => err instanceof RealtimeAuthError && err.statusCode === 401
  );

  // Revoked session rejected with 401
  const revokedPrisma = {
    users: { findUnique: async () => activeUser },
    device_sessions: { findUnique: async () => ({ ...validSession, revoked_at: new Date() }) },
  };
  await assert.rejects(
    verifyRealtimeAuthToken(makeToken({ user_id: 1, ver: 2, sid: "sess-1" }), revokedPrisma, TEST_SECRET),
    (err: any) => err instanceof RealtimeAuthError && err.statusCode === 401
  );

  // Missing / deleted session rejected with 401
  const missingSessPrisma = {
    users: { findUnique: async () => activeUser },
    device_sessions: { findUnique: async () => null },
  };
  await assert.rejects(
    verifyRealtimeAuthToken(makeToken({ user_id: 1, ver: 2, sid: "sess-gone" }), missingSessPrisma, TEST_SECRET),
    (err: any) => err instanceof RealtimeAuthError && err.statusCode === 401
  );

  // Socket middleware rejects banned user
  process.env.JWT_SECRET = TEST_SECRET;
  const mw = createSocketAuthMiddleware(bannedPrisma);
  const sock: any = createFakeSocket(1);
  sock.handshake.auth.token = makeToken({ user_id: 1, ver: 2, sid: "sess-1" });
  let nextErr: any = null;
  await mw(sock, (err) => {
    nextErr = err;
  });
  assert.ok(nextErr instanceof Error);
  assert.match(nextErr.message, /suspended/i);
});

test("autoJoinUserConversations joins all conversation rooms on connect/reconnect", async () => {
  const sock = createFakeSocket(7, "sock-reconnect");
  const mockPrisma = {
    conversation_members: {
      findMany: async ({ where }: any) => {
        assert.equal(where.user_id, 7);
        return [{ conversation_id: "conv-a" }, { conversation_id: "conv-b" }];
      },
    },
  };

  const rooms = await autoJoinUserConversations(sock, 7, mockPrisma);
  assert.deepEqual(rooms, ["conversation:conv-a", "conversation:conv-b"]);
  assert.ok(sock.joinedRooms.has("conversation:conv-a"));
  assert.ok(sock.joinedRooms.has("conversation:conv-b"));
});

test("message:send broadcasts to both user:<id> rooms and conversation room and acks without awaiting AI_PROCESS", async () => {
  const io = createFakeIo();
  const socket = createFakeSocket(1, "sock-fast");
  const savedMessages: any[] = [];
  let aiQueueCalls = 0;

  const mockPrisma = {
    conversations: {
      findUnique: async () => ({
        id: "conv-123",
        type: "direct",
        members: [{ user_id: 1 }, { user_id: 2 }],
        chat_settings: [],
      }),
      update: async () => ({ id: "conv-123" }),
    },
    blocked_users: {
      findFirst: async () => null,
    },
    restricted_users: {
      findUnique: async () => null,
    },
    messages: {
      create: async ({ data }: any) => {
        const msg = {
          id: "msg-db-1",
          conversation_id: data.conversation_id,
          sender_id: data.sender_id,
          content: data.content,
          type: data.type,
          client_message_id: data.client_message_id,
          sender: { id: 1, username: "alice", profile_pic: null },
        };
        savedMessages.push(msg);
        return msg;
      },
    },
  };

  // Intentionally simulate a stalled/hanging messageQueue.add AND failing Redis
  const hangingQueue = {
    add: () => {
      aiQueueCalls += 1;
      return new Promise(() => {});
    },
  };
  const failingRedis = {
    get: async () => {
      throw new Error("Redis down");
    },
    set: async () => "OK",
    del: async () => 1,
  };

  createMessageHandler(io as any, socket, {
    prisma: mockPrisma,
    messageQueue: hangingQueue,
    redis: failingRedis,
    rateLimiter: new SocketRateLimiter(),
    timeoutMs: 2000,
  });

  let ackResponse: any = null;
  let broadcastsAtAck = 0;
  let queueCallsAtAck = -1;
  const start = Date.now();
  await socket.trigger(
    "message:send",
    {
      conversationId: "conv-123",
      receiverId: 2,
      content: "hello resilient world",
      type: "text",
      tempId: "client-uuid-1",
    },
    (res: any) => {
      ackResponse = res;
      broadcastsAtAck = io.emitted.length;
      queueCallsAtAck = aiQueueCalls;
    }
  );
  const elapsedMs = Date.now() - start;

  assert.equal(ackResponse?.success, true);
  assert.equal(ackResponse?.message?.id, "msg-db-1");
  assert.equal(ackResponse?.message?.client_message_id, "client-uuid-1");
  assert.ok(elapsedMs < 500, `ACK should return immediately without waiting on BullMQ (took ${elapsedMs}ms)`);
  assert.equal(aiQueueCalls, 1);
  assert.equal(queueCallsAtAck, 0, "AI_PROCESS enqueue begins only after the ACK callback returns");
  assert.equal(broadcastsAtAck, 2, "message:received and unread_update are broadcast before the ACK callback");

  const msgBroadcasts = io.emitted.filter((e) => e.event === "message:received");
  assert.equal(msgBroadcasts.length, 1);
  assert.deepEqual(
    msgBroadcasts[0].rooms.sort(),
    buildMessageTargetRooms("conv-123", [{ user_id: 1 }, { user_id: 2 }]).sort()
  );
  assert.equal(msgBroadcasts[0].payload.content, "hello resilient world");

  const unreadBroadcasts = io.emitted.filter((e) => e.event === "unread_update");
  assert.equal(unreadBroadcasts.length, 1);
  assert.deepEqual(unreadBroadcasts[0].rooms, ["user:2"]);
});

test("per-socket rate limiter blocks message floods without hitting DB", async () => {
  const io = createFakeIo();
  const socket = createFakeSocket(1, "sock-flood");
  let dbCreates = 0;

  const mockPrisma = {
    conversations: {
      findUnique: async () => ({
        id: "conv-rl",
        type: "direct",
        members: [{ user_id: 1 }, { user_id: 2 }],
        chat_settings: [],
      }),
      update: async () => ({}),
    },
    blocked_users: { findFirst: async () => null },
    restricted_users: { findUnique: async () => null },
    messages: {
      create: async ({ data }: any) => {
        dbCreates += 1;
        return {
          id: `m-${dbCreates}`,
          conversation_id: data.conversation_id,
          sender_id: data.sender_id,
          content: data.content,
          client_message_id: data.client_message_id,
          sender: { id: 1, username: "alice", profile_pic: null },
        };
      },
    },
  };

  createMessageHandler(io as any, socket, {
    prisma: mockPrisma,
    messageQueue: { add: async () => ({}) },
    redis: { get: async () => "online", set: async () => "OK", del: async () => 1 },
    rateLimiter: new SocketRateLimiter(),
    rateLimits: { maxMessagesPerWindow: 3, maxTypingPerWindow: 5, maxMutationPerWindow: 5, windowMs: 10_000 },
  });

  const acks: any[] = [];
  for (let i = 0; i < 5; i += 1) {
    await socket.trigger(
      "message:send",
      { conversationId: "conv-rl", content: `msg ${i}`, tempId: `uuid-${i}` },
      (res: any) => acks.push(res)
    );
  }

  assert.equal(dbCreates, 3);
  assert.equal(acks.filter((a) => a.success).length, 3);
  assert.equal(acks[3].success, false);
  assert.equal(acks[3].code, "RATE_LIMITED");
  assert.equal(acks[4].code, "RATE_LIMITED");
});

test("restricted sender DMs route to message_requests without delivering to recipient inbox", async () => {
  const io = createFakeIo();
  const socket = createFakeSocket(1, "sock-restricted");
  let createdMessages = 0;
  const upsertedRequests: any[] = [];

  const mockPrisma = {
    conversations: {
      findUnique: async () => ({
        id: "conv-rest",
        type: "direct",
        members: [{ user_id: 1 }, { user_id: 2 }],
        chat_settings: [],
      }),
    },
    blocked_users: { findFirst: async () => null },
    restricted_users: {
      findUnique: async ({ where }: any) => {
        if (where.user_id_restricted_user_id.user_id === 2 && where.user_id_restricted_user_id.restricted_user_id === 1) {
          return { id: 10 };
        }
        return null;
      },
    },
    message_requests: {
      findUnique: async () => null,
      upsert: async (args: any) => {
        upsertedRequests.push(args);
        return args.create;
      },
    },
    messages: {
      create: async () => {
        createdMessages += 1;
        return {};
      },
    },
  };

  createMessageHandler(io as any, socket, {
    prisma: mockPrisma,
    messageQueue: { add: async () => ({}) },
    redis: { get: async () => "online", set: async () => "OK", del: async () => 1 },
    rateLimiter: new SocketRateLimiter(),
  });

  let ackRes: any = null;
  await socket.trigger(
    "message:send",
    { conversationId: "conv-rest", receiverId: 2, content: "Restricted ping", type: "text", tempId: "req-1" },
    (res: any) => { ackRes = res; }
  );

  assert.equal(ackRes?.success, true);
  assert.equal(ackRes?.request, true);
  assert.equal(createdMessages, 0);
  assert.equal(upsertedRequests.length, 1);
  assert.equal(io.emitted.length, 0);
});

test("message:pin toggles pinned_messages and rejects non-member IDOR attempts", async () => {
  const io = createFakeIo();
  const memberSock = createFakeSocket(1, "sock-member");
  const outsiderSock = createFakeSocket(99, "sock-outsider");
  let pinnedRow: any = null;
  let msgPinnedFlag = false;

  const mockPrisma = {
    messages: {
      findUnique: async () => ({ id: "m-pin-1", conversation_id: "conv-pin", is_deleted: false, content: "Important", type: "text", sender_id: 1 }),
      update: async ({ data }: any) => { msgPinnedFlag = data.is_pinned; return { id: "m-pin-1", is_pinned: msgPinnedFlag }; },
    },
    conversation_members: {
      findMany: async () => [{ user_id: 1 }, { user_id: 2 }],
    },
    pinned_messages: {
      findFirst: async () => pinnedRow,
      create: async ({ data }: any) => { pinnedRow = { id: "pin-1", ...data }; return pinnedRow; },
      delete: async () => { pinnedRow = null; },
    },
  };

  createMessageHandler(io as any, outsiderSock, { prisma: mockPrisma, rateLimiter: new SocketRateLimiter() });
  await outsiderSock.trigger("message:pin", { messageId: "m-pin-1" });
  assert.equal(io.emitted.length, 0, "Non-member cannot pin a message");

  createMessageHandler(io as any, memberSock, { prisma: mockPrisma, rateLimiter: new SocketRateLimiter() });
  await memberSock.trigger("message:pin", { messageId: "m-pin-1" });
  assert.equal(msgPinnedFlag, true);
  assert.equal(io.emitted[0].event, "message:pinned");
  assert.equal(io.emitted[0].payload.pinned, true);

  await memberSock.trigger("message:pin", { messageId: "m-pin-1" });
  assert.equal(msgPinnedFlag, false);
  assert.equal(io.emitted[1].payload.pinned, false);
});

test("reaction:toggle switches existing emoji instead of P2002 duplicate insert", async () => {
  const io = createFakeIo();
  const socket = createFakeSocket(1, "sock-react");
  let reaction: any = null;

  const mockPrisma = {
    messages: { findUnique: async () => ({ id: "m-r1", conversation_id: "conv-r1" }) },
    conversation_members: { findFirst: async () => ({ user_id: 1 }) },
    message_reactions: {
      findFirst: async () => reaction,
      create: async ({ data }: any) => { reaction = { id: "react-1", ...data }; return reaction; },
      update: async ({ data }: any) => { reaction = { ...reaction, ...data }; return reaction; },
      delete: async () => { reaction = null; },
      findMany: async () => (reaction ? [{ ...reaction, user: { id: 1, username: "alice" } }] : []),
    },
  };

  createMessageHandler(io as any, socket, { prisma: mockPrisma, rateLimiter: new SocketRateLimiter() });
  await socket.trigger("reaction:toggle", { messageId: "m-r1", emoji: "❤️" });
  assert.equal(reaction?.emoji, "❤️");

  await socket.trigger("reaction:toggle", { messageId: "m-r1", emoji: "😂" });
  assert.equal(reaction?.emoji, "😂");
  assert.equal(io.emitted[1].payload.reactions.length, 1);

  await socket.trigger("reaction:toggle", { messageId: "m-r1", emoji: "😂" });
  assert.equal(reaction, null);
});

test("message:edit enforces sender ownership IDOR check and records edit", async () => {
  const io = createFakeIo();
  const ownerSock = createFakeSocket(1, "sock-owner");
  const attackerSock = createFakeSocket(2, "sock-attacker");
  let currentContent = "original";
  let editRecords = 0;

  const mockPrisma = {
    messages: {
      findUnique: async () => ({ id: "m-ed-1", conversation_id: "conv-ed", sender_id: 1, content: currentContent, type: "text", is_deleted: false }),
      update: async ({ data }: any) => { currentContent = data.content; return {}; },
    },
    message_edits: {
      create: async () => { editRecords += 1; return {}; },
    },
    conversations: {
      findUnique: async () => ({ members: [{ user_id: 1 }, { user_id: 2 }] }),
    },
    $transaction: async (ops: any[]) => Promise.all(ops),
  };

  createMessageHandler(io as any, attackerSock, { prisma: mockPrisma, rateLimiter: new SocketRateLimiter() });
  await attackerSock.trigger("message:edit", { messageId: "m-ed-1", newContent: "hacked" });
  assert.equal(editRecords, 0);
  assert.equal(io.emitted.length, 0);

  createMessageHandler(io as any, ownerSock, { prisma: mockPrisma, rateLimiter: new SocketRateLimiter() });
  await ownerSock.trigger("message:edit", { messageId: "m-ed-1", newContent: "updated text" });
  assert.equal(editRecords, 1);
  assert.equal(currentContent, "updated text");
  assert.equal(io.emitted[0].event, "message:updated");
  assert.equal(io.emitted[0].payload.content, "updated text");
});

test("message:seen updates last_read_at, respects read_receipts privacy, and emits messages_read", async () => {
  const io = createFakeIo();
  const readerSock = createFakeSocket(2, "sock-reader");
  let receiptsEnabled = true;
  let lastReadUpdates = 0;
  let readsCreated = 0;

  const mockPrisma = {
    conversation_members: {
      findFirst: async () => ({ user_id: 2 }),
      updateMany: async () => { lastReadUpdates += 1; return { count: 1 }; },
    },
    users: {
      findUnique: async () => ({ read_receipts_enabled: receiptsEnabled }),
    },
    messages: {
      findMany: async () => [{ id: "m-1", sender_id: 1 }],
    },
    message_reads: {
      createMany: async ({ data }: any) => { readsCreated += data.length; return { count: data.length }; },
    },
  };

  createMessageHandler(io as any, readerSock, { prisma: mockPrisma, rateLimiter: new SocketRateLimiter() });
  await readerSock.trigger("message:seen", { conversationId: "conv-s1", messageIds: ["m-1"] });
  assert.equal(lastReadUpdates, 1);
  assert.equal(readsCreated, 1);
  assert.ok(io.emitted.some((e) => e.event === "messages_read" && e.rooms.includes("user:2")));
  assert.ok(io.emitted.some((e) => e.event === "message:seen_update" && e.rooms.includes("user:1")));

  // With read_receipts_enabled = false: updates unread state, suppresses sender receipt
  io.emitted.length = 0;
  receiptsEnabled = false;
  await readerSock.trigger("message:seen", { conversationId: "conv-s1", messageIds: ["m-1"] });
  assert.equal(lastReadUpdates, 2);
  assert.equal(readsCreated, 1);
  assert.ok(io.emitted.some((e) => e.event === "messages_read"));
  assert.equal(io.emitted.filter((e) => e.event === "message:seen_update").length, 0);
});

test("settings:update disappearing_timer validates allowlist and purgeExpiredMessages notifies rooms", async () => {
  const io = createFakeIo();
  const sock = createFakeSocket(1, "sock-settings");
  let savedSetting: any = null;

  const settingsPrisma = {
    conversation_members: { findFirst: async () => ({ user_id: 1 }) },
    chat_settings: {
      findFirst: async () => savedSetting,
      create: async ({ data }: any) => { savedSetting = { id: "cs-1", ...data }; return savedSetting; },
      update: async ({ data }: any) => { savedSetting = { ...savedSetting, ...data }; return savedSetting; },
    },
  };

  registerSettingsHandler(io as any, sock, settingsPrisma);
  await sock.trigger("settings:update", { conversationId: "conv-v1", key: "disappearing_timer", value: 999 });
  assert.equal(savedSetting, null, "Invalid timer values must be rejected");

  await sock.trigger("settings:update", { conversationId: "conv-v1", key: "disappearing_timer", value: 3600 });
  assert.equal(savedSetting?.disappearing_timer, 3600);

  let deletedIds: string[] = [];
  const expiryPrisma = {
    messages: {
      findMany: async () => [{ id: "exp-1", conversation_id: "conv-v1" }],
      deleteMany: async ({ where }: any) => { deletedIds = where.id.in; return { count: deletedIds.length }; },
    },
  };
  const purged = await purgeExpiredMessages(expiryPrisma, io);
  assert.equal(purged, 1);
  assert.deepEqual(deletedIds, ["exp-1"]);
  assert.equal(io.emitted[0].event, "message:deleted");
  assert.equal(io.emitted[0].payload.expired, true);
});

test("privacy handler restricts/unrestricts users and rejects non-numeric report targetId", async () => {
  const io = createFakeIo();
  const sock = createFakeSocket(1, "sock-priv");
  const restrictedOps: string[] = [];
  const reports: any[] = [];

  const privPrisma = {
    users: { findUnique: async () => ({ id: 2 }) },
    restricted_users: {
      upsert: async () => { restrictedOps.push("restrict"); return {}; },
      deleteMany: async () => { restrictedOps.push("unrestrict"); return { count: 1 }; },
    },
    reports: {
      create: async ({ data }: any) => { reports.push(data); return { id: 1, ...data }; },
    },
  };

  registerPrivacyHandler(io as any, sock, privPrisma);
  await sock.trigger("user:restrict", { targetId: 2 });
  await sock.trigger("user:unrestrict", { targetId: 2 });
  assert.deepEqual(restrictedOps, ["restrict", "unrestrict"]);

  await sock.trigger("content:report", { targetType: "user", targetId: "not-a-number" as any, reason: "spam" });
  assert.equal(reports.length, 0);

  await sock.trigger("content:report", { targetType: "user", targetId: 2, reason: "spam" });
  assert.equal(reports.length, 1);
  assert.equal(reports[0].target_id, 2);
});

test("call handler call:reject clears Redis call keys and notifies caller", async () => {
  const io = createFakeIo();
  const sock = createFakeSocket(9, "sock-call");
  const deletedKeys: string[] = [];
  const fakeRedis = {
    set: async () => "OK",
    del: async (...keys: string[]) => {
      deletedKeys.push(...keys);
      return keys.length;
    },
  };

  registerCallHandler(io as any, sock, fakeRedis);

  await sock.trigger("call:reject", { to: "invalid" as any });
  assert.equal(deletedKeys.length, 0);
  assert.equal(io.emitted.length, 0);

  await sock.trigger("call:reject", { to: 15 });
  assert.deepEqual(deletedKeys, ["rtc:9:15", "rtc:15:9"]);
  assert.deepEqual(io.emitted[0], {
    rooms: ["user:15"],
    event: "call:rejected",
    payload: { from: 9 },
  });
});

test("uploadGroupAvatarViaFlask forwards memory buffer to Flask and returns Cloudinary CDN URL", async () => {
  let calledUrl = "";
  let calledAuth = "";
  const fakeFetch = async (url: any, init: any) => {
    calledUrl = String(url);
    calledAuth = init?.headers?.Authorization || "";
    assert.ok(init?.body instanceof FormData);
    return {
      ok: true,
      status: 201,
      async json() {
        return { url: "https://res.cloudinary.com/demo/image/upload/v1/neurality/groups/uuid.webp" };
      },
    } as any;
  };

  const url = await uploadGroupAvatarViaFlask(
    { buffer: Buffer.from("fake-img"), mimetype: "image/webp", originalname: "icon.webp" },
    "Bearer user-jwt",
    "https://api.neurality.test/api",
    fakeFetch
  );
  assert.equal(calledUrl, "https://api.neurality.test/api/chat/group-avatar");
  assert.equal(calledAuth, "Bearer user-jwt");
  assert.equal(url, "https://res.cloudinary.com/demo/image/upload/v1/neurality/groups/uuid.webp");
});
