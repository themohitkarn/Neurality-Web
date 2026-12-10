import { test, expect } from "@playwright/test";

test.describe("App Lock (PIN + WebAuthn) & WebRTC Call Controls E2E", () => {
  test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  test("BiometricLock verifies server PIN, shows exponential lockout, and unlocks with WebAuthn passkey", async ({
    page,
  }) => {
    let pinAttempts = 0;
    let passkeyVerifyCount = 0;

    await page.addInitScript(() => {
      localStorage.setItem("neurality_token", "playwright-lock-jwt");

      window.PublicKeyCredential = function PublicKeyCredential() {};
      Object.defineProperty(navigator, "credentials", {
        configurable: true,
        value: {
          get: async () => ({
            id: "mock-cred-id-1",
            rawId: new Uint8Array([1, 2, 3, 4]).buffer,
            type: "public-key",
            response: {
              clientDataJSON: new TextEncoder().encode(
                JSON.stringify({ type: "webauthn.get", challenge: "chal", origin: "http://localhost:5173" })
              ).buffer,
              authenticatorData: new Uint8Array(37).buffer,
              signature: new Uint8Array([9, 8, 7]).buffer,
              userHandle: null,
            },
          }),
          create: async () => null,
        },
      });
    });

    await page.route("**/api/auth/me", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          user: {
            id: 1,
            username: "alice_test",
            account_type: "personal",
            settings: {
              biometric_lock_enabled: true,
              app_lock_has_pin: true,
              app_lock_passkey_count: 1,
            },
          },
        }),
      })
    );

    await page.route("**/api/posts/feed*", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ posts: [], has_more: false }) })
    );
    await page.route("**/api/stories*", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ stories: [] }) })
    );
    await page.route("**/api/notifications/unread-count", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ unread_count: 0 }) })
    );
    await page.route("**/api/conversations", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true, conversations: [] }) })
    );

    await page.route("**/api/app-lock/status", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          has_pin: true,
          passkey_count: 1,
          passkeys: [{ id: 10, device_name: "Laptop Passkey", backed_up: true }],
          biometric_lock_enabled: true,
          is_locked_out: false,
          retry_after_seconds: 0,
          webauthn_configured: true,
        }),
      })
    );

    await page.route("**/api/app-lock/pin/verify", (route) => {
      const body = route.request().postDataJSON();
      pinAttempts += 1;
      if (body.pin === "0000" && pinAttempts === 1) {
        return route.fulfill({
          status: 401,
          contentType: "application/json",
          body: JSON.stringify({
            verified: false,
            message: "Incorrect PIN. 4 attempts remaining.",
            attempts_remaining: 4,
          }),
        });
      }
      if (body.pin === "9999") {
        return route.fulfill({
          status: 429,
          contentType: "application/json",
          body: JSON.stringify({
            verified: false,
            message: "Too many failed PIN attempts. Locked for 30s.",
            retry_after_seconds: 30,
          }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ verified: true, message: "Unlocked successfully." }),
      });
    });

    await page.route("**/api/app-lock/webauthn/authenticate/options", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          challenge_id: "auth-chal-1",
          options: {
            challenge: "AQIDBA",
            rpId: "localhost",
            allowCredentials: [{ id: "AQIDBA", type: "public-key" }],
          },
        }),
      })
    );

    await page.route("**/api/app-lock/webauthn/authenticate/verify", (route) => {
      passkeyVerifyCount += 1;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ verified: true, message: "Passkey verified successfully." }),
      });
    });

    await page.goto("/home");

    const lockOverlay = page.getByTestId("biometric-lock-overlay");
    await expect(lockOverlay).toBeVisible({ timeout: 15000 });

    // Switch to PIN tab, test bad PIN then exponential lockout state
    await page.getByRole("button", { name: "PIN", exact: true }).click();
    await page.getByTestId("app-lock-pin-input").fill("0000");
    await page.getByTestId("unlock-pin-submit").click();
    await expect(page.getByText("Incorrect PIN. 4 attempts remaining.")).toBeVisible();

    await page.getByTestId("app-lock-pin-input").fill("9999");
    await page.getByTestId("unlock-pin-submit").click();
    await expect(page.getByTestId("unlock-pin-submit")).toBeDisabled();
    await expect(page.getByText(/Too many failed attempts\. Try again in \d+s\./)).toBeVisible();

    // Switch to Passkey tab & verify passkey unlock
    await page.getByRole("button", { name: "Passkey", exact: true }).click();
    await page.getByTestId("unlock-passkey-btn").click();
    await expect(lockOverlay).toBeHidden();
    expect(passkeyVerifyCount).toBe(1);
  });

  test("Settings manages PIN set/change/remove (password re-auth) and Passkey register/delete", async ({
    page,
  }) => {
    let lockState = {
      has_pin: false,
      passkeys: [],
      passkey_count: 0,
      biometric_lock_enabled: false,
      is_locked_out: false,
      retry_after_seconds: 0,
      webauthn_configured: true,
    };

    await page.addInitScript(() => {
      localStorage.setItem("neurality_token", "playwright-settings-jwt");
      window.PublicKeyCredential = function PublicKeyCredential() {};
      Object.defineProperty(navigator, "credentials", {
        configurable: true,
        value: {
          create: async () => ({
            id: "new-passkey-id-99",
            rawId: new Uint8Array([5, 6, 7, 8]).buffer,
            type: "public-key",
            response: {
              clientDataJSON: new TextEncoder().encode(
                JSON.stringify({ type: "webauthn.create", challenge: "AQIDBA", origin: "http://localhost:5173" })
              ).buffer,
              attestationObject: new Uint8Array([1, 2, 3]).buffer,
              getTransports: () => ["internal"],
            },
          }),
          get: async () => null,
        },
      });
    });

    const userPayload = () => ({
      id: 1,
      username: "alice_test",
      email: "alice@example.com",
      account_type: "personal",
      settings: {
        biometric_lock_enabled: lockState.biometric_lock_enabled,
        app_lock_has_pin: lockState.has_pin,
        app_lock_passkey_count: lockState.passkey_count,
      },
    });

    await page.route("**/api/auth/me", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ user: userPayload() }) })
    );
    await page.route("**/api/user/settings", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ user: userPayload() }) })
    );
    await page.route("**/api/auth/sessions", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify([]) })
    );
    await page.route("**/api/conversations", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true, conversations: [] }) })
    );
    await page.route("**/api/notifications/unread-count", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ unread_count: 0 }) })
    );

    await page.route("**/api/app-lock/status", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(lockState) })
    );

    await page.route("**/api/app-lock/pin/set", (route) => {
      lockState = { ...lockState, has_pin: true, biometric_lock_enabled: true };
      return route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify({ message: "App Lock PIN enabled.", status: lockState, user: userPayload() }),
      });
    });

    await page.route("**/api/app-lock/pin/change", (route) => {
      const body = route.request().postDataJSON();
      if (body.password !== "CorrectPass123!") {
        return route.fulfill({
          status: 401,
          contentType: "application/json",
          body: JSON.stringify({ message: "Incorrect account password." }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ message: "App Lock PIN updated successfully.", status: lockState, user: userPayload() }),
      });
    });

    await page.route("**/api/app-lock/pin/remove", (route) => {
      const body = route.request().postDataJSON();
      if (body.password !== "CorrectPass123!") {
        return route.fulfill({
          status: 401,
          contentType: "application/json",
          body: JSON.stringify({ message: "Incorrect account password." }),
        });
      }
      lockState = {
        ...lockState,
        has_pin: false,
        biometric_lock_enabled: lockState.passkey_count > 0 ? lockState.biometric_lock_enabled : false,
      };
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ message: "App Lock PIN removed.", status: lockState, user: userPayload() }),
      });
    });

    await page.route("**/api/app-lock/webauthn/register/options", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          challenge_id: "reg-chal-1",
          options: {
            challenge: "AQIDBA",
            rp: { id: "localhost", name: "Neurality" },
            user: { id: "MQ", name: "alice_test", displayName: "alice_test" },
            pubKeyCredParams: [{ type: "public-key", alg: -7 }],
          },
        }),
      })
    );

    await page.route("**/api/app-lock/webauthn/register/verify", (route) => {
      const body = route.request().postDataJSON();
      const created = {
        id: 42,
        credential_id: body.credential.id,
        device_name: body.device_name || "Passkey",
        backed_up: true,
        created_at: new Date().toISOString(),
      };
      lockState = {
        ...lockState,
        passkeys: [created],
        passkey_count: 1,
        biometric_lock_enabled: true,
      };
      return route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify({
          message: "Passkey registered successfully.",
          passkey: created,
          status: lockState,
          user: userPayload(),
        }),
      });
    });

    await page.route("**/api/app-lock/webauthn/credentials/42", (route) => {
      lockState = {
        ...lockState,
        passkeys: [],
        passkey_count: 0,
        biometric_lock_enabled: lockState.has_pin ? lockState.biometric_lock_enabled : false,
      };
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ message: "Passkey removed.", status: lockState, user: userPayload() }),
      });
    });

    await page.goto("/settings/account");
    const section = page.getByTestId("settings-app-lock-section");
    await expect(section).toBeVisible({ timeout: 15000 });

    // Set 6-digit PIN
    await page.getByTestId("settings-new-pin-input").fill("246810");
    await page.getByTestId("settings-confirm-pin-input").fill("246810");
    await page.getByTestId("settings-set-pin-btn").click();
    await expect(page.getByText("App Lock PIN enabled.")).toBeVisible();

    // Wrong password rejected on Change PIN, then right password succeeds
    await page.getByTestId("settings-change-pin-password").fill("WrongPass");
    await page.getByTestId("settings-change-pin-new").fill("1357");
    await page.getByTestId("settings-change-pin-btn").click();
    await expect(page.getByText("Incorrect account password.")).toBeVisible();

    await page.getByTestId("settings-change-pin-password").fill("CorrectPass123!");
    await page.getByTestId("settings-change-pin-btn").click();
    await expect(page.getByText("App Lock PIN updated successfully.")).toBeVisible();

    // Register passkey then remove it
    await page.getByTestId("settings-passkey-name").fill("Playwright Key");
    await page.getByTestId("settings-add-passkey-btn").click();
    await expect(page.getByText("Playwright Key")).toBeVisible();
    await page.getByTestId("settings-delete-passkey-42").click();
    await expect(page.getByText("Playwright Key")).toBeHidden();

    // Remove PIN with password
    await page.getByTestId("settings-remove-pin-password").fill("CorrectPass123!");
    await page.getByTestId("settings-remove-pin-btn").click();
    await expect(page.getByText("App Lock PIN removed.")).toBeVisible();
    await expect(section.getByText("Off", { exact: true })).toBeVisible();
  });

  test("Call UI rejects incoming calls (call:reject) and toggles mute, video, and screen share", async ({
    page,
  }) => {
    const emittedEvents = [];
    const sockets = [];

    await page.addInitScript(() => {
      localStorage.setItem("neurality_token", "playwright-call-jwt");

      window.__callDebug = {
        audioEnabled: true,
        videoEnabled: true,
        displayMediaCalls: 0,
        replacedKinds: [],
        screenStopped: false,
      };

      const makeTrack = (kind, label) => ({
        kind,
        label,
        get enabled() {
          return kind === "audio" ? window.__callDebug.audioEnabled : window.__callDebug.videoEnabled;
        },
        set enabled(v) {
          if (kind === "audio") window.__callDebug.audioEnabled = v;
          else window.__callDebug.videoEnabled = v;
        },
        onended: null,
        stop() {
          if (label === "screen") window.__callDebug.screenStopped = true;
        },
      });

      const makeStream = (tracks) => ({
        getTracks: () => tracks,
        getAudioTracks: () => tracks.filter((t) => t.kind === "audio"),
        getVideoTracks: () => tracks.filter((t) => t.kind === "video"),
        addTrack: (t) => tracks.push(t),
      });

      window.MediaStream = function MediaStream(tracks = []) {
        return makeStream(tracks);
      };

      Object.defineProperty(HTMLMediaElement.prototype, "srcObject", {
        configurable: true,
        get() { return this._mockSrc || null; },
        set(val) { this._mockSrc = val; },
      });
      HTMLMediaElement.prototype.play = async () => {};

      window.RTCSessionDescription = function (d) { return d; };
      window.RTCIceCandidate = function (c) { return c; };
      window.RTCPeerConnection = function MockRTCPeerConnection() {
        const senders = [];
        return {
          connectionState: "new",
          onicecandidate: null,
          ontrack: null,
          onconnectionstatechange: null,
          onsignalingstatechange: null,
          oniceconnectionstatechange: null,
          addTrack(track) {
            const sender = {
              track,
              async replaceTrack(next) {
                window.__callDebug.replacedKinds.push(next?.label || "null");
                this.track = next;
              },
            };
            senders.push(sender);
            return sender;
          },
          getSenders: () => senders,
          async createOffer() { return { type: "offer", sdp: "mock-offer" }; },
          async createAnswer() { return { type: "answer", sdp: "mock-answer" }; },
          async setLocalDescription() {
            setTimeout(() => {
              this.connectionState = "connected";
              this.onconnectionstatechange?.();
            }, 50);
          },
          async setRemoteDescription() {},
          async addIceCandidate() {},
          close() {},
        };
      };

      window.AudioContext = function () {
        return {
          createAnalyser: () => ({
            fftSize: 512,
            frequencyBinCount: 4,
            getByteFrequencyData: (arr) => arr.fill(0),
          }),
          createMediaStreamSource: () => ({ connect() {} }),
          close: () => {},
        };
      };

      Object.defineProperty(navigator, "mediaDevices", {
        configurable: true,
        value: {
          getUserMedia: async () =>
            makeStream([makeTrack("audio", "mic"), makeTrack("video", "camera")]),
          getDisplayMedia: async () => {
            window.__callDebug.displayMediaCalls += 1;
            return makeStream([makeTrack("video", "screen")]);
          },
        },
      });
    });

    await page.route("**/api/auth/me", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ user: { id: 1, username: "alice_test", account_type: "personal", settings: {} } }),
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
              unread_count: 0,
              members: [
                { user_id: 1, user: { id: 1, username: "alice_test", profile_pic: null } },
                { user_id: 2, user: { id: 2, username: "bob_peer", profile_pic: null } },
              ],
              messages: [],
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
          messages: [],
        }),
      })
    );

    await page.route("**/socket.io/*", (route) => route.abort("failed"));

    await page.routeWebSocket(/5001\/socket\.io/, (ws) => {
      sockets.push(ws);
      ws.send('0{"sid":"eio-call","upgrades":[],"pingInterval":25000,"pingTimeout":20000,"maxPayload":1000000}');
      ws.onMessage((raw) => {
        const str = String(raw);
        if (str === "2") return ws.send("3");
        if (str.startsWith("40")) return ws.send('40{"sid":"sio-call"}');
        const m = str.match(/^42(\d+)?(\[[\s\S]*\])$/);
        if (!m) return;
        const [eventName, payload] = JSON.parse(m[2]);
        emittedEvents.push({ eventName, payload });
      });
    });

    await page.goto("/chat/conv-1");
    await expect(page.getByRole("button", { name: "Video call" })).toBeVisible({ timeout: 15000 });
    await expect.poll(() => sockets.length).toBeGreaterThan(0);

    // 1. Incoming call -> click Decline -> emits call:reject
    const activeSocket = sockets[sockets.length - 1];
    activeSocket.send(
      `42${JSON.stringify([
        "call:incoming",
        { from: 2, fromUsername: "bob_peer", type: "video", signal: { type: "offer", sdp: "x" } },
      ])}`
    );

    await expect(page.getByTestId("call-decline-btn")).toBeVisible();
    await page.getByTestId("call-decline-btn").click();
    await expect(page.getByTestId("call-decline-btn")).toBeHidden();
    await expect
      .poll(() => emittedEvents.some((e) => e.eventName === "call:reject" && e.payload?.to === 2))
      .toBe(true);

    // 2. Start outgoing video call -> toggle Mute, Video, Screen Share
    await page.getByRole("button", { name: "Video call" }).click();
    await expect(page.getByTestId("call-mute-btn")).toBeVisible();

    await page.getByTestId("call-mute-btn").click();
    expect(await page.evaluate(() => window.__callDebug.audioEnabled)).toBe(false);

    await page.getByTestId("call-video-btn").click();
    expect(await page.evaluate(() => window.__callDebug.videoEnabled)).toBe(false);

    await page.getByTestId("call-screen-share-btn").click();
    await expect.poll(() => page.evaluate(() => window.__callDebug.displayMediaCalls)).toBe(1);
    expect(await page.evaluate(() => window.__callDebug.replacedKinds)).toContain("screen");

    // Toggle Screen Share off -> stops screen track & restores camera
    await page.getByTestId("call-screen-share-btn").click();
    await expect.poll(() => page.evaluate(() => window.__callDebug.screenStopped)).toBe(true);
    expect(await page.evaluate(() => window.__callDebug.replacedKinds.at(-1))).toBe("camera");

    await page.getByTestId("call-end-btn").click();
    await expect(page.getByTestId("call-end-btn")).toBeHidden();
  });
});
