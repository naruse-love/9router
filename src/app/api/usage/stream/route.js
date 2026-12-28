import { getUsageStats, statsEmitter, getActiveRequests, getActiveProviders, getActiveConcurrency } from "@/lib/db/index.js";

export const dynamic = "force-dynamic";

export async function GET(request) {
  const signal = request?.signal;
  const mode = request?.nextUrl?.searchParams?.get("mode") || new URL(request?.url || "http://localhost/api/usage/stream").searchParams.get("mode");
  const concurrencyOnly = mode === "concurrency";
  const encoder = new TextEncoder();
  const state = {
    closed: false,
    keepalive: null,
    onAbort: null,
    send: null,
    sendPending: null,
    sendActivity: null,
    sendConcurrency: null,
    concurrencySending: false,
    concurrencyDirty: false,
    cachedStats: null,
  };
  const cleanup = () => {
    if (state.closed) return;
    state.closed = true;
    signal?.removeEventListener("abort", state.onAbort);
    if (state.send) statsEmitter.off("update", state.send);
    if (state.sendPending) statsEmitter.off("pending", state.sendPending);
    if (state.sendActivity) statsEmitter.off("activity", state.sendActivity);
    if (state.sendConcurrency) statsEmitter.off("pending", state.sendConcurrency);
    clearInterval(state.keepalive);
  };

  const stream = new ReadableStream({
    async start(controller) {
      // Next.js can signal a disconnect without calling the stream's cancel().
      state.onAbort = () => {
        if (state.closed) return;
        cleanup();
        controller.close();
      };
      if (signal?.aborted) return state.onAbort();
      signal?.addEventListener("abort", state.onAbort, { once: true });

      const fail = (error) => {
        if (state.closed) return;
        cleanup();
        controller.error(error);
      };

      if (concurrencyOnly) {
        state.sendConcurrency = async () => {
          if (state.closed) return;
          if (state.concurrencySending) {
            state.concurrencyDirty = true;
            return;
          }
          state.concurrencySending = true;
          try {
            do {
              state.concurrencyDirty = false;
              const snapshot = await getActiveConcurrency();
              if (state.closed) return;
              controller.enqueue(encoder.encode(`event: concurrency\ndata: ${JSON.stringify(snapshot)}\n\n`));
            } while (state.concurrencyDirty && !state.closed);
          } catch (error) {
            fail(error);
          } finally {
            state.concurrencySending = false;
          }
        };

        statsEmitter.on("pending", state.sendConcurrency);
        await state.sendConcurrency();
        if (state.closed) return;

        state.keepalive = setInterval(() => {
          if (state.closed) { clearInterval(state.keepalive); return; }
          try {
            controller.enqueue(encoder.encode(": ping\n\n"));
          } catch (error) {
            fail(error);
          }
        }, 25000);
        return;
      }

      // The small activity frame must not wait for batched usage totals.
      state.sendActivity = () => {
        if (state.closed) return;
        try {
          controller.enqueue(encoder.encode(`event: activity\ndata: ${JSON.stringify(getActiveProviders())}\n\n`));
        } catch (error) {
          fail(error);
        }
      };
      statsEmitter.on("activity", state.sendActivity);
      state.sendActivity();

      // Full stats refresh (heavy) + immediate lightweight push
      state.send = async () => {
        if (state.closed) return;
        try {
          // Push lightweight update immediately so UI reflects changes fast
          if (state.cachedStats) {
            const { activeRequests, recentRequests, errorProvider } = await getActiveRequests();
            if (state.closed) return;
            const quickStats = { ...state.cachedStats, activeRequests, recentRequests, errorProvider };
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(quickStats)}\n\n`));
          }
          // Then do full recalc and update cache
          const stats = await getUsageStats();
          if (state.closed) return;
          state.cachedStats = stats;
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(stats)}\n\n`));
        } catch (error) {
          fail(error);
        }
      };

      // Lightweight push: only refresh activeRequests + recentRequests on pending changes
      state.sendPending = async () => {
        if (state.closed || !state.cachedStats) return;
        try {
          const { activeRequests, recentRequests, errorProvider } = await getActiveRequests();
          if (state.closed) return;
          const stats = { ...state.cachedStats, activeRequests, recentRequests, errorProvider };
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(stats)}\n\n`));
        } catch (error) {
          fail(error);
        }
      };

      await state.send();
      if (state.closed) return;

      statsEmitter.on("update", state.send);
      statsEmitter.on("pending", state.sendPending);

      state.keepalive = setInterval(() => {
        if (state.closed) { clearInterval(state.keepalive); return; }
        try {
          controller.enqueue(encoder.encode(": ping\n\n"));
        } catch (error) {
          fail(error);
        }
      }, 25000);
    },

    cancel: cleanup,
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    },
  });
}
