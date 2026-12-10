export async function purgeExpiredMessages(prismaClient: any, ioServer: any) {
  const now = new Date();
  const expiring = await prismaClient.messages.findMany({
    where: {
      expires_at: { lte: now },
      is_vanish: true,
    },
    select: { id: true, conversation_id: true },
  });

  if (!expiring || expiring.length === 0) {
    return 0;
  }

  const ids = expiring.map((item: any) => item.id);
  const result = await prismaClient.messages.deleteMany({
    where: { id: { in: ids } },
  });

  const byConv = new Map<string, string[]>();
  for (const row of expiring) {
    if (!byConv.has(row.conversation_id)) {
      byConv.set(row.conversation_id, []);
    }
    byConv.get(row.conversation_id)!.push(row.id);
  }

  if (ioServer) {
    for (const [conversationId, messageIds] of byConv.entries()) {
      for (const messageId of messageIds) {
        ioServer.to(`conversation:${conversationId}`).emit("message:deleted", {
          conversationId,
          messageId,
          expired: true,
        });
      }
    }
  }

  return result?.count ?? ids.length;
}
