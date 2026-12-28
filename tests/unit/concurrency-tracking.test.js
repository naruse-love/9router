import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createStreamController, pipeWithDisconnect } from "../../open-sse/utils/streamHandler.js";
import { summarizeRequestContext } from "../../open-sse/handlers/chatCore/requestContext.js";

let tempDir;
let db;

beforeEach(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-concurrency-"));
  vi.stubEnv("DATA_DIR", tempDir);
  vi.stubGlobal("_dbAdapter", undefined);
  vi.stubGlobal("_pendingRequests", undefined);
  vi.stubGlobal("_pendingGroups", undefined);
  vi.stubGlobal("_pendingReqSeq", 0);
  vi.stubGlobal("_connectionMapCache", undefined);
  vi.stubGlobal("_statsEmitter", undefined);
  vi.stubGlobal("_statsEmitTimers", undefined);
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  await db.initDb();
});

afterEach(() => {
  global._dbAdapter?.instance?.close?.();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe("Live concurrency tracking", () => {
  it("tracks posting -> streaming transitions, context meta, streamingAt, and cleans up idempotently", async () => {
    const req1 = db.trackPendingRequest("nvidia/nemotron-3.5-lightning-30b-a3b", "nvidia", "conn-1", true, false, {
      meta: {
        msgCount: 4,
        toolCount: 2,
        estTokens: 1200,
        stream: true,
        attempt: 1,
        endpoint: "/v1/chat/completions",
        contextPreview: "hello\n\tworld " + "x".repeat(120),
      },
      onInterrupt: () => {},
    });
    const req2 = db.trackPendingRequest("nvidia/nemotron-3.5-lightning-30b-a3b", "nvidia", "conn-2", true);
    const req3 = db.trackPendingRequest("gpt-4o", "openai", "conn-3", true);

    expect(req1.id).toBeTruthy();
    expect(db.getConcurrencySnapshot()).toEqual({
      total: 3,
      posting: 3,
      streaming: 0,
      providers: [
        { provider: "nvidia", total: 2, posting: 2, streaming: 0 },
        { provider: "openai", total: 1, posting: 1, streaming: 0 },
      ],
    });
    expect(global._pendingRequests.byModel["nvidia/nemotron-3.5-lightning-30b-a3b (nvidia)"]).toBe(2);

    req1.markStreaming();
    req1.markStreaming(); // idempotent

    expect(db.getConcurrencySnapshot()).toEqual({
      total: 3,
      posting: 2,
      streaming: 1,
      providers: [
        { provider: "nvidia", total: 2, posting: 1, streaming: 1 },
        { provider: "openai", total: 1, posting: 1, streaming: 0 },
      ],
    });

    const active = await db.getActiveConcurrency();
    expect(active.total).toBe(3);
    expect(active.items).toHaveLength(3);
    const item1 = active.items.find((i) => i.id === req1.id);
    expect(item1).toMatchObject({
      provider: "nvidia",
      phase: "streaming",
      interruptible: true,
      interrupting: false,
      msgCount: 4,
      toolCount: 2,
      estTokens: 1200,
      stream: true,
      attempt: 1,
      endpoint: "/v1/chat/completions",
    });
    expect(item1.streamingAt).toBeTypeOf("number");
    expect(item1.contextPreview.length).toBeLessThanOrEqual(100);
    expect(item1.contextPreview.startsWith("hello world ")).toBe(true);

    req1.finish();
    req1.finish(); // idempotent
    req1.markStreaming(); // no-op after finish

    expect(db.getConcurrencySnapshot().total).toBe(2);
    expect(db.getConcurrencySnapshot().streaming).toBe(0);

    // Legacy stop call still works
    db.trackPendingRequest("gpt-4o", "openai", "conn-3", false);
    req2.finish();

    expect(db.getConcurrencySnapshot()).toEqual({
      total: 0,
      posting: 0,
      streaming: 0,
      providers: [],
    });
    expect(global._pendingRequests.byModel).toEqual({});
    expect(global._pendingRequests.byAccount).toEqual({});
  });

  it("supports idempotent interruptPendingRequest and handles missing / non-interruptible entries", async () => {
    const onInterrupt = vi.fn();
    const interruptible = db.trackPendingRequest("m1", "nvidia", "c1", true, false, { onInterrupt });
    const nonInterruptible = db.trackPendingRequest("m2", "nvidia", "c2", true);

    expect(db.interruptPendingRequest("does-not-exist")).toEqual({ found: false });
    expect(db.interruptPendingRequest(nonInterruptible.id)).toMatchObject({ found: true, interruptible: false });

    expect(db.interruptPendingRequest(interruptible.id)).toMatchObject({
      found: true,
      interruptible: true,
      interrupted: true,
      phase: "posting",
    });
    expect(onInterrupt).toHaveBeenCalledTimes(1);
    expect(onInterrupt).toHaveBeenCalledWith("posting");

    // Second click is idempotent
    expect(db.interruptPendingRequest(interruptible.id)).toMatchObject({
      found: true,
      interruptible: true,
      alreadyInterrupting: true,
    });
    expect(onInterrupt).toHaveBeenCalledTimes(1);

    const active = await db.getActiveConcurrency();
    expect(active.items.find((i) => i.id === interruptible.id)?.interrupting).toBe(true);

    interruptible.finish();
    nonInterruptible.finish();
  });

  it("validates POST /api/usage/active/interrupt responses", async () => {
    const { POST } = await import("@/app/api/usage/active/interrupt/route.js");
    const makeReq = (body) => new Request("http://localhost:20128/api/usage/active/interrupt", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    expect((await POST(makeReq({}))).status).toBe(400);
    expect((await POST(makeReq({ id: "missing" }))).status).toBe(404);

    const nonInt = db.trackPendingRequest("m1", "nvidia", "c1", true);
    expect((await POST(makeReq({ id: nonInt.id }))).status).toBe(409);
    nonInt.finish();

    const onInterrupt = vi.fn();
    const intReq = db.trackPendingRequest("m1", "nvidia", "c1", true, false, { onInterrupt });
    const res = await POST(makeReq({ id: intReq.id }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, id: intReq.id, phase: "posting" });
    expect(onInterrupt).toHaveBeenCalledTimes(1);
    intReq.finish();
  });

  it("summarizes request context safely without counting base64 blobs as text tokens", () => {
    const fakeBase64 = "data:image/png;base64," + "A".repeat(4000);
    const summary = summarizeRequestContext({
      translatedBody: {
        messages: [
          { role: "system", content: "You are helpful." },
          {
            role: "user",
            content: [
              { type: "text", text: "Describe   this\nimage please" },
              { type: "image_url", image_url: { url: fakeBase64 } },
            ],
          },
        ],
        tools: [{ type: "function", function: { name: "search" } }],
      },
      body: { model: "my-combo" },
      clientRawRequest: { endpoint: "/v1/chat/completions", body: { model: "my-combo" } },
      stream: true,
      attempt: 2,
    });

    expect(summary).toMatchObject({
      msgCount: 2,
      toolCount: 1,
      imageCount: 1,
      stream: true,
      attempt: 2,
      endpoint: "/v1/chat/completions",
      clientModel: "my-combo",
      contextPreview: "Describe this image please",
    });
    expect(summary.estTokens).toBeLessThan(400);
  });

  it("maps account display names without leaking api keys", async () => {
    const conn = await db.createProviderConnection({
      provider: "nvidia",
      authType: "apikey",
      name: "NV Key #1",
      apiKey: "nvapi-secret-value-123456",
      isActive: true,
    });

    const req = db.trackPendingRequest("meta/llama-3.3-70b-instruct", "nvidia", conn.id, true);
    const active = await db.getActiveConcurrency();

    expect(active.items).toHaveLength(1);
    expect(active.items[0].account).toBe("NV Key #1");
    expect(JSON.stringify(active)).not.toContain("nvapi-secret-value-123456");

    req.finish();
  });

  it("calls onStreaming exactly once on the first upstream chunk in pipeWithDisconnect", async () => {
    const onStreaming = vi.fn();
    const onActivity = vi.fn();
    const onFinish = vi.fn();
    const streamController = createStreamController({ onStreaming, onActivity, onFinish });

    const encoder = new TextEncoder();
    const upstream = new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode("data: chunk1\n\n"));
        controller.enqueue(encoder.encode("data: chunk2\n\n"));
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      },
    }));

    const outStream = pipeWithDisconnect(upstream, new TransformStream(), streamController);
    const reader = outStream.getReader();
    while (true) {
      const { done } = await reader.read();
      if (done) break;
    }

    expect(onStreaming).toHaveBeenCalledTimes(1);
    expect(onActivity).toHaveBeenCalledTimes(3);
    expect(onFinish).toHaveBeenCalledTimes(1);
  });

  it("streams event: concurrency in /api/usage/stream?mode=concurrency without calling getUsageStats", async () => {
    const req = db.trackPendingRequest("meta/llama-3.3-70b-instruct", "nvidia", "c-sse", true);
    const { GET } = await import("@/app/api/usage/stream/route.js");
    const abortController = new AbortController();

    const response = await GET({
      url: "http://localhost:20128/api/usage/stream?mode=concurrency",
      signal: abortController.signal,
    });

    expect(response.headers.get("Content-Type")).toBe("text/event-stream");
    const reader = response.body.getReader();
    const { value } = await reader.read();
    const text = new TextDecoder().decode(value);
    expect(text).toContain("event: concurrency\n");

    const dataLine = text.split("\n").find((l) => l.startsWith("data: "));
    const payload = JSON.parse(dataLine.slice(6));
    expect(payload).toMatchObject({ total: 1, posting: 1, streaming: 0 });

    abortController.abort();
    req.finish();
  });
});
