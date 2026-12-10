import { Server } from "socket.io";
import prisma from "../utils/prisma";
import { AuthenticatedSocket } from "../middlewares/auth";
import { defaultSocketRateLimiter } from "../utils/socketRateLimiter";

export const registerPrivacyHandler = (io: Server, socket: AuthenticatedSocket, prismaClient: any = prisma) => {
  const userId = socket.user?.id;
  if (!userId) return;

  // 1. Block User
  socket.on("user:block", async (data: { targetId: number }) => {
    try {
      if (!defaultSocketRateLimiter.consume(socket.id, "user:block", 10, 60_000)) return;
      if (!Number.isSafeInteger(data?.targetId) || data.targetId <= 0 || userId === data.targetId) return;

      // 1. Update Database
      await prismaClient.blocked_users.upsert({
        where: {
          blocker_id_blocked_id: {
            blocker_id: userId,
            blocked_id: data.targetId
          }
        },
        update: {},
        create: {
          blocker_id: userId,
          blocked_id: data.targetId
        }
      });

      // 2. Find any common direct conversations
      const conversations = await prismaClient.conversations.findMany({
        where: {
          type: "direct",
          AND: [
            { members: { some: { user_id: userId } } },
            { members: { some: { user_id: data.targetId } } }
          ]
        }
      });

      // 3. Broadcast to both users to close/refresh their UI
      conversations.forEach((c: any) => {
        io.to(`conversation:${c.id}`).emit("privacy:blocked", {
          conversationId: c.id,
          blockerId: userId,
          blockedId: data.targetId
        });
      });

      socket.emit("success", { message: "User blocked successfully" });
    } catch (err) {
      console.error("Block error:", err);
      socket.emit("error", { message: "Failed to block user" });
    }
  });

  // 2. Unblock User
  socket.on("user:unblock", async (data: { targetId: number }) => {
    try {
      if (!defaultSocketRateLimiter.consume(socket.id, "user:unblock", 10, 60_000)) return;
      if (!Number.isSafeInteger(data?.targetId) || data.targetId <= 0) return;
      await prismaClient.blocked_users.deleteMany({
        where: {
          blocker_id: userId,
          blocked_id: data.targetId
        }
      });

      socket.emit("success", { message: "User unblocked successfully" });
    } catch (err) {
      console.error("Unblock error:", err);
      socket.emit("error", { message: "Failed to unblock user" });
    }
  });

  socket.on("user:restrict", async (data: { targetId: number }) => {
    try {
      if (!defaultSocketRateLimiter.consume(socket.id, "user:restrict", 10, 60_000)) return;
      if (!Number.isSafeInteger(data?.targetId) || data.targetId <= 0 || data.targetId === userId) return;
      const target = await prismaClient.users.findUnique({ where: { id: data.targetId }, select: { id: true } });
      if (!target) return;
      await prismaClient.restricted_users.upsert({
        where: { user_id_restricted_user_id: { user_id: userId, restricted_user_id: data.targetId } },
        update: {},
        create: { user_id: userId, restricted_user_id: data.targetId },
      });
      socket.emit("success", { message: "Account restricted." });
    } catch (err) {
      console.error("Restrict action failed.");
      socket.emit("error", { message: "Unable to restrict this account." });
    }
  });

  socket.on("user:unrestrict", async (data: { targetId: number }) => {
    try {
      if (!defaultSocketRateLimiter.consume(socket.id, "user:unrestrict", 10, 60_000)) return;
      if (!Number.isSafeInteger(data?.targetId) || data.targetId <= 0) return;
      await prismaClient.restricted_users.deleteMany({ where: { user_id: userId, restricted_user_id: data.targetId } });
      socket.emit("success", { message: "Account unrestricted." });
    } catch (err) {
      console.error("Unrestrict action failed.");
      socket.emit("error", { message: "Unable to update this account." });
    }
  });

  // 3. Report User/Message
  socket.on("content:report", async (data: { 
    targetType: "user" | "message" | "post" | "reel" | "story" | "comment"; 
    targetId: number | string; 
    reason: string;
    description?: string;
  }) => {
    try {
      if (!defaultSocketRateLimiter.consume(socket.id, "content:report", 5, 60_000)) return;
      const rawTargetId: unknown = data?.targetId;
      const numericTargetId =
        typeof rawTargetId === "number"
          ? rawTargetId
          : typeof rawTargetId === "string" && /^\d+$/.test(rawTargetId.trim())
            ? Number(rawTargetId.trim())
            : NaN;
      const validTypes = new Set(["user", "message", "post", "reel", "story", "comment"]);
      if (
        !validTypes.has(String(data?.targetType || "")) ||
        !Number.isSafeInteger(numericTargetId) ||
        numericTargetId <= 0 ||
        typeof data?.reason !== "string" ||
        !data.reason.trim() ||
        data.reason.length > 50
      ) {
        socket.emit("error", { message: "Invalid report details." });
        return;
      }
      await prismaClient.reports.create({
        data: {
          reporter_id: userId,
          target_type: data.targetType,
          target_id: numericTargetId,
          reason: data.reason.trim(),
          description: typeof data.description === "string" ? data.description.slice(0, 500) : undefined,
          status: "pending"
        }
      });

      socket.emit("success", { message: "Report submitted to Neurality Oversight." });
    } catch (err) {
      console.error("Report error:", err);
      socket.emit("error", { message: "Failed to submit report" });
    }
  });
};
