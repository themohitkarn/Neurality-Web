/**
 * Standard browser WebAuthn helpers (no external wrapper dependency required).
 * Handles base64url <-> ArrayBuffer conversions and credential serialization
 * compatible with py_webauthn.
 */

export function base64urlToUint8Array(base64url) {
  if (typeof base64url !== "string" || !base64url) {
    return new Uint8Array(0);
  }
  const padded = base64url.replace(/-/g, "+").replace(/_/g, "/");
  const padLength = (4 - (padded.length % 4)) % 4;
  const base64 = padded + "=".repeat(padLength);

  if (typeof atob === "function") {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  return new Uint8Array(Buffer.from(base64, "base64"));
}

export function bufferToBase64url(buffer) {
  if (!buffer) return "";
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);

  if (typeof btoa === "function") {
    let binary = "";
    for (let i = 0; i < bytes.length; i += 1) {
      binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  return Buffer.from(bytes)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export function isWebAuthnSupported() {
  return (
    typeof window !== "undefined" &&
    typeof window.PublicKeyCredential !== "undefined" &&
    typeof navigator !== "undefined" &&
    typeof navigator.credentials?.create === "function" &&
    typeof navigator.credentials?.get === "function"
  );
}

export function prepareCreationOptions(serverOptions) {
  return {
    ...serverOptions,
    challenge: base64urlToUint8Array(serverOptions.challenge),
    user: {
      ...serverOptions.user,
      id: base64urlToUint8Array(serverOptions.user.id),
    },
    excludeCredentials: (serverOptions.excludeCredentials || []).map((cred) => ({
      ...cred,
      id: base64urlToUint8Array(cred.id),
    })),
  };
}

export function prepareRequestOptions(serverOptions) {
  return {
    ...serverOptions,
    challenge: base64urlToUint8Array(serverOptions.challenge),
    allowCredentials: (serverOptions.allowCredentials || []).map((cred) => ({
      ...cred,
      id: base64urlToUint8Array(cred.id),
    })),
  };
}

export function serializeRegistrationCredential(cred) {
  if (!cred || !cred.response) {
    throw new Error("Passkey registration was cancelled or returned no credential.");
  }
  const transports =
    typeof cred.response.getTransports === "function"
      ? cred.response.getTransports()
      : cred.response.transports;

  return {
    id: cred.id || bufferToBase64url(cred.rawId),
    rawId: bufferToBase64url(cred.rawId),
    type: cred.type || "public-key",
    authenticatorAttachment: cred.authenticatorAttachment || undefined,
    response: {
      clientDataJSON: bufferToBase64url(cred.response.clientDataJSON),
      attestationObject: bufferToBase64url(cred.response.attestationObject),
      ...(Array.isArray(transports) ? { transports } : {}),
    },
  };
}

export function serializeAuthenticationCredential(cred) {
  if (!cred || !cred.response) {
    throw new Error("Passkey verification was cancelled or returned no credential.");
  }
  return {
    id: cred.id || bufferToBase64url(cred.rawId),
    rawId: bufferToBase64url(cred.rawId),
    type: cred.type || "public-key",
    authenticatorAttachment: cred.authenticatorAttachment || undefined,
    response: {
      clientDataJSON: bufferToBase64url(cred.response.clientDataJSON),
      authenticatorData: bufferToBase64url(cred.response.authenticatorData),
      signature: bufferToBase64url(cred.response.signature),
      userHandle: cred.response.userHandle
        ? bufferToBase64url(cred.response.userHandle)
        : null,
    },
  };
}

export async function createPasskeyCredential(serverOptions) {
  if (!isWebAuthnSupported()) {
    throw new Error("WebAuthn passkeys are not supported on this browser or origin.");
  }
  const publicKey = prepareCreationOptions(serverOptions);
  const credential = await navigator.credentials.create({ publicKey });
  return serializeRegistrationCredential(credential);
}

export async function getPasskeyAssertion(serverOptions) {
  if (!isWebAuthnSupported()) {
    throw new Error("WebAuthn passkeys are not supported on this browser or origin.");
  }
  const publicKey = prepareRequestOptions(serverOptions);
  const credential = await navigator.credentials.get({ publicKey });
  return serializeAuthenticationCredential(credential);
}
