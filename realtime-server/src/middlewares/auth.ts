import { Socket } from "socket.io";
import jwt from "jsonwebtoken";
import prisma from "../utils/prisma";

export interface AuthenticatedSocket extends Socket {
  user?: {
    id: number;
    username: string;
  };
}

export const socketAuthMiddleware = async (
  socket: AuthenticatedSocket,
  next: (err?: Error) => void
) => {
  const token = socket.handshake.auth?.token || socket.handshake.headers?.authorization?.split(" ")[1];


  if (!token) {
    return next(new Error("Authentication error: No token provided"));
  }

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET!) as {
      user_id: number;
    };

    const user = await prisma.users.findUnique({
      where: { id: decoded.user_id },
      select: { id: true, username: true },
    });
    if (!user) {
      return next(new Error("Authentication error: User not found"));
    }

    socket.user = user;
    next();
  } catch {
    console.warn("Socket authentication failed.");
    next(new Error("Authentication error: Invalid token"));
  }

};
