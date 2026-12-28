import { dismissPinnedSession } from "@/lib/db/index.js";

export const dynamic = "force-dynamic";

export async function POST(request) {
  let body;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const id = typeof body?.id === "string" ? body.id.trim() : "";
  if (!id || id.length > 128) {
    return Response.json({ error: "Missing or invalid session id" }, { status: 400 });
  }

  const result = dismissPinnedSession(id);
  if (!result.found) {
    return Response.json({ error: "Session not found" }, { status: 404 });
  }
  if (!result.dismissed) {
    return Response.json({ error: "Cannot dismiss an active session" }, { status: 409 });
  }

  return Response.json({ ok: true, id });
}
