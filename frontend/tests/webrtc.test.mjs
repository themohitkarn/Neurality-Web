import test from "node:test";
import assert from "node:assert/strict";
import { CommunicationService } from "../src/services/communication.js";
import {
  startScreenShareController,
  stopScreenShareController,
  stopStreamTracks,
  toggleAudioTracks,
  toggleVideoTracks,
} from "../src/utils/webrtcControls.js";
import {
  base64urlToUint8Array,
  bufferToBase64url,
  prepareCreationOptions,
  prepareRequestOptions,
  serializeAuthenticationCredential,
  serializeRegistrationCredential,
} from "../src/utils/webauthn.js";

function createFakeTrack(kind, enabled = true) {
  return {
    kind,
    enabled,
    stopped: false,
    onended: null,
    stop() {
      this.stopped = true;
    },
  };
}

function createFakeStream(tracks = []) {
  const list = [...tracks];
  return {
    getTracks: () => [...list],
    getAudioTracks: () => list.filter((t) => t.kind === "audio"),
    getVideoTracks: () => list.filter((t) => t.kind === "video"),
    addTrack: (track) => list.push(track),
  };
}

function createFakePC(initialSenders = []) {
  const senders = [...initialSenders];
  const removed = [];
  return {
    senders,
    removed,
    getSenders: () => senders,
    addTrack(track) {
      const sender = {
        track,
        async replaceTrack(next) {
          this.track = next;
        },
      };
      senders.push(sender);
      return sender;
    },
    removeTrack(sender) {
      removed.push(sender);
      const idx = senders.indexOf(sender);
      if (idx >= 0) senders.splice(idx, 1);
    },
  };
}

test("toggleAudioTracks mutes and unmutes all audio tracks", () => {
  const audio1 = createFakeTrack("audio", true);
  const video1 = createFakeTrack("video", true);
  const stream = createFakeStream([audio1, video1]);

  const muteRes = toggleAudioTracks(stream);
  assert.deepEqual(muteRes, { hasAudio: true, isMuted: true });
  assert.equal(audio1.enabled, false);
  assert.equal(video1.enabled, true);

  const unmuteRes = toggleAudioTracks(stream);
  assert.deepEqual(unmuteRes, { hasAudio: true, isMuted: false });
  assert.equal(audio1.enabled, true);

  assert.deepEqual(toggleAudioTracks(null), { hasAudio: false, isMuted: false });
});

test("toggleVideoTracks toggles camera track or upgrades audio call to video", async () => {
  const video1 = createFakeTrack("video", true);
  const stream = createFakeStream([createFakeTrack("audio", true), video1]);

  const offRes = await toggleVideoTracks(stream);
  assert.equal(offRes.isVideoOff, true);
  assert.equal(video1.enabled, false);

  const onRes = await toggleVideoTracks(stream);
  assert.equal(onRes.isVideoOff, false);
  assert.equal(video1.enabled, true);

  // Audio-only call upgrade via getUserMedia
  const audioOnlyStream = createFakeStream([createFakeTrack("audio", true)]);
  const pc = createFakePC();
  const upgradedCam = createFakeTrack("video", true);
  const upgradedRes = await toggleVideoTracks(audioOnlyStream, {
    pc,
    mediaDevices: {
      async getUserMedia() {
        return createFakeStream([upgradedCam]);
      },
    },
  });
  assert.equal(upgradedRes.upgraded, true);
  assert.equal(upgradedRes.isVideoOff, false);
  assert.equal(audioOnlyStream.getVideoTracks().length, 1);
  assert.equal(pc.getSenders().length, 1);
});

