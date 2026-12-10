import { Queue, Worker, Job } from "bullmq";
import { Redis } from "ioredis";
import prisma from "../utils/prisma";
import axios from "axios";

const isTestEnv = process.env.NODE_ENV === "test";
const REDIS_URL = process.env.REDIS_URL;

if (!REDIS_URL && !isTestEnv) {
  throw new Error("REDIS_URL is missing in environment variables");
}

let connection: any = null;
export let messageQueue: any = {
  add: async () => null,
};
export let messageWorker: any = null;

if (!isTestEnv) {
  connection = new Redis(REDIS_URL!, { maxRetriesPerRequest: null });

  // 1. Message Queue (Scheduled & AI Tasks)
  messageQueue = new Queue("message-queue", { connection });

  // 2. Worker Logic
  messageWorker = new Worker(
    "message-queue",
    async (job: Job) => {
      const { type, data } = job.data;

      switch (type) {
        case "SEND_SCHEDULED": {
          const msg = await prisma.scheduled_messages.findUnique({ where: { id: data.id } });
          if (!msg || msg.is_sent) return;

          const sent = await prisma.messages.create({
            data: {
              conversation_id: msg.conversation_id,
              sender_id: msg.sender_id,
              content: msg.content,
              type: msg.type,
            },
          });

          await prisma.scheduled_messages.update({
            where: { id: msg.id },
            data: { is_sent: true },
          });

          const members = await prisma.conversation_members.findMany({
            where: { conversation_id: msg.conversation_id },
            select: { user_id: true },
          });
          const rooms = [
            `conversation:${msg.conversation_id}`,
            ...members.map((m) => `user:${m.user_id}`),
          ];

          connection
            .publish(
              "realtime:internal",
              JSON.stringify({
                event: "message:received",
                room: `conversation:${msg.conversation_id}`,
                rooms,
                payload: { ...sent, is_mine: false },
              })
            )
            .catch((err: any) => console.error("Scheduled publish error:", err?.message || err));
          break;
        }

        case "AI_PROCESS": {
          try {
            const flaskUrl = process.env.FLASK_API_URL;
            if (!flaskUrl) throw new Error("FLASK_API_URL is missing in environment variables");
            const internalSecret = process.env.INTERNAL_API_SECRET;
            if (!internalSecret) throw new Error("INTERNAL_API_SECRET is missing in environment variables");
            const res = await axios.post(
              `${flaskUrl}/ai/process-message`,
              {
                messageId: data.messageId,
                content: data.content,
              },
              {
                headers: { "X-Internal-Secret": internalSecret },
              }
            );

            if (res.data) {
              await prisma.ai_message_metadata.upsert({
                where: { message_id: data.messageId },
                update: res.data,
                create: { message_id: data.messageId, ...res.data },
              });
            }
          } catch (err: any) {
            console.error("AI Queue Process Error:", err.message);
          }
          break;
        }
      }
    },
    { connection }
  );

  console.log("[BullMQ] Message Worker active and listening for jobs");
}
