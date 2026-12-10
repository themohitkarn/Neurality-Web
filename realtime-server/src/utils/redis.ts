import Redis from "ioredis";

const isTestEnv = process.env.NODE_ENV === "test";
const redisUrl = process.env.REDIS_URL;

if (!redisUrl && !isTestEnv) {
  throw new Error("REDIS_URL is missing in environment variables");
}

const redis: any = isTestEnv
  ? {
      get: async () => null,
      set: async () => "OK",
      del: async () => 0,
      expire: async () => 0,
      duplicate: () => redis,
      on: () => redis,
      quit: async () => "OK",
    }
  : new Redis(redisUrl!, {
      maxRetriesPerRequest: null,
      enableOfflineQueue: true,
    });

if (!isTestEnv) {
  redis.on("error", (err: any) => console.error("Redis Client Error:", err.message));
}

export default redis;