test("screen share controller replaces camera track and reverts on stop or system onended", async () => {
  const audioTrack = createFakeTrack("audio", true);
  const camTrack = createFakeTrack("video", true);
  const localStream = createFakeStream([audioTrack, camTrack]);

  let replacedWith = null;
  const videoSender = {
    track: camTrack,
    async replaceTrack(next) {
      replacedWith = next;
      this.track = next;
    },
  };
  const pc = createFakePC([videoSender]);

  const screenTrack = createFakeTrack("video", true);
  const screenStream = createFakeStream([screenTrack]);
  let systemStopped = false;

  const startRes = await startScreenShareController({
    localStream,
    pc,
    mediaDevices: {
      async getDisplayMedia() {
        return screenStream;
      },
    },
    onSystemStop: () => {
      systemStopped = true;
    },
  });

  assert.equal(startRes.isScreenSharing, true);
  assert.equal(replacedWith, screenTrack);
  assert.equal(typeof screenTrack.onended, "function");

  // Browser "Stop sharing" button triggers onended callback
  screenTrack.onended();
  assert.equal(systemStopped, true);

  const stopRes = await stopScreenShareController({
    screenStream: startRes.screenStream,
    localStream,
    pc,
    videoSender: startRes.videoSender,
    addedSender: startRes.addedSender,
  });

  assert.equal(stopRes.isScreenSharing, false);
  assert.equal(screenTrack.stopped, true);
  assert.equal(screenTrack.onended, null);
  assert.equal(replacedWith, camTrack);

  stopStreamTracks(localStream, { clearOnEnded: true });
  assert.equal(audioTrack.stopped, true);
  assert.equal(camTrack.stopped, true);
});

test("screen share controller supports audio-only call addTrack + removeTrack", async () => {
  const localStream = createFakeStream([createFakeTrack("audio", true)]);
  const pc = createFakePC();
  const screenTrack = createFakeTrack("video", true);
  const screenStream = createFakeStream([screenTrack]);

  const startRes = await startScreenShareController({
    localStream,
    pc,
    mediaDevices: {
      async getDisplayMedia() {
        return screenStream;
      },
    },
  });

  assert.ok(startRes.addedSender);
  assert.equal(pc.getSenders().length, 1);

  await stopScreenShareController({
    screenStream: startRes.screenStream,
    localStream,
    pc,
    videoSender: startRes.videoSender,
    addedSender: startRes.addedSender,
  });

  assert.equal(pc.removed.length, 1);
  assert.equal(pc.getSenders().length, 0);
});

test("CommunicationService.rejectCall emits call:reject to target user", () => {
  const emitted = [];
  const sdk = new CommunicationService({
    storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    socketFactory: () => ({
      connected: true,
      on() {},
      off() {},
      removeAllListeners() {},
      connect() {},
      disconnect() {},
      emit(event, data) {
        emitted.push({ event, data });
      },
    }),
  });
  sdk.connect("tok", 1);
  sdk.rejectCall(42);
  assert.deepEqual(emitted.at(-1), { event: "call:reject", data: { to: 42 } });
});

test("webauthn helpers convert base64url buffers and serialize credentials", () => {
  const raw = new Uint8Array([104, 101, 108, 108, 111, 255, 0]);
  const b64u = bufferToBase64url(raw);
  assert.ok(!b64u.includes("=") && !b64u.includes("+") && !b64u.includes("/"));
  assert.deepEqual(base64urlToUint8Array(b64u), raw);

  const createOpts = prepareCreationOptions({
    challenge: b64u,
    user: { id: b64u, name: "alice", displayName: "Alice" },
    excludeCredentials: [{ id: b64u, type: "public-key" }],
  });
  assert.ok(createOpts.challenge instanceof Uint8Array);
  assert.ok(createOpts.user.id instanceof Uint8Array);
  assert.ok(createOpts.excludeCredentials[0].id instanceof Uint8Array);

  const reqOpts = prepareRequestOptions({
    challenge: b64u,
    allowCredentials: [{ id: b64u, type: "public-key" }],
  });
  assert.ok(reqOpts.challenge instanceof Uint8Array);
  assert.ok(reqOpts.allowCredentials[0].id instanceof Uint8Array);

  const serializedReg = serializeRegistrationCredential({
    id: b64u,
    rawId: raw.buffer,
    type: "public-key",
    response: {
      clientDataJSON: raw.buffer,
      attestationObject: raw.buffer,
      getTransports: () => ["internal"],
    },
  });
  assert.equal(serializedReg.rawId, b64u);
  assert.deepEqual(serializedReg.response.transports, ["internal"]);

  const serializedAuth = serializeAuthenticationCredential({
    id: b64u,
    rawId: raw.buffer,
    type: "public-key",
    response: {
      clientDataJSON: raw.buffer,
      authenticatorData: raw.buffer,
      signature: raw.buffer,
      userHandle: null,
    },
  });
  assert.equal(serializedAuth.response.userHandle, null);
  assert.equal(serializedAuth.response.signature, b64u);
});
