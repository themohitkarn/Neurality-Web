import test from "node:test";
import assert from "node:assert/strict";
import { CommunicationService, QUEUE_KEY, createClientMessageId } from "../src/services/communication.js";

function createMemoryStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
}

function createFakeSocketFactory() {
  const sockets = [];
  const factory = (url, opts) => {
    const listeners = new Map();
    const emitted = [];
    const sock = {
      url,
      auth: { ...(opts?.auth || {}) },
      connected: false,
      emitted,
      on(event, fn) {
        if (!listeners.has(event)) listeners.set(event, []);
        listeners.get(event).push(fn);
      },
      off(event, fn) {
        if (!listeners.has(event)) return;
        if (!fn) {
          listeners.delete(event);
        } else {
          listeners.set(
            event,
            listeners.get(event).filter((f) => f !== fn)
          );
        }
      },
      removeAllListeners() {
        listeners.clear();
      },
      connect() {
        this.connected = true;
        for (const fn of listeners.get("connect") || []) fn();
      },
      disconnect() {
        this.connected = false;
        for (const fn of listeners.get("disconnect") || []) fn("io client disconnect");
      },
      emit(event, data, cb) {
        emitted.push({ event, data, hasAck: typeof cb === "function", cb });
        if (this.autoAck) {
          this.autoAck(event, data, cb);
        }
      },
      receive(event, data) {
        for (const fn of listeners.get(event) || []) fn(data);
      },
    };
    sockets.push(sock);
    return sock;
  };
  return { factory, sockets };
}

test("createClientMessageId produces unique UUID-like ids in tight bursts", () => {
  const ids = new Set(Array.from({ length: 200 }, () => createClientMessageId()));
  assert.equal(ids.size, 200);
});

test("offline queue persists across reload and flushes with exact same tempId on reconnect", async () => {
  const storage = createMemoryStorage();
  const { factory, sockets } = createFakeSocketFactory();

  // Session 1: offline send
  const sdk1 = new CommunicationService({ storage, socketFactory: factory });
  sdk1.connect("tok-1", 10);
  const sock1 = sockets[0];
  sock1.connected = false;

  const tempId = createClientMessageId();
  await sdk1.queueMessage(
    { tempId, conversationId: "conv-9", content: "queued offline message", type: "text", receiverId: 20 },
    null,
    null,
    {
      ownerUserId: 10,
      display: {
        id: tempId,
        tempId,
        client_message_id: tempId,
        content: "queued offline message",
        type: "text",
        sender_id: 10,
      },
    }
  );

  assert.ok(storage.getItem(QUEUE_KEY).includes(tempId));

  // Simulated reload: Session 2 reads from same storage
  const sdk2 = new CommunicationService({ storage, socketFactory: factory });
  const rehydrated = sdk2.getQueuedMessages({ conversationId: "conv-9", userId: 10 });
  assert.equal(rehydrated.length, 1);
  assert.equal(rehydrated[0].tempId, tempId);
  assert.equal(rehydrated[0].status, "queued");
  assert.equal(rehydrated[0].content, "queued offline message");

  // Reconnect triggers flushQueue automatically
  const queueSentEvents = [];
  sdk2.onLocal("queue:item_sent", (ev) => queueSentEvents.push(ev));

  sdk2.connect("tok-1", 10);
  const sock2 = sockets[1];
  sock2.autoAck = (event, data, cb) => {
    if (event === "message:send" && cb) {
      cb({
        success: true,
        message: {
          id: "db-uuid-99",
          conversation_id: data.conversationId,
          sender_id: 10,
          content: data.content,
          client_message_id: data.tempId,
        },
      });
    }
  };
  sock2.connect();

  await new Promise((r) => setTimeout(r, 20));
  assert.equal(sock2.emitted.length, 1);
  assert.equal(sock2.emitted[0].event, "message:send");
  assert.equal(sock2.emitted[0].data.tempId, tempId);
  assert.equal(queueSentEvents.length, 1);
  assert.equal(queueSentEvents[0].tempId, tempId);
  assert.equal(queueSentEvents[0].response.message.id, "db-uuid-99");
  assert.equal(sdk2.getQueuedMessages({ conversationId: "conv-9", userId: 10 }).length, 0);
});

test("retryMessage resends failed message with the exact same tempId", async () => {
  const storage = createMemoryStorage();
  const { factory, sockets } = createFakeSocketFactory();
  const sdk = new CommunicationService({ storage, socketFactory: factory });

  sdk.connect("tok-1", 10);
  const sock = sockets[0];
  sock.connected = true;

  const tempId = createClientMessageId();
  await sdk.recordFailedMessage(
    { tempId, conversationId: "conv-5", content: "retry me", type: "text", receiverId: 22 },
    { ownerUserId: 10, display: { id: tempId, tempId, content: "retry me", sender_id: 10 } }
  );

  assert.equal(sdk.getQueuedMessages({ conversationId: "conv-5", userId: 10 })[0].status, "failed");

  sock.autoAck = (event, data, cb) => {
    if (event === "message:send" && cb) {
      cb({
        success: true,
        message: {
          id: "db-uuid-retry",
          conversation_id: data.conversationId,
          sender_id: 10,
          content: data.content,
          client_message_id: data.tempId,
        },
      });
    }
  };

  const res = await sdk.retryMessage(tempId);
  assert.equal(res.success, true);
  assert.equal(sock.emitted[0].data.tempId, tempId);
  assert.equal(sdk.getQueuedMessages({ conversationId: "conv-5", userId: 10 }).length, 0);
});

test("sendMessage uses a stable unique client id and incoming messages reach listeners", () => {
  const storage = createMemoryStorage();
  const { factory, sockets } = createFakeSocketFactory();
  const sdk = new CommunicationService({ storage, socketFactory: factory });
  sdk.connect("tok-1", 10);
  const sock = sockets[0];
  sock.connected = true;

  const received = [];
  sdk.on("message:received", (message) => received.push(message));
  sdk.sendMessage("conv-send", "hello", { type: "text" });
  const sent = sock.emitted.find((event) => event.event === "message:send");
  assert.ok(sent?.data.tempId);
  assert.match(sent.data.tempId, /^[0-9a-f-]{36}$/i);

  sock.receive("message:received", { id: "db-1", conversation_id: "conv-send", content: "hello" });
  assert.equal(received.length, 1);
  assert.equal(received[0].conversation_id, "conv-send");
});

test("re-emits tracked conversation joins on each reconnect", () => {
  const storage = createMemoryStorage();
  const { factory, sockets } = createFakeSocketFactory();
  const sdk = new CommunicationService({ storage, socketFactory: factory });
  sdk.connect("tok-1", 10);
  const sock = sockets[0];
  sdk.emit("conversation:join", "conv-rejoin");

  sock.connect();
  sock.connected = false;
  sock.connect();
  const joins = sock.emitted.filter((event) => event.event === "conversation:join");
  assert.equal(joins.length, 2); // joins on both the initial connect and the reconnect
  assert.ok(joins.every((event) => event.data === "conv-rejoin"));
});

test("updateToken updates handshake auth token and reconnects disconnected socket", () => {
  const storage = createMemoryStorage();
  const { factory, sockets } = createFakeSocketFactory();
  const sdk = new CommunicationService({ storage, socketFactory: factory });

  sdk.connect("old-tok", 10);
  const sock = sockets[0];
  sock.connected = false;

  sdk.updateToken("fresh-tok");
  assert.equal(sock.auth.token, "fresh-tok");
  assert.equal(sock.connected, true);
});
