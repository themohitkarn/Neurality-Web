import { Server } from "socket.io";
import axios from "axios";
import prisma from "../utils/prisma";
import { messageQueue } from "../queues/messageQueue";
import { AuthenticatedSocket } from "../middlewares/auth";
import redis from "../utils/redis";
import { defaultSocketRateLimiter, SocketRateLimiter } from "../utils/socketRateLimiter";

export interface RateLimitConfig {
  maxMessagesPerWindow: number;
  maxTypingPerWindow: number;
  maxMutationPerWindow: number;
  windowMs: number;
}

export interface MessageHandlerDeps {
  prisma: any;
  redis: any;
  messageQueue: { add: (name: string, payload: any, opts?: any) => Promise<any> };
  rateLimiter: SocketRateLimiter;
  rateLimits: RateLimitConfig;
  httpPost: (url: string, data: any, config?: any) => Promise<any>;
  timeoutMs: number;
}

const DEFAULT_RATE_LIMITS: RateLimitConfig = {
  maxMessagesPerWindow: 20,
  maxTypingPerWindow: 30,
  maxMutationPerWindow: 20,
  windowMs: 10_000,
};

export function buildMessageTargetRooms(
  convId: string,
  members: Array<{ user_id: number }> = []
): string[] {
  const rooms = new Set<string>([`conversation:${convId}`]);
  for (const member of members) {
    if (member && Number.isInteger(member.user_id)) {
      rooms.add(`user:${member.user_id}`);
    }
  }
  return Array.from(rooms);
}

export async function autoJoinUserConversations(
  socket: AuthenticatedSocket,
  userId: number,
  prismaClient: any = prisma
): Promise<string[]> {
  try {
    const memberships = await prismaClient.conversation_members.findMany({
      where: { user_id: userId },
      select: { conversation_id: true },
    });
    const rooms: string[] = memberships.map(
      (m: { conversation_id: string }) => `conversation:${m.conversation_id}`
    );
    if (rooms.length > 0) {
      await socket.join(rooms);
    }
    return rooms;
  } catch (err) {
    console.error("Failed to auto-join conversation rooms:", err);
    return [];
  }
}

