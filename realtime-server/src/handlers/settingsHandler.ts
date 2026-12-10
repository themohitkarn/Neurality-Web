import { Server } from "socket.io";
import prisma from "../utils/prisma";
import { AuthenticatedSocket } from "../middlewares/auth";
import { defaultSocketRateLimiter } from "../utils/socketRateLimiter";

export const registerSettingsHandler = (io: Server, socket: AuthenticatedSocket, prismaClient: any = prisma) => {
  const userId = socket.user?.id;
  if (!userId) return;

  // 1. Update Chat Settings (Theme, etc.)
  socket.on("settings:update", async (data: { 
    conversationId: string; 
    key: string; 
    value: any; 
  }) => {
    try {
      if (!defaultSocketRateLimiter.consume(socket.id, "settings:update", 20, 10_000)) return;
      const { conversationId, key, value } = data;
      if (typeof conversationId !== "string" || conversationId.length > 80) return;
      const membership = await prismaClient.conversation_members.findFirst({ where: { conversation_id: conversationId, user_id: userId } });
      if (!membership) {
        socket.emit("error", { message: "Unable to update chat settings." });
        return;
      }

      // Map frontend keys to DB keys
      let dbKey = key;
      if (key === "theme_id") {
        dbKey = "theme_color";
      }
      const validDbKeys = ["theme_color", "is_muted", "read_receipts_enabled", "typing_indicators_enabled", "nickname_peer", "disappearing_timer"];
      if (dbKey === "disappearing_timer" && ![0, 60, 3600, 86400, 604800].includes(value)) return;
      if (["is_muted", "read_receipts_enabled", "typing_indicators_enabled"].includes(dbKey) && typeof value !== "boolean") return;
      if (dbKey === "theme_color" && (typeof value !== "string" || !["default", "matcha", "lavender", "ocean", "sunset", "neural-dark"].includes(value))) return;
      if (dbKey === "nickname_peer" && (typeof value !== "string" || value.length > 80)) return;
      
      if (validDbKeys.includes(dbKey)) {
        const updateData: any = { [dbKey]: value };
        const existing = await prismaClient.chat_settings.findFirst({
          where: {
            user_id: userId,
            conversation_id: conversationId
          }
        });

        if (existing) {
          await prismaClient.chat_settings.update({
            where: { id: existing.id },
            data: updateData
          });
        } else {
          await prismaClient.chat_settings.create({
            data: {
              user_id: userId,
              conversation_id: conversationId,
              ...updateData
            }
          });
        }
      } else {
        console.log(`Skipping database persistence for non-column key: ${key}`);
      }

      // Broadcast to other participants to sync UI
      socket.to(`conversation:${conversationId}`).emit("settings:sync", {
        conversationId,
        key,
        value
      });

      socket.emit("success", { message: "Settings updated" });
    } catch (err) {
      console.error("Settings update error:", err);
      // Prisma client error might occur if server hasn't restarted
      socket.emit("error", { message: "Failed to update settings" });
    }
  });
  console.log("Settings handler registered. Prisma client loaded.");
};
