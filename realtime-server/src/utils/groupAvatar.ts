export interface UploadedAvatarFile {
  buffer: Buffer;
  mimetype?: string;
  originalname?: string;
}

export async function uploadGroupAvatarViaFlask(
  file: UploadedAvatarFile,
  authorizationHeader: string | undefined,
  flaskApiUrl: string | undefined = process.env.FLASK_API_URL,
  fetchFn: typeof fetch = fetch
): Promise<string> {
  if (!flaskApiUrl) {
    throw new Error("FLASK_API_URL is missing in environment variables");
  }
  if (!authorizationHeader) {
    throw new Error("Missing authorization header for group avatar upload");
  }

  const form = new FormData();
  const blob = new Blob([new Uint8Array(file.buffer)], {
    type: file.mimetype || "application/octet-stream",
  });
  form.append("group_pic", blob, file.originalname || "group_avatar.webp");

  const endpoint = `${flaskApiUrl.replace(/\/$/, "")}/chat/group-avatar`;
  const response = await fetchFn(endpoint, {
    method: "POST",
    headers: {
      Authorization: authorizationHeader,
    },
    body: form,
  });

  const payload: any = await response.json().catch(() => ({}));
  if (!response.ok || !payload?.url) {
    const err: any = new Error(payload?.message || "Group avatar upload failed");
    err.statusCode = response.status >= 400 ? response.status : 502;
    throw err;
  }
  return String(payload.url);
}
