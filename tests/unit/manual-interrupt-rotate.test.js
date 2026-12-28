import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const state = vi.hoisted(() => ({
  connections: [],
  markUnavailableCalls: [],
}));

const dbMocks = vi.hoisted(() => ({
  getProviderConnections: vi.fn(async ({ provider, isActive } = {}) =>
    state.connections
      .filter((c) => (!provider || c.provider === provider) && (isActive === undefined || c.isActive === isActive))
      .sort((a, b) => (a.priority ?? 999) - (b.priority ?? 999))
      .map((c) => ({ ...c, providerSpecificData: { ...(c.providerSpecificData || {}) } }))
  ),
  getProviderConnectionById: vi.fn(async (id) => {
    const conn = state.connections.find((c) => c.id === id);
    return conn ? { ...conn, providerSpecificData: { ...(conn.providerSpecificData || {}) } } : null;
  }),
  updateProviderConnection: vi.fn(async (id, patch) => {
    state.markUnavailableCalls.push({ id, patch });
    const idx = state.connections.findIndex((c) => c.id === id);
    if (idx !== -1) state.connections[idx] = { ...state.connections[idx], ...patch };
    return state.connections[idx] || null;
  }),
  getSettings: vi.fn(async () => ({ fallbackStrategy: "round-robin", stickyRoundRobinLimit: 1, requireApiKey: false })),
  validateApiKey: vi.fn(async () => true),
  getProxyPools: vi.fn(async () => []),
  getModelAliases: vi.fn(async () => ({})),
  getComboByName: vi.fn(async () => null),
  getProviderNodes: vi.fn(async () => []),
}));

const upstreamFetch = vi.hoisted(() => vi.fn());

vi.mock("@/lib/localDb", () => dbMocks);
vi.mock("@/lib/db/repos/apiKeysRepo.js", () => ({
  getApiKeyByKey: vi.fn(async () => null),
}));
vi.mock("@/lib/db/repos/combosRepo.js", () => ({
  getCombos: vi.fn(async () => []),
}));
vi.mock("@/lib/network/connectionProxy", () => ({
  resolveConnectionProxyConfig: vi.fn(async () => ({
    connectionProxyEnabled: false,
    connectionProxyUrl: "",
    connectionNoProxy: "",
    proxyPoolId: null,
    vercelRelayUrl: "",
    strictProxy: false,
  })),
  pickProxyPoolId: vi.fn(() => null),
}));
vi.mock("open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => upstreamFetch(...args),
}));

let tempDir;
let db;
let handleChat;

describe("Manual interrupt & rotate in handleChat", () => {
  beforeEach(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-interrupt-"));
    vi.stubEnv("DATA_DIR", tempDir);
    vi.stubGlobal("_dbAdapter", undefined);
    vi.stubGlobal("_pendingRequests", { byModel: {}, byAccount: {} });
    vi.stubGlobal("_pendingGroups", new Map());
    vi.stubGlobal("_pendingReqSeq", 0);
    vi.stubGlobal("_connectionMapCache", undefined);
    vi.stubGlobal("_statsEmitter", undefined);
    vi.stubGlobal("_statsEmitTimers", undefined);
    vi.resetModules();

    db = await import("@/lib/db/index.js");
    await db.initDb();
    ({ handleChat } = await import("../../src/sse/handlers/chat.js"));

    state.connections = [];
    state.markUnavailableCalls = [];
    upstreamFetch.mockReset();
  });

  afterEach(() => {
    global._pendingGroups?.clear?.();
    global._dbAdapter?.instance?.close?.();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("aborts stuck upstream attempt, skips cooldown lock, rotates to next key, and returns HTTP 200 to client", async () => {
    state.connections = [
      { id: "c1", provider: "openai", authType: "apikey", name: "Key-1", apiKey: "sk-1", priority: 1, isActive: true },
      { id: "c2", provider: "openai", authType: "apikey", name: "Key-2", apiKey: "sk-2", priority: 2, isActive: true },
    ];

    const seenAuth = [];
    let markFirstStarted;
    const firstStarted = new Promise((resolve) => { markFirstStarted = resolve; });

    upstreamFetch.mockImplementation((_url, init = {}) => {
      const auth = init.headers?.Authorization || init.headers?.authorization || "";
      seenAuth.push(auth);
      if (seenAuth.length === 1) {
        markFirstStarted();
        return new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => {
            reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
          }, { once: true });
        });
      }
      const sse = [
        `data: ${JSON.stringify({ id: "chatcmpl-ok", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "from key 2" }, finish_reason: null }] })}\n\n`,
        `data: ${JSON.stringify({ id: "chatcmpl-ok", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`,
        "data: [DONE]\n\n",
      ].join("");
      return Promise.resolve(new Response(sse, { status: 200, headers: { "Content-Type": "text/event-stream" } }));
    });

    const req = new Request("http://localhost:20128/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "openai/gpt-4o",
        stream: true,
        messages: [{ role: "user", content: "hello world" }],
      }),
    });

    const chatPromise = handleChat(req);
    await firstStarted;

    const active = await db.getActiveConcurrency();
    expect(active.total).toBe(1);
    expect(active.items[0]).toMatchObject({
      provider: "openai",
      model: "gpt-4o",
      phase: "posting",
      attempt: 1,
      contextPreview: "hello world",
      interruptible: true,
    });

    const interrupted = db.interruptPendingRequest(active.items[0].id);
    expect(interrupted).toMatchObject({ found: true, interrupted: true, phase: "posting" });

    const res = await chatPromise;
    expect(res.status).toBe(200);
    const bodyText = await res.text();
    expect(bodyText).toContain("from key 2");
    expect(seenAuth).toEqual(["Bearer sk-1", "Bearer sk-2"]);
    // Healthy key must NOT get a modelLock_* cooldown from a manual interrupt.
    expect(state.markUnavailableCalls.some((c) => Object.keys(c.patch).some((k) => k.startsWith("modelLock_")))).toBe(false);
    expect(db.getConcurrencySnapshot().total).toBe(0);
  });

  it("wraps around and retries on the same key when only 1 key exists", async () => {
    state.connections = [
      { id: "only-1", provider: "openai", authType: "apikey", name: "OnlyKey", apiKey: "sk-only", priority: 1, isActive: true },
    ];

    let calls = 0;
    let markFirstStarted;
    const firstStarted = new Promise((resolve) => { markFirstStarted = resolve; });

    upstreamFetch.mockImplementation((_url, init = {}) => {
      calls += 1;
      if (calls === 1) {
        markFirstStarted();
        return new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => {
            reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
          }, { once: true });
        });
      }
      const sse = [
        `data: ${JSON.stringify({ id: "chatcmpl-retry", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "retried ok" }, finish_reason: null }] })}\n\n`,
        `data: ${JSON.stringify({ id: "chatcmpl-retry", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`,
        "data: [DONE]\n\n",
      ].join("");
      return Promise.resolve(new Response(sse, { status: 200, headers: { "Content-Type": "text/event-stream" } }));
    });

    const req = new Request("http://localhost:20128/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "openai/gpt-4o",
        stream: true,
        messages: [{ role: "user", content: "retry me" }],
      }),
    });

    const chatPromise = handleChat(req);
    await firstStarted;
    const active = await db.getActiveConcurrency();
    db.interruptPendingRequest(active.items[0].id);

    const res = await chatPromise;
    expect(res.status).toBe(200);
    const bodyText = await res.text();
    expect(bodyText).toContain("retried ok");
    expect(calls).toBe(2);
    expect(db.getConcurrencySnapshot().total).toBe(0);
  });
});
