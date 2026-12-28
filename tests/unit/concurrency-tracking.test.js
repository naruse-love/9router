import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createStreamController, pipeWithDisconnect } from "../../open-sse/utils/streamHandler.js";

let tempDir;
let db;

beforeEach(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-concurrency-"));
  vi.stubEnv("DATA_DIR", tempDir);
  vi.stubGlobal("_dbAdapter", undefined);
  vi.stubGlobal("_pendingRequests", undefined);
  vi.stubGlobal("_pendingGroups", undefined);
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
  it("tracks posting -> streaming transitions and cleans up idempotently", async () => {
    const req1 = db.trackPendingRequest("nvidia/nemotron-3.5-lightning-30b-a3b", "nvidia", "conn-1", true);
    const req2 = db.trackPendingRequest("nvidia/nemotron-3.5-lightning-30b-a3b", "nvidia", "conn-2", true);
    const req3 = db.trackPendingRequest("gpt-4o", "openai", "conn-3", true);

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
    expect(active.items.find((i) => i.connectionId === "conn-1")).toMatchObject({
      provider: "nvidia",
      total: 1,
      posting: 0,
      streaming: 1,
    });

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