export function createMessageHandler(
  io: Server,
  socket: AuthenticatedSocket,
  overrides: Partial<MessageHandlerDeps> = {}
) {
  const userId = socket.user?.id;
  if (!userId) return;

  const deps: MessageHandlerDeps = {
    prisma,
    redis,
    messageQueue,
    rateLimiter: overrides.rateLimiter || defaultSocketRateLimiter,
    rateLimits: { ...DEFAULT_RATE_LIMITS, ...(overrides.rateLimits || {}) },
    httpPost: axios.post.bind(axios),
    timeoutMs: 10_000,
    ...overrides,
  };

  socket.on("disconnect", () => {
    deps.rateLimiter.clearSocket(socket.id);
  });

  // 1. Join Conversation Room (kept for explicit thread open/switch)
  socket.on("conversation:join", async (conversationId: string) => {
    if (!deps.rateLimiter.consume(socket.id, "conversation:join", 60, deps.rateLimits.windowMs)) return;
    try {
      if (!conversationId) return;
      const member = await deps.prisma.conversation_members.findFirst({
        where: {
          conversation_id: conversationId,
          user_id: userId,
        },
      });
      if (!member) {
        socket.emit("error", { message: "Unauthorized: You are not a member of this conversation." });
        return;
      }
      await socket.join(`conversation:${conversationId}`);
    } catch (err) {
      console.error("Error joining conversation room:", err);
      socket.emit("error", { message: "Failed to join conversation room." });
    }
  });

  // 2. Send Message
  socket.on(
    "message:send",
    async (
      data: {
        content: string;
        conversationId?: string;
        receiverId?: number;
        groupId?: number;
        type?: string;
        replyToId?: string;
        isVanish?: boolean;
        expiresIn?: number;
        tempId?: string;
      },
      ack?: (response: any) => void
    ) => {
      if (
        !deps.rateLimiter.consume(
          socket.id,
          "message:send",
          deps.rateLimits.maxMessagesPerWindow,
          deps.rateLimits.windowMs
        )
      ) {
        const rateLimitError = "You are sending messages too fast. Please slow down.";
        if (ack) {
          ack({ success: false, error: rateLimitError, code: "RATE_LIMITED" });
        } else {
          socket.emit("error", { message: rateLimitError, code: "RATE_LIMITED" });
        }
        return;
      }

      let timeoutHandle: ReturnType<typeof setTimeout> | undefined;

      try {
        if (typeof data?.content !== "string" || data.content.length > 4000 || !data.content.trim()) {
          if (ack) ack({ success: false, error: "Message content is invalid." });
          return;
        }
        console.log("[CommSDK] Message event received.");

        const processMessage = async () => {
          let convId = data.conversationId;

          if (!convId) {
            if (data.receiverId) {
              const isSelf = userId === data.receiverId;
              const existing = await deps.prisma.conversations.findFirst({
                where: {
                  type: "direct",
                  AND: isSelf
                    ? [
                        { members: { some: { user_id: userId } } },
                        { members: { none: { user_id: { not: userId } } } },
                      ]
                    : [
                        { members: { some: { user_id: userId } } },
                        { members: { some: { user_id: data.receiverId } } },
                      ],
                },
              });

              if (existing) {
                convId = existing.id;
              } else {
                const created = await deps.prisma.conversations.create({
                  data: {
                    type: "direct",
                    members: {
                      create: isSelf
                        ? [{ user_id: userId }]
                        : [{ user_id: userId }, { user_id: data.receiverId }],
                    },
                  },
                });
                convId = created.id;
              }
            } else if (data.groupId) {
              const groupConv = await deps.prisma.conversations.findFirst({
                where: {
                  id: data.groupId?.toString(),
                  type: "group",
                },
              });
              if (groupConv) convId = groupConv.id;
            }
          }

          if (!convId) throw new Error("No conversation found");

          const conversation = await deps.prisma.conversations.findUnique({
            where: { id: convId },
            include: {
              members: true,
              chat_settings: { where: { user_id: userId } },
            },
          });

          if (!conversation) {
            throw new Error("Conversation not found.");
          }

          const isMember = conversation.members.some((m: any) => m.user_id === userId);
          if (!isMember) {
            throw new Error("Unauthorized: You are not a member of this conversation.");
          }

          const activeSettings = conversation.chat_settings?.[0] as any;
          const ttl = activeSettings?.disappearing_timer || 0;

          if (conversation?.type === "direct") {
            const otherMember = conversation.members.find((m: any) => m.user_id !== userId);
            if (otherMember) {
              const isBlocked = await deps.prisma.blocked_users.findFirst({
                where: {
                  OR: [
                    { blocker_id: userId, blocked_id: otherMember.user_id },
                    { blocker_id: otherMember.user_id, blocked_id: userId },
                  ],
                },
              });
              if (isBlocked) {
                throw new Error("Action restricted by privacy settings.");
              }
              const restricted = await deps.prisma.restricted_users?.findUnique({
                where: { user_id_restricted_user_id: { user_id: otherMember.user_id, restricted_user_id: userId } },
              });
              if (restricted) {
                const request = await deps.prisma.message_requests.findUnique({
                  where: { sender_id_receiver_id: { sender_id: userId, receiver_id: otherMember.user_id } },
                });
                if (!request || request.status !== "accepted") {
                  await deps.prisma.message_requests.upsert({
                    where: { sender_id_receiver_id: { sender_id: userId, receiver_id: otherMember.user_id } },
                    update: { first_message: data.content.slice(0, 500) },
                    create: { sender_id: userId, receiver_id: otherMember.user_id, status: "pending", first_message: data.content.slice(0, 500) },
                  });
                  return { requestOnly: true };
                }
              }
            }
          }

          await socket.join(`conversation:${convId}`);

          let message: any;
          let isDuplicate = false;
          try {
            message = await deps.prisma.messages.create({
              data: {
                conversation_id: convId,
                sender_id: userId,
                content: data.content,
                type: data.type || "text",
                reply_to_id: data.replyToId,
                client_message_id: data.tempId,
                is_vanish: ttl > 0,
                expires_at: ttl > 0 ? new Date(Date.now() + ttl * 1000) : null,
              },
              include: {
                sender: { select: { id: true, username: true, profile_pic: true } },
                reply_to: {
                  select: { id: true, content: true, sender_id: true, type: true, is_deleted: true },
                },
              },
            });
          } catch (err: any) {
            if (err.code === "P2002" && data.tempId) {
              message = await deps.prisma.messages.findUnique({
                where: { client_message_id: data.tempId },
                include: {
                  sender: { select: { id: true, username: true, profile_pic: true } },
                  reply_to: {
                    select: { id: true, content: true, sender_id: true, type: true, is_deleted: true },
                  },
                },
              });
              if (!message) throw new Error("Failed to resolve duplicate message");
              console.log("[CommSDK] DUPLICATE_MESSAGE_RECOVERED", { messageId: message.id });
              isDuplicate = true;
            } else {
              throw err;
            }
          }

          if (!isDuplicate) {
            console.log("[CommSDK] MESSAGE_SAVED", { messageId: message.id });
            const targetRooms = buildMessageTargetRooms(convId, conversation.members);
            io.to(targetRooms).emit("message:received", {
              ...message,
              is_mine: false,
            });
            const recipientRooms = (conversation.members || [])
              .filter((m: any) => m.user_id !== userId)
              .map((m: any) => `user:${m.user_id}`);
            if (recipientRooms.length > 0) {
              io.to(recipientRooms).emit("unread_update", {
                conversationId: convId,
                sender_id: userId,
                group_id: conversation.type === "group" ? convId : undefined,
              });
            }
            socket.emit("message:sent", { ...message, is_mine: true });
          }

          return { message, convId, conversation, isDuplicate };
        };

        const timeout = new Promise<never>((_, reject) => {
          timeoutHandle = setTimeout(
            () => reject(new Error("Timeout: Message processing took too long (10s)")),
            deps.timeoutMs
          );
        });

        const result = await Promise.race([processMessage(), timeout]);
        if ((result as any)?.requestOnly) {
          if (ack) ack({ success: true, request: true, error: "Your message was sent as a request." });
          socket.emit("message:request_sent", { receiverId: data.receiverId || null });
          return;
        }
        const { message, convId, conversation, isDuplicate } = result;

        console.log("[CommSDK] MESSAGE_ACK_SENT", { success: true });
        if (ack) {
          ack({ success: true, message: { ...message, is_mine: true } });
        }

        if (!isDuplicate) {
          // Fire-and-forget post-ack side effects (never block ACK or fail delivery)
          deps.prisma.conversations
            .update({
              where: { id: convId },
              data: { updated_at: new Date() },
            })
            .catch((err: any) => console.error("[CommSDK] Conversation timestamp update failed:", err?.message || err));

          if (data.type === "text" || !data.type) {
            void Promise.resolve()
              .then(() =>
                deps.messageQueue.add("AI_PROCESS", {
                  type: "AI_PROCESS",
                  data: { messageId: message.id, content: data.content },
                })
              )
              .catch((err: any) => console.error("[CommSDK] AI_PROCESS enqueue failed:", err?.message || err));
          }

          const notifyTargets: number[] = conversation.members
            .map((m: any) => m.user_id)
            .filter((uid: number) => uid !== userId);

          if (notifyTargets.length > 0) {
            const flaskUrl = process.env.FLASK_API_URL;
            const internalSecret = process.env.INTERNAL_API_SECRET;
            if (flaskUrl && internalSecret) {
              for (const targetUserId of notifyTargets) {
                deps.redis
                  .get(`presence:${targetUserId}`)
                  .then((isOnline: string | null) => {
                    if (!isOnline || isOnline === "offline") {
                      return deps.httpPost(
                        `${flaskUrl}/notifications/internal/send-push`,
                        {
                          user_id: targetUserId,
                          title: `New message from ${message.sender?.username || "Neurality"}`,
                          body: data.content,
                          type: "new_message",
                        },
                        {
                          headers: { "X-Internal-Secret": internalSecret },
                        }
                      );
                    }
                    return null;
                  })
                  .catch((err: any) => console.error("Push notify error:", err?.message || err));
              }
            }
          }
        }
      } catch (error: any) {
        console.error("[CommSDK] SOCKET_ERROR", error);
        if (ack) {
          ack({ success: false, error: error.message || "Failed to send message" });
        } else {
          socket.emit("error", { message: error.message || "Failed to send message" });
        }
      } finally {
        if (timeoutHandle) {
          clearTimeout(timeoutHandle);
        }
      }
    }
  );

  // 2b. Rapid Sticker Deployment
  socket.on(
    "chat message",
    async (data: { type: string; file: string; roomId: string; tempId?: string }, ack?: (res: any) => void) => {
      if (
        !deps.rateLimiter.consume(
          socket.id,
          "chat message",
          deps.rateLimits.maxMessagesPerWindow,
          deps.rateLimits.windowMs
        )
      ) {
        const rateLimitError = "You are sending messages too fast. Please slow down.";
        if (ack) ack({ success: false, error: rateLimitError, code: "RATE_LIMITED" });
        else socket.emit("error", { message: rateLimitError, code: "RATE_LIMITED" });
        return;
      }

      if (data.type === "sticker" && data.roomId) {
        try {
          const conversation = await deps.prisma.conversations.findUnique({
            where: { id: data.roomId },
            include: { members: true },
          });
          if (!conversation || !conversation.members.some((m: any) => m.user_id === userId)) {
            if (ack) ack({ success: false, error: "Unauthorized: You are not a member of this conversation." });
            return;
          }
          if (conversation.type === "direct") {
            const other = conversation.members.find((m: any) => m.user_id !== userId);
            if (other) {
              const blocked = await deps.prisma.blocked_users.findFirst({
                where: {
                  OR: [
                    { blocker_id: userId, blocked_id: other.user_id },
                    { blocker_id: other.user_id, blocked_id: userId },
                  ],
                },
              });
              if (blocked) {
                if (ack) ack({ success: false, error: "Action restricted by privacy settings." });
                return;
              }
            }
          }

          const message = await deps.prisma.messages.create({
            data: {
              conversation_id: data.roomId,
              sender_id: userId,
              content: data.file,
              type: "sticker",
              client_message_id: data.tempId,
            },
            include: {
              sender: { select: { id: true, username: true, profile_pic: true } },
            },
          });

          const targetRooms = buildMessageTargetRooms(data.roomId, conversation.members);
          io.to(targetRooms).emit("message:received", {
            ...message,
            is_mine: false,
          });
          const recipientRooms = (conversation.members || [])
            .filter((m: any) => m.user_id !== userId)
            .map((m: any) => `user:${m.user_id}`);
          if (recipientRooms.length > 0) {
            io.to(recipientRooms).emit("unread_update", {
              conversationId: data.roomId,
              sender_id: userId,
              group_id: conversation.type === "group" ? data.roomId : undefined,
            });
          }
          socket.emit("message:sent", { ...message, is_mine: true });

          if (ack) ack({ success: true, message: { ...message, is_mine: true } });

          deps.prisma.conversations
            .update({
              where: { id: data.roomId },
              data: { updated_at: new Date() },
            })
            .catch((err: any) => console.error("Sticker conversation update error:", err?.message || err));
        } catch (err) {
          console.error("Sticker deployment error:", err);
          if (ack) ack({ success: false, error: "Failed to send sticker" });
        }
      }
    }
  );

  // 3. Edit Message
  socket.on("message:edit", async (data: { messageId: string; newContent: string }) => {
    if (
      !deps.rateLimiter.consume(
        socket.id,
        "message:edit",
        deps.rateLimits.maxMutationPerWindow,
        deps.rateLimits.windowMs
      )
    ) {
      return;
    }
    try {
      if (typeof data?.messageId !== "string" || typeof data?.newContent !== "string" || !data.newContent.trim() || data.newContent.length > 4000) return;
      const trimmedContent = data.newContent.trim();
      const msg = await deps.prisma.messages.findUnique({ where: { id: data.messageId } });
      if (!msg || msg.sender_id !== userId || msg.is_deleted || msg.type !== "text") return;

      await deps.prisma.$transaction([
        deps.prisma.message_edits.create({
          data: { message_id: data.messageId, old_content: msg.content || "", new_content: trimmedContent },
        }),
        deps.prisma.messages.update({
          where: { id: data.messageId },
          data: { content: trimmedContent, is_edited: true },
        }),
      ]);

      const conv = await deps.prisma.conversations.findUnique({
        where: { id: msg.conversation_id },
        select: { members: { select: { user_id: true } } },
      });
      io.to(buildMessageTargetRooms(msg.conversation_id, conv?.members || [])).emit("message:updated", {
        conversationId: msg.conversation_id,
        messageId: data.messageId,
        content: trimmedContent,
      });
    } catch (err) {
      console.error("Edit error:", err);
    }
  });

  // 4. Delete Message (Unsend for everyone)
  socket.on("message:delete", async (data: { messageId: string }) => {
    if (
      !deps.rateLimiter.consume(
        socket.id,
        "message:delete",
        deps.rateLimits.maxMutationPerWindow,
        deps.rateLimits.windowMs
      )
    ) {
      return;
    }
    try {
      const msg = await deps.prisma.messages.findUnique({ where: { id: data.messageId } });
      if (!msg || msg.sender_id !== userId) return;

      await deps.prisma.messages.update({ where: { id: data.messageId }, data: { is_deleted: true } });
      io.to(`conversation:${msg.conversation_id}`).emit("message:deleted", { messageId: data.messageId });
    } catch (err) {
      console.error("Delete error:", err);
    }
  });

  // 4b. Delete for me ONLY
  socket.on("message:delete_for_me", async (data: { messageId: string }) => {
    if (
      !deps.rateLimiter.consume(
        socket.id,
        "message:delete_for_me",
        deps.rateLimits.maxMutationPerWindow,
        deps.rateLimits.windowMs
      )
    ) {
      return;
    }
    try {
      await deps.prisma.message_deletions.create({
        data: { message_id: data.messageId, user_id: userId },
      });
      socket.emit("message:deleted_for_me", { messageId: data.messageId });
    } catch (err) {
      console.error("Delete for me error:", err);
    }
  });

  // 5. Typing Indicators (Redis Backed)
  socket.on("message:typing", async (data: { conversationId: string; isTyping: boolean }) => {
    if (
      !deps.rateLimiter.consume(
        socket.id,
        "message:typing",
        deps.rateLimits.maxTypingPerWindow,
        deps.rateLimits.windowMs
      )
    ) {
      return;
    }
    try {
      const typingKey = `typing:${data.conversationId}:${userId}`;
      if (data.isTyping) {
        deps.redis.set(typingKey, "1", "EX", 10).catch(() => {});
      } else {
        deps.redis.del(typingKey).catch(() => {});
      }

      socket.to(`conversation:${data.conversationId}`).emit("message:typing", {
        userId,
        conversationId: data.conversationId,
        isTyping: data.isTyping,
      });
    } catch (err) {
      console.error("Typing error:", err);
    }
  });

  // 6. Seen Receipts (With Mutual Privacy)
  socket.on("message:seen", async (data: { messageIds: string[]; conversationId: string }) => {
    if (!deps.rateLimiter.consume(socket.id, "message:seen", deps.rateLimits.maxMutationPerWindow, deps.rateLimits.windowMs)) return;
    try {
      if (typeof data?.conversationId !== "string" || !Array.isArray(data.messageIds) || data.messageIds.length < 1 || data.messageIds.length > 100) return;
      const membership = await deps.prisma.conversation_members.findFirst({ where: { conversation_id: data.conversationId, user_id: userId } });
      if (!membership) return;

      await deps.prisma.conversation_members.updateMany?.({
        where: { conversation_id: data.conversationId, user_id: userId },
        data: { last_read_at: new Date() },
      });

      const user = await deps.prisma.users.findUnique({
        where: { id: userId },
        select: { read_receipts_enabled: true },
      });

      const visibleMessages = await deps.prisma.messages.findMany({
        where: { id: { in: data.messageIds }, conversation_id: data.conversationId, sender_id: { not: userId }, is_deleted: false },
        select: { id: true, sender_id: true },
      });
      const visibleIds = visibleMessages.map((item: any) => item.id);

      io.to(`user:${userId}`).emit("messages_read", {
        conversationId: data.conversationId,
        messageIds: visibleIds,
      });

      if (!visibleIds.length) return;
      if (user && !user.read_receipts_enabled) return;

      await deps.prisma.message_reads.createMany({
        data: visibleIds.map((mid: string) => ({ message_id: mid, user_id: userId })),
        skipDuplicates: true,
      });

      const targetRooms = buildMessageTargetRooms(
        data.conversationId,
        visibleMessages.map((m: any) => ({ user_id: m.sender_id }))
      );
      io.to(targetRooms).emit("message:seen_update", {
        conversationId: data.conversationId,
        messageIds: visibleIds,
        seenBy: userId,
        at: new Date(),
      });
    } catch (err) {
      console.error("Seen error:", err);
    }
  });

  // 7. Toggle Reactions
  socket.on("reaction:toggle", async (data: { messageId: string; emoji: string }) => {
    if (
      !deps.rateLimiter.consume(
        socket.id,
        "reaction:toggle",
        deps.rateLimits.maxMutationPerWindow,
        deps.rateLimits.windowMs
      )
    ) {
      return;
    }
    try {
      if (typeof data?.messageId !== "string" || typeof data?.emoji !== "string" || !data.emoji.trim() || data.emoji.length > 16) return;
      const msg = await deps.prisma.messages.findUnique({ where: { id: data.messageId }, select: { id: true, conversation_id: true } });
      if (!msg || !await deps.prisma.conversation_members.findFirst({ where: { conversation_id: msg.conversation_id, user_id: userId } })) return;
      const existingForUser = await deps.prisma.message_reactions.findFirst({
        where: { message_id: data.messageId, user_id: userId },
      });

      if (existingForUser && existingForUser.emoji === data.emoji) {
        await deps.prisma.message_reactions.delete({ where: { id: existingForUser.id } });
      } else if (existingForUser) {
        await deps.prisma.message_reactions.update({
          where: { id: existingForUser.id },
          data: { emoji: data.emoji },
        });
      } else {
        await deps.prisma.message_reactions.create({
          data: { message_id: data.messageId, user_id: userId, emoji: data.emoji },
        });
      }

      const all = await deps.prisma.message_reactions.findMany({
        where: { message_id: data.messageId },
        include: { user: { select: { id: true, username: true } } },
      });

      if (msg) {
        io.to(`conversation:${msg.conversation_id}`).emit("reaction:update", {
          messageId: data.messageId,
          reactions: all,
        });
      }
    } catch (err) {
      console.error("Reaction error:", err);
    }
  });

  socket.on("message:pin", async (data: { messageId: string }, ack?: (res: any) => void) => {
    if (!deps.rateLimiter.consume(socket.id, "message:pin", deps.rateLimits.maxMutationPerWindow, deps.rateLimits.windowMs)) {
      if (ack) ack({ success: false, code: "RATE_LIMITED" });
      return;
    }
    try {
      if (typeof data?.messageId !== "string") return;
      const msg = await deps.prisma.messages.findUnique({
        where: { id: data.messageId },
        select: { id: true, conversation_id: true, is_deleted: true, content: true, type: true, sender_id: true },
      });
      if (!msg || msg.is_deleted) return;
      const members = await deps.prisma.conversation_members.findMany({
        where: { conversation_id: msg.conversation_id },
        select: { user_id: true },
      });
      if (!members.some((m: any) => m.user_id === userId)) return;

      const existing = await deps.prisma.pinned_messages.findFirst({ where: { conversation_id: msg.conversation_id, message_id: msg.id } });
      let pinned = false;
      if (existing) {
        await deps.prisma.pinned_messages.delete({ where: { id: existing.id } });
        await deps.prisma.messages.update({ where: { id: msg.id }, data: { is_pinned: false } });
        pinned = false;
      } else {
        try {
          await deps.prisma.pinned_messages.create({ data: { conversation_id: msg.conversation_id, message_id: msg.id, pinned_by: userId } });
          await deps.prisma.messages.update({ where: { id: msg.id }, data: { is_pinned: true } });
        } catch (err: any) {
          if (err?.code !== "P2002") throw err;
        }
        pinned = true;
      }

      const payload = {
        conversationId: msg.conversation_id,
        messageId: msg.id,
        pinned,
        pinnedBy: userId,
        message: pinned ? { id: msg.id, content: msg.content, type: msg.type, sender_id: msg.sender_id } : null,
      };
      io.to(buildMessageTargetRooms(msg.conversation_id, members)).emit("message:pinned", payload);
      if (ack) ack({ success: true, ...payload });
    } catch (err) {
      console.error("Message pin action failed.");
      if (ack) ack({ success: false, error: "Unable to pin message." });
    }
  });

  // 8. Schedule Message
  socket.on(
    "message:schedule",
    async (data: {
      conversationId: string;
      content: string;
      scheduledFor: Date;
      type?: string;
    }) => {
      if (
        !deps.rateLimiter.consume(
          socket.id,
          "message:schedule",
          deps.rateLimits.maxMutationPerWindow,
          deps.rateLimits.windowMs
        )
      ) {
        return;
      }
      try {
        const scheduled = await deps.prisma.scheduled_messages.create({
          data: {
            conversation_id: data.conversationId,
            sender_id: userId,
            content: data.content,
            scheduled_for: new Date(data.scheduledFor),
            type: data.type || "text",
          },
        });

        const delay = new Date(data.scheduledFor).getTime() - Date.now();
        await deps.messageQueue.add(
          "SEND_SCHEDULED",
          { type: "SEND_SCHEDULED", data: { id: scheduled.id } },
          { delay: Math.max(0, delay) }
        );

        socket.emit("message:scheduled", { ...scheduled, status: "pending" });
      } catch (err) {
        console.error("Schedule error:", err);
      }
    }
  );
}

export const registerMessageHandler = (io: Server, socket: AuthenticatedSocket) => {
  createMessageHandler(io, socket);
};
