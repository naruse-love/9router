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

function ConcurrencyPopover({ connected, total, posting, streaming, providers, items, providerFilter = null, onClose }) {
  const filteredProviders = useMemo(() => {
    if (!providerFilter) return providers;
    const key = providerFilter.toLowerCase();
    return providers.filter((p) => (p.provider || "").toLowerCase() === key);
  }, [providers, providerFilter]);

  const filteredItems = useMemo(() => {
    if (!providerFilter) return items;
    const key = providerFilter.toLowerCase();
    return items.filter((item) => (item.provider || "").toLowerCase() === key);
  }, [items, providerFilter]);

  return (
    <div
      role="dialog"
      aria-label="Live Concurrency"
      className="fixed right-3 top-14 z-50 w-80 max-w-[calc(100vw-24px)] rounded-[16px] lg-menu p-3 sm:absolute sm:right-0 sm:top-full sm:mt-2"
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
              title={`${getProviderLabel(p.provider)}: POST ${p.posting} / Streaming ${p.streaming}`}
            >
              <span className="max-w-[110px] truncate">{getProviderLabel(p.provider)}</span>
              <span className="font-semibold">{p.total}</span>
            </span>
          ))}
        </div>
      )}

      {filteredItems.length === 0 ? (
        <div className="py-4 text-center text-xs text-text-muted">
          {translate("No active sessions")}
        </div>
      ) : (
        <div className="max-h-56 overflow-y-auto divide-y divide-border/40 pr-0.5 custom-scrollbar">
          {filteredItems.map((item, idx) => (
            <div key={`${item.provider}-${item.model}-${item.connectionId || idx}`} className="py-1.5 flex items-center justify-between gap-2 text-xs">
              <div className="min-w-0 flex-1">
                <div className="font-mono text-[11px] text-text-main truncate" title={item.model}>
                  {item.model}
                </div>
                <div className="text-[10px] text-text-muted truncate" title={item.account || getProviderLabel(item.provider)}>
                  {!providerFilter && <span>{getProviderLabel(item.provider)}</span>}
                  {!providerFilter && item.account && <span> · </span>}
                  {item.account && <span>{item.account}</span>}
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0 tabular-nums text-[10px] font-medium">
                {item.posting > 0 && (
                  <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 px-1.5 py-0.5" title="POST">
                    <span>POST</span>
                    <span>{item.posting}</span>
                  </span>
                )}
                {item.streaming > 0 && (
                  <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 px-1.5 py-0.5" title="Streaming">
                    <span>{translate("Streaming")}</span>
                    <span>{item.streaming}</span>
                  </span>
                )}
              </div>
            </div>
          ))}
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
