import { interruptPendingRequest } from "@/lib/db/index.js";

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
    return Response.json({ error: "Missing or invalid request id" }, { status: 400 });
  }

  const result = interruptPendingRequest(id);
  if (!result.found) {
    return Response.json({ error: "Active request not found (may have already finished)" }, { status: 404 });
  }
  if (!result.interruptible) {
    return Response.json({ error: "Request cannot be interrupted" }, { status: 409 });
  }
  if (result.error) {
    return Response.json({ error: result.error }, { status: 500 });
  }

  return Response.json({
    ok: true,
    id,
    phase: result.phase,
    alreadyInterrupting: Boolean(result.alreadyInterrupting),
  });
}
