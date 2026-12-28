/**
 * Live Concurrency Store — shares one EventSource per browser tab across
 * Header badge, provider detail badges, and popover views.
 */

import { useEffect } from "react";
import { create } from "zustand";

const EMPTY_STATE = {
  connected: false,
  total: 0,
  posting: 0,
  streaming: 0,
  providers: [],
  items: [],
  sessions: [],
};

let sharedEventSource = null;
let subscriberCount = 0;

function normalizeSnapshot(raw) {
  if (!raw || typeof raw !== "object") return EMPTY_STATE;
  return {
    connected: true,
    total: Number(raw.total) || 0,
    posting: Number(raw.posting) || 0,
    streaming: Number(raw.streaming) || 0,
    providers: Array.isArray(raw.providers) ? raw.providers : [],
    items: Array.isArray(raw.items) ? raw.items : [],
    sessions: Array.isArray(raw.sessions) ? raw.sessions : [],
  };
}

function ensureStreamConnected(set) {
  if (typeof window === "undefined" || typeof EventSource === "undefined") return;
  if (sharedEventSource) return;

  const es = new EventSource("/api/usage/stream?mode=concurrency");
  sharedEventSource = es;

  es.addEventListener("concurrency", (event) => {
    try {
      const data = JSON.parse(event.data);
      set(normalizeSnapshot(data));
    } catch (err) {
      console.error("[SSE CONCURRENCY] Invalid payload:", err);
    }
  });

  es.onopen = () => {
    set({ connected: true });
  };

  es.onerror = () => {
    set({ ...EMPTY_STATE });
  };
}

function releaseStream() {
  if (subscriberCount > 0 || !sharedEventSource) return;
  sharedEventSource.close();
  sharedEventSource = null;
}

export const useConcurrencyStore = create((set) => ({
  ...EMPTY_STATE,

  retain: () => {
    subscriberCount += 1;
    ensureStreamConnected(set);
  },

  release: () => {
    subscriberCount = Math.max(0, subscriberCount - 1);
    releaseStream();
  },
}));

export function useConcurrencySubscription() {
  const retain = useConcurrencyStore((s) => s.retain);
  const release = useConcurrencyStore((s) => s.release);

  useEffect(() => {
    retain();
    return () => release();
  }, [retain, release]);
}
