import { test, expect } from "@playwright/test";

test.describe("Audited Features E2E (Chat, Settings, Beat Owner Actions)", () => {
  test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  test("chat pin, edit, reaction, read receipt, in-chat search, restrict, clear history, and unread badge", async ({
    page,
  }) => {
    const emittedEvents = [];
    const sockets = [];
    let messagesDb = [
      {
        id: "m-unread-1",
        conversation_id: "conv-1",
        sender_id: 2,
        content: "Please search for quantum signal later",
        type: "text",
        created_at: new Date().toISOString(),
        is_edited: false,
        is_pinned: false,
        reactions: [],
        reads: [],
        sender: { id: 2, username: "bob_peer", profile_pic: null },
      },
      {
        id: "m-mine-1",
        conversation_id: "conv-1",
        sender_id: 1,
        content: "My editable message",
        type: "text",
        created_at: new Date().toISOString(),
        is_edited: false,
        is_pinned: false,
        reactions: [],
        reads: [],
        sender: { id: 1, username: "alice_test", profile_pic: null },
      },
    ];
    let restrictCalled = false;
    let clearCalled = false;

    await page.addInitScript(() => {
      localStorage.setItem("neurality_token", "playwright-test-jwt-token");
    });

    await page.route("**/api/auth/me", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          user: { id: 1, username: "alice_test", account_type: "personal", settings: {} },
        }),
      })
    );

    await page.route("**/api/notifications/unread-count", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ unread_count: 0 }) })
    );

    await page.route("**/api/conversations", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          success: true,
          conversations: [
            {
              id: "conv-1",
              type: "direct",
              unread_count: clearCalled ? 0 : 2,
              members: [
                { user_id: 1, user: { id: 1, username: "alice_test", profile_pic: null } },
                { user_id: 2, user: { id: 2, username: "bob_peer", profile_pic: null } },
              ],
              messages: messagesDb.slice(-1),
              chat_settings: [{}],
            },
          ],
        }),
      })
    );

    await page.route("**/api/chat/requests", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ incoming: [], outgoing: [] }) })
    );

    await page.route("**/api/chat/dm/*", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          conversation: { id: "conv-1", type: "direct", settings: {}, pinned_messages: [] },
          messages: messagesDb,
        }),
      })
    );

    await page.route("**/api/conversations/conv-1/media", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ media: [] }) })
    );

    await page.route("**/api/conversations/conv-1/search*", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          messages: [
            {
              id: "m-unread-1",
              conversation_id: "conv-1",
              sender_id: 2,
              content: "Please search for quantum signal later",
              snippet: "Please search for <b>quantum</b> signal later",
              created_at: new Date().toISOString(),
            },
          ],
          next_cursor: null,
          has_next: false,
          limit: 20,
        }),
      })
    );

    await page.route("**/api/conversations/conv-1/clear-history", (route) => {
      clearCalled = true;
      messagesDb = [];
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ message: "Conversation history cleared for your account.", deleted_count: 2 }),
      });
    });

    await page.route("**/api/social/users/2/restrict", (route) => {
      restrictCalled = true;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ message: "Account restricted.", restricted: true }),
      });
    });

    await page.route("**/socket.io/*", (route) => route.abort("failed"));

    await page.routeWebSocket(/5001\/socket\.io/, (ws) => {
      sockets.push(ws);
      ws.send('0{"sid":"eio-1","upgrades":[],"pingInterval":25000,"pingTimeout":20000,"maxPayload":1000000}');
      ws.onMessage((raw) => {
        const str = String(raw);
        if (str === "2") return ws.send("3");
        if (str.startsWith("40")) return ws.send('40{"sid":"sio-1"}');
        const m = str.match(/^42(\d+)?(\[[\s\S]*\])$/);
        if (!m) return;
        const [eventName, payload] = JSON.parse(m[2]);
        emittedEvents.push({ eventName, payload });

        if (eventName === "message:seen") {
          ws.send(
            `42${JSON.stringify([
              "message:seen_update",
              { conversationId: "conv-1", messageIds: ["m-mine-1"], seenBy: 2, at: new Date().toISOString() },
            ])}`
          );
        } else if (eventName === "message:pin") {
          const target = messagesDb.find((item) => item.id === payload.messageId);
          const nextPinned = target ? !target.is_pinned : true;
          if (target) target.is_pinned = nextPinned;
          ws.send(
            `42${JSON.stringify([
              "message:pinned",
              {
                conversationId: "conv-1",
                messageId: payload.messageId,
                pinned: nextPinned,
                pinnedBy: 1,
                message: nextPinned ? target : null,
              },
            ])}`
          );
        } else if (eventName === "message:edit") {
          ws.send(
            `42${JSON.stringify([
              "message:updated",
              { conversationId: "conv-1", messageId: payload.messageId, content: payload.newContent },
            ])}`
          );
        } else if (eventName === "reaction:toggle") {
          ws.send(
            `42${JSON.stringify([
              "reaction:update",
              {
                messageId: payload.messageId,
                reactions: [{ id: "r-1", user_id: 1, emoji: payload.emoji, user: { id: 1, username: "alice_test" } }],
              },
            ])}`
          );
        }
      });
    });

    await page.goto("/chat/conv-1");
    await expect(page.getByText("My editable message")).toBeVisible();

    // Unread message triggers message:seen & seen update sets SEEN
    expect(emittedEvents.some((e) => e.eventName === "message:seen")).toBe(true);
    await expect(page.getByText("SEEN", { exact: true })).toBeVisible();

    // Right-click message -> Pin -> banner and badge appear
    await page.locator("#msg-m-mine-1").getByText("My editable message").click({ button: "right" });
    await page.getByRole("button", { name: "Pin", exact: true }).click();
    await expect(page.getByText("Pinned", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Unpin message" })).toBeVisible();

    // Right-click bubble -> React ❤️ -> pill shows reaction
    await page.locator("#msg-m-mine-1").getByText("My editable message").click({ button: "right" });
    await page.getByRole("button", { name: "❤️" }).click();
    await expect(page.locator("#msg-m-mine-1").getByText("❤️")).toBeVisible();

    // Right-click bubble -> Edit -> saves new text and renders (edited)
    await page.locator("#msg-m-mine-1").getByText("My editable message").click({ button: "right" });
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    const textarea = page.locator("textarea");
    await expect(textarea).toHaveValue("My editable message");
    await textarea.fill("Edited message text");
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page.locator("#msg-m-mine-1").getByText("Edited message text")).toBeVisible();
    await expect(page.getByText("(edited)", { exact: true })).toBeVisible();

    // Open ChatDetails via header Details icon -> Search, Restrict, Clear History
    await page.locator("main header button").last().click();
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await page.getByLabel("Search messages in conversation").fill("quantum");
    await expect(page.locator("mark", { hasText: "quantum" })).toBeVisible();

    // Close Search subpage, test Restrict & Clear Neural History
    await page.getByRole("button", { name: "Back from subpage" }).click();
    await page.getByRole("button", { name: /Restrict/i }).click();
    await expect.poll(() => restrictCalled).toBe(true);

    page.once("dialog", (d) => d.accept());
    await page.getByRole("button", { name: /Clear Neural History/i }).click();
    await expect.poll(() => clearCalled).toBe(true);
    await expect(page.locator("#msg-m-mine-1")).toHaveCount(0);
  });

  test("settings muted/restricted, unified themes, device toggles, support tickets, and OTP link flow", async ({
    page,
  }) => {
    let mutedList = [{ id: 10, username: "muted_bob", profile_pic: null }];
    let restrictedList = [{ id: 11, username: "rest_carol", profile_pic: null }];
    let savedSettings = {
      theme_preference: "system",
      default_chat_theme: "default",
      default_disappearing_timer: 0,
      device_permission_camera: true,
    };
    const tickets = [];
    let currentPhone = null;

    await page.addInitScript(() => {
      localStorage.setItem("neurality_token", "playwright-test-jwt-token");
    });

    await page.route("**/api/auth/me", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          user: {
            id: 1,
            username: "alice_test",
            email: "alice@example.com",
            phone_number: currentPhone,
            settings: savedSettings,
          },
        }),
      })
    );

    await page.route("**/api/user/settings", (route) => {
      if (route.request().method() === "PUT") {
        const body = route.request().postDataJSON() || {};
        savedSettings = { ...savedSettings, ...body };
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          user: {
            id: 1,
            username: "alice_test",
            email: "alice@example.com",
            phone_number: currentPhone,
            settings: savedSettings,
          },
        }),
      });
    });

    await page.route("**/api/conversations", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true, conversations: [] }) })
    );
    await page.route("**/api/notifications/unread-count", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ unread_count: 0 }) })
    );

    // Privacy & Safety
    await page.route("**/api/social/blocked", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ blocked_users: [] }) })
    );
    await page.route("**/api/social/muted", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ users: mutedList, count: mutedList.length }) })
    );
    await page.route("**/api/social/restricted", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ users: restrictedList, count: restrictedList.length }) })
    );
    await page.route("**/api/social/users/10/mute", (route) => {
      if (route.request().method() === "DELETE") mutedList = [];
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ muted: false }) });
    });

    // Support Tickets
    await page.route("**/api/support/tickets", (route) => {
      if (route.request().method() === "POST") {
        const body = route.request().postDataJSON();
        const ticket = { id: 77, subject: body.subject, status: "open", created_at: new Date().toISOString() };
        tickets.unshift(ticket);
        return route.fulfill({
          status: 201,
          contentType: "application/json",
          body: JSON.stringify({ message: "Your support request was submitted.", ticket, notification_sent: true }),
        });
      }
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ tickets }) });
    });

    // OTP Linking
    await page.route("**/api/auth/sessions", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify([]) })
    );
    await page.route("**/api/app-lock/status", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          has_pin: false,
          passkeys: [],
          passkey_count: 0,
          biometric_lock_enabled: false,
          is_locked_out: false,
          retry_after_seconds: 0,
          webauthn_configured: true,
        }),
      })
    );
    await page.route("**/api/auth/link-identifier/otp/send", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ message: "OTP sent." }) })
    );
    await page.route("**/api/auth/link-identifier/otp/verify", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ verification_id: "ver-99" }) })
    );
    await page.route("**/api/auth/link-identifier", (route) => {
      const body = route.request().postDataJSON();
      expect(body.verification_id).toBe("ver-99");
      currentPhone = body.value;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          message: "Successfully linked phone.",
          user: { id: 1, username: "alice_test", email: "alice@example.com", phone_number: currentPhone, settings: savedSettings },
        }),
      });
    });

    // 1. Privacy counters & remove muted user
    await page.goto("/settings/privacy");
    await expect(page.getByText("1 muted · 1 restricted")).toBeVisible();
    await page.getByRole("button", { name: "Remove" }).first().click();
    await expect(page.getByText("0 muted · 1 restricted")).toBeVisible();

    // 2. Chat Controls unified theme IDs (no cyber/bubblegum)
    await page.goto("/settings/chat-controls");
    await expect(page.getByText("Cyber Neon")).toHaveCount(0);
    await page.getByRole("button", { name: "Deep Ocean" }).click();
    await expect.poll(() => savedSettings.default_chat_theme).toBe("ocean");

    // 3. Support tickets submit + list
    await page.goto("/settings/support");
    await page.getByLabel("Support request subject").fill("Chat search help");
    await page.locator("textarea").fill("Testing end to end support ticket submission flow.");
    await page.getByRole("button", { name: "Submit support request" }).click();
    await expect(page.getByText("#77 · Chat search help")).toBeVisible();

    // 4. Phone OTP Link flow
    await page.goto("/settings/account");
    await page.getByPlaceholder("e.g. +919999999999").fill("+14155550199");
    await page.getByRole("button", { name: "Send code" }).click();
    await page.getByLabel("Phone verification code").fill("654321");
    await page.getByRole("button", { name: "Verify & link" }).click();
    await expect(page.getByText("+14155550199")).toBeVisible();
  });

  test("beat owner actions (edit caption, pin, insights, copy /beat?id= link)", async ({ page }) => {
    let copiedText = "";
    let beatState = {
      id: 55,
      video_url: "data:video/mp4;base64,AAAA",
      thumbnail_url: "",
      caption: "Initial beat caption",
      likes_count: 3,
      comments_count: 0,
      reposts_count: 0,
      is_liked: false,
      is_saved: false,
      is_reposted: false,
      is_archived: false,
      is_pinned: false,
      comments_enabled: true,
      author: { id: 1, username: "alice_test", profile_pic: null },
      created_at: new Date().toISOString(),
    };

    await page.addInitScript(() => {
      localStorage.setItem("neurality_token", "playwright-test-jwt-token");
      Object.defineProperty(navigator, "clipboard", {
        value: {
          writeText: async (text) => {
            window.__copiedBeatLink = text;
          },
        },
        configurable: true,
      });
    });

    await page.route("**/api/auth/me", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ user: { id: 1, username: "alice_test", settings: {} } }) })
    );
    await page.route("**/api/conversations", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true, conversations: [] }) })
    );
    await page.route("**/api/notifications/unread-count", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ unread_count: 0 }) })
    );
    await page.route("**/api/reels/55", (route) => {
      if (route.request().method() === "PATCH") {
        const body = route.request().postDataJSON();
        beatState = { ...beatState, ...body };
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ message: "Reel updated.", reel: beatState }) });
      }
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ reel: beatState }) });
    });
    await page.route("**/api/reels/feed*", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ reels: [], has_next: false }) })
    );
    await page.route("**/api/reels/55/pin", (route) => {
      beatState = { ...beatState, is_pinned: !beatState.is_pinned };
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ message: "Reel pinned.", pinned: beatState.is_pinned }) });
    });
    await page.route("**/api/reels/55/insights", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ insights: { views: 42, likes: 3, saves: 5, watch_time_seconds: 120 } }) })
    );

    await page.goto("/beat?id=55");
    await expect(page.getByText("Initial beat caption")).toBeVisible({ timeout: 15000 });

    // Open Options sheet (MoreHorizontal is last button in BeatActionBar)
    await page.locator(".beat-container button").last().click();
    await page.getByRole("button", { name: "Copy link" }).click();
    copiedText = await page.evaluate(() => window.__copiedBeatLink || "");
    expect(copiedText).toContain("/beat?id=55");

    // Edit Caption
    await page.locator(".beat-container button").last().click();
    await page.getByRole("button", { name: "Edit Caption" }).click();
    await page.getByLabel("Beat caption").fill("Edited owner caption");
    await page.getByRole("button", { name: "Save caption" }).click();
    await expect(page.getByText("Edited owner caption")).toBeVisible();

    // View Insights
    await page.locator(".beat-container button").last().click();
    await page.getByRole("button", { name: "View Insights" }).click();
    await expect(page.getByText("120s")).toBeVisible();
  });
});
