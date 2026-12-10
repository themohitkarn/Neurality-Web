/**
 * Pure WebRTC media track control helpers used by useWebRTC and unit-tested
 * independently of React DOM.
 */

export function toggleAudioTracks(localStream) {
  const audioTracks = localStream?.getAudioTracks?.() || [];
  if (audioTracks.length === 0) {
    return { hasAudio: false, isMuted: false };
  }
  const shouldMute = audioTracks.some((track) => track.enabled !== false);
  for (const track of audioTracks) {
    track.enabled = !shouldMute;
  }
  return { hasAudio: true, isMuted: shouldMute };
}

export async function toggleVideoTracks(
  localStream,
  { pc = null, mediaDevices = null, MediaStreamCtor = null } = {}
) {
  const videoTracks = localStream?.getVideoTracks?.() || [];
  if (videoTracks.length > 0) {
    const shouldTurnOff = videoTracks.some((track) => track.enabled !== false);
    for (const track of videoTracks) {
      track.enabled = !shouldTurnOff;
    }
    return {
      isVideoOff: shouldTurnOff,
      upgraded: false,
      stream: localStream,
    };
  }

  if (!mediaDevices?.getUserMedia || !localStream) {
    return { isVideoOff: true, upgraded: false, stream: localStream };
  }

  const camStream = await mediaDevices.getUserMedia({ video: true });
  const newVideoTrack = camStream?.getVideoTracks?.()[0];
  if (!newVideoTrack) {
    return { isVideoOff: true, upgraded: false, stream: localStream };
  }

  localStream.addTrack?.(newVideoTrack);
  pc?.addTrack?.(newVideoTrack, localStream);

  const previewStream = MediaStreamCtor
    ? new MediaStreamCtor(localStream.getTracks?.() || [newVideoTrack])
    : localStream;

  return {
    isVideoOff: false,
    upgraded: true,
    track: newVideoTrack,
    stream: previewStream,
  };
}

export function stopStreamTracks(stream, { clearOnEnded = false } = {}) {
  if (!stream?.getTracks) return;
  for (const track of stream.getTracks()) {
    if (clearOnEnded) {
      track.onended = null;
    }
    track.stop?.();
  }
}

export async function startScreenShareController({
  localStream,
  pc,
  mediaDevices,
  MediaStreamCtor = null,
  onSystemStop = null,
}) {
  if (!mediaDevices?.getDisplayMedia) {
    throw new Error("Screen sharing is not supported in this browser.");
  }

  const screenStream = await mediaDevices.getDisplayMedia({
    video: true,
    audio: false,
  });
  const screenTrack = screenStream?.getVideoTracks?.()[0];
  if (!screenTrack) {
    stopStreamTracks(screenStream, { clearOnEnded: true });
    throw new Error("No screen video track was selected.");
  }

  const senders = pc?.getSenders?.() || [];
  const videoSender = senders.find((sender) => sender.track?.kind === "video") || null;
  let addedSender = null;

  if (videoSender && typeof videoSender.replaceTrack === "function") {
    await videoSender.replaceTrack(screenTrack);
  } else if (pc && typeof pc.addTrack === "function") {
    addedSender = pc.addTrack(screenTrack, screenStream);
  }

  if (typeof onSystemStop === "function") {
    screenTrack.onended = () => {
      onSystemStop();
    };
  }

  const audioTracks = localStream?.getAudioTracks?.() || [];
  const previewStream = MediaStreamCtor
    ? new MediaStreamCtor([...audioTracks, screenTrack])
    : screenStream;

  return {
    isScreenSharing: true,
    screenStream,
    videoSender,
    addedSender,
    previewStream,
  };
}

export async function stopScreenShareController({
  screenStream,
  localStream,
  pc,
  videoSender = null,
  addedSender = null,
}) {
  stopStreamTracks(screenStream, { clearOnEnded: true });

  const cameraTrack = localStream?.getVideoTracks?.()[0] || null;
  const senders = pc?.getSenders?.() || [];
  const activeSender =
    videoSender || senders.find((sender) => sender.track?.kind === "video") || null;

  if (addedSender && pc && typeof pc.removeTrack === "function") {
    pc.removeTrack(addedSender);
  } else if (activeSender && typeof activeSender.replaceTrack === "function") {
    await activeSender.replaceTrack(cameraTrack);
  }

  return {
    isScreenSharing: false,
    screenStream: null,
    addedSender: null,
    previewStream: localStream || null,
  };
}
