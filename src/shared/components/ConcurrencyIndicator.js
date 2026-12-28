"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import PropTypes from "prop-types";
import { AI_PROVIDERS } from "@/shared/constants/providers";
import { useConcurrencyStore, useConcurrencySubscription } from "@/store/concurrencyStore";
import { translate } from "@/i18n/runtime";

function getProviderLabel(providerId) {
  return AI_PROVIDERS[providerId]?.name || providerId || "unknown";
}

function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "0s";
  const totalSec = Math.floor(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  if (totalSec < 3600) {
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return `${m}m ${String(s).padStart(2, "0")}s`;
  }
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  return `${h}h ${String(m).padStart(2, "0")}m`;
}

function formatCountdown(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return "0:00";
  const totalSec = Math.ceil(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function formatTtft(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatTokens(n) {
  if (!Number.isFinite(n) || n <= 0) return "";
  if (n < 1000) return String(n);
  if (n < 10000) return `${(n / 1000).toFixed(1)}k`;
  return `${Math.round(n / 1000)}k`;
}

function durationColorClass(ms) {
  if (ms >= 60000) return "text-red-600 dark:text-red-400";
  if (ms >= 30000) return "text-amber-600 dark:text-amber-400";
  return "text-text-muted";
}

function StatusDot({ total, streaming, connected, size = "sm" }) {
  const dim = size === "xs" ? "h-1.5 w-1.5" : "h-2 w-2";
  if (!connected) {
    return <span className={`inline-flex ${dim} shrink-0 rounded-full bg-text-muted/40`} />;
  }
  if (total === 0) {
    return <span className={`inline-flex ${dim} shrink-0 rounded-full bg-text-muted/50`} />;
  }
  const colorClass = streaming > 0 ? "bg-emerald-500" : "bg-amber-500";
  return (
    <span className={`relative inline-flex ${dim} shrink-0`}>
      <span className={`animate-ping absolute inline-flex h-full w-full rounded-full opacity-60 ${colorClass}`} />
      <span className={`relative inline-flex ${dim} rounded-full ${colorClass}`} />
    </span>
  );
}

StatusDot.propTypes = {
  total: PropTypes.number.isRequired,
  streaming: PropTypes.number.isRequired,
  connected: PropTypes.bool.isRequired,
  size: PropTypes.oneOf(["xs", "sm"]),
};

function ActiveRequestRow({ item, now, providerFilter, pendingIds, onInterrupt, compact = false }) {
  const isStreaming = item.phase === "streaming";
  const elapsedMs = item.startedAt ? Math.max(0, now - item.startedAt) : 0;
  const ttftMs = item.startedAt && item.streamingAt ? Math.max(0, item.streamingAt - item.startedAt) : null;
  const isInterrupting = item.interrupting || Boolean(pendingIds[item.id]);
  const canInterrupt = Boolean(item.id) && item.interruptible;
  const tokenLabel = formatTokens(item.estTokens);
  const titleText = item.clientModel && item.clientModel !== item.model
    ? `${item.clientModel} → ${item.model}`
    : item.model;

  return (
    <div className={`${compact ? "py-1.5" : "py-2"} space-y-1 text-xs`}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          <span className="font-mono text-[11px] font-medium text-text-main truncate" title={titleText}>
            {item.model}
          </span>
          <span
            className={`shrink-0 inline-flex items-center rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
              isStreaming
                ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
            }`}
          >
            {isStreaming ? translate("Streaming") : translate("POST")}
          </span>
          {item.attempt > 1 && (
            <span className="shrink-0 rounded-full bg-primary/15 text-primary px-1.5 py-0.5 text-[10px] font-medium tabular-nums">
              #{item.attempt}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {item.startedAt && (
            <span
              className={`text-[10px] font-mono font-medium tabular-nums ${durationColorClass(elapsedMs)}`}
              title={ttftMs != null ? `TTFT ${formatTtft(ttftMs)}` : undefined}
            >
              {formatDuration(elapsedMs)}
            </span>
          )}
          {canInterrupt && (
            <button
              type="button"
              onClick={() => onInterrupt(item)}
              disabled={isInterrupting}
              title={
                isStreaming
                  ? translate("Abort this upstream stream (output has already started)")
                  : translate("Interrupt upstream and rotate to next key while keeping client waiting")
              }
              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium transition-colors disabled:opacity-60 disabled:cursor-not-allowed ${
                isStreaming
                  ? "bg-red-500/10 text-red-600 hover:bg-red-500/20 dark:text-red-400"
                  : "bg-amber-500/15 text-amber-700 hover:bg-amber-500/25 dark:text-amber-300"
              }`}
            >
              {isInterrupting ? (
                <span>{translate("Interrupting...")}</span>
              ) : isStreaming ? (
                <span>{translate("Abort")}</span>
              ) : (
                <span>{translate("Interrupt & Retry")}</span>
              )}
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10px] text-text-muted">
        {!providerFilter && <span>{getProviderLabel(item.provider)}</span>}
        {!providerFilter && item.account && <span>·</span>}
        {item.account && <span className="truncate max-w-[140px]" title={item.account}>{item.account}</span>}
        {typeof item.stream === "boolean" && (
          <>
            <span>·</span>
            <span>{item.stream ? "STREAM" : "JSON"}</span>
          </>
        )}
        {item.msgCount > 0 && (
          <>
            <span>·</span>
            <span className="inline-flex items-center gap-0.5 tabular-nums">
              <span>{item.msgCount}</span>
              <span>{translate("msgs")}</span>
            </span>
          </>
        )}
        {item.toolCount > 0 && (
          <>
            <span>·</span>
            <span className="inline-flex items-center gap-0.5 tabular-nums">
              <span>{item.toolCount}</span>
              <span>{translate("tools")}</span>
            </span>
          </>
        )}
        {tokenLabel && (
          <>
            <span>·</span>
            <span className="tabular-nums">~{tokenLabel} tok</span>
          </>
        )}
        {item.imageCount > 0 && (
          <>
            <span>·</span>
            <span className="tabular-nums">{item.imageCount} img</span>
          </>
        )}
        {ttftMs != null && (
          <>
            <span>·</span>
            <span className="tabular-nums text-emerald-600 dark:text-emerald-400">TTFT {formatTtft(ttftMs)}</span>
          </>
        )}
        {item.endpoint && (
          <>
            <span>·</span>
            <span className="font-mono truncate max-w-[130px]" title={item.endpoint}>{item.endpoint}</span>
          </>
        )}
      </div>

      {item.contextPreview && (
        <div
          className="rounded-[8px] bg-black/[0.03] dark:bg-white/[0.05] px-2 py-1 text-[10px] text-text-muted truncate"
          title={item.contextPreview}
        >
          {item.contextPreview}
        </div>
      )}
    </div>
  );
}

ActiveRequestRow.propTypes = {
  item: PropTypes.object.isRequired,
  now: PropTypes.number.isRequired,
  providerFilter: PropTypes.string,
  pendingIds: PropTypes.object.isRequired,
  onInterrupt: PropTypes.func.isRequired,
  compact: PropTypes.bool,
};

function ConcurrencyPopover({ connected, total, posting, streaming, providers, items, sessions, providerFilter = null, onClose }) {
  const [now, setNow] = useState(() => Date.now());
  const [pendingIds, setPendingIds] = useState(() => ({}));
  const [dismissingIds, setDismissingIds] = useState(() => ({}));
  const [collapsedIds, setCollapsedIds] = useState(() => ({}));
  const [actionError, setActionError] = useState("");
  const errorTimerRef = useRef(null);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearInterval(timer);
      if (errorTimerRef.current) clearTimeout(errorTimerRef.current);
    };
  }, []);

  const filterKey = providerFilter ? providerFilter.toLowerCase() : null;

  const filteredProviders = useMemo(() => {
    if (!filterKey) return providers;
    return providers.filter((p) => (p.provider || "").toLowerCase() === filterKey);
  }, [providers, filterKey]);

  const filteredItems = useMemo(() => {
    if (!filterKey) return items;
    return items.filter((item) => (item.provider || "").toLowerCase() === filterKey);
  }, [items, filterKey]);

  const itemsBySession = useMemo(() => {
    const map = new Map();
    for (const item of filteredItems) {
      if (!item.sessionId) continue;
      const list = map.get(item.sessionId) ?? [];
      list.push(item);
      map.set(item.sessionId, list);
    }
    return map;
  }, [filteredItems]);

  const visibleSessions = useMemo(() => {
    return sessions.filter((s) => {
      if (s.activeCount === 0 && s.expiresAt && s.expiresAt <= now) return false;
      if (!filterKey) return true;
      const provs = Array.isArray(s.providers) ? s.providers : [];
      return provs.includes(filterKey) || (s.lastProvider || "").toLowerCase() === filterKey;
    });
  }, [sessions, filterKey, now]);

  const visibleSessionIdSet = useMemo(() => new Set(visibleSessions.map((s) => s.id)), [visibleSessions]);

  const ungroupedItems = useMemo(() => {
    return filteredItems.filter((item) => !item.sessionId || !visibleSessionIdSet.has(item.sessionId));
  }, [filteredItems, visibleSessionIdSet]);

  const showError = (msg) => {
    setActionError(msg);
    if (errorTimerRef.current) clearTimeout(errorTimerRef.current);
    errorTimerRef.current = setTimeout(() => setActionError(""), 3000);
  };

  const handleInterrupt = async (item) => {
    if (!item?.id || item.interrupting || pendingIds[item.id]) return;
    setActionError("");
    setPendingIds((prev) => ({ ...prev, [item.id]: true }));
    try {
      const res = await fetch("/api/usage/active/interrupt", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: item.id }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        showError(data?.error || `HTTP ${res.status}`);
      }
    } catch (err) {
      showError(err?.message || "Interrupt failed");
    } finally {
      setPendingIds((prev) => {
        if (!prev[item.id]) return prev;
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
    }
  };

  const handleDismissSession = async (session) => {
    if (!session?.id || session.activeCount > 0 || dismissingIds[session.id]) return;
    setActionError("");
    setDismissingIds((prev) => ({ ...prev, [session.id]: true }));
    try {
      const res = await fetch("/api/usage/active/sessions/dismiss", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: session.id }),
      });
      if (!res.ok && res.status !== 404) {
        const data = await res.json().catch(() => ({}));
        showError(data?.error || `HTTP ${res.status}`);
      }
    } catch (err) {
      showError(err?.message || "Dismiss failed");
    } finally {
      setDismissingIds((prev) => {
        if (!prev[session.id]) return prev;
        const next = { ...prev };
        delete next[session.id];
        return next;
      });
    }
  };

  const toggleCollapse = (sessionId) => {
    setCollapsedIds((prev) => ({ ...prev, [sessionId]: !prev[sessionId] }));
  };

  const isEmpty = visibleSessions.length === 0 && ungroupedItems.length === 0;

  return (
    <div
      role="dialog"
      aria-label="Live Concurrency"
      className="fixed right-3 top-14 z-50 w-[430px] max-w-[calc(100vw-24px)] rounded-[16px] lg-menu p-3 sm:absolute sm:right-0 sm:top-full sm:mt-2"
    >
      <div className="flex items-center justify-between gap-2 pb-2 border-b border-border/60">
        <div className="flex items-center gap-2 min-w-0">
          <StatusDot total={total} streaming={streaming} connected={connected} />
          <span className="text-xs font-semibold text-text-main truncate">
            {providerFilter ? `${getProviderLabel(providerFilter)}` : translate("Live Concurrency")}
          </span>
        </div>
        <span className={`text-[10px] font-medium ${connected ? "text-emerald-600 dark:text-emerald-400" : "text-text-muted"}`}>
          {connected ? translate("Live") : translate("Reconnecting...")}
        </span>
      </div>

      <div className="grid grid-cols-3 gap-2 my-2.5">
        <div className="rounded-[10px] lg-inset px-2.5 py-2 text-center">
          <div className="text-base font-bold tabular-nums text-text-main leading-tight">{total}</div>
          <div className="text-[10px] text-text-muted mt-0.5">{translate("Total")}</div>
        </div>
        <div className="rounded-[10px] lg-inset px-2.5 py-2 text-center">
          <div className="text-base font-bold tabular-nums text-amber-600 dark:text-amber-400 leading-tight">{posting}</div>
          <div className="text-[10px] text-text-muted mt-0.5">{translate("POST")}</div>
        </div>
        <div className="rounded-[10px] lg-inset px-2.5 py-2 text-center">
          <div className="text-base font-bold tabular-nums text-emerald-600 dark:text-emerald-400 leading-tight">{streaming}</div>
          <div className="text-[10px] text-text-muted mt-0.5">{translate("Streaming")}</div>
        </div>
      </div>

      {!providerFilter && filteredProviders.length > 0 && (
        <div className="flex flex-wrap gap-1.5 mb-2.5">
          {filteredProviders.map((p) => (
            <span
              key={p.provider}
              className="inline-flex items-center gap-1 rounded-full bg-black/5 dark:bg-white/10 px-2 py-0.5 text-[10px] font-medium text-text-main tabular-nums"
              title={`${getProviderLabel(p.provider)}: POST ${p.posting} / ${translate("Streaming")} ${p.streaming}`}
            >
              <span className="max-w-[110px] truncate">{getProviderLabel(p.provider)}</span>
              <span className="font-semibold">{p.total}</span>
            </span>
          ))}
        </div>
      )}

      {actionError && (
        <div className="mb-2 rounded-[10px] bg-red-500/10 border border-red-500/25 px-2.5 py-1.5 text-[11px] text-red-600 dark:text-red-400">
          {actionError}
        </div>
      )}

      {isEmpty ? (
        <div className="py-4 text-center text-xs text-text-muted">
          {translate("No active sessions")}
        </div>
      ) : (
        <div className="max-h-[420px] overflow-y-auto space-y-2 pr-0.5 custom-scrollbar">
          {visibleSessions.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[10px] font-semibold text-text-muted uppercase tracking-wide px-0.5">
                <span className="inline-flex items-center gap-1">
                  <span className="material-symbols-outlined text-[12px]">push_pin</span>
                  <span>{translate("Pinned Sessions")}</span>
                </span>
                <span className="tabular-nums">{visibleSessions.length}</span>
              </div>

              {visibleSessions.map((session) => {
                const sessionItems = itemsBySession.get(session.id) || [];
                const activeCount = filterKey ? sessionItems.length : session.activeCount;
                const isActive = activeCount > 0;
                const sessionPosting = filterKey
                  ? sessionItems.filter((i) => i.phase !== "streaming").length
                  : session.posting;
                const sessionStreaming = filterKey
                  ? sessionItems.filter((i) => i.phase === "streaming").length
                  : session.streaming;
                const isCollapsed = Boolean(collapsedIds[session.id]);
                const remainingMs = !isActive && session.expiresAt ? Math.max(0, session.expiresAt - now) : null;
                const displayName = session.name || `${translate("Session")} · ${session.lastModel}`;
                const fullTitle = session.fullName || session.name || session.lastModel;

                return (
                  <div
                    key={session.id}
                    className={`rounded-[12px] border px-2.5 py-2 transition-colors ${
                      isActive
                        ? sessionStreaming > 0
                          ? "border-emerald-500/30 bg-emerald-500/[0.04]"
                          : "border-amber-500/30 bg-amber-500/[0.04]"
                        : "border-border/60 bg-black/[0.02] dark:bg-white/[0.03]"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => isActive && toggleCollapse(session.id)}
                        className={`flex items-center gap-1.5 min-w-0 flex-1 text-left ${isActive ? "cursor-pointer" : "cursor-default"}`}
                        title={fullTitle}
                      >
                        <StatusDot total={activeCount} streaming={sessionStreaming} connected={connected} size="xs" />
                        <span className="text-[11px] font-semibold text-text-main truncate">
                          {displayName}
                        </span>
                      </button>

                      <div className="flex items-center gap-1 shrink-0 tabular-nums text-[10px]">
                        {isActive ? (
                          <>
                            {sessionPosting > 0 && (
                              <span className="rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 px-1.5 py-0.5 font-medium">
                                {sessionPosting} {translate("POST")}
                              </span>
                            )}
                            {sessionStreaming > 0 && (
                              <span className="rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 px-1.5 py-0.5 font-medium">
                                {sessionStreaming} {translate("Streaming")}
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={() => toggleCollapse(session.id)}
                              className="p-0.5 rounded hover:bg-black/5 dark:hover:bg-white/10 text-text-muted"
                              aria-label={isCollapsed ? "Expand session" : "Collapse session"}
                            >
                              <span className="material-symbols-outlined text-[14px] leading-none">
                                {isCollapsed ? "expand_more" : "expand_less"}
                              </span>
                            </button>
                          </>
                        ) : (
                          <>
                            {remainingMs != null && (
                              <span
                                className={`font-mono ${remainingMs < 60000 ? "text-amber-600 dark:text-amber-400" : "text-text-muted"}`}
                                title={translate("Auto-removes after 5 minutes idle")}
                              >
                                {formatCountdown(remainingMs)}
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={() => handleDismissSession(session)}
                              disabled={Boolean(dismissingIds[session.id])}
                              className="p-0.5 rounded hover:bg-black/10 dark:hover:bg-white/10 text-text-muted hover:text-text-main disabled:opacity-50"
                              aria-label="Remove idle session"
                              title={translate("Remove")}
                            >
                              <span className="material-symbols-outlined text-[13px] leading-none">close</span>
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[10px] text-text-muted">
                      <span className="inline-flex items-center gap-0.5 tabular-nums">
                        <span>{session.requests}</span>
                        <span>{translate("turns")}</span>
                      </span>
                      {session.retries > 0 && (
                        <>
                          <span>·</span>
                          <span className="inline-flex items-center gap-0.5 tabular-nums text-amber-600 dark:text-amber-400">
                            <span>{session.retries}</span>
                            <span>{translate("retries")}</span>
                          </span>
                        </>
                      )}
                      {!isActive && (
                        <>
                          <span>·</span>
                          <span className="font-mono truncate max-w-[150px]" title={session.lastModel}>
                            {session.lastModel}
                          </span>
                          {!providerFilter && session.lastProvider && (
                            <>
                              <span>·</span>
                              <span>{getProviderLabel(session.lastProvider)}</span>
                            </>
                          )}
                        </>
                      )}
                    </div>

                    {isActive && !isCollapsed && sessionItems.length > 0 && (
                      <div className="mt-1.5 pt-1 border-t border-border/40 divide-y divide-border/30">
                        {sessionItems.map((item, idx) => (
                          <ActiveRequestRow
                            key={item.id || `${item.provider}-${item.model}-${item.connectionId || idx}`}
                            item={item}
                            now={now}
                            providerFilter={providerFilter}
                            pendingIds={pendingIds}
                            onInterrupt={handleInterrupt}
                            compact
                          />
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {ungroupedItems.length > 0 && (
            <div className="pt-1">
              {visibleSessions.length > 0 && (
                <div className="text-[10px] font-semibold text-text-muted uppercase tracking-wide px-0.5 mb-1">
                  {translate("Other Active Requests")}
                </div>
              )}
              <div className="divide-y divide-border/40">
                {ungroupedItems.map((item, idx) => (
                  <ActiveRequestRow
                    key={item.id || `${item.provider}-${item.model}-${item.connectionId || idx}`}
                    item={item}
                    now={now}
                    providerFilter={providerFilter}
                    pendingIds={pendingIds}
                    onInterrupt={handleInterrupt}
                  />
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {!providerFilter && (
        <div className="mt-2 pt-2 border-t border-border/60 flex items-center justify-between text-[10px] text-text-muted">
          <span>{translate("POST = waiting, Streaming = outputting")}</span>
          <Link href="/dashboard/usage" onClick={onClose} className="text-primary hover:underline shrink-0 ml-2">
            {translate("Usage")}
          </Link>
        </div>
      )}
    </div>
  );
}

ConcurrencyPopover.propTypes = {
  connected: PropTypes.bool.isRequired,
  total: PropTypes.number.isRequired,
  posting: PropTypes.number.isRequired,
  streaming: PropTypes.number.isRequired,
  providers: PropTypes.array.isRequired,
  items: PropTypes.array.isRequired,
  sessions: PropTypes.array.isRequired,
  providerFilter: PropTypes.string,
  onClose: PropTypes.func.isRequired,
};

function useDismissiblePopover(open, setOpen, containerRef) {
  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, setOpen, containerRef]);
}

export default function ConcurrencyIndicator() {
  useConcurrencySubscription();
  const connected = useConcurrencyStore((s) => s.connected);
  const total = useConcurrencyStore((s) => s.total);
  const posting = useConcurrencyStore((s) => s.posting);
  const streaming = useConcurrencyStore((s) => s.streaming);
  const providers = useConcurrencyStore((s) => s.providers);
  const items = useConcurrencyStore((s) => s.items);
  const sessions = useConcurrencyStore((s) => s.sessions);

  const [open, setOpen] = useState(false);
  const containerRef = useRef(null);
  useDismissiblePopover(open, setOpen, containerRef);

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label="Live Concurrency"
        title={`${translate("Live Concurrency")}: ${total} (POST ${posting} / ${translate("Streaming")} ${streaming})`}
        className={`flex h-9 items-center gap-1.5 rounded-full lg-inset px-2.5 sm:px-3 text-xs font-medium tabular-nums transition-colors ${
          total > 0 ? "text-text-main" : "text-text-muted hover:text-text-main"
        }`}
      >
        <StatusDot total={total} streaming={streaming} connected={connected} />
        <span className="font-semibold">{total}</span>
        <span className="hidden sm:inline">{translate("Concurrent")}</span>
        {total > 0 && (
          <span className="hidden md:inline-flex items-center gap-1 pl-1 ml-0.5 border-l border-border/70 text-[11px] font-normal text-text-muted">
            <span className={posting > 0 ? "text-amber-600 dark:text-amber-400" : ""}>{posting}</span>
            <span>{translate("POST")}</span>
            <span>·</span>
            <span className={streaming > 0 ? "text-emerald-600 dark:text-emerald-400" : ""}>{streaming}</span>
            <span>{translate("Streaming")}</span>
          </span>
        )}
      </button>

      {open && (
        <ConcurrencyPopover
          connected={connected}
          total={total}
          posting={posting}
          streaming={streaming}
          providers={providers}
          items={items}
          sessions={sessions}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}

export function ProviderConcurrencyBadge({ providerId }) {
  useConcurrencySubscription();
  const connected = useConcurrencyStore((s) => s.connected);
  const providers = useConcurrencyStore((s) => s.providers);
  const items = useConcurrencyStore((s) => s.items);
  const sessions = useConcurrencyStore((s) => s.sessions);

  const [open, setOpen] = useState(false);
  const containerRef = useRef(null);
  useDismissiblePopover(open, setOpen, containerRef);

  const key = (providerId || "").toLowerCase();
  const match = providers.find((p) => (p.provider || "").toLowerCase() === key);
  const total = match?.total || 0;
  const posting = match?.posting || 0;
  const streaming = match?.streaming || 0;

  return (
    <div ref={containerRef} className="relative inline-flex shrink-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label="Live Concurrency"
        className={`inline-flex h-7 items-center gap-1.5 rounded-full lg-inset px-2.5 text-[11px] font-medium tabular-nums transition-colors ${
          total > 0 ? "text-text-main" : "text-text-muted hover:text-text-main"
        }`}
      >
        <StatusDot total={total} streaming={streaming} connected={connected} size="xs" />
        <span className="font-semibold">{total}</span>
        <span>{translate("Concurrent")}</span>
        {total > 0 && (
          <span className="inline-flex items-center gap-1 pl-1 ml-0.5 border-l border-border/70 text-[10px] font-normal text-text-muted">
            <span className={posting > 0 ? "text-amber-600 dark:text-amber-400" : ""}>{posting}</span>
            <span>{translate("POST")}</span>
            <span>·</span>
            <span className={streaming > 0 ? "text-emerald-600 dark:text-emerald-400" : ""}>{streaming}</span>
            <span>{translate("Streaming")}</span>
          </span>
        )}
      </button>

      {open && (
        <ConcurrencyPopover
          connected={connected}
          total={total}
          posting={posting}
          streaming={streaming}
          providers={providers}
          items={items}
          sessions={sessions}
          providerFilter={providerId}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}

ProviderConcurrencyBadge.propTypes = {
  providerId: PropTypes.string.isRequired,
};
