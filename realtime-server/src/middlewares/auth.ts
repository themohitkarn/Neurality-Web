import type { NextFunction, Request, Response } from "express";
import { Socket } from "socket.io";
import jwt from "jsonwebtoken";
import prisma from "../utils/prisma";

export interface AuthenticatedSocket extends Socket {
  user?: {
    id: number;
    username: string;
    account_type?: string;
    token_version?: number;
    session_id?: string | null;
  };
}

export class RealtimeAuthError extends Error {
  statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

export interface AuthJwtPayload {
  user_id?: number;
  sub?: string;
  iss?: string;
  aud?: string;
  ver?: number;
  token_version?: number;
  sid?: string;
  session_id?: string;
}

export async function verifyRealtimeAuthToken(
  token: string,
  prismaClient: any = prisma,
  jwtSecret: string | undefined = process.env.JWT_SECRET
) {
  if (!token) {
    throw new RealtimeAuthError(401, "Missing authorization token.");
  }
  if (!jwtSecret) {
    throw new RealtimeAuthError(500, "Server auth configuration error.");
  }

  let decoded: AuthJwtPayload;
  try {
    decoded = jwt.verify(token, jwtSecret) as AuthJwtPayload;
  } catch {
    throw new RealtimeAuthError(401, "Invalid or expired token.");
  }

  if (decoded.iss && decoded.iss !== "neurality") {
    throw new RealtimeAuthError(401, "Invalid token issuer.");
  }
  if (decoded.aud && decoded.aud !== "neurality-api") {
    throw new RealtimeAuthError(401, "Invalid token audience.");
  }

  const rawUserId = decoded.user_id ?? (decoded.sub ? Number(decoded.sub) : NaN);
  const userId = Number(rawUserId);
  if (!Number.isInteger(userId) || userId <= 0) {
    throw new RealtimeAuthError(401, "Invalid token claims.");
  }

  const sessionId = decoded.sid || decoded.session_id || null;
  if (!sessionId) {
    throw new RealtimeAuthError(401, "Session is required. Please log in again.");
  }
  const session = await prismaClient.device_sessions.findUnique({
    where: { id: String(sessionId) },
    select: { id: true, user_id: true, revoked_at: true, expires_at: true },
  });
  const nowMs = Date.now();
  if (
    !session ||
    session.user_id !== userId ||
    session.revoked_at !== null ||
    (session.expires_at && new Date(session.expires_at).getTime() <= nowMs)
  ) {
    throw new RealtimeAuthError(401, "Session expired or revoked.");
  }

  const user = await prismaClient.users.findUnique({
    where: { id: userId },
    select: {
      id: true,
      username: true,
      account_type: true,
      token_version: true,
    },
  });

  if (!user) {
    throw new RealtimeAuthError(401, "User not found.");
  }
  if (user.account_type === "banned") {
    throw new RealtimeAuthError(403, "This account has been suspended.");
  }

  const tokenVer = decoded.ver ?? decoded.token_version;
  const currentVer = user.token_version ?? 1;
  if (tokenVer === undefined || tokenVer === null || Number(tokenVer) !== currentVer) {
    throw new RealtimeAuthError(401, "Session revoked. Please log in again.");
  }

  return {
    id: user.id,
    username: user.username,
    account_type: user.account_type,
    token_version: currentVer,
    session_id: sessionId ? String(sessionId) : null,
  };
}

export function createSocketAuthMiddleware(prismaClient: any = prisma) {
  return async (socket: AuthenticatedSocket, next: (err?: Error) => void) => {
    const token =
      socket.handshake.auth?.token ||
      socket.handshake.headers?.authorization?.split(" ")[1] ||
      "";

    try {
      const user = await verifyRealtimeAuthToken(token, prismaClient);
      socket.user = user;
      next();
    } catch (err) {
      const message =
        err instanceof RealtimeAuthError ? err.message : "Invalid token.";
      console.warn("Socket authentication rejected:", message);
      next(new Error(`Authentication error: ${message}`));
    }
  };
}

export function createRestAuthMiddleware(prismaClient: any = prisma) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const token = req.headers.authorization?.split(" ")[1] || "";
    try {
      const user = await verifyRealtimeAuthToken(token, prismaClient);
      (req as any).userId = user.id;
      (req as any).authUser = user;
      next();
    } catch (err) {
      if (err instanceof RealtimeAuthError) {
        res.status(err.statusCode).json({ message: err.message });
        return;
      }
      res.status(401).json({ message: "Invalid token" });
    }
  };
}

export const socketAuthMiddleware = createSocketAuthMiddleware();
export const restAuthMiddleware = createRestAuthMiddleware();
