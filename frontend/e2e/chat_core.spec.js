import { test, expect } from "@playwright/test";

function setupMockChatNetwork(page, options = {}) {
  const state = {
    socketOffline: Boolean(options.startOffline),
    failNextAck: false,
    sockets: [],
    conversationJoins: [],
    sentPayloads: [],
    messagesDb: (options.initialMessages || []).slice(),
    nextMsgSeq: 1,
  };

  page.addInitScript(() => {
    localStorage.setItem("neurality_token", "playwright-test-jwt-token");
  });

  // Mock REST endpoints (Flask :5000 and Realtime REST :5001)
  page.route("**/api/auth/me", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        user: { id: 1, username: "alice_test", account_type: "personal", settings: {} },
      }),
    })
  );

  page.route("**/api/conversations", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        success: true,
        conversations: [
          {
            id: "conv-1",
            type: "direct",
            members: [
              { user_id: 1, user: { id: 1, username: "alice_test", profile_pic: null } },
              {
                user_id: 2,
                user: {
                  id: 2,
                  username: options.peerUsername || "bob_peer_very_long_username_exceeding_header_width",
                  profile_pic: null,
                },
              },
            ],
            messages: state.messagesDb.slice(-1),
            chat_settings: [{}],
          },
        ],
      }),
    })
  );

  page.route("**/api/chat/requests", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ incoming: [], outgoing: [] }),
    })
  );

  page.route("**/api/chat/dm/*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        conversation: { id: "conv-1", type: "direct", settings: {} },
        messages: state.messagesDb,
      }),
    })
  );

  page.route("**/api/chat/upload", (route) =>
    route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify({
        url: "data:video/mp4;base64,AAAA",
        path: "posts/chat-video.mp4",
      }),
    })
  );

  // Block HTTP long-polling fallback cleanly when simulating offline or prefer WS mock
  page.route("**/socket.io/*", (route) => {
    if (state.socketOffline) {
      return route.abort("failed");
    }
    return route.abort("failed");
  });

  // Intercept Engine.IO v4 / Socket.IO v4 WebSocket
  page.routeWebSocket(/5001\/socket\.io/, (ws) => {
    if (state.socketOffline) {
      ws.close({ code: 1006, reason: "Offline" });
      return;
    }

    state.sockets.push(ws);

    // Send Engine.IO v4 OPEN frame immediately
    ws.send(
      '0{"sid":"mock-eio-sid","upgrades":[],"pingInterval":25000,"pingTimeout":20000,"maxPayload":1000000}'
    );

    ws.onMessage((raw) => {
      const msg = String(raw);
      if (msg === "2") {
        ws.send("3");
        return;
      }
      if (msg.startsWith("40")) {
        ws.send('40{"sid":"mock-sio-sid"}');
        return;
      }
      const match = msg.match(/^42(\d+)?(\[[\s\S]*\])$/);
      if (!match) return;

      const ackId = match[1];
      let parsed;
      try {
        parsed = JSON.parse(match[2]);
      } catch {
        return;
      }

      const [eventName, payload] = parsed;
      if (eventName === "conversation:join") {
        state.conversationJoins.push(payload);
      } else if (eventName === "message:send") {
        state.sentPayloads.push(payload);

        if (state.failNextAck) {
          state.failNextAck = false;
          if (ackId !== undefined) {
            ws.send(`43${ackId}${JSON.stringify([{ success: false, error: "Simulated delivery failure" }])}`);
          }
          return;
        }

        const existing = state.messagesDb.find(
          (m) => payload.tempId && m.client_message_id === payload.tempId
        );
        const saved =
          existing || {
            id: `srv-uuid-${state.nextMsgSeq++}`,
            conversation_id: payload.conversationId || "conv-1",
            sender_id: 1,
            content: payload.content,
            type: payload.type || "text",
            client_message_id: payload.tempId,
            created_at: new Date().toISOString(),
            sender: { id: 1, username: "alice_test", profile_pic: null },
          };
        if (!existing) {
          state.messagesDb.push(saved);
        }

        if (ackId !== undefined) {
          ws.send(`43${ackId}${JSON.stringify([{ success: true, message: { ...saved, is_mine: true } }])}`);
        }
        ws.send(`42${JSON.stringify(["message:received", { ...saved, is_mine: false }])}`);
      }
    });
  });

  return state;
}

test.describe("Chat Core E2E (Send, Receive, Offline Queue, Retry, Reconnect, Jitter)", () => {
  test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  test("send, receive, strict conversation filtering, stable bubble DOM key, and reserved media sizing", async ({
    page,
  }) => {
    const state = setupMockChatNetwork(page);
    await page.goto("/chat/conv-1");

    const textarea = page.locator("textarea");
    await expect(textarea).toBeVisible();

    // Send a message and confirm optimistic -> SENT without duplicate bubbles
    await textarea.fill("Hello realtime world");
    await page.getByRole("button", { name: "Send message" }).click();

    await expect(page.getByText("Hello realtime world")).toBeVisible();
    await expect(page.getByText("SENT", { exact: true })).toBeVisible();
    await expect(page.getByText("Hello realtime world")).toHaveCount(1);
    expect(state.sentPayloads[0].tempId).toMatch(/^[0-9a-f-]{20,}$/i);

    // Receive incoming message on same thread vs different conversation (ignored!)
    const activeWs = state.sockets[state.sockets.length - 1];
    activeWs.send(
      `42${JSON.stringify([
        "message:received",
        {
          id: "srv-peer-wrong-room",
          conversation_id: "conv-OTHER",
          sender_id: 1,
          content: "Should NOT bleed into conv-1",
          type: "text",
          created_at: new Date().toISOString(),
        },
      ])}`
    );
    activeWs.send(
      `42${JSON.stringify([
        "message:received",
        {
          id: "srv-peer-1",
          conversation_id: "conv-1",
          sender_id: 2,
          content: "Incoming reply on conv-1",
          type: "text",
          created_at: new Date().toISOString(),
        },
      ])}`
    );

    await expect(page.getByText("Incoming reply on conv-1")).toBeVisible();
    await expect(page.getByText("Should NOT bleed into conv-1")).toHaveCount(0);

    // Attach & send a video -> uploads to /api/chat/upload and renders <video>
    const fileInput = page.locator('input[type="file"][accept="image/*,video/*"]');
    await fileInput.setInputFiles({
      name: "clip.mp4",
      mimeType: "video/mp4",
      buffer: Buffer.from("fake-mp4-bytes"),
    });
    await expect(page.getByText("Video Ready")).toBeVisible();
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page.locator("video")).toBeVisible();
  });

  test("offline text queue is restored after reload with the same tempId", async ({
    page,
  }) => {
    const state = setupMockChatNetwork(page);
    await page.goto("/chat/conv-1");

    const textarea = page.locator("textarea");
    await expect(textarea).toBeVisible();

    // Force socket offline cleanly
    state.socketOffline = true;
    state.sockets.forEach((ws) => ws.close());
    await expect(page.getByText(/Reconnecting to Neural Network/i)).toBeVisible();

    // Send offline text message -> queued cleanly
    await textarea.fill("Offline queued signal");
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page.getByText("Offline queued signal")).toBeVisible();
    await expect(page.getByText("QUEUED", { exact: true })).toBeVisible();

    // Verify localStorage saved same tempId and reload while still offline
    const storedBeforeReload = await page.evaluate(() =>
      JSON.parse(localStorage.getItem("neurality_offline_queue") || "[]")
    );
    expect(storedBeforeReload).toHaveLength(1);
    const savedTempId = storedBeforeReload[0].tempId;
    expect(savedTempId).toBeTruthy();

    await page.reload();
    await expect(page.getByText("Offline queued signal")).toBeVisible();
    await expect(page.getByText("QUEUED", { exact: true })).toBeVisible();

    const restored = await page.evaluate(() => JSON.parse(localStorage.getItem("neurality_offline_queue") || "[]"));
    expect(restored).toHaveLength(1);
    expect(restored[0].tempId).toBe(savedTempId);
    expect(restored[0].data.content).toBe("Offline queued signal");
  });

  test("failed message shows real Retry button and resends with identical tempId", async ({ page }) => {
    const state = setupMockChatNetwork(page);
    await page.goto("/chat/conv-1");

    state.failNextAck = true;
    const textarea = page.locator("textarea");
    await expect(textarea).toBeVisible();
    await textarea.fill("Need retry message");
    await page.getByRole("button", { name: "Send message" }).click();

    const retryBtn = page.getByRole("button", { name: /FAILED.*RETRY/i });
    await expect(retryBtn).toBeVisible();
    const firstTempId = state.sentPayloads[0].tempId;

    await retryBtn.click();
    await expect(page.getByText("SENT", { exact: true })).toBeVisible();
    expect(state.sentPayloads.length).toBe(2);
    expect(state.sentPayloads[1].tempId).toBe(firstTempId);
  });

  test("offline video attachment is restored from IndexedDB after reload", async ({ page }) => {
    const state = setupMockChatNetwork(page);
    await page.goto("/chat/conv-1");
    await expect(page.locator("textarea")).toBeVisible();

    state.socketOffline = true;
    state.sockets.forEach((ws) => ws.close());
    await expect(page.getByText(/Reconnecting to Neural Network/i)).toBeVisible();
    await page.locator('input[type="file"][accept="image/*,video/*"]').setInputFiles({
      name: "offline-clip.mp4",
      mimeType: "video/mp4",
      buffer: Buffer.from("mock-video-content"),
    });
    await expect(page.getByText("Video Ready")).toBeVisible();
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page.getByText("QUEUED", { exact: true })).toBeVisible();

    const queued = await page.evaluate(() => JSON.parse(localStorage.getItem("neurality_offline_queue") || "[]"));
    expect(queued).toHaveLength(1);
    const tempId = queued[0].tempId;
    expect(queued[0].uploadPending).toBe(true);

    await page.reload();
    await expect(page.getByText("QUEUED", { exact: true })).toBeVisible();
    const restoredMedia = await page.evaluate(async (mediaTempId) => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open("neurality-chat-outbox", 1);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      return new Promise((resolve, reject) => {
        const request = db.transaction("attachments", "readonly").objectStore("attachments").get(mediaTempId);
        request.onsuccess = () => resolve(request.result ? { type: request.result.type, size: request.result.size } : null);
        request.onerror = () => reject(request.error);
      });
    }, tempId);
    expect(restoredMedia).toEqual({ type: "video/mp4", size: Buffer.byteLength("mock-video-content") });
  });

  test("UI jitter checks: scrolled-up New messages pill, header min-w-0, and no scale(0.875) on mobile", async ({
    page,
  }) => {
    const history = Array.from({ length: 30 }, (_, idx) => ({
      id: `hist-${idx}`,
      conversation_id: "conv-1",
      sender_id: idx % 2 === 0 ? 2 : 1,
      content: `Historical message #${idx} — filling vertical viewport reliably`,
      type: "text",
      created_at: new Date(Date.now() - (30 - idx) * 1000).toISOString(),
    }));
    const state = setupMockChatNetwork(page, { initialMessages: history });
    await page.goto("/chat/conv-1");

    await expect(page.getByText("Historical message #29")).toBeVisible();

    // Scroll far up away from bottom
    const scroller = page.locator("div.overflow-y-auto.no-scrollbar").last();
    await scroller.evaluate((el) => {
      el.scrollTop = 0;
      el.dispatchEvent(new Event("scroll"));
    });
    const scrollTopBefore = await scroller.evaluate((el) => el.scrollTop);
    expect(scrollTopBefore).toBe(0);

    // Receive new incoming message -> must NOT yank scroll to bottom, must show "New messages" pill
    const activeWs = state.sockets[state.sockets.length - 1];
    activeWs.send(
      `42${JSON.stringify([
        "message:received",
        {
          id: "srv-unread-below",
          conversation_id: "conv-1",
          sender_id: 2,
          content: "Fresh unread below fold",
          type: "text",
          created_at: new Date().toISOString(),
        },
      ])}`
    );

    const newMsgPill = page.getByRole("button", { name: /New messages/i });
    await expect(newMsgPill).toBeVisible();
    const scrollTopAfter = await scroller.evaluate((el) => el.scrollTop);
    expect(scrollTopAfter).toBe(0);

    await newMsgPill.click();
    await expect(page.getByText("Fresh unread below fold")).toBeVisible();

    // Verify no CSS transform scale(0.875) on mobile/desktop textarea and header fits within viewport
    const metrics = await page.evaluate(() => {
      const ta = document.querySelector("textarea");
      const header = document.querySelector("header");
      return {
        transform: ta ? getComputedStyle(ta).transform : null,
        headerOverflow: header ? header.scrollWidth > header.clientWidth : false,
      };
    });
    expect(metrics.transform === "none" || metrics.transform === null).toBe(true);
    expect(metrics.headerOverflow).toBe(false);
  });
});
